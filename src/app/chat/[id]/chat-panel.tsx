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
import { type Message, greetingFallback } from "@/lib/chat-message";
import { useMessageStreaming } from "@/lib/hooks/use-message-streaming";
import { useChatMessages } from "@/lib/hooks/use-chat-messages";
import { useInlineEdit } from "@/lib/hooks/use-inline-edit";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { cn } from "@/lib/utils";

interface SiblingChatRef {
  id: string;
  title: string;
  messageCount: number;
  updatedAt: number;
  isActive: boolean;
}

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
  const { pending, error, setError, reset: resetStreaming, streamReply } = useMessageStreaming({
    characterId,
    chatId,
    setMessages,
    router,
  });
  const allGreetings = firstMessage ? [firstMessage, ...alternateGreetings] : alternateGreetings;

  // Per-message operations (regenerate/swipe/continue/hide/delete/edit-persist).
  const { retryReply, swipeNew, swipeTo, continueReply, toggleHidden, deleteFrom, saveMessageEdit } =
    useChatMessages({
      chatId,
      messages,
      setMessages,
      setError,
      pending,
      streamReply,
      router,
      allGreetings,
    });
  const edit = useInlineEdit({ onSave: saveMessageEdit });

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
    resetStreaming();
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
                  <div className="flex items-center gap-1 rounded-2xl border border-border/60 bg-chat-char-bg px-4 py-2.5 text-sm text-muted-foreground shadow-xs">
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
              const mm = greetingFallback(m, i, messages.length, allGreetings);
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
                editing={edit.editingIndex === i}
                editDraft={edit.editDraft}
                onEditDraftChange={edit.setEditDraft}
                onBeginEdit={() => edit.beginEdit(i, messages[i].content)}
                onSaveEdit={edit.save}
                onCancelEdit={edit.cancel}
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
  "flex h-8 w-8 pointer-coarse:h-10 pointer-coarse:w-10 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40";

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
            "rounded-2xl border px-4 py-2 shadow-xs",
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
                "flex items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100",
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
