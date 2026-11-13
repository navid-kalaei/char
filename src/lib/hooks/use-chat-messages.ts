"use client";

import { useState } from "react";
import type { useRouter } from "next/navigation";
import { apiSend } from "@/lib/api-client";
import { type ChatError, type Message, greetingFallback } from "@/lib/chat/chat-message";
import type { StreamReply } from "@/lib/hooks/use-message-streaming";
import { chatSessionApi } from "@/lib/api-urls";

/** PATCH /api/chats/{chatRef} with a JSON body (the chat mutation API). */
function patchSession(chatRef: string, body: unknown): Promise<unknown> {
  return apiSend("PATCH", chatSessionApi(chatRef), body);
}

/**
 * A private chat's hooks into the ops below (`use-private-chat.ts`). Every
 * text-bearing write is sealed there, and any write that failed earlier is
 * retried first, so the index-addressed PATCHes here always address the rows
 * the server really holds.
 */
export interface PrivateMessageOps {
  /** Retry earlier failed writes for the messages before `keepBefore` (all,
   *  when omitted) and forget those at or after it. False = a retry failed
   *  (already reported) — the caller must not write. */
  beforeWrite: (keepBefore?: number) => Promise<boolean>;
  /** Seal and store an edit (the optimistic update is already applied). */
  saveEdit: (index: number, content: string) => Promise<void>;
  /** `{ messageId }` of the message at `index` — sent with every
   *  index-addressed PATCH so a stale index is refused (409 `message_moved`)
   *  instead of landing on another message. */
  target: (index: number) => { messageId?: string };
  /** True when a failed write was handled there (the chat moved → reloaded). */
  onWriteError: (err: unknown) => boolean;
}

/**
 * The per-message operations on the live thread: regenerate (swipe), cycle
 * alternatives, continue-in-place, hide-from-prompt, delete-from-here, persist
 * an inline edit, and the recovery "generate reply" when the thread ends on a
 * user turn. Optimistic-update-then-PATCH; the streaming ones defer to
 * `streamReply`. The form owns messages/error/pending; this hook owns the ops.
 */
export function useChatMessages({
  chatRef,
  messages,
  setMessages,
  setError,
  pending,
  streamReply,
  router,
  allGreetings,
  privateOps,
}: {
  chatRef: string;
  messages: Message[];
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  setError: React.Dispatch<React.SetStateAction<ChatError | null>>;
  pending: boolean;
  streamReply: StreamReply;
  router: ReturnType<typeof useRouter>;
  allGreetings: string[];
  /** Present for a private chat only. */
  privateOps?: PrivateMessageOps;
}) {
  // Generate the missing reply when the chat ends on a user turn. A failed
  // generation leaves the thread this way (the user message persists, the
  // reply never lands) — and since swipe/regenerate controls only attach to a
  // trailing character reply, this is the only way back without typing a new
  // message. `/api/chat` with no `message` composes from history as-is.
  async function retryReply() {
    if (pending || messages.length === 0) return;
    const last = messages[messages.length - 1];
    if (!last || last.role !== "user") return;
    setError(null);
    setMessages((m) => [...m, { role: "character", content: "" }]);
    await streamReply(undefined);
  }

  // Re-roll the last character reply as a NEW swipe: the previous version
  // stays as an alternative; the prompt is composed without it server-side.
  async function swipeNew() {
    if (pending || messages.length === 0) return;
    const lastIdx = messages.length - 1;
    const current = messages[lastIdx];
    if (!current) return; // length checked above
    const m = greetingFallback(current, lastIdx, messages.length, allGreetings);
    if (m.role !== "character") return;
    setError(null);
    const base = m.swipes ?? [m.content];
    // Legacy greeting carousel: persist the full greeting set before the
    // generated text joins it, so server and client indices line up.
    // (Never for a private chat: its opener is stored with its greetings as
    // swipes, and the room passes no greeting set to synthesize from.)
    if (!privateOps && !current.swipes?.length && base.length > 1) {
      try {
        await patchSession(chatRef, {
          setSwipes: { index: lastIdx, swipes: base, swipeId: m.swipeId ?? 0 },
        });
      } catch {
        setError({ message: "Could not prepare the swipe — try again." });
        return;
      }
    }
    // swipeId === swipes.length marks "generating a new alternative" — the
    // stream folds the finished text into the array when it settles.
    setMessages((prev) => {
      const copy = [...prev];
      // Spread, not rebuilt: a private message's id (and its hidden/at) ride along.
      copy[lastIdx] = { ...m, content: "", swipes: base, swipeId: base.length };
      return copy;
    });
    await streamReply(undefined, { swipe: true });
  }

  // Show another version of the last character reply; swiping right past the
  // newest one generates a fresh alternative.
  async function swipeTo(targetId: number) {
    if (pending || messages.length === 0 || targetId < 0) return;
    const lastIdx = messages.length - 1;
    const current = messages[lastIdx];
    if (!current) return; // length checked above
    const m = greetingFallback(current, lastIdx, messages.length, allGreetings);
    if (m.role !== "character") return;
    const swipes = m.swipes ?? [m.content];
    if (targetId >= swipes.length) {
      await swipeNew();
      return;
    }
    const selected = swipes[targetId];
    if (selected === undefined) return; // targetId < swipes.length guaranteed above
    setError(null);
    setMessages((prev) => {
      const copy = [...prev];
      copy[lastIdx] = { ...m, content: selected, swipes, swipeId: targetId };
      return copy;
    });
    // Persist: selectSwipe when the server already has the swipe set; otherwise
    // (greeting fallback on a legacy chat) sync the whole set in one shot.
    const body = {
      ...privateOps?.target(lastIdx),
      ...(current.swipes?.length
        ? { selectSwipe: { index: lastIdx, swipeId: targetId } }
        : { setSwipes: { index: lastIdx, swipes, swipeId: targetId } }),
    };
    try {
      if (privateOps && !(await privateOps.beforeWrite())) throw new Error("earlier write failed");
      // A private chat's swipe set is stored at creation, so this is always the
      // index-only `selectSwipe` there — no text in the body.
      await patchSession(chatRef, body);
    } catch (err) {
      if (privateOps?.onWriteError(err)) return; // reloaded from the server
      // The server kept the old version: put it back and say so, rather than
      // show a pick that a reload silently undoes (rule 13).
      setMessages((prev) => {
        if (prev.length !== messages.length) return prev; // the thread moved on
        const copy = [...prev];
        copy[lastIdx] = current;
        return copy;
      });
      setError({ message: "Couldn’t switch to that version — try again." });
    }
  }

  // ST-style continue: extend the last character reply in place. The server
  // composes with the full history plus a continue nudge and glues the new
  // text onto the reply (and its active swipe) — never a new turn.
  async function continueReply() {
    if (pending || messages.length === 0) return;
    const last = messages[messages.length - 1];
    if (!last || last.role !== "character" || last.hidden || !last.content) return;
    setError(null);
    await streamReply(undefined, { continueBase: last.content });
  }

  // Toggle ST's "exclude message from prompt": the message stays in the chat
  // (greyed out) but becomes invisible to the model.
  async function toggleHidden(index: number) {
    if (pending) return;
    const target = messages[index];
    if (!target) return;
    const hidden = !target.hidden;
    setError(null);
    // Private: land any earlier failed write first, so the index below is the
    // server's; a failure there is reported and nothing changes.
    if (privateOps && !(await privateOps.beforeWrite())) return;
    setMessages((m) => {
      const copy = [...m];
      const cur = copy[index];
      if (!cur) return m;
      copy[index] = { ...cur, hidden };
      return copy;
    });
    try {
      await patchSession(chatRef, { ...privateOps?.target(index), setHidden: { index, hidden } });
    } catch (err) {
      if (!privateOps?.onWriteError(err)) throw err;
    } finally {
      router.refresh();
    }
  }

  // Delete this message and everything after it (rewind the scene). Asking is
  // the caller's ConfirmDialog: `deleteFrom` only records which message is
  // pending, and the dialog's answer runs `confirmDeleteFrom` or
  // `cancelDeleteFrom`.
  const [pendingDeleteFrom, setPendingDeleteFrom] = useState<number | null>(null);
  function deleteFrom(index: number) {
    if (pending) return;
    setPendingDeleteFrom(index);
  }
  function cancelDeleteFrom() {
    setPendingDeleteFrom(null);
  }
  async function confirmDeleteFrom() {
    const index = pendingDeleteFrom;
    setPendingDeleteFrom(null);
    if (index === null || pending) return;
    setError(null);
    // Private: earlier failed writes before `index` land first; those at or
    // after it are being deleted, so they are dropped, not retried.
    if (privateOps && !(await privateOps.beforeWrite(index))) return;
    setMessages((m) => m.slice(0, index));
    try {
      await patchSession(chatRef, { ...privateOps?.target(index), truncateFrom: index });
    } catch (err) {
      if (!privateOps?.onWriteError(err)) throw err;
    } finally {
      router.refresh();
    }
  }

  // Persist an inline edit (the optimistic update + the PATCH). The edit UI
  // state lives in useInlineEdit, which calls this on save.
  async function saveMessageEdit(index: number, content: string) {
    setMessages((m) => {
      const copy = [...m];
      const cur = copy[index];
      if (!cur) return m;
      copy[index] = { ...cur, content };
      return copy;
    });
    try {
      if (privateOps) await privateOps.saveEdit(index, content);
      else await patchSession(chatRef, { editIndex: index, editContent: content });
    } finally {
      router.refresh();
    }
  }

  return {
    retryReply,
    swipeNew,
    swipeTo,
    continueReply,
    toggleHidden,
    deleteFrom,
    pendingDeleteFrom,
    confirmDeleteFrom,
    cancelDeleteFrom,
    saveMessageEdit,
  };
}
