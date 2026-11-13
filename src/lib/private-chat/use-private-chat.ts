"use client";

// The private room's browser side (docs/roadmap/engineering/private-encrypted-chats.md
// §5.2): open the chat key, decrypt what the server holds, and run every turn
// through `runPrivateTurn` — the sequencing lives in `private-turn.ts`; this
// hook only wires the real WebCrypto, network and room state into it.
//
// Inert for a normal chat (`data === null`): `streamReply` is the plain pump
// and nothing here fetches, decrypts or stores.
//
// Where plaintext lives (and nowhere else): the room's `messages` state (set
// once decrypted, cleared on lock), `title`/`note` here, the streaming bubble,
// and the turn's request body while it is in flight. The ciphertext the server
// component passed (`data.stored`) is never rendered.

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { z } from "zod";
import { ApiError, apiGet, apiSend } from "@/lib/api-client";
import { chatSessionApi, privateChatBudgetApi } from "@/lib/api-urls";
import { STORED_ROLES } from "@/lib/inference/message-roles";
import { PRIVATE_PASS_LAPSED_CODE } from "@/lib/privacy/pass-schema";
import { PrivateBudgetSchema, type PrivateBudget } from "@/lib/chat/private-chat";
import { type ChatError, type Message, settleSwipe } from "@/lib/chat/chat-message";
import type { ChatMessage } from "@/lib/chat/chats";
import { toStJsonl } from "@/lib/chat-import/st-export";
import type { StreamReply } from "@/lib/hooks/use-message-streaming";
import type { PrivateMessageOps } from "@/lib/hooks/use-chat-messages";
import { openText, sealText } from "@/lib/private-chat/crypto";
import { assertNever, uuid } from "@/lib/utils";
import { dekFor, LockedError, usePrivateKeys, type KeyStatus } from "@/lib/private-chat/key-session";
import {
  decryptMessages,
  flushPending,
  isMessageMoved,
  openOptional,
  patchContent,
  patchTitle,
  runPrivateTurn,
  type PendingWrite,
  type StoreDeps,
  type StoredPrivateMessage,
  type TurnEdge,
  type TurnPlan,
} from "@/lib/private-chat/private-turn";

/** What the room's server component passes for a private chat: ciphertext,
 *  untouched, plus the chat's wrapped key. */
export interface PrivateRoomData {
  wrappedDek: string;
  stored: StoredPrivateMessage[];
  /** `chat.title` as stored — an envelope, or "". */
  encryptedTitle: string;
  /** `chat.authors_note` as stored — an envelope, or "". */
  encryptedNote: string;
  /** For the export header. */
  createdAt: number;
}

/** The room's view of a private chat: key status first, then the decrypt. */
export type PrivatePhase = KeyStatus | "decrypting" | "ready" | "key_failed";

/** Shown in place of a message that did not decrypt (and in the export). */
export const UNDECRYPTABLE_TEXT = "This message couldn’t be decrypted.";
const SAVE_FAILED = "Couldn’t save to your private chat — check your connection and try again.";
/** A write was refused because the chat changed elsewhere (`message_moved`). */
export const CHAT_CHANGED_TEXT =
  "This chat changed in another tab, so it was reloaded here. Check the last messages, then try again.";
const RELOAD_FAILED = "This chat changed in another tab. Reload the page to see it.";

/** `GET /api/chats/[id]` as the reload reads it: the stored ciphertext rows. */
const ReloadSchema = z.object({
  chat: z.object({
    title: z.string(),
    authorsNote: z.string(),
    messages: z.array(
      z.object({
        id: z.string().optional(),
        role: z.enum(STORED_ROLES),
        content: z.string(),
        swipes: z.array(z.string()).optional(),
        swipe_id: z.number().int().nonnegative().optional(),
        hidden: z.boolean().optional(),
        at: z.number().optional(),
      }),
    ),
  }),
});
const EMPTY_IDS: ReadonlySet<string> = new Set();
const NO_PENDING: ReadonlyMap<string, PendingWrite> = new Map();

export function usePrivateChat({
  data,
  chatRef,
  model,
  characterName,
  userName,
  messages,
  setMessages,
  streamReply,
  streaming,
  setError,
}: {
  /** Null for a normal chat — the hook is then inert. */
  data: PrivateRoomData | null;
  chatRef: string;
  /** The live model id — the budget is cached per chat AND model. */
  model: string;
  characterName: string;
  userName: string;
  messages: Message[];
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  streamReply: StreamReply;
  /** The plain pump's `pending`: a reply is streaming right now. */
  streaming: boolean;
  setError: React.Dispatch<React.SetStateAction<ChatError | null>>;
}) {
  const { status } = usePrivateKeys();
  const enabled = data !== null;
  const wrappedDek = data?.wrappedDek ?? "";
  const [opened, setOpened] = useState<"decrypting" | "ready" | "key_failed">("decrypting");
  const [undecryptable, setUndecryptable] = useState<ReadonlySet<string>>(EMPTY_IDS);
  const [pendingWrites, setPendingWrites] = useState<ReadonlyMap<string, PendingWrite>>(NO_PENDING);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [note, setNote] = useState("");
  /** The LAST turn's edge (null = it sent everything). A fresh object per
   *  turn, so a dismissal never carries to the next one. */
  const [edge, setEdge] = useState<TurnEdge | null>(null);
  const [busy, setBusy] = useState(false);
  const budgets = useRef(new Map<string, PrivateBudget>());

  // A different chat, or the key session leaving "unlocked": forget every
  // decrypted thing — the transcript in the room's state included.
  const sessionKey = `${chatRef}|${status}`;
  const [seenKey, setSeenKey] = useState(sessionKey);
  if (seenKey !== sessionKey) {
    setSeenKey(sessionKey);
    setOpened("decrypting");
    setUndecryptable(EMPTY_IDS);
    setPendingWrites(NO_PENDING);
    setSaveError(null);
    setTitle(null);
    setNote("");
    setEdge(null);
    if (enabled && status !== "unlocked") setMessages([]);
  }

  /** Decrypt stored rows. Rejects when the key does not open (or the session
   *  locked) and when `signal` aborts. */
  async function openRoom(
    d: Pick<PrivateRoomData, "stored" | "encryptedTitle" | "encryptedNote">,
    signal: AbortSignal,
  ) {
    const dek = await dekFor(chatRef, wrappedDek);
    const open = (binding: Parameters<typeof openText>[1], envelope: string) => openText(dek, binding, envelope);
    const [room, openedTitle, openedNote] = await Promise.all([
      decryptMessages(chatRef, d.stored, open, { signal }),
      openOptional(open, { chatRef, kind: "title" }, d.encryptedTitle),
      openOptional(open, { chatRef, kind: "note" }, d.encryptedNote),
    ]);
    signal.throwIfAborted();
    return { ...room, title: openedTitle || null, note: openedNote ?? "" };
  }

  /** Room state from a decrypt; `extra` (unsaved local replies) goes last. */
  function showOpened(room: Awaited<ReturnType<typeof openRoom>>, extra: Message[] = []) {
    setMessages([...room.messages, ...extra]);
    setUndecryptable(new Set(room.undecryptable));
    setTitle(room.title);
    // A note that does not open is not sent (never its ciphertext).
    setNote(room.note);
  }

  // Read at decrypt time only: a router.refresh() re-renders the room with a
  // fresh `data` after every turn, and must not re-decrypt over live state.
  const readData = useEffectEvent(() => data);
  const onOpened = useEffectEvent((room: Awaited<ReturnType<typeof openRoom>>) => {
    showOpened(room);
    setOpened("ready");
  });
  const onOpenFailed = useEffectEvent(() => setOpened("key_failed"));
  const openStored = useEffectEvent((signal: AbortSignal) => {
    const d = readData();
    return d ? openRoom(d, signal) : null;
  });
  useEffect(() => {
    if (!enabled || status !== "unlocked") return;
    const ctrl = new AbortController();
    void (async () => {
      try {
        const room = await openStored(ctrl.signal);
        if (room) onOpened(room);
      } catch (err) {
        // Aborted (unmount / chat switch / lock), or locked meanwhile: the
        // status change re-renders into the lock panel. Else: a wrong key.
        if (!ctrl.signal.aborted && !(err instanceof LockedError)) onOpenFailed();
      }
    })();
    return () => ctrl.abort();
  }, [enabled, status, chatRef]);

  // A reply streaming, a store in flight, or a write that failed: closing the
  // tab now loses text that exists nowhere else (and was already paid for).
  const unsafeToLeave = enabled && (streaming || busy || pendingWrites.size > 0);
  useEffect(() => {
    if (!unsafeToLeave) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsafeToLeave]);

  /** The chat changed elsewhere (a write came back `message_moved`): re-read it
   *  from the server and re-decrypt. Index-addressed pending writes are moot
   *  and dropped; unsaved APPENDS (a reply nobody else has) are kept, after the
   *  reloaded messages, still pending. */
  async function reloadChanged() {
    const keep = messages.filter((m) => m.id && pendingWrites.get(m.id) === "append");
    try {
      const fresh = await apiGet(chatSessionApi(chatRef), ReloadSchema, { cache: "no-store" });
      const reopened = await openRoom(
        {
          stored: fresh.chat.messages.map((m) => ({ ...m, swipeId: m.swipe_id })),
          encryptedTitle: fresh.chat.title,
          encryptedNote: fresh.chat.authorsNote,
        },
        new AbortController().signal,
      );
      const have = new Set(reopened.messages.map((m) => m.id));
      const kept = keep.filter((m) => !have.has(m.id));
      showOpened(reopened, kept);
      setPendingWrites(new Map(kept.flatMap((m) => (m.id ? [[m.id, "append" as const]] : []))));
      setSaveError(kept.length > 0 ? SAVE_FAILED : null);
      setError({ message: CHAT_CHANGED_TEXT });
    } catch {
      setError({ message: RELOAD_FAILED });
    }
  }

  /** True when `err` was handled here (the chat moved → reloaded). */
  function onWriteError(err: unknown): boolean {
    if (!isMessageMoved(err)) return false;
    void reloadChanged();
    return true;
  }

  const deps: StoreDeps = {
    seal: async (binding, text) => sealText(await dekFor(chatRef, wrappedDek), binding, text),
    send: (method, url, body) => apiSend(method, url, body),
  };

  function markPending(id: string, kind: PendingWrite) {
    // An append writes the message's whole current state, so it wins.
    setPendingWrites((prev) => new Map(prev).set(id, prev.get(id) === "append" ? "append" : kind));
    setSaveError(SAVE_FAILED);
  }

  /** Retry earlier failed writes (all, or those before `keepBefore`; the rest
   *  are being deleted and are dropped). False = one still fails. */
  async function flush(keepBefore?: number): Promise<boolean> {
    if (pendingWrites.size === 0) return true;
    const scope = keepBefore === undefined ? messages : messages.slice(0, keepBefore);
    const result = await flushPending(deps, chatRef, scope, pendingWrites);
    setPendingWrites((prev) => {
      const next = new Map(prev);
      for (const id of result.saved) next.delete(id);
      return next;
    });
    if (result.failed && onWriteError(result.error)) return false;
    setSaveError(result.failed ? SAVE_FAILED : null);
    return result.failed === null;
  }

  async function loadBudget(): Promise<PrivateBudget | null> {
    const key = `${chatRef}|${model}`;
    const hit = budgets.current.get(key);
    if (hit) return hit;
    try {
      const budget = await apiGet(privateChatBudgetApi(chatRef), PrivateBudgetSchema, { cache: "no-store" });
      budgets.current.set(key, budget);
      return budget;
    } catch {
      return null; // the wire ceilings still apply (transcriptLimits)
    }
  }

  /** The private turn, with the plain pump's signature so the room and
   *  `useChatMessages` call it exactly like the normal one. */
  const privateStreamReply: StreamReply = async (message, opts = {}) => {
    const mode = opts.swipe ? "swipe" : opts.continueBase !== undefined ? "continue" : "reply";
    const isSend = mode === "reply" && message !== undefined;
    // The room as it stood before this turn's optimistic update (this render's).
    const history = messages;
    const undo = () =>
      setMessages((m) =>
        isSend ? m.slice(0, -2) : mode === "reply" ? m.slice(0, -1) : mode === "swipe" ? settleSwipe(m) : m,
      );
    setBusy(true);
    try {
      if (!(await flush())) {
        undo();
        setError({ message: SAVE_FAILED });
        return false;
      }
      let plan: TurnPlan;
      if (isSend) {
        const id = uuid();
        const at = history.length; // the optimistic user message's index
        setMessages((m) => {
          const user = m[at];
          if (!user || user.role !== "user") return m;
          const copy = [...m];
          copy[at] = { ...user, id };
          return copy;
        });
        plan = {
          mode: "reply",
          newUser: { id, text: message, deriveTitle: !title && !history.some((m) => m.role === "user") },
        };
      } else {
        plan = { mode };
      }
      let delivered = false;
      const result = await runPrivateTurn(
        {
          ...deps,
          newId: () => uuid(),
          budget: loadBudget,
          stream: async (body) => {
            let text: string | null = null;
            delivered = await streamReply(message, {
              ...opts,
              privateBody: body,
              onFinalText: (t) => {
                text = t;
              },
            });
            return text;
          },
        },
        { chatRef, history, undecryptable, note, plan },
      );
      if ("title" in result && result.title) setTitle(result.title);
      switch (result.kind) {
        case "user_not_stored": {
          undo();
          // Keep the server's code: `private_pass_lapsed` is what flips the room
          // to its read-only panel when the pass ended while it was open.
          const code = result.error instanceof ApiError ? result.error.code : undefined;
          setError(
            code === PRIVATE_PASS_LAPSED_CODE
              ? { message: "Private chats need an active Private pass.", code }
              : { message: "Couldn’t save your message, so it wasn’t sent. Try again.", ...(code ? { code } : {}) },
          );
          return false;
        }
        case "invalid":
          undo();
          setError({ message: "There’s nothing here the character can answer yet." });
          return false;
        case "no_reply":
          setEdge(result.edge.dropped > 0 ? result.edge : null);
          return delivered;
        case "message_moved":
          setEdge(result.edge.dropped > 0 ? result.edge : null);
          await reloadChanged();
          return true;
        case "saved":
        case "reply_not_saved": {
          setEdge(result.edge.dropped > 0 ? result.edge : null);
          const { replyId } = result;
          // A new reply's bubble is the id-less placeholder: give it its id.
          setMessages((m) => {
            const last = m[m.length - 1];
            if (!last || last.role !== "character" || last.id) return m;
            return [...m.slice(0, -1), { ...last, id: replyId }];
          });
          if (result.kind === "reply_not_saved") markPending(replyId, result.write);
          return true;
        }
        default:
          return assertNever(result);
      }
    } finally {
      setBusy(false);
    }
  };

  const ops: PrivateMessageOps = {
    beforeWrite: flush,
    async saveEdit(index, content) {
      // `messages` is this render's — before the optimistic edit, same index.
      const target = messages[index];
      const id = target?.id;
      if (!id) return;
      if (!(await flush())) {
        markPending(id, "content");
        return;
      }
      try {
        await patchContent(deps, chatRef, index, id, content);
      } catch (err) {
        if (!onWriteError(err)) markPending(id, "content");
      }
    },
    target: (index) => {
      // Only a real (uuid) id: a row stored without one carries a local
      // placeholder id, which the server's schema would refuse.
      const id = messages[index]?.id;
      return id && z.uuid().safeParse(id).success ? { messageId: id } : {};
    },
    onWriteError,
  };

  async function retrySave() {
    setBusy(true);
    try {
      await flush();
    } finally {
      setBusy(false);
    }
  }

  /** Seal and store a new title ("" clears it). Rejects on failure. */
  async function rename(next: string) {
    await patchTitle(deps, chatRef, next);
    setTitle(next || null);
  }

  /** "Download chat (.jsonl)": decrypted HERE, serialized with the server's
   *  own exporter, handed to the browser as a Blob. Nothing goes to the server. */
  function download() {
    const rows: ChatMessage[] = messages.map((m) => {
      const id = m.id;
      const failed = id !== undefined && undecryptable.has(id);
      return {
        role: m.role,
        content: failed ? `[${UNDECRYPTABLE_TEXT}]` : m.content,
        at: m.at ?? Date.now(),
        ...(m.swipes && !failed ? { swipes: m.swipes, swipe_id: m.swipeId ?? 0 } : {}),
        ...(m.hidden ? { hidden: true } : {}),
      };
    });
    const jsonl = toStJsonl(rows, {
      characterName,
      userName,
      authorsNote: note,
      createdAt: data?.createdAt ?? Date.now(),
    });
    const href = URL.createObjectURL(new Blob([jsonl], { type: "application/jsonl" }));
    const a = document.createElement("a");
    a.href = href;
    a.download = `${characterName.replace(/[^\w-]+/g, "_") || "char"}-private-chat.jsonl`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(href);
  }

  const phase: PrivatePhase = status === "unlocked" ? opened : status;
  return {
    phase,
    busy,
    undecryptable,
    /** Messages whose last write failed: "Not saved" + Retry beside them. */
    unsaved: pendingWrites,
    saveError,
    retrySave,
    title,
    edge,
    rename,
    download,
    ops,
    /** The turn pump the room uses: the private turn, or the plain one. */
    streamReply: enabled ? privateStreamReply : streamReply,
  };
}
