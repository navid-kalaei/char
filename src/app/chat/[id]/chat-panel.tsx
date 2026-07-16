"use client";

import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { ArrowUp, Brain, ChevronDown, Loader2, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { ZoomableAvatar } from "@/components/ui/zoomable-avatar";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ContextInfoButton } from "@/components/token-count";
import { ConnectionSwitcher, type ConnectionSwitcherProps } from "@/components/connection-switcher";
import { apiGet, apiSend } from "@/lib/api-client";
import { MemoryViewSchema, AuthoredLoreViewSchema } from "@/lib/validators";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { applyTemplating } from "@/lib/prompts/templating";
import { recordMessageSent } from "@/lib/discord/discord-funnel";
import { track } from "@/lib/analytics/analytics-client";
import { recordEvent } from "@/lib/analytics/analytics-events-client";
import { type Message, greetingFallback } from "@/lib/chat/chat-message";
import { useMessageStreaming } from "@/lib/hooks/use-message-streaming";
import { useChatMessages } from "@/lib/hooks/use-chat-messages";
import { useInlineEdit } from "@/lib/hooks/use-inline-edit";
import { useChatScroll } from "@/lib/hooks/use-chat-scroll";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { ChatMenu, type SiblingChatRef } from "./chat-menu";
import { MessageRow } from "./message-row";
// The Memory panel is opened on demand — load it only when first needed.
const MemoryDrawer = dynamic(() => import("@/components/memory-drawer").then((m) => m.MemoryDrawer));
const MemorySelectionToolbar = dynamic(() =>
  import("./memory-selection-toolbar").then((m) => m.MemorySelectionToolbar)
);
import { ChatErrorBanner } from "./chat-error-banner";
import { ChatCreditNotice } from "./chat-credit-notice";
import { ChatTruncationNotice } from "./chat-truncation-notice";
import type { TruncationNotice } from "@/lib/inference/protocol";
import { TypingIndicator } from "./typing-indicator";

/** "v3" or "v3 · Spicier rewrite" for a version chip / banner. */
function versionText(version: number, label: string | null): string {
  return label ? `v${version} · ${label}` : `v${version}`;
}

/** A character version as the header names it — the shape `getVersionInfo()`
 *  already returns, so the server component passes it straight through. */
interface VersionRef {
  version: number;
  label: string | null;
}

interface ChatPanelProps {
  /** lineageId — the character identity, used for routing + the inference call. */
  characterId: string;
  /** The pinned snapshot cardId, used only for snapshot-grained analytics. */
  cardId: string;
  /** True when the character was edited after this chat started — surfaces the
   *  passive "use latest" chip. State-derived, not an event. */
  newerSnapshotAvailable: boolean;
  /** The version this chat is pinned to, or null for a legacy chat whose snapshot
   *  isn't in the lineage's history. */
  pinnedVersion: VersionRef | null;
  /** The lineage's current version (only set when newer than the pinned one). */
  currentVersion: VersionRef | null;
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
  /** The live connection, passed through verbatim to the header switcher. */
  connection: ConnectionSwitcherProps;
  /** Server-resolved: managed connection, no usable BYOK, insufficient credit
   *  for even a minimal turn. Only meaningful before the first user message. */
  insufficientCreditNoByok: boolean;
}

export function ChatPanel({
  characterId,
  cardId,
  newerSnapshotAvailable,
  pinnedVersion,
  currentVersion,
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
  connection,
  insufficientCreditNoByok,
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
  const { pending, error, setError, notice, reset: resetStreaming, streamReply } = useMessageStreaming({
    characterId,
    chatId,
    setMessages,
    router,
  });
  // Which truncation notice (if any) the user has dismissed. Compared by object
  // identity: the hook hands back a FRESH notice object each turn, so a dismissal
  // never carries to the next send — a still-oversized turn re-surfaces it, and a
  // turn that trims nothing (larger model) clears it outright.
  const [dismissedNotice, setDismissedNotice] = useState<TruncationNotice | null>(null);
  const allGreetings = firstMessage ? [firstMessage, ...alternateGreetings] : alternateGreetings;
  // Re-derived from live client state (not just the server flag) so the notice
  // disappears the instant an optimistic send happens and never stacks with
  // the reactive ChatErrorBanner.
  const showCreditNotice =
    insufficientCreditNoByok && !error && !messages.some((m) => m.role === "user");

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

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  // composer_focused fires at most once per chat mount. The ref remembers which
  // chat we've already recorded a focus for, so refocusing the textarea doesn't
  // spam, yet an in-place chat switch (the prevChatId swap below) re-arms it.
  // recordEvent-only — this engagement signal doesn't need a PostHog mirror.
  const composerFocusedFor = useRef<string | null>(null);
  const onComposerFocus = useCallback(() => {
    if (composerFocusedFor.current === chatId) return;
    composerFocusedFor.current = chatId;
    recordEvent("composer_focused", { character_id: characterId, chat_id: chatId });
  }, [chatId, characterId]);
  const { scrollRef, atBottom, onScroll, jumpToLatest, pinToBottom } = useChatScroll({
    messages,
    pending,
    chatId,
  });
  // Touch screens: Enter must insert a newline (mobile keyboards have no
  // Shift+Enter), and auto-focusing would pop the keyboard over the chat.
  const coarse = useCoarsePointer();

  // The in-chat "Memory" panel + its capture entry points. memoryRefresh forces
  // the drawer to re-fetch after an external capture.
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryRefresh, setMemoryRefresh] = useState(0);
  const memoryBase = `/api/chat-sessions/${encodeURIComponent(chatId)}/memory`;
  // Authored lore (read-only) for this chat's character — drives the lore dot on
  // the brain button and the drawer's authored-lore section. Fetched here (not in
  // the drawer) so the dot shows without opening the panel. A failed load is NOT
  // swallowed into `loreCount === 0` (audit #7): it's a third state the button and
  // the drawer both surface, with a retry, so an outage never reads as "this
  // character has no lore". SWR keys the fetch by chatId, so switching chats can't
  // land a stale response (the old hand-rolled `cancelled` flag is gone).
  const { data: lore, error: loreErrorObj, mutate: retryLore } = useApiQuery(
    `/api/chat-sessions/${encodeURIComponent(chatId)}/lore`,
    AuthoredLoreViewSchema
  );
  const loreError = !!loreErrorObj;
  const loreCount = lore?.entryCount ?? 0;
  // Capture selected/typed text as a remembered fact, then reveal the panel so
  // the user can refine it. Best-effort — a failure is silent (the panel shows
  // whatever did persist).
  const rememberText = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      const name = clean.split(/\s+/).slice(0, 6).join(" ").slice(0, 60);
      try {
        await apiSend("POST", memoryBase, { type: "fact", name, description: clean });
        setMemoryRefresh((n) => n + 1);
        setMemoryOpen(true);
      } catch {
        /* best-effort */
      }
    },
    [memoryBase]
  );
  // Conversational "(scene: …)" (roadmap P2) — the freeform text lands in the
  // scene's `note` field as a user-origin snapshot (structured fields preserved);
  // the extractor treats the note as authoritative and reconciles it into the
  // structured fields on its next pass. No LLM call here. Best-effort.
  const sceneNote = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      try {
        await apiSend("PATCH", `${memoryBase}/scene`, { note: clean });
        setMemoryRefresh((n) => n + 1);
      } catch {
        /* best-effort */
      }
    },
    [memoryBase]
  );
  // Conversational "(forget: …)" — match a remembered entity by name/alias and
  // drop it. Best-effort.
  const forgetByName = useCallback(
    async (query: string) => {
      const q = query.trim().toLowerCase();
      if (!q) return;
      try {
        const v = await apiGet(memoryBase, MemoryViewSchema, { cache: "no-store" });
        const all = [...v.cast, ...v.places, ...v.facts];
        const hit =
          all.find((e) => e.name.toLowerCase() === q || e.aliases.some((a) => a.toLowerCase() === q)) ??
          all.find((e) => e.name.toLowerCase().includes(q));
        if (hit) {
          await apiSend("DELETE", `${memoryBase}/${encodeURIComponent(hit.id)}`);
          setMemoryRefresh((n) => n + 1);
        }
      } catch {
        /* best-effort */
      }
    },
    [memoryBase]
  );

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
  // Focus the composer on chat switch (the scroll latch reset lives in
  // useChatScroll). `coarse` is read latest (effect event) so it doesn't make
  // this a pointer-type trigger.
  const onChatSwitch = useEffectEvent(() => {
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

  async function send() {
    const text = draft.trim();
    if (!text || pending) return;
    // Conversational memory commands: a message that IS a standalone
    // "(remember: …)" / "(forget: …)" updates memory and is NOT sent to the
    // model (no mode switch). Inline mentions fall through and are caught by the
    // background extractor. Brackets/colon are literal, content is anything.
    const remember = text.match(/^\(\s*remember:\s*([\s\S]+?)\s*\)$/i);
    const forget = text.match(/^\(\s*forget:\s*([\s\S]+?)\s*\)$/i);
    const scene = text.match(/^\(\s*scene:\s*([\s\S]+?)\s*\)$/i);
    if (remember) {
      setDraft("");
      // Group 1 is a mandatory `[\s\S]+?` capture, so it's present whenever the
      // overall match succeeds; the `?? ""` only satisfies the type.
      await rememberText(remember[1] ?? "");
      return;
    }
    if (forget) {
      setDraft("");
      await forgetByName(forget[1] ?? "");
      return;
    }
    if (scene) {
      setDraft("");
      await sceneNote(scene[1] ?? "");
      return;
    }
    setError(null);
    // Is this the chat's first user turn? Computed from the pre-send state
    // (before the optimistic append below) — the key activation moment.
    const isFirstUserMessage = !messages.some((m) => m.role === "user");
    // Sending always re-pins to the bottom so you follow your own turn.
    pinToBottom();
    setMessages([
      ...messages,
      { role: "user", content: text },
      { role: "character", content: "" },
    ]);
    // Engagement signal for the Discord re-ask funnel; read back on calm pages.
    recordMessageSent();
    // message_sent fires at DISPATCH (an attempt, not success) so the failure
    // funnel is computable: a following message_send_failed for the same
    // chat_id marks the failure (success rate = message_sent − send_failed).
    // Dual-sink — PostHog for ad-hoc exploration, our Postgres analytics_event
    // for the admin dashboard. Props are metadata only (never message text).
    // `character_id` is the lineage id so this joins with character_opened;
    // message_count preserved for the thread-shape telemetry (max per chat_id
    // gives the messages-per-thread distribution / thread age post-launch).
    const sentProps = {
      character_id: characterId,
      // The pinned snapshot — preserves the prior snapshot-grained thread signal
      // now that character_id is the lineage id (the funnel join key).
      card_id: cardId,
      chat_id: chatId,
      is_first_user_message: isFirstUserMessage,
      // Real messages after this user turn (greeting + prior turns + this one);
      // the empty character placeholder isn't counted until it streams in.
      message_count: messages.length + 1,
    };
    track("message_sent", sentProps);
    recordEvent("message_sent", sentProps);
    setDraft("");
    // Keep focus so the next message can be fired without reaching for the mouse.
    inputRef.current?.focus();
    const delivered = await streamReply(text);
    // Never make the user retype from memory: a rejected send (402, network
    // drop, etc.) restores the composer instead of leaving it empty.
    if (!delivered) setDraft(text);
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
        <div className="flex min-w-0 flex-col">
          <span className="flex items-center gap-1.5 text-sm font-semibold leading-none">
            <span className="truncate">{characterName}</span>
            {/* Pinned-version chip — only when versions actually matter (named,
                a later version, or a newer one is available); silent for the
                common single-version case. */}
            {pinnedVersion != null &&
            (pinnedVersion.version > 1 || pinnedVersion.label != null || newerSnapshotAvailable) ? (
              <span
                className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground"
                title={pinnedVersion.label ?? undefined}
              >
                {versionText(pinnedVersion.version, pinnedVersion.label)}
              </span>
            ) : null}
          </span>
          <span className="text-xs text-muted-foreground">
            chat auto-saves · {messages.length} message{messages.length === 1 ? "" : "s"}
          </span>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <ConnectionSwitcher {...connection} />
          <ContextInfoButton
            characterId={characterId}
            chatId={chatId}
            draft={draft}
            messageCount={messages.length}
            paused={pending}
          />
          <Button
            variant="ghost"
            size="icon"
            className="relative h-8 w-8"
            aria-label={
              loreError
                ? "Memory — couldn’t load lore"
                : loreCount > 0
                  ? `Memory — ${loreCount} authored lore entries`
                  : "Memory"
            }
            title={
              loreError
                ? "Memory — couldn’t load lore"
                : loreCount > 0
                  ? "What this chat remembers · authored lore"
                  : "What this chat remembers"
            }
            aria-expanded={memoryOpen}
            onClick={() => setMemoryOpen((v) => !v)}
          >
            <Brain className="h-4 w-4" />
            {/* Three states, not two. An amber dot (the same amber the drawer uses
                for a degraded-memory notice) means the lore FAILED to load — open
                the drawer to retry. A muted dot means "this character has authored
                lore", without a loud notification badge. No dot means genuinely
                empty. The exact count lives in the drawer; screen readers get the
                state via aria-label. */}
            {loreError ? (
              <span
                className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-500"
                aria-hidden
              />
            ) : loreCount > 0 ? (
              <span
                className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-muted-foreground"
                aria-hidden
              />
            ) : null}
          </Button>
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
            {pinnedVersion != null ? (
              <>
                You&rsquo;re on{" "}
                <span className="font-medium text-foreground">
                  {versionText(pinnedVersion.version, pinnedVersion.label)}
                </span>
                {currentVersion != null ? (
                  <>
                    {" "}
                    —{" "}
                    <span className="font-medium text-foreground">
                      {versionText(currentVersion.version, currentVersion.label)}
                    </span>{" "}
                    is available.
                  </>
                ) : (
                  " — a newer version is available."
                )}
              </>
            ) : (
              <>A newer version of {characterName} is available.</>
            )}{" "}
            Your messages so far stay the same — this only changes new replies.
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
              return <TypingIndicator key={i} avatarPath={avatarPath} name={characterName} />;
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
                onBeginEdit={() => edit.beginEdit(i, m.content)}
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
                onRemember={() => rememberText(m.content)}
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
        messages[messages.length - 1]?.role === "user" ? (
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
        <ChatErrorBanner error={error} />
      ) : showCreditNotice ? (
        <ChatCreditNotice characterName={characterName} />
      ) : null}

      {/* Per-turn truncation advisory (§11.19) — independent of the error/credit
          strip above (an error and a trim can co-occur). Hidden once dismissed
          for THIS turn's notice; a new turn's notice is a new object, so it
          re-appears if still oversized and vanishes on a larger-window model. */}
      {notice && notice !== dismissedNotice ? (
        <ChatTruncationNotice notice={notice} onDismiss={() => setDismissedNotice(notice)} />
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
            onFocus={onComposerFocus}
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

      {/* Desktop-only: select text in a reply → a floating "Remember this".
          Touch uses the per-message "Remember" action instead. */}
      {!coarse ? (
        <MemorySelectionToolbar scrollRef={scrollRef} onRemember={rememberText} />
      ) : null}
      <MemoryDrawer
        chatId={chatId}
        characterId={characterId}
        open={memoryOpen}
        onClose={() => setMemoryOpen(false)}
        refreshKey={memoryRefresh}
        lore={lore ?? null}
        loreError={loreError}
        onRetryLore={retryLore}
      />
    </section>
  );
}
