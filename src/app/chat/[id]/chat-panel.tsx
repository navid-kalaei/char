"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUp, ChevronDown, Loader2, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { ZoomableAvatar } from "@/components/ui/zoomable-avatar";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { DiscordNudge } from "@/components/discord-nudge";
import { ContextInfoButton } from "@/components/token-count";
import { ConnectionSwitcher, type SwitcherProfile } from "@/components/connection-switcher";
import type { ModelRef } from "@/components/model-picker-dialog";
import { apiSend } from "@/lib/api-client";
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
import { ChatMenu, type SiblingChatRef } from "./chat-menu";
import { MessageRow } from "./message-row";

interface ChatPanelProps {
  /** lineageId — the character identity, used for routing + the inference call. */
  characterId: string;
  /** The pinned snapshot cardId, used only for snapshot-grained analytics. */
  cardId: string;
  /** True when the character was edited after this chat started — surfaces the
   *  passive "use latest" chip. State-derived, not an event. */
  newerSnapshotAvailable: boolean;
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
  cardId,
  newerSnapshotAvailable,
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
  // Passive "use latest" chip — dismissable; re-pins the chat to the current
  // snapshot. After success router.refresh() clears newerSnapshotAvailable.
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [updating, setUpdating] = useState(false);
  async function useLatestSnapshot() {
    setUpdating(true);
    try {
      await apiSend("POST", `/api/chats/${encodeURIComponent(characterId)}`, {
        action: "use_latest",
        chatId,
      });
      router.refresh();
    } catch {
      setUpdating(false);
    }
  }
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
  // The state swap is done during render (the alternative to a synchronous
  // setState in an effect); the DOM side effects (focus, scroll latch) stay in
  // the effect below.
  const [prevChatId, setPrevChatId] = useState(chatId);
  if (prevChatId !== chatId) {
    setPrevChatId(chatId);
    setMessages(
      initialMessages.length > 0
        ? initialMessages
        : firstMessage
          ? [{ role: "character", content: firstMessage }]
          : []
    );
    setDraft("");
    resetStreaming();
  }
  // Reset the scroll latch and focus the composer on chat switch. `coarse` is
  // read latest (effect event) so it doesn't make this a pointer-type trigger.
  const onChatSwitch = useEffectEvent(() => {
    hasScrolledOnce.current = false;
    if (!coarse) inputRef.current?.focus();
  });
  useEffect(() => {
    onChatSwitch();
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
      character_id: cardId,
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
      {newerSnapshotAvailable && !updateDismissed ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-primary/5 px-4 py-2 text-xs">
          <Sparkles className="h-3.5 w-3.5 text-primary" />
          <span className="text-muted-foreground">
            A newer version of {characterName} is available.
          </span>
          <div className="ml-auto flex items-center gap-1">
            <Button type="button" variant="outline" size="sm" disabled={updating} onClick={useLatestSnapshot}>
              {updating ? "Updating…" : "Use latest"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setUpdateDismissed(true)}
              aria-label="Dismiss"
            >
              Dismiss
            </Button>
          </div>
        </div>
      ) : null}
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
