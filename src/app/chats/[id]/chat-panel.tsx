"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { studioUrl } from "@/lib/app-urls";
import {
  ChevronDown,
  Clapperboard,
  GitBranch,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  SendHorizontal,
  Sparkles,
} from "lucide-react";
import Link from "next/link";
import type { UpstreamCharacterUpdate } from "@/lib/community/published-characters";
import { useRouter } from "next/navigation";
import { useLocalStorage } from "usehooks-ts";
import dynamic from "next/dynamic";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Textarea } from "@/components/ui/textarea";
import { IconButton } from "@/components/ui/icon-button";
import {
  ContextCondensedNotice,
  ContextPopover,
  ContextReadout,
  useContextTokens,
} from "@/components/token-count";
import type {
  AppliedConnection,
  ModelRef,
  PickerProfile,
} from "@/components/model-picker-dialog";
import { apiGet, apiSend } from "@/lib/api-client";
import {
  MemoryViewSchema,
  AuthoredLoreViewSchema,
  ImageListResponseSchema,
  type MemoryViewDTO,
} from "@/lib/validators";
import { imageListKey } from "@/components/images/image-library";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { applyTemplating } from "@/lib/prompts/templating";
import { cn } from "@/lib/utils";
import { markChatImagesSeen, useChatImagesSeenAt } from "@/lib/images/unseen";
import { track } from "@/lib/analytics/analytics-client";
import { recordEvent } from "@/lib/analytics/analytics-events-client";
import { type Message, greetingFallback } from "@/lib/chat/chat-message";
import { useMessageStreaming } from "@/lib/hooks/use-message-streaming";
import { useChatMessages } from "@/lib/hooks/use-chat-messages";
import { useInlineEdit } from "@/lib/hooks/use-inline-edit";
import { useChatScroll } from "@/lib/hooks/use-chat-scroll";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { useEscapeToClose } from "@/lib/hooks/use-escape-to-close";
import {
  useZenCinematic,
  useZenMode,
  useZenShortcut,
  ZEN_SHORTCUT_LABEL,
} from "@/lib/hooks/use-zen-mode";
import { ChatMenu, type ReplyTokensInfo } from "./chat-menu";
import { ChatPublishModals, type ChatPublishInfo } from "./publish-chat";
import { MessageRow, type SwipeControl } from "./message-row";
import { HistoryDropdown, type SiblingChatRef } from "./history-dropdown";
import { PersonaPicker, type PersonaRef } from "./persona-picker";
import { CharacterSheet, type CharacterSheetData } from "./character-sheet";
import { PortraitPanel, MobileArtHeader, MemoryButton, SceneChip, GalleryFilmstrip } from "./chat-header";
import {
  NoticeDismiss,
  NoticeStack,
  NoticeStrip,
  NOTICE_ACTION,
  ZEN_DIM_NOTICE,
  type Notice,
} from "./notice-stack";
import { factFromText, sceneLine } from "@/lib/memory/remember-fact";
import { GalleryDoor, MobileGalleryPill, type GalleryData } from "./gallery-panel";
import { useChatImageMode } from "./chat-image-mode";
import { EmptyChatStarters } from "./empty-chat-starters";
import {
  PRIVATE_IMAGES_REASON,
  PRIVATE_NOTE_TEXT,
  PrivateMark,
  WhyLink,
  usePrivateNote,
} from "./private-chat-ui";
import { useRereadOnSettle } from "@/lib/hooks/use-reread-on-settle";
import { usePrivateChat, type PrivateRoomData } from "@/lib/private-chat/use-private-chat";
import { PrivateRoomGate, UndecryptableRow, UnsavedMarker } from "./private-room";

/** How long after a reply settles the memory badge re-reads once more. Sized on
 *  dev `usage_event` extraction timings (n=78, 2026-09-14): p50 4.4s, p90 22.5s. */
const MEMORY_REREAD_AFTER_REPLY_MS = 15_000;
// The Memory panel and the model picker are opened on demand — load them only
// when first needed.
const MemoryDrawer = dynamic(() => import("@/components/memory-drawer").then((m) => m.MemoryDrawer));
const GalleryPanel = dynamic(() => import("./gallery-panel").then((m) => m.GalleryPanel));
const MemorySelectionToolbar = dynamic(() =>
  import("./memory-selection-toolbar").then((m) => m.MemorySelectionToolbar)
);
const ModelPickerDialog = dynamic(
  () => import("@/components/model-picker-dialog").then((m) => m.ModelPickerDialog),
  { ssr: false }
);
import { cardArtImages } from "./gallery-segments";
import { ChatErrorBanner } from "./chat-error-banner";
import { usePrivatePass } from "./private-pass-ui";
import { ChatCreditNotice } from "./chat-credit-notice";
import { ChatTruncationNotice } from "./chat-truncation-notice";
import { AiDisclosure } from "@/components/ai-disclosure";
import type { TruncationNotice } from "@/lib/inference/protocol";
import { TypingIndicator } from "./typing-indicator";
import {
  characterChatsApi,
  chatLoreApi,
  chatMemoryApi,
  chatMemoryEntityApi,
  chatMemorySceneApi,
} from "@/lib/api-urls";

/** "v3" or "v3 · Spicier rewrite" for the update banner. */
/** K1: set by the first composer send; retires the keyboard hint in this browser. */
const SENT_ONCE_KEY = "char.chat.sentOnce";

/** The room's one reading column: transcript, notices and composer share it,
 *  and it IS the line length — the message text itself is uncapped, so the
 *  reply rail, user bubbles and composer all end where the text does.
 *  42rem: the chat-app convention (ChatGPT/Claude sit at ~48rem with 16px
 *  text; this is the same proportion at our 14px), ~85 characters a line.
 *  Zen is a book, not a chat: 15px type with the avatar back in the row, at
 *  a tighter ~70-character measure (audit Z1); its 2xl step to 16px widens
 *  with it (36 × 16/15 ≈ 38rem). In rem, not ch: `ch` is the column's OWN
 *  font's "0", not the body text's. */
const MEASURE = "max-w-[42rem] zen:max-w-[36rem] zen:2xl:max-w-[38rem]";

/**
 * Zen's one strip of chrome (Z5, A4): name · cinematic toggle · exit. The
 * last reply's swipe pill stays on its row only — one control per choice. On a pointer it is invisible until the top edge
 * is hovered, a control in it holds focus, or the reader has scrolled UP
 * into history (`revealed`, from the same signal that re-shows the header);
 * on touch it is always there, compact; under reduced motion, always there
 * (a fade-in on hover is motion, and the way out must never be a guess).
 */
function ZenStrip({
  name,
  personaName,
  revealed,
  cinematic,
  onCinematic,
  onOpenSheet,
  onExit,
}: {
  name: string;
  personaName: string | null;
  revealed: boolean;
  cinematic: boolean;
  onCinematic: () => void;
  onOpenSheet: () => void;
  onExit: () => void;
}) {
  return (
    <div
      data-testid="zen-strip"
      className={cn(
        "absolute inset-x-0 top-0 z-10 flex justify-center bg-background/85 px-3 pt-[env(safe-area-inset-top)] backdrop-blur-sm transition-opacity motion-reduce:transition-none",
        "opacity-0 hover:opacity-100 focus-within:opacity-100 motion-reduce:opacity-100 pointer-coarse:opacity-100",
        revealed && "opacity-100",
      )}
    >
      <div className={cn("flex h-10 w-full items-center gap-2", MEASURE)}>
        {/* Zen hides the header, so this is the sheet's only door in zen — the
            same `openSheet` the header name and About pill call. */}
        <button
          type="button"
          onClick={onOpenSheet}
          aria-label={`${name} — view character sheet`}
          data-testid="zen-name"
          className="min-w-0 flex-1 truncate text-left text-xs font-medium text-foreground/80 transition-colors hover:text-foreground pointer-coarse:min-h-6"
        >
          {name}
          {/* Zen hides the "Speaking as" hint row, so the persona rides here. */}
          {personaName ? <span className="text-muted-foreground"> · as {personaName}</span> : null}
        </button>
        <IconButton
          variant="header"
          onClick={onCinematic}
          aria-pressed={cinematic}
          aria-label="Cinematic background"
          title="Cinematic background — the portrait behind the text"
          data-testid="zen-cinematic"
          className="h-8 w-8 aria-pressed:bg-accent aria-pressed:text-foreground"
        >
          <Clapperboard className="h-4 w-4" aria-hidden />
        </IconButton>
        <IconButton
          variant="header"
          onClick={onExit}
          aria-label="Exit zen mode"
          title={`Exit zen mode (Esc or ${ZEN_SHORTCUT_LABEL})`}
          data-testid="zen-exit"
          className="h-8 w-8"
        >
          <Minimize2 className="h-4 w-4" aria-hidden />
        </IconButton>
      </div>
    </div>
  );
}

function versionText(version: number, label: string | null): string {
  return label ? `v${version} · ${label}` : `v${version}`;
}

/** A character version as the banner names it — the shape `getVersionInfo()`
 *  already returns, so the server component passes it straight through. */
// `import type` is fully erased, so the server module's type is safe here and
// the wire shape keeps ONE declaration (rule 11).
interface VersionRef {
  version: number;
  label: string | null;
}

/** The live connection as the chat needs it: saved profiles for the picker plus
 *  the active source/model. One plain, RSC-serializable object. */
export interface ConnectionInfo {
  profiles: PickerProfile[];
  activeProfileId: string;
  activeSource: string;
  activeSourceLabel: string;
  activeModel: string;
  /** The model's catalog display name (what the model picker shows), resolved
   *  on the server — the ⋯ hint must never show an internal id (audit N2). */
  activeModelName: string;
  favorites: ModelRef[];
  recents: ModelRef[];
}

/** A persona switch made this session — renders the "now speaking as …"
 * divider after the message that closed the previous speaker's run. */
interface PersonaSwitchMark {
  afterIndex: number;
  name: string;
}

interface ChatPanelProps {
  /**
   * The lineage uuid. Kept ONLY for analytics and the browser-local
   * images-seen key — every route, push and API call in this tree addresses the
   * character by `characterRef`. Like `chatId` below, it stays a uuid so one
   * funnel isn't split across two id spaces (§10 A2 retires the uuid as the API
   * currency, not as the analytics key).
   */
  characterId: string;
  /** Humane URL ref (short id) — the ONLY form links/pushes emit. */
  characterRef: string;
  /** The pinned snapshot cardId, used only for snapshot-grained analytics. */
  cardId: string;
  /** True when the character was edited after this chat started — surfaces the
   *  passive "use latest" banner. State-derived, not an event. */
  newerSnapshotAvailable: boolean;
  /**
   * §10.4 (slice 5c): the CREATOR of a public character published a newer
   * version, and this chat's copy is an unedited clone of an older one. Server
   * says null when there is nothing to offer — and null whenever the local
   * "use latest" banner is showing, so the two never stack.
   */
  /** The character was deleted with `?keep=chats`: the conversation is kept and
   *  readable, but it cannot be continued — there is nothing left to speak as.
   *  Every affordance that would try is hidden rather than left to fail. */
  characterDeleted: boolean;
  upstreamUpdate: UpstreamCharacterUpdate | null;
  pinnedVersion: VersionRef | null;
  /** The lineage's current version (only set when newer than the pinned one). */
  currentVersion: VersionRef | null;
  /**
   * The internal chat uuid. Kept ONLY for analytics: `message_sent` /
   * `message_send_failed` carry `chat_id`, and the server-emitted `chat_started`
   * uses the internal id — mixing a short ref in here would split one funnel
   * across two id spaces. §10 A2 retires the uuid as the API currency, not as
   * the analytics key.
   */
  chatId: string;
  /** The chat's humane SHORT ref — what every `/api/chats/…` call addresses. */
  chatRef: string;
  /** Reply length: this chat's override (null = inherit) + the user's default, for the ⋯ menu. */
  replyTokens: ReplyTokensInfo;
  characterName: string;
  /** Null = the character has no avatar (VT-120): every portrait surface
   *  shows the initials placeholder and nothing requests a 404. */
  avatarPath: string | null;
  /** Where the face sits in the avatar (0–1 from the top; null = default). */
  avatarFocalY: number | null;
  /** One-line trait/scenario summary for the portrait scrim. */
  shortDescription: string;
  tags: string[];
  /** The curated character sheet (whitelisted fields only). */
  sheet: CharacterSheetData;
  firstMessage: string | null;
  alternateGreetings: string[];
  personas: PersonaRef[];
  activePersonaId: string | null;
  personaName: string | null;
  /** What `{{user}}` renders as — resolved server-side (persona → account first
   *  name → "you"). Distinct from `personaName`, which is null when no persona
   *  is active and drives only the "Speaking as …" chip. */
  userName: string;
  initialMessages: Message[];
  summary: string;
  siblingChats: SiblingChatRef[];
  /** The live connection, passed through verbatim to the switcher dialog. */
  connection: ConnectionInfo;
  /** Server-resolved: managed connection, no usable BYOK, insufficient credit
   *  for even a minimal turn. Only meaningful before the first user message. */
  insufficientCreditNoByok: boolean;
  /** Server-derived chat-publishing state (slice 4a) — gates, persona pin,
   *  existing publication. Drives the ⋯ entries + the publish/manage modals. */
  publish: ChatPublishInfo;
  /** Server-derived fork provenance (slice 4b) — the persistent "Forked from …"
   *  banner. Null for every chat that wasn't forked from a published story. */
  forkedFrom: {
    title: string;
    url: string;
    /** Publisher's @handle, or null when anonymous / handle-less / deleted. */
    handle: string | null;
    /** The source publication is tombstoned — the link lands on the stub. */
    removed: boolean;
  } | null;
  /** This is a private chat (`isPrivateChat(chat)` on the server). No memory,
   *  token probe, images, export or publishing — and nothing here requests
   *  those routes (they answer 409). */
  isPrivate: boolean;
  /** A private chat's ciphertext, passed through untouched (null otherwise).
   *  Decrypted in the browser once the key session is unlocked
   *  (`usePrivateChat`); `initialMessages` is empty for a private chat. */
  privateData: PrivateRoomData | null;
  /** Server-read launch switch (`privateChatsEnabled()`): whether the room may
   *  OFFER starting a private chat. Never read from env on the client. */
  privateChatsEnabled: boolean;
}

export function ChatPanel({
  characterDeleted,
  characterId,
  characterRef,
  cardId,
  newerSnapshotAvailable,
  upstreamUpdate,
  pinnedVersion,
  currentVersion,
  chatId,
  chatRef,
  replyTokens,
  characterName,
  avatarPath,
  avatarFocalY,
  shortDescription,
  tags,
  sheet,
  firstMessage,
  alternateGreetings,
  personas,
  activePersonaId,
  personaName,
  userName,
  initialMessages,
  summary,
  siblingChats,
  connection,
  insufficientCreditNoByok,
  publish,
  forkedFrom,
  isPrivate,
  privateData,
  privateChatsEnabled,
}: ChatPanelProps) {
  const router = useRouter();
  // A private chat starts EMPTY: its messages arrive once decrypted (and the
  // card-opener fallback is never invented for it — its opener is stored,
  // encrypted, when the chat is created).
  const openingMessages = (): Message[] =>
    isPrivate
      ? []
      : initialMessages.length > 0
        ? initialMessages
        : firstMessage
          ? [{ role: "character", content: firstMessage }]
          : [];
  const [messages, setMessages] = useState<Message[]>(openingMessages);
  const [draft, setDraft] = useState("");
  // A memory verb ("(remember: …)") was typed in a private chat: shown as one
  // line by the composer until the next keystroke.
  const [memoryVerbRefused, setMemoryVerbRefused] = useState(false);
  // K1: the Enter/Shift+Enter sentence teaches once per browser. Stored value
  // lands after hydration (initializeWithValue:false), so SSR matches.
  const [sentOnce, setSentOnce] = useLocalStorage<boolean>(SENT_ONCE_KEY, false, {
    initializeWithValue: false,
    deserializer: (v) => v === "true",
  });
  // Passive "use latest" banner — dismissable; re-pins the chat to the current
  // snapshot. After success router.refresh() clears newerSnapshotAvailable.
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [updating, setUpdating] = useState(false);
  async function useLatestSnapshot() {
    setUpdating(true);
    try {
      await apiSend("POST", characterChatsApi(characterRef), {
        action: "use_latest",
        chatRef,
      });
      router.refresh();
    } catch {
      setUpdating(false);
    }
  }
  const {
    pending: streamPending,
    error,
    setError,
    notice,
    reset: resetStreaming,
    streamReply,
  } = useMessageStreaming({
    characterId,
    chatId,
    chatRef,
    setMessages,
    router,
  });
  // Which truncation notice (if any) the user has dismissed. Compared by object
  // identity: the hook hands back a FRESH notice object each turn, so a dismissal
  // never carries to the next send — a still-oversized turn re-surfaces it, and a
  // turn that trims nothing (larger model) clears it outright.
  const [dismissedNotice, setDismissedNotice] = useState<TruncationNotice | null>(null);
  // A private chat's opener carries its greetings as stored swipes; nothing is
  // synthesized from the card (a synthesized set would be written as plaintext).
  const allGreetings = isPrivate
    ? []
    : firstMessage
      ? [firstMessage, ...alternateGreetings]
      : alternateGreetings;
  // Re-derived from live client state (not just the server flag) so the notice
  // disappears the instant an optimistic send happens and never stacks with
  // the reactive ChatErrorBanner.
  const showCreditNotice =
    insufficientCreditNoByok && !error && !messages.some((m) => m.role === "user");

  // Overlay: the connection & model switcher (⋯ menu, truncation notice).
  const [connOpen, setConnOpen] = useState(false);
  // Which publish-flow surface the ⋯ menu asked for (slice 4a); null = closed.
  const [publishOpen, setPublishOpen] = useState<"publish" | "manage" | null>(null);
  // Local mirror of the live connection so the ⋯ menu hint updates the instant
  // a switch lands, without waiting on the server-component refresh.
  const [conn, setConn] = useState({
    profileId: connection.activeProfileId,
    source: connection.activeSource,
    model: connection.activeModel,
    modelName: connection.activeModelName,
  });
  // The private room (inert for a normal chat): decrypt, and every turn and
  // text write sealed in the browser. `pending` covers its store steps too.
  const priv = usePrivateChat({
    data: privateData,
    chatRef,
    model: conn.model,
    characterName,
    userName,
    messages,
    setMessages,
    streamReply,
    streaming: streamPending,
    setError,
  });
  const pending = streamPending || priv.busy;
  // What a new private chat's opener resolves `{{char}}`/`{{user}}` to before
  // it is sealed — the names this room renders with.
  const openerNames = { charName: characterName, userName };
  const privateReady = !isPrivate || priv.phase === "ready";
  // The pass's presence in the room (inert for a normal chat); a 403
  // private_pass_lapsed on any send flips it to lapsed inline.
  const pass = usePrivatePass({ isPrivate, error, chatRef, characterRef });
  // The private edge (§11.1 "show the edge"): this turn's oldest history did
  // not fit — dropped here before sending, or left out by the composer.
  const [dismissedEdge, setDismissedEdge] = useState<object | null>(null);
  const historyEdge = isPrivate && (priv.edge !== null || (notice?.omittedMessages ?? 0) > 0);
  const showEdge = historyEdge && priv.edge !== null && priv.edge !== dismissedEdge;
  function onConnectionApplied(data: AppliedConnection, modelName: string) {
    setConn({ profileId: data.activeProfileId, source: data.source, model: data.model, modelName });
    // Refresh server components so anything reading the connection (e.g. an
    // error banner's settings hint, the recents list) reconciles with the switch.
    router.refresh();
  }

  // Mid-chat persona switches this session — each inserts a "now speaking as …"
  // divider into the transcript. Ephemeral by design (not persisted).
  const [personaSwitches, setPersonaSwitches] = useState<PersonaSwitchMark[]>([]);
  function onPersonaSwitched(name: string) {
    if (messages.length === 0) return;
    setPersonaSwitches((prev) => [...prev, { afterIndex: messages.length - 1, name }]);
  }

  // Per-message operations (regenerate/swipe/continue/hide/delete/edit-persist).
  const {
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
  } = useChatMessages({
    chatRef,
    messages,
    setMessages,
    setError,
    pending,
    streamReply: priv.streamReply,
    router,
    allGreetings,
    privateOps: isPrivate ? priv.ops : undefined,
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
  const { scrollRef, atBottom, headerCollapsed, onScroll, jumpToLatest, pinToBottom } = useChatScroll({
    messages,
    pending,
    chatId,
  });
  // The desktop header's grid-row animation needs overflow clipping while the
  // row height is in flight (and while collapsed) — but a settled-open header
  // must NOT clip, or the ⋯ menu / persona dropdowns hanging below it get cut
  // off. Timer (not transitionend) so motion-reduce can't strand it clipped.
  const HEADER_ANIM_MS = 350; // a beat past the 300ms grid-row transition
  const [headerAnimating, setHeaderAnimating] = useState(false);
  const [prevHeaderCollapsed, setPrevHeaderCollapsed] = useState(headerCollapsed);
  if (prevHeaderCollapsed !== headerCollapsed) {
    setPrevHeaderCollapsed(headerCollapsed);
    setHeaderAnimating(true);
  }
  useEffect(() => {
    if (!headerAnimating) return;
    const t = setTimeout(() => setHeaderAnimating(false), HEADER_ANIM_MS);
    return () => clearTimeout(t);
  }, [headerAnimating, HEADER_ANIM_MS]);
  // Touch screens: Enter must insert a newline (mobile keyboards have no
  // Shift+Enter), and auto-focusing would pop the keyboard over the chat.
  const coarse = useCoarsePointer();

  // The right-hand slot holds ONE panel at a time (Nav Hi-Fi 10a, audit S2):
  // the Memory drawer, the Gallery or the character sheet — opening one closes
  // the others. memoryRefresh forces the drawer to re-fetch after an external
  // capture.
  const [openPanel, setOpenPanel] = useState<"memory" | "gallery" | "sheet" | null>(null);
  const memoryOpen = openPanel === "memory";
  const togglePanel = (panel: "memory" | "gallery") =>
    setOpenPanel((p) => (p === panel ? null : panel));
  // Every sheet door (portrait, name, About pill, ⋯ row) OPENS — never toggles.
  const openSheet = () => setOpenPanel("sheet");
  // Zen: transcript + composer only. The side panels' buttons live in the
  // header zen hides, so an open one is closed on the way in rather than
  // stranded without its toggle.
  const [zen, setZen] = useZenMode();
  // Zen's cinematic variant (Z6) — its only door is the strip inside zen.
  const [cinematic, setCinematic] = useZenCinematic();
  const enterZen = () => {
    setOpenPanel(null);
    setZen(true);
  };
  // Cmd/Ctrl+. toggles zen from anywhere in the room (refused under a modal —
  // see isZenShortcut). The header button and the ⋯ row are the visible doors.
  useZenShortcut(() => (zen ? setZen(false) : enterZen()));
  // Zen reflows the whole column (book measure, larger type, chrome gone), so
  // the old scrollTop lands mid-history. A reader who was at the latest
  // message stays there across the switch, either way.
  const onZenChange = useEffectEvent(() => {
    if (atBottom) jumpToLatest();
  });
  useEffect(() => {
    onZenChange();
  }, [zen]);
  const zenButton = (variant: "header" | "scrim") => (
    <IconButton
      variant={variant}
      onClick={enterZen}
      aria-label="Zen mode"
      title={`Zen mode (${ZEN_SHORTCUT_LABEL})`}
      data-attr="chat:zen-button"
    >
      <Maximize2 className="h-4 w-4" aria-hidden />
    </IconButton>
  );

  // The context reading (audit H3): a readout in the composer hint line, a
  // "Context…" row in ⋯, and a one-line notice once older scenes are condensed.
  // ONE fetch owner; the popover opens upward from the composer.
  const [contextOpen, setContextOpen] = useState(false);
  const ctx = useContextTokens({
    // The token probe takes its refs in the BODY, not a path —
    // `/api/tokens/context` is a computation the URL scheme leaves alone
    // (§11 misc), but the ids it carries are humane refs like everywhere else.
    characterRef,
    chatRef,
    draft,
    messageCount: messages.length,
    // A deleted character has no next turn to size, and its
    // `/api/tokens/context` probe would refuse anyway.
    // A private chat has no token probe at all (the route answers 409).
    paused: pending || characterDeleted || isPrivate,
    open: contextOpen && !isPrivate,
  });
  const openContext = () => {
    // Opening the breakdown IS reading the note.
    if (ctx.condensedUnseen) ctx.acknowledgeCondensed();
    setContextOpen(true);
  };
  const [memoryRefresh, setMemoryRefresh] = useState(0);
  const memoryBase = chatMemoryApi(chatRef);

  // The in-chat gallery (10a–10c/11a–11b): the card art plus the viewer's own
  // private generations for this character — fetched here because the ▤ count
  // chip needs the number without opening the panel. A failed load is a third
  // state (rule 13): the chip drops its count and the panel offers a retry,
  // never a fake "1".
  // Null key when the character is deleted: its `/api/characters/[ref]/…`
  // surfaces refuse a tombstone by design (fail-closed resolver), so polling
  // them is a request loop that can only ever 404.
  const { data: imagesData, error: imagesError, isLoading: imagesLoading, mutate: retryImages } =
    useApiQuery(
      // A private chat has no gallery either (images are off there).
      characterDeleted || isPrivate
        ? null
        : imageListKey({ kind: "character", lineageRef: characterRef }),
      ImageListResponseSchema,
    );
  const galleryData: GalleryData = {
    images: imagesData?.images ?? [],
    error: !!imagesError,
    loading: imagesLoading,
    retry: () => void retryImages(),
  };
  const galleryCount = imagesData
    ? imagesData.images.length + cardArtImages(avatarPath).length
    : null;
  const galleryImages = useMemo(() => imagesData?.images ?? [], [imagesData]);

  // 4a/4b's unseen state: a render that finished after the last time THIS
  // character's gallery was opened. The clock is per character and client-side —
  // "have I looked at these yet" is a property of this browser, not a column.
  const seenAt = useChatImagesSeenAt(characterId);
  const unseenIds = useMemo(
    () => new Set(galleryImages.filter((i) => i.createdAt > seenAt).map((i) => i.id)),
    [galleryImages, seenAt]
  );
  // A filmstrip thumb opens the panel ON that image; the +N tile and the header
  // door open it at the grid.
  const [galleryImageId, setGalleryImageId] = useState<string | null>(null);
  const openGallery = useCallback(
    (imageId: string | null) => {
      setGalleryImageId(imageId);
      setOpenPanel((p) => (p === "gallery" && imageId === null ? null : "gallery"));
      // Opening IS looking: the dot and the NEW rings clear here, keyed to the
      // newest image so a render that lands while the panel is open stays new.
      const newest = galleryImages[0]?.createdAt ?? 0;
      if (newest > 0) markChatImagesSeen(characterId, newest);
    },
    [characterId, galleryImages]
  );

  // "Use as chat portrait" swaps the portrait/art-header art for THIS SESSION
  // only (10a's caption) — never persisted, reset on chat switch.
  const [portraitOverride, setPortraitOverride] = useState<string | null>(null);
  const portraitSrc = portraitOverride ?? avatarPath;
  // The saved focal point describes the CARD art; a gallery image picked as the
  // portrait falls back to the default crop.
  const portraitFocalY = portraitOverride ? null : avatarFocalY;

  // Composer image mode (entry points 2a + 2c): the ✨ that flips this bar in
  // place, and the result cards that land in the thread. A delivered image
  // joins the gallery, so it refreshes the same SWR list the ▤ chip counts.
  const image = useChatImageMode({
    characterRef,
    characterName,
    description: sheet.description,
    userName,
    chatRef,
    galleryImages,
    messages,
    onGenerated: () => void retryImages(),
    // A press lands a card at the end of the thread — follow it like a send.
    onBatch: pinToBottom,
    unavailableReason: isPrivate ? PRIVATE_IMAGES_REASON : undefined,
  });
  // Esc leaves zen from anywhere in the room — but not while something that
  // owns Escape is on top: a dialog (modals, the character sheet, the gallery,
  // a delete confirm all carry role="dialog") or the ✨ image mode. Those keep
  // their Escape; the next one exits zen. The header popovers never compete —
  // zen hides the header. The character sheet stays MOUNTED while closed
  // (aria-hidden) — hence the `:not`, or the guard would never let Esc through.
  useEscapeToClose(zen && !image.active, () => {
    if (document.querySelector('[role="dialog"]:not([aria-hidden="true"])')) return;
    setZen(false);
  });
  // Authored lore (read-only) for this chat's character — drives the lore dot on
  // the brain button and the drawer's authored-lore section. Fetched here (not in
  // the drawer) so the dot shows without opening the panel. A failed load is NOT
  // swallowed into `loreCount === 0` (audit #7): it's a third state the button and
  // the drawer both surface, with a retry, so an outage never reads as "this
  // character has no lore". SWR keys the fetch by chatId, so switching chats can't
  // land a stale response (the old hand-rolled `cancelled` flag is gone).
  const { data: lore, error: loreErrorObj, mutate: retryLore } = useApiQuery(
    isPrivate ? null : chatLoreApi(chatRef),
    AuthoredLoreViewSchema
  );
  const loreError = !!loreErrorObj;
  const loreCount = lore?.entryCount ?? 0;
  // The live memory view (audit H6/H7) — the SAME GET the drawer makes, fetched
  // here so the header's count badge and the scene chip show without opening
  // the panel. A failed load is no number and no chip (rule 13), never 0; stale
  // data from an earlier success is dropped while the latest fetch is failing.
  const { data: memoryData, error: memoryError, mutate: mutateMemory } = useApiQuery(
    // Null key: a private chat has no memory and its route answers 409.
    isPrivate ? null : memoryBase,
    MemoryViewSchema
  );
  const memory = memoryError ? undefined : memoryData;
  const memoryCount = memory ? memory.cast.length + memory.places.length + memory.facts.length : null;
  const scene = memory?.memoryEnabled ? sceneLine(memory.scene) : null;
  const openMemory = () => setOpenPanel("memory");
  // The drawer hands up each view it loads, so its edits move the badge too.
  const onMemoryView = useCallback(
    (v: MemoryViewDTO) => void mutateMemory(v, { revalidate: false }),
    [mutateMemory]
  );
  // An external capture (verb / selection): re-fetch the open drawer AND the badge.
  const refreshMemory = useCallback(() => {
    setMemoryRefresh((n) => n + 1);
    void mutateMemory();
  }, [mutateMemory]);
  // Extraction runs off the reply path (fire-and-forget after the stream closes;
  // no completion signal reaches the client), so re-read when a turn settles and
  // once more MEMORY_REREAD_AFTER_REPLY_MS later (audit L4). A failed re-read is
  // still no number (the `memoryError` guard above).
  // ponytail: ONE delayed re-read, not a poll. It catches a typical extraction on
  // the same turn; a slow one (dev p90 22s, max 114s) still shows on the next
  // turn / focus revalidate. Upgrade: a per-turn extraction-done signal.
  useRereadOnSettle(pending, () => void mutateMemory(), MEMORY_REREAD_AFTER_REPLY_MS);
  // Capture selected/typed text as a remembered fact, then reveal the panel so
  // the user can refine it. Best-effort — a failure is silent (the panel shows
  // whatever did persist).
  const rememberText = useCallback(
    async (text: string) => {
      const body = factFromText(text);
      if (!body) return;
      try {
        await apiSend("POST", memoryBase, body);
        refreshMemory();
        setOpenPanel("memory");
      } catch {
        /* best-effort */
      }
    },
    [memoryBase, refreshMemory]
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
        await apiSend("PATCH", chatMemorySceneApi(chatRef), { note: clean });
        refreshMemory();
      } catch {
        /* best-effort */
      }
    },
    [chatRef, refreshMemory]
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
          // `hit.ref` (the humane short id), NOT `hit.id` (the internal uuid):
          // the entity route resolves short refs only, so the uuid 404'd into
          // this catch and the forget verb silently did nothing.
          await apiSend("DELETE", chatMemoryEntityApi(chatRef, hit.ref));
          refreshMemory();
        }
      } catch {
        /* best-effort */
      }
    },
    [memoryBase, chatRef, refreshMemory]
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
    setMessages(openingMessages());
    setDraft("");
    setPersonaSwitches([]);
    setPortraitOverride(null);
    setOpenPanel(null);
    image.reset();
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
    if (!text || pending || !privateReady) return;
    // Conversational memory commands: a message that IS a standalone
    // "(remember: …)" / "(forget: …)" updates memory and is NOT sent to the
    // model (no mode switch). Inline mentions fall through and are caught by the
    // background extractor. Brackets/colon are literal, content is anything.
    const remember = text.match(/^\(\s*remember:\s*([\s\S]+?)\s*\)$/i);
    const forget = text.match(/^\(\s*forget:\s*([\s\S]+?)\s*\)$/i);
    const scene = text.match(/^\(\s*scene:\s*([\s\S]+?)\s*\)$/i);
    if (isPrivate && (remember || forget || scene)) {
      // A private chat has no memory (those routes answer 409), but the user
      // typed a command, not dialogue: it is still intercepted, never sent.
      setDraft("");
      setMemoryVerbRefused(true);
      return;
    }
    setMemoryVerbRefused(false);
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
    const delivered = await priv.streamReply(text);
    // Never make the user retype from memory: a rejected send (402, network
    // drop, etc.) restores the composer instead of leaving it empty.
    if (!delivered) setDraft(text);
  }

  // K1: a composer send retires the keyboard hint. A wrapper, so send() itself
  // is untouched.
  function sendFromComposer() {
    if (draft.trim()) setSentOnce(true);
    void send();
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (coarse) return; // touch: Enter = newline, send via the button
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendFromComposer();
    }
  }

  // A private chat's title is the one decrypted here (the server only has its
  // envelope and labels the chat "Private chat").
  const currentTitle = isPrivate ? (priv.title ?? "") : (siblingChats.find((s) => s.isActive)?.title ?? "");
  const historyChats =
    isPrivate && priv.title
      ? siblingChats.map((c) => (c.isActive ? { ...c, title: priv.title ?? c.title } : c))
      : siblingChats;
  // The last user turn failing to draw a reply is the "Try again" case — the
  // banner and the in-thread recovery pill both route through retryReply.
  // A deleted character can never answer, so "Try again" would be a lie — the
  // one error this screen shows that no retry can clear.
  const canRetry =
    !characterDeleted && !pending && privateReady && messages[messages.length - 1]?.role === "user";

  const menu = (scrim: boolean) => (
    <ChatMenu
      characterRef={characterRef}
      chatRef={chatRef}
      privateChat={isPrivate}
      privateChatsEnabled={privateChatsEnabled}
      privateReady={privateReady}
      onRenewPass={pass.openRenew}
      currentTitle={currentTitle}
      currentModelName={conn.modelName}
      replyTokens={replyTokens}
      onOpenConnection={() => setConnOpen(true)}
      onChanged={() => router.refresh()}
      published={
        publish.published ? { url: publish.published.url, removed: publish.published.removed } : null
      }
      publishBlocked={
        publish.characterPublish?.kind === "blocked" ? publish.characterPublish.reason : null
      }
      onOpenPublish={() => setPublishOpen("publish")}
      onOpenManage={() => setPublishOpen("manage")}
      onZen={enterZen}
      onOpenContext={openContext}
      characterName={characterName}
      onOpenSheet={openSheet}
      scrim={scrim}
      onRename={isPrivate ? priv.rename : undefined}
      onDownload={isPrivate && priv.phase === "ready" ? priv.download : undefined}
    />
  );

  // One-time, per browser: what a private chat does without memory. Listed
  // FIRST so it is the strip the reader sees; dismissing is remembered in
  // localStorage (guarded — the room reads the same without it).
  const [showPrivateNote, dismissPrivateNote] = usePrivateNote();
  const notices: Notice[] = [];
  // FIRST, above the one-time memory line — "say so once": messages that did
  // not open are placeholders in the thread and are left out of what the
  // character is sent.
  if (isPrivate && priv.undecryptable.size > 0) {
    const n = priv.undecryptable.size;
    const line = `${n === 1 ? "1 message" : `${n} messages`} in this chat couldn’t be decrypted. ${n === 1 ? "It isn’t" : "They aren’t"} sent to ${characterName}.`;
    notices.push({
      key: "undecryptable",
      render: (more) => (
        <NoticeStrip icon={<Lock className="h-3.5 w-3.5 text-muted-foreground" />} title={line} actions={more}>
          {line}
        </NoticeStrip>
      ),
    });
  }
  if (isPrivate && showPrivateNote) {
    notices.push({
      key: "private",
      render: (more) => (
        <NoticeStrip
          icon={<Lock className="h-3.5 w-3.5 text-muted-foreground" />}
          title={PRIVATE_NOTE_TEXT}
          actions={
            <>
              {more}
              <NoticeDismiss onClick={dismissPrivateNote} />
            </>
          }
        >
          {PRIVATE_NOTE_TEXT} <WhyLink />
        </NoticeStrip>
      ),
    });
  }
  if (newerSnapshotAvailable && !updateDismissed) {
    const sentence =
      pinnedVersion != null
        ? currentVersion != null
          ? `You’re on ${versionText(pinnedVersion.version, pinnedVersion.label)} — ${versionText(currentVersion.version, currentVersion.label)} is available.`
          : `You’re on ${versionText(pinnedVersion.version, pinnedVersion.label)} — a newer version is available.`
        : `A newer version of ${characterName} is available.`;
    notices.push({
      key: "version",
      render: (more) => (
        <NoticeStrip
          icon={<Sparkles className="h-3.5 w-3.5 text-primary" />}
          title={`${sentence} Your messages so far stay the same — this only changes new replies.`}
          className="bg-primary/5"
          actions={
            <>
              <button type="button" className={NOTICE_ACTION} disabled={updating} onClick={useLatestSnapshot}>
                {updating ? "Updating…" : "Use latest"}
              </button>
              {more}
              <NoticeDismiss onClick={() => setUpdateDismissed(true)} />
            </>
          }
        >
          {sentence}
          {/* The `title` above never shows on touch; this is its promise, cut
              short so the strip stays inside its phone clamp. */}
          <span className="hidden pointer-coarse:inline"> Only new replies change.</span>
        </NoticeStrip>
      ),
    });
  }
  // §10.4 offer-never-push: the creator shipped a new version, and this chat
  // stays exactly as it is. Taking it starts a NEW chat on the new version
  // (owner call 2026-07-28) — nothing here is rewritten, so nothing to lose.
  if (upstreamUpdate && !updateDismissed) {
    const sentence =
      upstreamUpdate.yourSeq != null
        ? `The creator published v${upstreamUpdate.latestSeq} of ${upstreamUpdate.characterName} — this chat stays on v${upstreamUpdate.yourSeq}.`
        : `The creator published a newer version of ${upstreamUpdate.characterName} — this chat stays as it is.`;
    notices.push({
      key: "upstream",
      render: (more) => (
        <NoticeStrip
          icon={<Sparkles className="h-3.5 w-3.5 text-primary" />}
          title={sentence}
          className="bg-primary/5"
          actions={
            <>
              <Link href={upstreamUpdate.startUrl} className={NOTICE_ACTION}>
                {`Chat with v${upstreamUpdate.latestSeq} →`}
              </Link>
              {more}
              <NoticeDismiss onClick={() => setUpdateDismissed(true)} />
            </>
          }
        >
          {sentence}
        </NoticeStrip>
      ),
    });
  }
  // "Forked from …" (slice 4b, wireframe §03 "Landed") — persistent, never
  // dismissable: it is this chat's provenance and the one way back to the story.
  // Folded behind a higher strip's chip, never dropped. The primary TINT is what
  // makes the link read as provenance rather than chrome.
  if (forkedFrom) {
    notices.push({
      key: "fork",
      render: (more) => (
        <NoticeStrip
          icon={<GitBranch className="h-3 w-3 text-primary" />}
          className="border-primary/25 bg-primary/6"
          actions={more}
        >
          {"Forked from "}
          <Link
            href={forkedFrom.url}
            className="font-semibold text-primary underline-offset-2 hover:underline"
          >
            {forkedFrom.title}
          </Link>
          {/* ONE expression per label: `@{handle}` would be split by React's
              SSR `<!-- -->` text separator (the slice-1b trap). */}
          {forkedFrom.handle ? ` · @${forkedFrom.handle}` : null}
          {forkedFrom.removed ? " · removed" : null}
        </NoticeStrip>
      ),
    });
  }
  // Lowest priority, so it never carries the chip (`more` is always null here).
  if (summary) {
    notices.push({
      key: "summary",
      render: () => (
        <details
          className={cn(
            "ph-no-capture border-b bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground",
            ZEN_DIM_NOTICE,
          )}
        >
          <summary className="cursor-pointer font-medium">Story so far (auto-summary)</summary>
          <p className="mt-2 whitespace-pre-wrap leading-relaxed">{summary}</p>
        </details>
      ),
    });
  }

  // Swipe controls live on the last character reply: arrows cycle alternatives
  // (greeting set included via the fallback), and swiping right past the newest
  // one generates a fresh reply.
  // T5: before the user's first turn — the opening picker shows.
  const showStarters =
    !characterDeleted && !pending && messages.length <= 1 && messages.every((m) => m.role === "character");
  const lastSwipe: SwipeControl | undefined = (() => {
    const i = messages.length - 1;
    const m = messages[i];
    if (!m || m.role !== "character" || characterDeleted) return undefined;
    const mm = greetingFallback(m, i, messages.length, allGreetings);
    const swipes = mm.swipes ?? [mm.content];
    const rawId = mm.swipeId ?? 0;
    // A lapsed Private pass may READ the stored versions but not generate one.
    const generating = rawId >= swipes.length && !pass.lapsed;
    const count = generating ? swipes.length + 1 : swipes.length;
    const idx = generating ? count - 1 : Math.min(rawId, swipes.length - 1);
    const atEnd = pass.lapsed && idx >= swipes.length - 1;
    return {
      idx,
      count,
      onPrev: () => swipeTo(idx - 1),
      onNext: () => (atEnd ? undefined : swipeTo(idx + 1)),
      nextDisabledReason: atEnd ? "Renew Private to generate a new reply" : undefined,
    };
  })();
  // L3: while the opening picker pages the greetings, the greeting row drops
  // the pill — one control per choice.
  const swipePill = showStarters ? undefined : lastSwipe;

  return (
    // ph-no-capture on the WHOLE room: rrweb masks text but NOT attributes, and
    // the header/history/gallery chrome carries character names + chat titles
    // in aria-labels/alt. On an 18+ platform the room is wall-to-wall user
    // content — block it from replay entirely (exit state still comes from the
    // activity super-property + $pageleave, not pixels).
    <div className="ph-no-capture flex h-full min-h-0 w-full">
      {/* Desktop portrait panel — the portrait opens the character sheet; the
          ▤ count chip (10a) opens the gallery without stealing that tap. */}
      {zen ? null : (
      <PortraitPanel
        name={characterName}
        avatarPath={portraitSrc}
        avatarFocalY={portraitFocalY}
        summary={shortDescription}
        tags={tags}
        onOpenSheet={openSheet}
        filmstrip={
          <GalleryFilmstrip
            images={galleryImages}
            unseenIds={unseenIds}
            pending={image.pending}
            onOpenImage={(id) => openGallery(id)}
            onOpenAll={() => openGallery(null)}
            onGenerate={image.visualize}
            disabledReason={isPrivate ? PRIVATE_IMAGES_REASON : undefined}
          />
        }
      />
      )}

      <section
        className={cn(
          "flex h-full min-w-0 flex-1 flex-col bg-background",
          // Enter/leave fade (Z7): two names for one fade, so the switch
          // restarts it either way (globals.css). Off under reduced motion.
          "animate-[zen-out_300ms_ease-out] motion-reduce:animate-none zen:animate-[zen-in_300ms_ease-out]",
          // Cinematic (Z6): `isolate` gives the -z-10 backdrop a stacking
          // context of its own, so it paints above the section's background
          // and below every in-flow child.
          zen && cinematic && "relative isolate overflow-hidden",
        )}
      >
        {zen && cinematic && portraitSrc ? (
          // eslint-disable-next-line @next/next/no-img-element -- authorizing route
          <img
            src={portraitSrc}
            alt=""
            aria-hidden
            data-testid="zen-cinematic-backdrop"
            className="pointer-events-none absolute inset-0 -z-10 h-full w-full scale-110 object-cover opacity-30 blur-2xl"
          />
        ) : null}
        {/* Mobile art header: back + persona/memory/menu on the top scrim; the
            name (→ sheet) and chat title (→ history) on the bottom scrim. */}
        {zen ? null : (
        <MobileArtHeader
          name={characterName}
          avatarPath={portraitSrc}
          avatarFocalY={portraitFocalY}
          collapsed={headerCollapsed}
          onOpenSheet={openSheet}
          controls={
            // back · persona · memory · zen · ⋯ — one icon-button vocabulary (H4).
            // No gap: adjacent 44px targets ARE the spacing (M-20).
            <div className="flex items-center">
              <PersonaPicker
                personas={personas}
                activeId={activePersonaId}
                onSwitched={onPersonaSwitched}
                scrim
              />
              <MemoryButton
                count={memoryCount}
                loreError={loreError}
                loreCount={loreCount}
                open={memoryOpen}
                onClick={() => togglePanel("memory")}
                variant="scrim"
                privateChat={isPrivate}
              />
              {zenButton("scrim")}
              {menu(true)}
            </div>
          }
          titleSlot={
            // The scene chip rides the title line only when the line has room
            // for it (container query); otherwise the title keeps the space. The
            // gallery pill shares the scrim row now (M3), so a phone's title
            // column is ~17rem: the chip waits for 20rem (tablets) instead of
            // truncating both (Session 2 leftover). The memory door is on the
            // top row either way.
            <div className="@container flex min-w-0 items-center gap-2">
              <HistoryDropdown
                characterRef={characterRef}
                chats={historyChats}
                variant="scrim"
                privateChatsEnabled={privateChatsEnabled}
                openerNames={openerNames}
              />
              {isPrivate ? <PrivateMark scrim /> : null}
              {scene ? (
                <span className="hidden min-w-0 @min-[20rem]:flex">
                  <SceneChip line={scene} onClick={openMemory} />
                </span>
              ) : null}
            </div>
          }
          galleryPill={
            <MobileGalleryPill
              count={galleryCount}
              newestUrl={galleryImages[0]?.tileUrl ?? null}
              unseen={unseenIds.size}
              onClick={() => openGallery(null)}
              disabledReason={isPrivate ? PRIVATE_IMAGES_REASON : undefined}
            />
          }
        />
        )}

        {/* Desktop header: title chip (history), persona chip, memory, ⋯.
            Like the mobile art header, it hides on scroll-down, reveals on
            scroll-up, and always shows at the latest message (headerCollapsed)
            — the 0fr/1fr grid row animates the height without hardcoding it,
            and `inert` keeps the hidden controls out of the tab order. */}
        {zen ? null : (
        <div
          className={cn(
            "hidden transition-[grid-template-rows] duration-300 motion-reduce:transition-none lg:grid",
            headerCollapsed ? "grid-rows-[0fr]" : "grid-rows-[1fr]",
          )}
          inert={headerCollapsed || undefined}
        >
          <div className={cn("min-h-0", (headerCollapsed || headerAnimating) && "overflow-hidden")}>
            {/* B3: three columns, the title block centred between an empty
                left and the controls — no dead centre. The side tracks are
                `1fr` (min = content), so when a long title needs the room it
                slides left of centre and truncates instead of hitting the
                controls; the split `+` never shrinks. */}
            <header className="grid grid-cols-[1fr_auto_1fr] items-center gap-2.5 border-b border-sidebar-border px-4 py-2.5">
              <div aria-hidden />
              {/* Title chip, and under it the scene chip (H7) — present only
                  once a scene is tracked. */}
              <div className="flex min-w-0 max-w-md flex-col items-center gap-0.5">
                <HistoryDropdown
                  characterRef={characterRef}
                  chats={historyChats}
                  variant="chip"
                  privateChatsEnabled={privateChatsEnabled}
                  openerNames={openerNames}
                />
                {isPrivate ? <PrivateMark /> : null}
                {scene ? <SceneChip line={scene} onClick={openMemory} /> : null}
              </div>
              {/* persona · gallery · memory · zen · ⋯ — the SAME icon button,
                  same size and hover, neutral badges (audit H4/H5). */}
              <div className="flex items-center gap-1 justify-self-end">
                <PersonaPicker
                  personas={personas}
                  activeId={activePersonaId}
                  onSwitched={onPersonaSwitched}
                />
                <GalleryDoor
                  count={galleryCount}
                  unseen={unseenIds.size}
                  open={openPanel === "gallery"}
                  onClick={() => openGallery(null)}
                  disabledReason={isPrivate ? PRIVATE_IMAGES_REASON : undefined}
                />
                <MemoryButton
                  count={memoryCount}
                  loreError={loreError}
                  loreCount={loreCount}
                  open={memoryOpen}
                  onClick={() => togglePanel("memory")}
                  privateChat={isPrivate}
                />
                {zenButton("header")}
                {menu(false)}
              </div>
            </header>
          </div>
        </div>
        )}

        {/* Positioning context for the right-hand panels (memory / gallery /
            character sheet):
            on desktop they start BELOW the header (Nav Hi-Fi 4e/10a — the
            header's memory button and title stay visible and tappable), so
            everything under the header lives in this relative wrapper. While a
            panel is open at xl+ the wrapper's flow content reflows LEFT of it
            (the panels are absolute, so they stay at the edge): the transcript
            is read beside the panel, not clipped under it (audit S2). 340px = the
            widest panel (the sheet). Between lg and xl the panel overlays the
            transcript instead (audit L2): reflowing there left a ~320px column. */}
        <div
          data-testid="slot-wrapper"
          className={cn(
            "relative flex min-h-0 flex-1 flex-col overflow-hidden",
            // Zen reflows from lg: its column is a fixed 36rem centred in
            // empty space, so 1024−340 still fits — the normal room's lg
            // column would not (L2), hence the two breakpoints.
            openPanel !== null && "xl:pr-[340px] zen:lg:pr-[340px]",
          )}
        >

        {/* The strips above the transcript, at most ONE visible (audit B1/B2):
            version > upstream > "Forked from" > "Story so far"; the rest fold
            behind the first strip's "+N more" chip. Error/credit notices sit
            below the transcript and are not part of this stack. */}
        <NoticeStack notices={notices} />
        {/* Private pass in its grace window: days left + Add funds. */}
        {pass.graceBanner}

        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={scrollRef}
            onScroll={onScroll}
            // 18+ content guard: chat text must never ride an autocaptured
            // $el_text or render in a session replay (the class does both).
            // zen:pt clears the strip at scroll 0 (plus the notch on phones).
            className="ph-no-capture flex-1 overflow-y-auto px-4 py-5 lg:px-6 zen:pt-[calc(3rem+env(safe-area-inset-top))]"
          >
            {/* The reading column (MEASURE): centred, and the line length.
                Zen opens the row spacing (Z2). */}
            <div className={cn("mx-auto w-full space-y-4", MEASURE, "zen:space-y-6")}>
            {isPrivate && priv.phase !== "ready" ? (
              <PrivateRoomGate phase={priv.phase} />
            ) : messages.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Say hi to {characterName} to start the conversation.
              </p>
            ) : (
              messages.flatMap((m, i) => {
                const isStreamingPlaceholder =
                  pending && i === messages.length - 1 && m.role === "character" && m.content === "";
                const isLast = i === messages.length - 1;
                // L3: the opening picker pages the greetings until the first user
                // turn, so the greeting row doesn't also carry a pill for them.
                const swipeCtl = isLast ? swipePill : undefined;
                const privateId = isPrivate ? m.id : undefined;
                const unsaved =
                  privateId !== undefined && priv.unsaved.has(privateId) ? (
                    <UnsavedMarker
                      key={`unsaved-${privateId}`}
                      busy={pending}
                      error={priv.saveError}
                      onRetry={() => void priv.retrySave()}
                    />
                  ) : null;
                const row = privateId !== undefined && priv.undecryptable.has(privateId) ? (
                  <UndecryptableRow key={i} role={m.role} />
                ) : isStreamingPlaceholder ? (
                  <TypingIndicator key={i} name={characterName} />
                ) : (
                  <MessageRow
                    key={i}
                    message={{
                      ...m,
                      content: applyTemplating(m.content, characterName, userName),
                    }}
                    avatarPath={avatarPath}
                    characterName={characterName}
                    onOpenSheet={openSheet}
                    editing={edit.editingIndex === i}
                    editDraft={edit.editDraft}
                    onEditDraftChange={edit.setEditDraft}
                    onBeginEdit={() => edit.beginEdit(i, m.content)}
                    onSaveEdit={edit.save}
                    onCancelEdit={edit.cancel}
                    onDeleteFrom={() => deleteFrom(i)}
                    // Regenerate / continue / swipe all compose a NEW turn, so a
                    // deleted character refuses them exactly like a send. Editing,
                    // hiding, remembering and delete-from-here stay: those act on
                    // the transcript, which is still the user's.
                    onRegenerate={
                      isLast && m.role === "character" && !characterDeleted && !pass.lapsed
                        ? swipeNew
                        : undefined
                    }
                    onContinue={
                      isLast && m.role === "character" && !m.hidden && m.content && !characterDeleted && !pass.lapsed
                        ? continueReply
                        : undefined
                    }
                    onVisualize={
                      isLast && m.role === "character" && !image.active && !characterDeleted && !isPrivate
                        ? image.visualize
                        : undefined
                    }
                    onToggleHidden={() => toggleHidden(i)}
                    onRemember={isPrivate ? undefined : () => rememberText(m.content)}
                    swipe={swipeCtl}
                    // A lapsed pass: edit/regenerate/continue are off (the panel
                    // below says why); reading stored swipes and Hide stay.
                    editLocked={pass.lapsed}
                    disabled={pending}
                  />
                );
                // "now speaking as …" dividers recorded after this row.
                const dividers = personaSwitches
                  .filter((s) => s.afterIndex === i)
                  .map((s, j) => (
                    <div
                      key={`switch-${i}-${j}`}
                      className="flex items-center gap-2.5 text-[11.5px] text-muted-foreground"
                    >
                      <span className="flex-1 border-t border-dashed" aria-hidden />
                      now speaking as {s.name}
                      <span className="flex-1 border-t border-dashed" aria-hidden />
                    </div>
                  ));
                return [row, unsaved, ...dividers, ...image.cardsAfter(i, isLast)];
              })
            )}
            {/* The moment nudge (2b) — in the thread's flow, above the
                composer, never a toast. It sits after the last turn because
                that IS the moment it is offering to visualise. */}
            {/* T5: until the user's first turn, the opening picker (never sends). */}
            {showStarters && privateReady ? (
              <EmptyChatStarters
                greetingCount={
                  messages.length === 1
                    ? isPrivate
                      ? (messages[0]?.swipes?.length ?? 0)
                      : allGreetings.length
                    : 0
                }
                greetingIdx={lastSwipe?.idx ?? 0}
                onPickGreeting={(i) => void swipeTo(i)}
                disabled={pending}
                privateStart={
                  privateChatsEnabled && !isPrivate ? { characterRef, names: openerNames } : undefined
                }
              />
            ) : null}
            {image.nudge}
            {/* Recovery path: the thread ends on a user turn (last generation
                failed), so no character reply carries the regenerate/swipe
                controls. Offer to generate the reply in place. */}
            {canRetry ? (
              <div>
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
          </div>
          {/* The seam between transcript and composer. A short gradient, not a
              rule: text dissolves into the composer strip instead of being cut by
              a line, which is what keeps the room reading as one surface. Purely
              decorative and click-through, so it never eats a message action. */}
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-linear-to-t from-background to-transparent"
          />
          {/* Zen's one piece of chrome (Z5): a thin strip over the TRANSCRIPT,
              below any banner — name · the last reply's swipe pill · cinematic ·
              exit. Hidden until hovered, focused or scrolled up; always there on
              touch and under reduced motion (A4), so zen is never a trap.
              AFTER the transcript in the DOM (it is absolutely placed at the
              top): tabbing out of it lands on the composer, not on the first
              hidden hover-bar button at the top of history (Session 6 leftover). */}
          {zen ? (
            <ZenStrip
              name={characterName}
              personaName={personaName}
              revealed={!atBottom && !headerCollapsed}
              cinematic={cinematic}
              onCinematic={() => setCinematic(!cinematic)}
              onOpenSheet={openSheet}
              onExit={() => setZen(false)}
            />
          ) : null}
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

        {/* Same width cap as the thread so the notices align with it. */}
        <div className={cn("mx-auto w-full", MEASURE)}>
          {memoryVerbRefused ? (
            <p role="status" data-testid="memory-verb-refused" className="mx-4 mb-2 text-xs text-muted-foreground">
              Memory is off in private chats.
            </p>
          ) : null}
          {error ? (
            <ChatErrorBanner
              error={error}
              onRetry={canRetry ? retryReply : undefined}
              onChooseModel={() => setConnOpen(true)}
            />
          ) : showCreditNotice ? (
            <ChatCreditNotice characterName={characterName} />
          ) : null}

          {/* Per-turn truncation advisory (§11.19) — independent of the error/credit
              strip above (an error and a trim can co-occur). Hidden once dismissed
              for THIS turn's notice; a new turn's notice is a new object, so it
              re-appears if still oversized and vanishes on a larger-window model. */}
          {/* The condensed note (H3) — one line, not a dot on a header icon. */}
          {ctx.condensedUnseen && !zen ? (
            <ContextCondensedNotice onDetails={openContext} onDismiss={ctx.acknowledgeCondensed} />
          ) : null}

          {(notice && notice !== dismissedNotice) || showEdge ? (
            <ChatTruncationNotice
              notice={notice && notice !== dismissedNotice ? notice : null}
              historyEdge={historyEdge}
              onDismiss={() => {
                setDismissedNotice(notice);
                setDismissedEdge(priv.edge);
              }}
              onUseLargerModel={() => setConnOpen(true)}
            />
          ) : null}
        </div>

        {/* No border-t: a full-bleed hairline above a column-width composer reads as
            two stacked panels, and looked worse the wider the screen got. The
            transcript now fades into this strip instead (the gradient above), so
            the room stays one surface — the convention every mainstream chat UI
            follows. pb clears the home indicator on notched phones; env() is 0 on
            desktop so this stays exactly p-3 (0.75rem) there. */}
        <div className="p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {/* The border-t strip spans the column; the input itself stays at a
              comfortable width, aligned with the thread, on big screens. */}
          {/* relative: the context popover opens upward from this box. */}
          <div className={cn("relative mx-auto w-full", MEASURE)}>
          {isPrivate ? null : (
            <ContextPopover ctx={ctx} open={contextOpen} onClose={() => setContextOpen(false)} />
          )}
          {pass.lapsed ? (
            pass.lapsedPanel
          ) : image.active ? (
            <>
              {/* K3: the chat draft survives image mode (Esc brings it back
                  untouched); show it greyed so the user can trust that. */}
              {draft.trim() ? (
                <p
                  data-testid="image-mode-draft"
                  className="mb-2 line-clamp-2 whitespace-pre-wrap text-xs text-muted-foreground/60"
                >
                  <span className="font-medium">Your message draft:</span> {draft}
                </p>
              ) : null}
              {image.bar}
            </>
          ) : (
          // One composer box holding ✨ · field · send, not three loose pieces:
          // the field is borderless inside it and focus lifts the box's border
          // (no 2px ring + offset — it read as a form input, not a composer).
          // Zen (Z4): the box blends into the page until focus.
          <div className="flex items-end gap-1 rounded-3xl border border-input bg-card p-1.5 shadow-sm transition-colors focus-within:border-ring/60 zen:border-transparent zen:bg-transparent zen:shadow-none zen:focus-within:border-input">
            {/* The permanent ✨, left of the field — a ghost icon in Send's
                geometry. It is the ONE generate button on this screen. */}
            {/* Generating for a deleted character would refuse at the image
                screen, so the door is closed rather than left to fail. */}
            {characterDeleted ? null : image.button}
            <Textarea
              ref={inputRef}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setMemoryVerbRefused(false);
              }}
              onKeyDown={onKeyDown}
              onFocus={onComposerFocus}
              placeholder={
                characterDeleted
                  ? "This character was deleted — the conversation is read-only."
                  : `Message ${characterName}…`
              }
              rows={1}
              // A private chat takes no message until it is unlocked and open.
              disabled={characterDeleted || !privateReady}
              // Auto-grow handles height (see effect above); start at one row,
              // cap at ~6 then scroll. min-h matches the buttons beside it and
              // the padding centres one line in it: 44px on touch (a 24px line
              // on phones, 20px from sm), 36px with a mouse. Focus is shown by
              // the box's border (above).
              className="max-h-[160px] min-h-[44px] resize-none overflow-y-auto rounded-none border-0 bg-transparent px-2 py-2.5 focus-visible:ring-0 focus-visible:ring-offset-0 sm:py-3 pointer-fine:min-h-9 pointer-fine:py-2"
              autoFocus={!coarse && !characterDeleted}
            />
            {/* Mobile: 44px circular primary send (Enter inserts a newline on
                touch, so this is the primary send action and shouldn't eat
                width). Desktop (sm+): the original "Send" text pill. */}
            <Button
              onClick={sendFromComposer}
              disabled={characterDeleted || !privateReady || !draft.trim() || pending}
              aria-label="Send message"
              title="Send"
              // 44px touch target on touch screens, 36px with a mouse; the
              // textarea's min-h follows the same split so the row stays level
              // (the row is items-end — a size mismatch shows as a step).
              // Icon-only on every breakpoint (owner call 2026-08-13: the
              // standard paper-plane glyph, never the word "Send") — the studio
              // composer mirrors this exactly.
              className="h-11 w-11 shrink-0 rounded-full p-0 pointer-fine:h-9 pointer-fine:w-9"
            >
              {pending ? (
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
              ) : (
                <SendHorizontal className="h-5 w-5" aria-hidden />
              )}
            </Button>
          </div>
          )}
          {/* Hint text + the context readout (H3). The readout is short text,
              not an icon, so a wrapping row keeps it legible; its popover opens
              UPWARD from the composer box above. */}
          <div
            className={cn(
              "mt-2 flex-wrap items-center gap-x-2 text-xs text-muted-foreground",
              // Image mode carries its own hint ("esc returns to chat"), so this
              // one steps aside rather than stacking a second sentence under it.
              // Zen (Z4) drops it too — the readout waits in ⋯ → Context….
              image.active ? "hidden" : "hidden sm:flex zen:hidden",
            )}
          >
            <span>
              {sentOnce ? null : coarse ? "Tap Send to send." : "Enter to send, Shift+Enter for newline."}
              {personaName ? (
                <>
                  {sentOnce ? null : " · "}Speaking as <span className="font-medium">{personaName}</span>
                </>
              ) : null}
            </span>
            {characterDeleted || isPrivate ? null : (
              <ContextReadout
                ctx={ctx}
                open={contextOpen}
                onClick={() => (contextOpen ? setContextOpen(false) : openContext())}
                className="ml-auto"
              />
            )}
          </div>
          {/* L5: the in-conversation AI disclosure. Outside the hint row on
              purpose — that row hides on phones, in zen and in image mode. */}
          <AiDisclosure className="mt-1.5" />
          </div>
        </div>

        {/* The right-hand slot (4e/10a, S2): memory, gallery or the character
            sheet, one at a time. Their
            desktop `absolute` boxes resolve against the wrapper above, so they
            start below the header; on mobile each takes the whole screen. */}
        {/* A private chat mounts neither panel: the Memory and Gallery doors say
            why they are off instead, and nothing here can reach their routes. */}
        {isPrivate ? null : (
          <>
        <MemoryDrawer
          chatRef={chatRef}
          characterRef={characterRef}
          open={memoryOpen}
          onClose={() => setOpenPanel(null)}
          refreshKey={memoryRefresh}
          lore={lore ?? null}
          loreError={loreError}
          onRetryLore={retryLore}
          onView={onMemoryView}
          initialView={memory}
        />
        <GalleryPanel
          open={openPanel === "gallery"}
          onClose={() => setOpenPanel(null)}
          characterName={characterName}
          characterRef={characterRef}
          cardArt={avatarPath}
          currentPortrait={portraitSrc}
          onUsePortrait={(src) => setPortraitOverride(src === avatarPath ? null : src)}
          onGenerate={image.visualize}
          onRegenerate={image.regenerate}
          studioHref={studioUrl(characterRef)}
          data={galleryData}
          openImageId={galleryImageId}
        />
          </>
        )}
        <CharacterSheet data={sheet} open={openPanel === "sheet"} onClose={() => setOpenPanel(null)} />
        </div>
      </section>

      {/* Desktop-only: select text in a reply → a floating "Remember this".
          Touch uses the long-press "Remember this" action instead. */}
      {!coarse && !isPrivate ? (
        <MemorySelectionToolbar scrollRef={scrollRef} onRemember={rememberText} />
      ) : null}
      {/* No message text in here, so the portal needs no ph-no-capture. */}
      <ConfirmDialog
        open={pendingDeleteFrom !== null}
        title="Delete from here?"
        description={(() => {
          const after = pendingDeleteFrom === null ? 0 : messages.length - pendingDeleteFrom - 1;
          return after > 0
            ? `This message and the ${after} after it are removed from the chat. This can’t be undone.`
            : "This message is removed from the chat. This can’t be undone.";
        })()}
        confirmLabel="Delete messages"
        destructive
        onConfirm={() => void confirmDeleteFrom()}
        onCancel={cancelDeleteFrom}
      />
      <ChatPublishModals
        info={publish}
        chatTitle={currentTitle}
        open={publishOpen}
        onClose={() => setPublishOpen(null)}
        privateMessages={isPrivate && priv.phase === "ready" ? messages : undefined}
        privateUndecryptable={isPrivate ? priv.undecryptable : undefined}
      />
      {pass.dialogs}
      <ModelPickerDialog
        open={connOpen}
        onClose={() => setConnOpen(false)}
        profiles={connection.profiles}
        activeProfileId={conn.profileId}
        activeSource={conn.source}
        activeModel={conn.model}
        initialFavorites={connection.favorites}
        initialRecents={connection.recents}
        onApplied={onConnectionApplied}
        privateChat={isPrivate}
      />
    </div>
  );
}
