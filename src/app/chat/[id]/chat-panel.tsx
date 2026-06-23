"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  Pencil,
  RefreshCw,
  StepForward,
  Trash2,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { ZoomableAvatar } from "@/components/ui/zoomable-avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DiscordNudge } from "@/components/discord-nudge";
import { MessageContent } from "@/components/message-content";
import { ContextInfoButton } from "@/components/token-count";
import { ConnectionSwitcher, type SwitcherProfile } from "@/components/connection-switcher";
import type { ModelRef } from "@/components/model-picker-dialog";
import { applyTemplating } from "@/lib/templating";
import { recordMessageSent } from "@/lib/discord-funnel";
import { track } from "@/lib/analytics-client";
import { isConnectionFixable } from "@/lib/upstream-error";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { cn } from "@/lib/utils";

export interface SiblingChatRef {
  id: string;
  title: string;
  messageCount: number;
  updatedAt: number;
  isActive: boolean;
}

interface Message {
  role: "user" | "character";
  content: string;
  /** ST-style swipes: every alternative version of a character reply,
   * including the active one (content === swipes[swipeId]). A swipeId equal to
   * swipes.length marks a NEW alternative currently being generated. */
  swipes?: string[];
  swipeId?: number;
  /** Hidden from the prompt (ST's "exclude message from prompt"): still shown
   * in the chat, greyed out, but invisible to the model. */
  hidden?: boolean;
}

/** Replace the last message's content, keeping its active swipe in sync
 * (content === swipes[swipeId] invariant). A swipe-in-progress (swipeId ===
 * swipes.length) is left alone — its text isn't in the array yet. */
function withLastContent(m: Message[], content: string): Message[] {
  if (m.length === 0) return m;
  const copy = [...m];
  const last = copy[copy.length - 1];
  const swipes =
    last.swipes && (last.swipeId ?? 0) < last.swipes.length
      ? last.swipes.map((s, si) => (si === last.swipeId ? content : s))
      : last.swipes;
  copy[copy.length - 1] = { ...last, content, ...(swipes ? { swipes } : {}) };
  return copy;
}

interface ChatError {
  message: string;
  /** Classified upstream error code (e.g. "auth") — drives the settings link. */
  code?: string;
}

// Fallback when an error response carries no JSON body (proxy HTML pages,
// dropped connections). Status-class buckets only — nothing upstream-specific.
function friendlyHttpError(status: number): string {
  if (status === 401) return "Your session has expired — refresh the page and sign in again.";
  if (status === 429) return "Too many requests right now — wait a moment and try again.";
  if (status >= 500) return "The server hit a problem generating a reply. Try again in a moment.";
  return "The request couldn't be completed. Try again — if it keeps happening, check Connection settings.";
}

// Matches the server sentinel in src/app/api/chat/route.ts. Everything after
// it is the canonical cleaned reply that replaces the raw streamed text.
const FINAL_MARKER = "\u0000\u0000CHAR_FINAL\u0000\u0000";

// Matches the server's mid-stream error sentinel: `code\u0000message`
// follows it. Routed to the error bar, never rendered as character dialogue.
const ERROR_MARKER = "\u0000\u0000CHAR_ERROR\u0000\u0000";
const ERROR_SEP = "\u0000";

interface ChatPanelProps {
  characterId: string;
  chatId: string;
  characterName: string;
  avatarPath: string;
  firstMessage: string | null;
  alternateGreetings: string[];
  personaName: string | null;
  personaAvatarPath: string | null;
  initialMessages: Message[];
  summary: string;
  siblingChats: SiblingChatRef[];
  connectionProfiles: SwitcherProfile[];
  activeProfileId: string;
  activeSource: string;
  activeSourceLabel: string;
  activeModel: string;
  favorites: ModelRef[];
  recents: ModelRef[];
}

export function ChatPanel({
  characterId,
  chatId,
  characterName,
  avatarPath,
  firstMessage,
  alternateGreetings,
  personaName,
  personaAvatarPath,
  initialMessages,
  summary,
  siblingChats,
  connectionProfiles,
  activeProfileId,
  activeSource,
  activeSourceLabel,
  activeModel,
  favorites,
  recents,
}: ChatPanelProps) {
  const router = useRouter();
  const [messages, setMessages] = useState<Message[]>(() =>
    initialMessages.length > 0
      ? initialMessages
      : firstMessage
        ? [{ role: "character", content: firstMessage }]
        : []
  );
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ChatError | null>(null);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");

  const allGreetings = firstMessage ? [firstMessage, ...alternateGreetings] : alternateGreetings;

  // A chat still on its opener whose stored message predates seeded greeting
  // swipes: synthesize the greeting set as swipes, so the opener cycles through
  // the exact same swipe mechanism as regenerated replies (no parallel path).
  function withGreetingFallback(m: Message, i: number): Message {
    if (m.swipes?.length || i !== 0 || m.role !== "character") return m;
    if (messages.length !== 1 || allGreetings.length < 2) return m;
    const idx = allGreetings.indexOf(m.content);
    return { ...m, swipes: allGreetings, swipeId: idx === -1 ? 0 : idx };
  }
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const hasScrolledOnce = useRef(false);
  // Whether the message list is pinned to the bottom. Drives the auto-scroll
  // (don't yank a reader back down mid-stream) and the jump-to-latest button.
  // Ref mirrors state so the scroll effect reads the live value without
  // re-running when it flips.
  const [atBottom, setAtBottom] = useState(true);
  const atBottomRef = useRef(true);
  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const v = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    atBottomRef.current = v;
    setAtBottom(v);
  }
  function jumpToLatest() {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    atBottomRef.current = true;
    setAtBottom(true);
  }
  // Touch screens: Enter must insert a newline (mobile keyboards have no
  // Shift+Enter), and auto-focusing would pop the keyboard over the chat.
  const coarse = useCoarsePointer();

  // When the parent re-renders with a different chat session — e.g. after the
  // user picks "+ New chat" or switches sibling chats — replace local message
  // state with the freshly hydrated history instead of stranding the old turns.
  useEffect(() => {
    setMessages(
      initialMessages.length > 0
        ? initialMessages
        : firstMessage
          ? [{ role: "character", content: firstMessage }]
          : []
    );
    setDraft("");
    setError(null);
    setPending(false);
    hasScrolledOnce.current = false;
    if (!coarse) inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);

  // Auto-grow the composer: start at one row and expand with content up to a
  // cap (~6 rows), then scroll. Runs on every draft change, so clearing the
  // draft after send snaps it back to one row.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Don't drag a reader back down if they've scrolled up (e.g. re-reading
    // while a reply streams in). The first render always pins to the bottom.
    if (hasScrolledOnce.current && !atBottomRef.current) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: hasScrolledOnce.current ? "smooth" : "auto",
    });
    hasScrolledOnce.current = true;
  }, [messages, pending]);

  // Resolve a swipe-in-progress on the last message (swipeId === swipes.length):
  // fold the streamed text in as the newest alternative, or roll back to the
  // previous one if nothing arrived. No-op for ordinary turns.
  function settleSwipe(m: Message[]): Message[] {
    const last = m[m.length - 1];
    if (!last?.swipes || last.swipeId !== last.swipes.length) return m;
    const settled: Message = last.content
      ? { ...last, swipes: [...last.swipes, last.content], swipeId: last.swipes.length }
      : { ...last, content: last.swipes[last.swipes.length - 1], swipeId: last.swipes.length - 1 };
    return [...m.slice(0, -1), settled];
  }

  // Stream a reply into the trailing empty placeholder (caller pushes it first).
  // `message` is a new user turn, or omitted to regenerate from history.
  // `opts.swipe` regenerates the last reply as a new alternative (ST swipe).
  // `opts.continueBase` extends the existing last reply in place (ST continue):
  // streamed text is glued onto the given base until FINAL_MARKER delivers the
  // canonical joined whole.
  async function streamReply(
    message?: string,
    opts: { swipe?: boolean; continueBase?: string } = {}
  ) {
    const isSwipe = opts.swipe === true;
    const isContinue = opts.continueBase !== undefined;
    const base = opts.continueBase ?? "";
    // On failure: drop a brand-new placeholder turn, roll a swipe back to its
    // previous alternative, or restore a continued reply to its base text —
    // never destroy the existing reply.
    const rollback = () =>
      setMessages((m) =>
        isContinue ? withLastContent(m, base) : isSwipe ? settleSwipe(m) : m.slice(0, -1)
      );
    setPending(true);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          characterId,
          chatId,
          message,
          swipe: isSwipe || undefined,
          continue: isContinue || undefined,
        }),
      });
      if (!res.ok) {
        const errBody = await res
          .json()
          .catch(() => ({}) as { error?: string; code?: string });
        if (errBody.code === "insufficient_credit") {
          track("balance_exhausted");
        }
        setError({
          message: errBody.error ?? friendlyHttpError(res.status),
          code: errBody.code,
        });
        rollback();
        return;
      }
      if (!res.body) {
        setError({ message: "The server sent an empty reply. Try again." });
        rollback();
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let acc = "";
      let gotChunk = false;
      let lastShown = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        if (!chunk) continue;
        gotChunk = true;
        acc += chunk;
        // The server streams raw deltas for live typing, then sends the
        // canonical cleaned reply after FINAL_MARKER. Once we see it, everything
        // after replaces what's shown so the screen matches what was stored. A
        // partial marker (begins with NUL, which never appears in real text) is
        // hidden until the full marker lands.
        const markerIdx = acc.indexOf(FINAL_MARKER);
        let next: string;
        if (markerIdx !== -1) {
          next = acc.slice(markerIdx + FINAL_MARKER.length);
        } else {
          const nulIdx = acc.indexOf("\u0000");
          next = nulIdx === -1 ? acc : acc.slice(0, nulIdx);
        }
        lastShown = next;
        // Continue mode grows the existing reply: glue streamed text onto the
        // base until FINAL_MARKER carries the canonical joined whole.
        const display =
          isContinue && markerIdx === -1
            ? next
              ? `${base.replace(/\s+$/, "")} ${next}`
              : base
            : next;
        setMessages((m) => withLastContent(m, display));
      }
      // A mid-stream failure rides the error channel: ERROR_MARKER, then
      // `code` + ERROR_SEP + a user-safe message. FINAL_MARKER may still follow
      // when part of the reply arrived and was persisted.
      const errIdx = acc.indexOf(ERROR_MARKER);
      if (errIdx !== -1) {
        const finalIdx = acc.indexOf(FINAL_MARKER, errIdx);
        const payload = acc.slice(
          errIdx + ERROR_MARKER.length,
          finalIdx === -1 ? undefined : finalIdx
        );
        const sepIdx = payload.indexOf(ERROR_SEP);
        const code = sepIdx === -1 ? undefined : payload.slice(0, sepIdx);
        const msg = (sepIdx === -1 ? payload : payload.slice(sepIdx + 1)).trim();
        setError({ message: msg || "The model returned an error. Try again.", code });
        // Nothing usable made it into the bubble — drop the placeholder.
        if (!lastShown) {
          rollback();
          return;
        }
      }
      if (!gotChunk) {
        setError({ message: "No response from the model. Try again." });
        rollback();
      } else {
        // Fold a freshly generated swipe into its message's alternatives.
        setMessages(settleSwipe);
      }
    } catch {
      // The raw error here is browser plumbing ("Failed to fetch") — say
      // something the user can act on instead.
      setError({
        message: "The connection was interrupted — check your internet connection and try again.",
      });
      setMessages((m) => {
        if (isContinue) return m; // partial text stays; the server persists the whole reply
        if (isSwipe) return settleSwipe(m);
        return m.length && m[m.length - 1].content === "" ? m.slice(0, -1) : m;
      });
    } finally {
      setPending(false);
      // Re-fetch the server components (history rail, sibling list) so the
      // chat's new activity bumps it to the top in the correct order. The
      // message view keeps its optimistic state (the effect is keyed on
      // chatId, which hasn't changed), so this doesn't disturb the thread.
      router.refresh();
    }
  }

  async function send() {
    const text = draft.trim();
    if (!text || pending) return;
    setError(null);
    // Sending always re-pins to the bottom so you follow your own turn.
    atBottomRef.current = true;
    setAtBottom(true);
    setMessages([
      ...messages,
      { role: "user", content: text },
      { role: "character", content: "" },
    ]);
    // Engagement signal for the Discord re-ask funnel; read back on calm pages.
    recordMessageSent();
    // Thread-shape telemetry: one event per user turn carrying the running
    // thread length. In PostHog, max(message_count) grouped by chat_id gives the
    // messages-per-thread distribution (p50/p90/p99), and the timestamp spread
    // per chat_id gives thread age (one-and-done vs resumed over days/weeks).
    // Drives the context/summary/vector-memory architecture decision post-launch.
    track("message_sent", {
      chat_id: chatId,
      character_id: characterId,
      // Real messages after this user turn (greeting + prior turns + this one);
      // the empty character placeholder isn't counted until it streams in.
      message_count: messages.length + 1,
    });
    setDraft("");
    // Keep focus so the next message can be fired without reaching for the mouse.
    inputRef.current?.focus();
    await streamReply(text);
  }

  // Generate the missing reply when the chat ends on a user turn. A failed
  // generation leaves the thread this way (the user message persists, the
  // reply never lands) — and since swipe/regenerate controls only attach to a
  // trailing character reply, this is the only way back without typing a new
  // message. `/api/chat` with no `message` composes from history as-is.
  async function retryReply() {
    if (pending || messages.length === 0) return;
    if (messages[messages.length - 1].role !== "user") return;
    setError(null);
    setMessages((m) => [...m, { role: "character", content: "" }]);
    await streamReply(undefined);
  }

  // Re-roll the last character reply as a NEW swipe: the previous version
  // stays as an alternative; the prompt is composed without it server-side.
  async function swipeNew() {
    if (pending || messages.length === 0) return;
    const lastIdx = messages.length - 1;
    const m = withGreetingFallback(messages[lastIdx], lastIdx);
    if (m.role !== "character") return;
    setError(null);
    const base = m.swipes ?? [m.content];
    // Legacy greeting carousel: persist the full greeting set before the
    // generated text joins it, so server and client indices line up.
    if (!messages[lastIdx].swipes?.length && base.length > 1) {
      try {
        await fetch(`/api/chat-sessions/${encodeURIComponent(chatId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            setSwipes: { index: lastIdx, swipes: base, swipeId: m.swipeId ?? 0 },
          }),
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
      copy[lastIdx] = { role: "character", content: "", swipes: base, swipeId: base.length };
      return copy;
    });
    await streamReply(undefined, { swipe: true });
  }

  // Show another version of the last character reply; swiping right past the
  // newest one generates a fresh alternative.
  async function swipeTo(targetId: number) {
    if (pending || messages.length === 0 || targetId < 0) return;
    const lastIdx = messages.length - 1;
    const m = withGreetingFallback(messages[lastIdx], lastIdx);
    if (m.role !== "character") return;
    const swipes = m.swipes ?? [m.content];
    if (targetId >= swipes.length) {
      await swipeNew();
      return;
    }
    setError(null);
    setMessages((prev) => {
      const copy = [...prev];
      copy[lastIdx] = { ...m, content: swipes[targetId], swipes, swipeId: targetId };
      return copy;
    });
    // Persist: selectSwipe when the server already has the swipe set; otherwise
    // (greeting fallback on a legacy chat) sync the whole set in one shot.
    const body = messages[lastIdx].swipes?.length
      ? { selectSwipe: { index: lastIdx, swipeId: targetId } }
      : { setSwipes: { index: lastIdx, swipes, swipeId: targetId } };
    try {
      await fetch(`/api/chat-sessions/${encodeURIComponent(chatId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      /* best-effort; optimistic swap already updated the view */
    }
  }

  // ST-style continue: extend the last character reply in place. The server
  // composes with the full history plus a continue nudge and glues the new
  // text onto the reply (and its active swipe) — never a new turn.
  async function continueReply() {
    if (pending || messages.length === 0) return;
    const last = messages[messages.length - 1];
    if (last.role !== "character" || last.hidden || !last.content) return;
    setError(null);
    await streamReply(undefined, { continueBase: last.content });
  }

  // Toggle ST's "exclude message from prompt": the message stays in the chat
  // (greyed out) but becomes invisible to the model.
  async function toggleHidden(index: number) {
    if (pending) return;
    const hidden = !messages[index].hidden;
    setError(null);
    setMessages((m) => {
      const copy = [...m];
      copy[index] = { ...copy[index], hidden };
      return copy;
    });
    try {
      await fetch(`/api/chat-sessions/${encodeURIComponent(chatId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ setHidden: { index, hidden } }),
      });
    } finally {
      router.refresh();
    }
  }

  // Delete this message and everything after it (rewind the scene).
  async function deleteFrom(index: number) {
    if (pending) return;
    if (!confirm("Delete this message and everything after it?")) return;
    setError(null);
    setMessages((m) => m.slice(0, index));
    try {
      await fetch(`/api/chat-sessions/${encodeURIComponent(chatId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ truncateFrom: index }),
      });
    } finally {
      router.refresh();
    }
  }

  function beginEdit(index: number) {
    setEditingIndex(index);
    setEditDraft(messages[index].content);
  }

  async function saveEdit() {
    if (editingIndex === null) return;
    const index = editingIndex;
    const content = editDraft;
    setMessages((m) => {
      const copy = [...m];
      copy[index] = { ...copy[index], content };
      return copy;
    });
    setEditingIndex(null);
    try {
      await fetch(`/api/chat-sessions/${encodeURIComponent(chatId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ editIndex: index, editContent: content }),
      });
    } finally {
      router.refresh();
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (coarse) return; // touch: Enter = newline, send via the button
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  return (
    // Mobile: min-h-0 + flex-1 bounds the panel to the shell's viewport
    // column so the message list is the only scroll container. Desktop
    // keeps the original grow-with-content minimum.
    <section className="flex min-h-0 flex-1 flex-col rounded-xl border bg-card lg:min-h-[60vh]">
      <header className="flex items-center gap-3 border-b px-4 py-3">
        <ZoomableAvatar
          src={avatarPath}
          name={characterName}
          fallback={characterName.slice(0, 2).toUpperCase()}
          className="h-9 w-9"
        />
        <div className="flex flex-col">
          <span className="text-sm font-semibold leading-none">
            {characterName}
          </span>
          <span className="text-xs text-muted-foreground">
            chat auto-saves · {messages.length} message{messages.length === 1 ? "" : "s"}
          </span>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <ConnectionSwitcher
            profiles={connectionProfiles}
            activeProfileId={activeProfileId}
            activeSource={activeSource}
            activeSourceLabel={activeSourceLabel}
            activeModel={activeModel}
            favorites={favorites}
            recents={recents}
          />
          <ContextInfoButton
            characterId={characterId}
            chatId={chatId}
            draft={draft}
            messageCount={messages.length}
            paused={pending}
          />
          <ChatMenu
            characterId={characterId}
            chatId={chatId}
            siblings={siblingChats}
            onChanged={() => router.refresh()}
          />
        </div>
      </header>
      {summary ? (
        <details className="border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer font-medium">
            Story so far (auto-summary)
          </summary>
          <p className="mt-2 whitespace-pre-wrap leading-relaxed">{summary}</p>
        </details>
      ) : null}

      <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        // Cap line length on large phones / tablets (768–1024px) for
        // readability. No-op on phones (column < 48rem) and on desktop
        // (lg:max-w-none keeps the original full-width column).
        className="mx-auto w-full max-w-3xl flex-1 space-y-4 overflow-y-auto px-4 py-6 lg:max-w-none"
      >
        {messages.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Say hi to {characterName} to start the conversation.
          </p>
        ) : (
          messages.map((m, i) => {
            const isStreamingPlaceholder =
              pending && i === messages.length - 1 && m.role === "character" && m.content === "";
            if (isStreamingPlaceholder) {
              return (
                <div key={i} className="flex items-center gap-3">
                  <Avatar className="h-8 w-8">
                    <AvatarImage src={avatarPath} alt={characterName} />
                    <AvatarFallback>
                      {characterName.slice(0, 2).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <div className="flex items-center gap-1 rounded-2xl border border-border/60 bg-chat-char-bg px-4 py-2.5 text-sm text-muted-foreground shadow-sm">
                    <span className="sr-only">{characterName} is typing</span>
                    <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-chat-em [animation-delay:-200ms]" />
                    <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-chat-em [animation-delay:-100ms]" />
                    <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-chat-em" />
                  </div>
                </div>
              );
            }
            const isLast = i === messages.length - 1;
            // Swipe controls live on the last character reply: arrows cycle
            // alternatives (greeting set included via the fallback), and
            // swiping right past the newest one generates a fresh reply.
            const swipeCtl = (() => {
              if (!isLast || m.role !== "character") return undefined;
              const mm = withGreetingFallback(m, i);
              const swipes = mm.swipes ?? [mm.content];
              const rawId = mm.swipeId ?? 0;
              const generating = rawId >= swipes.length;
              const count = generating ? swipes.length + 1 : swipes.length;
              const idx = generating ? count - 1 : rawId;
              return {
                idx,
                count,
                onPrev: () => swipeTo(idx - 1),
                onNext: () => swipeTo(idx + 1),
              };
            })();
            return (
              <MessageRow
                key={i}
                message={{
                  ...m,
                  content: applyTemplating(
                    m.content,
                    characterName,
                    personaName ?? "You"
                  ),
                }}
                avatarPath={avatarPath}
                characterName={characterName}
                personaName={personaName}
                personaAvatarPath={personaAvatarPath}
                editing={editingIndex === i}
                editDraft={editDraft}
                onEditDraftChange={setEditDraft}
                onBeginEdit={() => beginEdit(i)}
                onSaveEdit={saveEdit}
                onCancelEdit={() => setEditingIndex(null)}
                onDeleteFrom={() => deleteFrom(i)}
                onRegenerate={
                  isLast && m.role === "character" ? swipeNew : undefined
                }
                onContinue={
                  isLast && m.role === "character" && !m.hidden && m.content
                    ? continueReply
                    : undefined
                }
                onToggleHidden={() => toggleHidden(i)}
                swipe={swipeCtl}
                disabled={pending}
              />
            );
          })
        )}
        {/* Recovery path: the thread ends on a user turn (last generation
            failed), so no character reply carries the regenerate/swipe
            controls. Offer to generate the reply in place. */}
        {!pending &&
        messages.length > 0 &&
        messages[messages.length - 1].role === "user" ? (
          <div className="pl-11">
            <button
              onClick={retryReply}
              data-testid="retry-reply"
              className="rounded-full border border-border/60 bg-card px-3 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              ↻ Generate reply
            </button>
          </div>
        ) : null}
      </div>
        {/* Jump to latest: appears only when scrolled up, so a streaming reply
            no longer yanks a reader back down. */}
        {!atBottom ? (
          <button
            onClick={jumpToLatest}
            aria-label="Jump to latest"
            title="Jump to latest"
            className="absolute bottom-3 right-3 z-10 flex h-9 w-9 items-center justify-center rounded-full border bg-card text-muted-foreground shadow-md transition-colors hover:text-foreground"
          >
            <ChevronDown className="h-5 w-5" />
          </button>
        ) : null}
      </div>

      {error ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive">
          <span>{error.message}</span>
          {error.code === "insufficient_credit" ? (
            <Link
              href="/settings/billing"
              className="font-medium underline underline-offset-2 hover:opacity-80"
            >
              Add funds →
            </Link>
          ) : error.code === "rate_limited" ? (
            // Self-resolving (just wait) — the message says it; no link/nudge.
            null
          ) : isConnectionFixable(error.code) ? (
            <Link
              href="/connection"
              className="font-medium underline underline-offset-2 hover:opacity-80"
            >
              Check Connection settings →
            </Link>
          ) : (
            // One ask per screen: Discord help only when there's no
            // self-serve fix to point at instead.
            <DiscordNudge context="error" variant="link" />
          )}
        </div>
      ) : null}

      {/* pb clears the home indicator on notched phones; env() is 0 on desktop
          so this stays exactly p-3 (0.75rem) there. */}
      <div className="border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="flex items-end gap-2">
          <Textarea
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={`Message ${characterName}…`}
            rows={1}
            // Auto-grow handles height (see effect above); start at one row,
            // cap at ~6 then scroll. min-h matches the send button height.
            className="max-h-[160px] min-h-[44px] resize-none overflow-y-auto"
            autoFocus={!coarse}
          />
          {/* Mobile: compact round icon button (Enter inserts a newline on
              touch, so this is the primary send action and shouldn't eat width).
              Desktop (sm+): the original "Send" text pill, where Enter sends. */}
          <Button
            onClick={send}
            disabled={!draft.trim() || pending}
            aria-label="Send message"
            title="Send"
            className="h-10 w-10 shrink-0 rounded-full p-0 sm:w-auto sm:rounded-md sm:px-4"
          >
            <span className="sm:hidden" aria-hidden>
              {pending ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <ArrowUp className="h-5 w-5" />
              )}
            </span>
            <span className="hidden sm:inline">{pending ? "…" : "Send"}</span>
          </Button>
        </div>
        <p className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>
            {coarse ? "Tap Send to send." : "Enter to send, Shift+Enter for newline."}
            {personaName ? (
              <>
                {" · "}Speaking as <span className="font-medium">{personaName}</span>
              </>
            ) : null}
          </span>
        </p>
      </div>
    </section>
  );
}

function ChatMenu({
  characterId,
  chatId,
  siblings,
  onChanged,
}: {
  characterId: string;
  chatId: string;
  siblings: SiblingChatRef[];
  onChanged: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const currentTitle = siblings.find((s) => s.id === chatId)?.title ?? "";
  const [titleDraft, setTitleDraft] = useState(currentTitle);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  function startRename() {
    setTitleDraft(currentTitle);
    setRenaming(true);
    // Focus + select on the next tick, once the input is mounted, so the
    // user can immediately overwrite or edit the existing title.
    requestAnimationFrame(() => renameInputRef.current?.select());
  }

  async function commitRename() {
    const title = titleDraft.trim();
    if (!title || title === currentTitle) {
      setRenaming(false);
      return;
    }
    setBusy(true);
    try {
      await fetch(`/api/chat-sessions/${encodeURIComponent(chatId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      setRenaming(false);
      setOpen(false);
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  function closeMenu() {
    setOpen(false);
    setRenaming(false);
  }

  async function clearCurrent() {
    if (!confirm("Clear messages in this chat? The chat session itself stays.")) return;
    setBusy(true);
    try {
      await fetch(`/api/chat-sessions/${encodeURIComponent(chatId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clear: true }),
      });
      setOpen(false);
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function deleteCurrent() {
    if (!confirm("Delete this chat entirely?")) return;
    setBusy(true);
    try {
      await fetch(`/api/chat-sessions/${encodeURIComponent(chatId)}`, {
        method: "DELETE",
      });
      setOpen(false);
      // Route back to character; getOrCreateActiveChat picks the next session
      // or seeds a fresh one with the opener.
      router.push(`/chat/${encodeURIComponent(characterId)}`);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative">
      <Button
        variant="ghost"
        size="sm"
        onClick={() => (open ? closeMenu() : setOpen(true))}
        disabled={busy}
      >
        ⋯
      </Button>
      {open ? (
        <>
          <div
            className="fixed inset-0 z-10"
            onClick={closeMenu}
            aria-hidden
          />
          <div className="absolute right-0 z-20 mt-1 w-64 max-w-[calc(100vw-1rem)] overflow-hidden rounded-md border bg-card text-card-foreground shadow-lg">
            {renaming ? (
              <form
                className="flex flex-col gap-2 p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  commitRename();
                }}
              >
                <label className="text-xs font-medium text-muted-foreground">
                  Rename chat
                </label>
                <Input
                  ref={renameInputRef}
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setRenaming(false);
                    }
                  }}
                  placeholder="Chat title"
                  className="h-9"
                  disabled={busy}
                />
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setRenaming(false)}
                    disabled={busy}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={busy || !titleDraft.trim()}
                  >
                    {busy ? "…" : "Save"}
                  </Button>
                </div>
              </form>
            ) : (
              <>
                <button
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-accent"
                  onClick={startRename}
                  disabled={busy}
                >
                  Rename
                </button>
                <button
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-accent"
                  onClick={clearCurrent}
                  disabled={busy}
                >
                  Clear messages
                </button>
                <div className="border-t" />
                <button
                  className="block w-full px-3 py-2 text-left text-sm text-destructive hover:bg-destructive/10"
                  onClick={deleteCurrent}
                  disabled={busy}
                >
                  Delete chat
                </button>
              </>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}

/** Per-message action buttons: a real ~32px hit target with hover feedback,
 * instead of bare text links that were near-impossible to click precisely.
 * Grows to a 40px touch target on coarse pointers; mouse desktops keep 32px. */
const ACTION_BTN =
  "flex h-8 w-8 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40";

function MessageRow({
  message,
  avatarPath,
  characterName,
  personaName,
  personaAvatarPath,
  editing,
  editDraft,
  onEditDraftChange,
  onBeginEdit,
  onSaveEdit,
  onCancelEdit,
  onDeleteFrom,
  onRegenerate,
  onContinue,
  onToggleHidden,
  swipe,
  disabled,
}: {
  message: Message;
  avatarPath: string;
  characterName: string;
  personaName: string | null;
  personaAvatarPath: string | null;
  editing: boolean;
  editDraft: string;
  onEditDraftChange: (v: string) => void;
  onBeginEdit: () => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onDeleteFrom: () => void;
  onRegenerate?: () => void;
  /** Extend the reply in place (ST continue) — last character message only. */
  onContinue?: () => void;
  /** Toggle hidden-from-prompt (ST's "exclude message from prompt"). */
  onToggleHidden: () => void;
  /** ‹ n / N › controls for cycling the reply's alternatives (last character
   * message only). onNext past the newest alternative generates a fresh one. */
  swipe?: { idx: number; count: number; onPrev: () => void; onNext: () => void };
  disabled: boolean;
}) {
  const isUser = message.role === "user";
  const userInitials = (personaName ?? "You").slice(0, 2).toUpperCase();
  return (
    <div
      className={cn("group flex items-start gap-3", isUser && "flex-row-reverse")}
    >
      <Avatar className="h-8 w-8">
        {isUser ? (
          <>
            {personaAvatarPath ? (
              <AvatarImage src={personaAvatarPath} alt={personaName ?? "You"} />
            ) : null}
            <AvatarFallback>{userInitials}</AvatarFallback>
          </>
        ) : (
          <>
            <AvatarImage src={avatarPath} alt={characterName} />
            <AvatarFallback>
              {characterName.slice(0, 2).toUpperCase()}
            </AvatarFallback>
          </>
        )}
      </Avatar>
      <div className={cn("flex max-w-[75%] flex-col gap-1", isUser && "items-end")}>
        <div
          className={cn(
            "rounded-2xl border px-4 py-2 shadow-sm",
            isUser
              ? "border-chat-user-border bg-chat-user-bg text-chat-user-fg"
              : "border-chat-char-border bg-chat-char-bg text-chat-char-fg",
            // Hidden from the prompt: still readable, visibly "ghosted".
            message.hidden && "border-dashed opacity-50"
          )}
        >
          {editing ? (
            <div className="flex w-full flex-col gap-2">
              <Textarea
                value={editDraft}
                onChange={(e) => onEditDraftChange(e.target.value)}
                rows={Math.min(12, Math.max(3, editDraft.split("\n").length + 1))}
                className="w-full min-w-0 resize-none bg-background/60 sm:min-w-[260px]"
                autoFocus
              />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={onCancelEdit}>
                  Cancel
                </Button>
                <Button size="sm" onClick={onSaveEdit}>
                  Save
                </Button>
              </div>
            </div>
          ) : (
            <MessageContent text={message.content} variant={isUser ? "user" : "character"} />
          )}
        </div>
        {!editing ? (
          <div
            className={cn(
              "flex items-center gap-1 text-muted-foreground",
              isUser && "flex-row-reverse"
            )}
          >
            {swipe ? (
              <div className="flex items-center" data-testid="swipe-controls">
                <button
                  aria-label="Previous version"
                  title="Previous version"
                  className={ACTION_BTN}
                  onClick={swipe.onPrev}
                  disabled={disabled || swipe.idx === 0}
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <span
                  className="min-w-9 px-0.5 text-center text-[11px] tabular-nums"
                  data-testid="swipe-counter"
                >
                  {swipe.idx + 1} / {swipe.count}
                </span>
                <button
                  aria-label="Next version"
                  title="Next version"
                  className={ACTION_BTN}
                  onClick={swipe.onNext}
                  disabled={disabled}
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            ) : null}
            {message.hidden ? (
              // Always-visible state marker — the toggle itself lives in the
              // hover group, but "this message is invisible to the model"
              // shouldn't require a hover to discover.
              <span
                className="flex items-center gap-1 px-1 text-[11px] italic"
                data-testid="hidden-indicator"
              >
                <EyeOff className="h-3 w-3" /> hidden from prompt
              </span>
            ) : null}
            <div
              className={cn(
                "flex items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(pointer:coarse)]:opacity-100",
                isUser && "flex-row-reverse"
              )}
            >
              <button
                aria-label="Edit"
                title="Edit"
                className={ACTION_BTN}
                onClick={onBeginEdit}
                disabled={disabled}
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              {onRegenerate ? (
                <button
                  aria-label="Regenerate"
                  title="Regenerate"
                  className={ACTION_BTN}
                  onClick={onRegenerate}
                  disabled={disabled}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              ) : null}
              {onContinue ? (
                <button
                  aria-label="Continue"
                  title="Continue the reply"
                  className={ACTION_BTN}
                  onClick={onContinue}
                  disabled={disabled}
                  data-testid="continue-reply"
                >
                  <StepForward className="h-3.5 w-3.5" />
                </button>
              ) : null}
              <button
                aria-label={message.hidden ? "Include in prompt" : "Exclude from prompt"}
                title={
                  message.hidden
                    ? "Include in prompt again"
                    : "Exclude from prompt (the model won't see this message)"
                }
                className={ACTION_BTN}
                onClick={onToggleHidden}
                disabled={disabled}
                data-testid="toggle-hidden"
              >
                {message.hidden ? (
                  <Eye className="h-3.5 w-3.5" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                aria-label="Delete from here"
                title="Delete from here"
                className={cn(ACTION_BTN, "hover:bg-destructive/10 hover:text-destructive")}
                onClick={onDeleteFrom}
                disabled={disabled}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
