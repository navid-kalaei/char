"use client";

// Chat composer image mode + the in-thread result card — image entry points
// 2a + 2c (docs/design_handoff_image_entry_points).
//
// The send bar is RETRAINED, never replaced: one tap on the permanent ✨ flips
// the same bar in place (the field refills with a prompt derived from the scene
// the thread is in, violet border + "✨ From this scene" tag; Send's seat
// becomes Generate, same size, still the one blue primary). Esc flips it back
// with the chat draft untouched. NOTHING navigates away — inside the room,
// generation happens in place; the studio is reached only through an explicit
// "Open in Studio ↗" link (audit P3). The filmstrip's ✨ tile, the gallery's
// Generate tile and its lightbox pill are DOORS to this same bar (`visualize` /
// `regenerate`), never a second generator: prompt, price, model and firing all
// stay here.
//
// The payoff lands where it was asked for: a centered system card in the thread,
// anchored after the message the user was reading. Images auto-save to the
// user's library (the API does that) WITH that anchor (chat + message index,
// migration 0096), so on reload the cards are rebuilt from the character's
// gallery list — the one the panel already fetches for the ▤ chip. A card is
// live state only while this session is rendering into it.
//
// Everything below the UI is the shared machinery: `useImageGeneration` (POST
// loop, rate brake, notices, wallet) and the studio's own settings pills.

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Download, Sparkles } from "lucide-react";
import { useLocalStorage } from "usehooks-ts";
import { Button } from "@/components/ui/button";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { Modal } from "@/components/ui/modal";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { imageDownloadName } from "@/lib/images/urls";
import {
  ImageRosterResponseSchema,
  type GenerateImageResponse,
  type GeneratedImageView,
  type PublicImageModel,
} from "@/lib/validators";
import { useGenerateWand } from "@/components/generate-wand";
import { ImageModelPicker } from "@/components/images/image-model-picker";
import {
  GenerationFailed,
  InsufficientBalance,
  SafetyRefused,
} from "@/components/images/image-states";
import { PendingImageTile } from "@/components/images/image-states";
import {
  ImageCountStepper,
  ImageModelChip,
  useImageCount,
} from "@/components/images/image-settings";
import { useImageGeneration } from "@/components/images/use-image-generation";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import type { Message } from "@/lib/chat/chat-message";
import { cn } from "@/lib/utils";
import { IMAGE_MODELS_API } from "@/lib/api-urls";
import { ReasonPopover } from "./private-chat-ui";

/** Always the tooltip, at every rung of the discoverability ladder. */
const TOOLTIP = "Generate an image";

/**
 * How many generations the user has fired, ever. Once it is non-zero the mobile
 * coach mark never returns — the icon has been used, not just seen. A teaching
 * counter, not a gate — localStorage is exactly the right amount of durability
 * for it (and a wiped one just re-teaches).
 */
const GEN_COUNT_KEY = "char.image.generations";

/**
 * Touch has no hover (so no tooltip), so the phone gets a ONE-TIME coach mark on
 * first chat-open instead. It dismisses on a tap anywhere and never returns once the
 * user has generated even once — at that point the icon has been used, not just
 * seen, which is a stronger teach than any label.
 */
const COACH_SEEN_KEY = "char.image.coachmark";

/** How many recent turns the scene prompt is derived from, and the cap on the
 *  excerpt handed to the task (its variable allows far more; a whole novel of
 *  backscroll would just dilute "the moment"). */
const SCENE_TURNS = 6;
const SCENE_CHARS = 6_000;

/** The last few turns as plain "Speaker: line" text — the moment, not the chat.
 *  Exported for its own test: this is what gets spent on a metered task. */
export function sceneFrom(messages: Message[], characterName: string, userName: string): string {
  const text = messages
    .filter((m) => !m.hidden && m.content.trim().length > 0)
    .slice(-SCENE_TURNS)
    .map((m) => `${m.role === "user" ? userName : characterName}: ${m.content.trim()}`)
    .join("\n\n");
  return text.length > SCENE_CHARS ? text.slice(-SCENE_CHARS) : text;
}

// ── the moment nudge (2b) ───────────────────────────────────────────────────
// "Fires only after scene-setting turns (location / outfit / action), max once
// per ~10 turns; ✕ snoozes the session."
//
// ponytail: a cue-word heuristic over the last character turn, not a model call
// — a nudge that costs an inference per turn is a nudge nobody would ship. The
// upgrade path is already in the product: the memory extractor writes a SCENE
// snapshot (location/outfit/present cast), so "the scene changed" is the real
// signal the day we want to spend a read per turn on it.
const SCENE_CUES = [
  // location / setting
  /\b(room|kitchen|bedroom|hallway|doorway|window|balcony|garden|street|café|cafe|bar|office|classroom|shower|bath|beach|forest|rooftop)\b/i,
  // light / weather / time — the other half of "where we are"
  /\b(sunlight|sunset|dusk|dawn|moonlight|candle ?light|lamplight|firelight|rain|snow|storm|fog|golden|shadows?)\b/i,
  // outfit
  /\b(dress|shirt|coat|jacket|cardigan|skirt|robe|uniform|towel|lingerie|heels|boots|sleeves?|collar|buttons?|zipper|barefoot|naked|undress(?:es|ed|ing)?)\b/i,
  // action / posture — the body doing something in that place
  /\b(leans?|leaning|kneels?|sits? down|stands? up|steps? (?:in|out|closer)|crosses|turns? (?:to|around)|pulls?|slips? (?:on|off|into)|reaches?|stretches?|curls? up|lies? (?:down|back))\b/i,
];
/** At least this many distinct cue families make a turn "scene-setting" —
 *  one alone matches almost any sentence with a noun in it. */
const CUES_REQUIRED = 2;
/** A one-liner is dialogue, not a scene. */
const SCENE_MIN_CHARS = 80;
/** Roughly ten turns between nudges (2b's throttle). */
const NUDGE_EVERY = 10;
/** Snoozing is per browsing SESSION, so it survives a reload but not a new tab. */
const SNOOZE_KEY = "char.image.nudge-snoozed";

/** Is this character turn setting a scene worth visualising? */
export function isSceneSetting(text: string): boolean {
  const t = text.trim();
  if (t.length < SCENE_MIN_CHARS) return false;
  return SCENE_CUES.filter((re) => re.test(t)).length >= CUES_REQUIRED;
}

const snoozeListeners = new Set<() => void>();

function subscribeSnooze(onChange: () => void) {
  snoozeListeners.add(onChange);
  return () => {
    snoozeListeners.delete(onChange);
  };
}

function readSnoozed(): boolean {
  try {
    return window.sessionStorage.getItem(SNOOZE_KEY) === "1";
  } catch {
    return false;
  }
}

/** SSR has no session — the server renders the un-snoozed state. */
const readSnoozedOnServer = () => false;

function snoozeNudge(): void {
  try {
    window.sessionStorage.setItem(SNOOZE_KEY, "1");
  } catch {
    /* storage blocked — the snooze lasts as long as the listeners do */
  }
  for (const l of snoozeListeners) l();
}

/** One press of Generate and everything it produced, as the thread shows it. */
interface Batch {
  key: string;
  /** The message index this card sits under — the moment it was asked for. */
  afterIndex: number;
  prompt: string;
  /** What the card renders — a live delivery or a stored gallery row, both
   *  reduced to the two fields a tile needs. */
  images: Pick<GenerateImageResponse, "id" | "hash" | "url" | "tileUrl" | "viewUrl">[];
  /**
   * How many of this press's generations are never arriving, and why. The
   * card owns this because the BAR does not: `notice` renders inside
   * `ImageModeBar`, and Esc (or the ✨) unmounts that — so a press for four
   * that returns three used to just have three tiles and say nothing at all.
   * A card missing a tile has to say it is missing one (rule 13).
   */
  failed: number;
  failMessage: string;
}

export interface ChatImageModeOptions {
  /** The character's humane SHORT ref — what the generate subject names (§10 A2). */
  characterRef: string;
  characterName: string;
  /** Card description — wand context beside the scene. */
  description: string;
  /** The person the user is speaking as, for the excerpt's speaker labels. */
  userName: string;
  /** THIS chat's humane ref — what every generation is anchored to. */
  chatRef: string;
  /** The character's gallery list (newest first). Rows anchored in this chat
   *  become result cards on reload; rows this session delivered are already
   *  in a live card and are skipped, so nothing renders twice. */
  galleryImages: GeneratedImageView[];
  messages: Message[];
  /** A delivered image joins the character's gallery — refresh its count/strip. */
  onGenerated: () => void;
  /** Generate was pressed: a new card just landed at the END of the thread.
   *  The panel follows it the way it follows a sent message. */
  onBatch: () => void;
  /** Set for a private chat: image mode can never open. The ✨ stays, disabled
   *  with this reason; the nudge, the last-reply action and "regenerate" are
   *  all inert, so nothing in the room can reach the image routes. */
  unavailableReason?: string;
}

export interface ChatImageMode {
  active: boolean;
  /** The "✨ Visualize this moment" pill, or null. Rendered by the chat panel at
   *  the END of the thread — in the flow, above the composer (2b). */
  nudge: React.ReactNode;
  /** Generations in flight right now — the filmstrip shows one arriving tile
   *  each (4a), the same count the result card renders. */
  pending: number;
  /** The composer's ✨ — rendered by the chat bar while NOT in image mode. */
  button: React.ReactNode;
  /** The whole flipped bar (✨ + field + Generate + settings), or null. */
  bar: React.ReactNode;
  /** Enter image mode from the thread itself — the last reply's ✨ action. Same
   *  door as the nudge pill, so it also spends this turn's nudge. */
  visualize: () => void;
  /** Enter image mode with THIS prompt in the field (a result card's Regenerate,
   *  the gallery lightbox's "Regenerate here"). A non-empty prompt means the
   *  wand does not auto-derive, so opening the bar this way spends nothing. */
  regenerate: (prompt: string) => void;
  /** Result cards anchored after this row; `last` also sweeps up any card whose
   *  anchor has since been truncated away by a delete-from-here. */
  cardsAfter: (index: number, last: boolean) => React.ReactNode[];
  /** Chat switch: the cards are anchored to THIS thread's message indexes, so
   *  they leave with it (the images themselves live in the gallery). */
  reset: () => void;
}

export function useChatImageMode({
  characterRef,
  characterName,
  description,
  userName,
  chatRef,
  galleryImages,
  messages,
  onGenerated,
  onBatch,
  unavailableReason,
}: ChatImageModeOptions): ChatImageMode {
  const [active, setActive] = useState(false);
  // Lifted out of the bar so escaping and re-entering doesn't spend another
  // metered derive on a prompt the user already has (the studio's rule).
  const [prompt, setPrompt] = useState("");
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [modelOpen, setModelOpen] = useState(false);
  // `initializeWithValue: false` everywhere localStorage feeds SSR-ed markup:
  // server + first client render see the default, the stored value lands after
  // hydration. Without it the coach mark flashes on hydration.
  const [generations, setGenerations] = useLocalStorage<number>(GEN_COUNT_KEY, 0, {
    initializeWithValue: false,
  });
  const [coachSeen, setCoachSeen] = useLocalStorage<boolean>(COACH_SEEN_KEY, false, {
    initializeWithValue: false,
  });
  const [count, bumpCount] = useImageCount();
  const coarse = useCoarsePointer();
  // Shown on the first chat-open only, and never once anything has been
  // generated — it teaches, then gets out of the way.
  const showCoachMark =
    !unavailableReason && coarse && !coachSeen && generations === 0 && !active;
  const dismissCoachMark = useCallback(() => setCoachSeen(true), [setCoachSeen]);
  // "Dismisses on tap-anywhere": the whole document, once.
  useEffect(() => {
    if (!showCoachMark) return;
    document.addEventListener("pointerdown", dismissCoachMark, { once: true });
    return () => document.removeEventListener("pointerdown", dismissCoachMark);
  }, [showCoachMark, dismissCoachMark]);
  const idPrefix = useId();
  /**
   * The batch key's counter. NOT `batches.length`: that is state, and state read
   * at call time is whatever the last commit left there — two Generate presses
   * inside one React batch both read the same length and mint the SAME key, so
   * the two cards share one identity (every delivery renders in both, the
   * pending count is doubled, and React sees duplicate keys). The same staleness
   * bites across a chat switch: `reset()` empties `batches`, the next batch
   * re-mints `…-0`, and a generation still in flight from the PREVIOUS chat
   * delivers into it. A monotonic per-mount counter has neither problem — a key
   * is never reused, so a late delivery has nowhere wrong to land.
   */
  const nextBatchKey = useRef(0);

  // The roster comes over the wire: the chat is a client surface with no server
  // component above it holding the catalog. An empty array is a real answer, a
  // failed load is NOT (rule 13) — `rosterError` keeps them apart.
  // Kept alive while a result card is on screen, not just while the bar is open:
  // its "Another" fires a generation with no bar, and a null key would drop the
  // roster — leaving `model` null and that button silently dead.
  const { data: roster, error: rosterError } = useApiQuery(
    active || batches.length > 0 ? IMAGE_MODELS_API : null,
    ImageRosterResponseSchema,
  );
  const models = useMemo(() => roster?.models ?? [], [roster]);
  const [pickedModel, setPickedModel] = useState<string | null>(null);
  const model: PublicImageModel | null =
    models.find((m) => m.id === pickedModel) ?? models[0] ?? null;

  const subject = useMemo(() => ({ characterRef: characterRef }), [characterRef]);
  const onDelivered = useCallback(
    (image: GenerateImageResponse, tag: string) => {
      setBatches((prev) =>
        prev.map((b) => (b.key === tag ? { ...b, images: [...b.images, image] } : b)),
      );
      onGenerated();
    },
    [onGenerated],
  );
  const clearFailed = useCallback((key: string) => {
    setBatches((prev) =>
      prev.map((b) => (b.key === key ? { ...b, failed: 0, failMessage: "" } : b)),
    );
  }, []);
  const onFailed = useCallback((tag: string, failMessage: string) => {
    setBatches((prev) =>
      prev.map((b) => (b.key === tag ? { ...b, failed: b.failed + 1, failMessage } : b)),
    );
  }, []);
  const gen = useImageGeneration(subject, onDelivered, onFailed);

  const scene = useMemo(
    () => sceneFrom(messages, characterName, userName),
    [messages, characterName, userName],
  );

  // Pre-emptive only when the balance is KNOWN (rule 13): unknown must never
  // disable Generate — the server re-checks and answers 402.
  const cantAfford =
    model != null &&
    gen.availableMicro != null &&
    gen.availableMicro < model.priceMicroPerImage * count;
  const showInsufficient = gen.notice === "insufficient" || cantAfford;

  /** Fire one press worth of generations into a card. False when nothing
   *  fired (no model loaded yet) — the caller must not clear state on a no-op. */
  const fire = useCallback(
    (text: string, batchKey: string, afterIndex: number, howMany = count): boolean => {
      if (!model) return false;
      setGenerations((n) => n + 1);
      gen.generate(text, model, howMany, batchKey, { chatRef, afterIndex });
      return true;
    },
    [model, count, gen, setGenerations, chatRef],
  );

  const startBatch = useCallback(
    (text: string) => {
      const key = `${idPrefix}-${nextBatchKey.current++}`;
      const afterIndex = messages.length - 1;
      setBatches((prev) => [
        ...prev,
        { key, afterIndex, prompt: text, images: [], failed: 0, failMessage: "" },
      ]);
      fire(text, key, afterIndex);
      // Generate is Send: the prompt leaves the field and lands in the thread
      // (the card carries it — "Edit prompt" brings it back, "Another" repeats
      // it). Leaving the bar open with the prompt still in it read as "nothing
      // was sent". `prompt` itself is kept, so re-entering spends no derive.
      setActive(false);
      onBatch();
    },
    [idPrefix, messages.length, fire, onBatch],
  );

  const exit = useCallback(() => setActive(false), []);

  // The nudge: a violet pill in the THREAD FLOW above the composer — never a
  // toast, because it is about the moment you are reading, not about the app.
  // Read through useSyncExternalStore, not an effect: SSR renders the
  // un-snoozed state, the stored value lands on the first client render, and a
  // ✕ in one mount reaches every other one in the tab for free.
  const snoozed = useSyncExternalStore(subscribeSnooze, readSnoozed, readSnoozedOnServer);
  const [nudgedAt, setNudgedAt] = useState(-Infinity);
  const last = messages[messages.length - 1];
  const nudgeIndex = messages.length - 1;
  const nudgeVisible =
    !unavailableReason &&
    !active &&
    !snoozed &&
    last?.role === "character" &&
    !last.hidden &&
    isSceneSetting(last.content) &&
    // Either never nudged, or ~10 turns have passed since the last one.
    nudgeIndex - nudgedAt >= NUDGE_EVERY;

  // "Pre-filled with THAT moment": the scene excerpt already ends on this turn,
  // so entering image mode derives from exactly it.
  const visualize = useCallback(() => {
    if (unavailableReason) return;
    setNudgedAt(nudgeIndex);
    setCoachSeen(true);
    setActive(true);
  }, [nudgeIndex, setCoachSeen, unavailableReason]);

  const regenerate = useCallback(
    (text: string) => {
      if (unavailableReason) return;
      setPrompt(text);
      setSuggestion(null); // it's the user's prompt now — blue field, no tag
      setActive(true);
    },
    [unavailableReason],
  );

  const nudge = nudgeVisible ? (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={visualize}
        className="inline-flex items-center gap-1.5 rounded-full border border-remix/50 bg-remix/15 px-3.5 py-[7px] text-[11.5px] font-semibold text-remix transition-colors hover:bg-remix/25 pointer-coarse:min-h-11"
      >
        <Sparkles className="size-3" aria-hidden />
        Visualize this moment
      </button>
      <button
        type="button"
        onClick={() => {
          setNudgedAt(nudgeIndex);
          snoozeNudge();
        }}
        aria-label="Not now — hide these suggestions"
        className="flex size-6 items-center justify-center rounded-full text-[11px] text-muted-foreground transition-colors hover:text-foreground pointer-coarse:size-11"
      >
        ✕
      </button>
    </div>
  ) : null;

  // Esc returns to chat — the chat draft was never touched, so it's still there.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !modelOpen) exit();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active, modelOpen, exit]);

  const button = (
    <ImageModeButton
      active={false}
      disabledReason={unavailableReason}
      coachMark={showCoachMark}
      className="pointer-fine:size-9"
      onClick={() => {
        setCoachSeen(true);
        setActive(true);
      }}
    />
  );

  const bar = active ? (
    <ImageModeBar
      chatRef={chatRef}
      characterName={characterName}
      description={description}
      scene={scene}
      model={model}
      models={models}
      rosterError={!!rosterError}
      rosterLoading={roster === undefined && rosterError == null}
      prompt={prompt}
      onPromptChange={setPrompt}
      suggestion={suggestion}
      onSuggestion={(text) => {
        setSuggestion(text);
        setPrompt(text);
      }}
      count={count}
      onBumpCount={(d) => {
        bumpCount(d);
        if (gen.notice === "insufficient") gen.setNotice("idle");
      }}
      notice={gen.notice}
      message={gen.message}
      onDismissNotice={() => gen.setNotice("idle")}
      showInsufficient={showInsufficient}
      availableMicro={gen.availableMicro}
      onInsufficient={() => gen.setNotice("insufficient")}
      onOpenModel={() => setModelOpen(true)}
      onGenerate={() => startBatch(prompt)}
      onExit={exit}
    />
  ) : null;

  const cardFor = (b: Batch) => (
    <ImageResultCard
      key={b.key}
      batch={b}
      pending={gen.pending[b.key] ?? 0}
      characterName={characterName}
      canGenerate={model !== null}
      onAnother={() => fire(b.prompt, b.key, b.afterIndex)}
      onRetryFailed={() => {
        // Audit CH-L1: fire FIRST, clear only if it fired — with the roster
        // still loading (or errored) the tap used to erase the "n didn't
        // arrive" notice and buy nothing.
        if (fire(b.prompt, b.key, b.afterIndex, b.failed)) clearFailed(b.key);
      }}
      onDismissFailed={() => clearFailed(b.key)}
      onRegenerate={() => regenerate(b.prompt)}
    />
  );

  // The cards a reload rebuilds: this chat's anchored gallery rows, one card
  // per (message, prompt) — a press is one prompt under one message, so two
  // presses with different prompts stay two cards. A row a live card already
  // holds is skipped (it lands in the gallery list on the refetch a delivery
  // triggers, and would otherwise show twice). Oldest first within a card,
  // the order they arrived; the live card for the same press, if any, is
  // rendered first because it was pressed in this session.
  const liveIds = new Set(batches.flatMap((b) => b.images.map((i) => i.id)));
  const stored: Batch[] = [];
  const storedByKey = new Map<string, Batch>();
  for (const img of [...galleryImages].reverse()) {
    if (img.anchor?.chatRef !== chatRef || liveIds.has(img.id)) continue;
    const prompt = img.prompt ?? "";
    const key = `stored-${img.anchor.afterIndex}-${prompt}`;
    let b = storedByKey.get(key);
    if (!b) {
      b = { key, afterIndex: img.anchor.afterIndex, prompt, images: [], failed: 0, failMessage: "" };
      storedByKey.set(key, b);
      stored.push(b);
    }
    b.images.push({ id: img.id, hash: img.hash, url: img.url, tileUrl: img.tileUrl, viewUrl: img.viewUrl });
  }
  // A stored card's "Another" delivers into a key no live card owns — fine:
  // the delivery refetches the gallery, and the new row joins this card.
  const cards = [...stored, ...batches];

  const cardsAfter = (index: number, last: boolean) =>
    cards
      .filter((b) => b.afterIndex === index || (last && b.afterIndex > index))
      .map(cardFor);

  const pendingTotal = Object.values(gen.pending).reduce((a, b) => a + b, 0);

  return {
    active,
    nudge,
    visualize,
    regenerate,
    pending: pendingTotal,
    button,
    bar: (
      <>
        {bar}
        {modelOpen ? (
          <Modal open title="Choose a model" onClose={() => setModelOpen(false)} className="sm:max-w-md">
            <ImageModelPicker
              models={models}
              value={model?.id ?? null}
              onChange={(id) => {
                setPickedModel(id);
                setModelOpen(false);
              }}
            />
          </Modal>
        ) : null}
      </>
    ),
    cardsAfter,
    reset: () => {
      setActive(false);
      setPrompt("");
      setSuggestion(null);
      setBatches([]);
      setNudgedAt(-Infinity);
    },
  };
}

/**
 * The permanent ✨ left of the field. A quiet ghost circle in Send's geometry —
 * icon-only, muted until hover, so the row reads tool · field · primary Send
 * the way every mainstream composer does. It never competes with Send for
 * "primary": violet arrives only on hover and in the pressed (image-mode)
 * state. Discoverability is the tooltip, the one-time mobile coach mark, and
 * the portrait rail's labeled "Make image" tile — not a label in this seat.
 */
export function ImageModeButton({
  active,
  coachMark = false,
  onClick,
  className,
  disabledReason,
}: {
  /** Private chat: dimmed, `aria-disabled`, and the reason on hover and tap. */
  disabledReason?: string;
  /** In image mode: the button is the filled state, and tapping it flips back. */
  active: boolean;
  /** The one-time mobile coach mark sits above this button. */
  coachMark?: boolean;
  onClick: () => void;
  /** Seat overrides — the chat composer shrinks it to 36px with a mouse. */
  className?: string;
}) {
  if (disabledReason) {
    return (
      <span className="relative flex-none">
        <ReasonPopover reason={disabledReason}>
          <button
            type="button"
            aria-label={TOOLTIP}
            className={cn(
              "flex size-11 flex-none items-center justify-center rounded-full text-muted-foreground",
              className,
            )}
          >
            <Sparkles className="size-[18px]" aria-hidden />
          </button>
        </ReasonPopover>
      </span>
    );
  }
  return (
    <span className="relative flex-none">
      {coachMark ? (
        <span
          role="status"
          className="absolute bottom-[52px] left-0 z-20 whitespace-nowrap rounded-9 border border-remix/50 bg-remix-deep px-2.5 py-[7px] text-[10.5px] font-semibold text-white shadow-xl shadow-black/50"
        >
          Make an image of this scene
          <span
            aria-hidden
            className="absolute -bottom-[5px] left-4 size-2 rotate-45 border-b border-r border-remix/50 bg-remix-deep"
          />
        </span>
      ) : null}
      <button
        type="button"
        onClick={onClick}
        title={TOOLTIP}
        aria-label={TOOLTIP}
        aria-pressed={active}
        className={cn(
          "flex size-11 flex-none items-center justify-center rounded-full transition-colors",
          className,
          active
            ? "bg-remix text-white"
            : "text-muted-foreground hover:bg-remix/10 hover:text-remix",
        )}
      >
        <Sparkles className="size-[18px]" aria-hidden />
      </button>
    </span>
  );
}

/** The flipped send bar (2a). */
function ImageModeBar({
  chatRef,
  characterName,
  description,
  scene,
  model,
  models,
  rosterError,
  rosterLoading,
  prompt,
  onPromptChange,
  suggestion,
  onSuggestion,
  count,
  onBumpCount,
  notice,
  message,
  onDismissNotice,
  showInsufficient,
  availableMicro,
  onInsufficient,
  onOpenModel,
  onGenerate,
  onExit,
}: {
  /** The room's chat — rides on every scene→prompt request. */
  chatRef: string;
  characterName: string;
  description: string;
  scene: string;
  model: PublicImageModel | null;
  models: PublicImageModel[];
  rosterError: boolean;
  rosterLoading: boolean;
  prompt: string;
  onPromptChange: (v: string) => void;
  suggestion: string | null;
  onSuggestion: (text: string) => void;
  count: number;
  onBumpCount: (delta: number) => void;
  notice: "idle" | "failed" | "refused" | "insufficient";
  message: string;
  onDismissNotice: () => void;
  showInsufficient: boolean;
  availableMicro: number | null;
  /** The wand's 402 hands off to the bar's own balance gate (the studio's OQ 29
   *  rule): ONE shortfall banner with ONE Top up, never a second wand banner. */
  onInsufficient: () => void;
  onOpenModel: () => void;
  onGenerate: () => void;
  onExit: () => void;
}) {
  const edited = suggestion !== null && prompt.trim() !== suggestion.trim();
  const [deriving, setDeriving] = useState(false);
  const onDerivingChange = useCallback((v: boolean) => setDeriving(v), []);

  const wandVariables = useMemo(
    () => ({
      name: characterName,
      description,
      scene,
      prompt_format: model?.promptFormat ?? "booru",
      hint_tag: model?.hintTag ?? "",
    }),
    [characterName, description, scene, model],
  );

  const { trigger: wandTrigger, panel: wandPanel, recordOutcome } = useGenerateWand({
    task: "image_prompt_from_scene",
    variables: wandVariables,
    chatRef,
    label: "Suggest a prompt",
    variant: "inline",
    onAccept: onSuggestion,
    onGeneratingChange: onDerivingChange,
    onInsufficient,
    // The whole point of 2a: the bar arrives carrying the moment. Entering image
    // mode IS the tap, so this one auto-derive is the user's own request — and
    // it only fires on a fresh entry, because the prompt is lifted above this
    // component and a re-entry arrives already filled.
    autoStart: prompt.trim().length === 0,
    fillOnResult: true,
    // Only ever asks when there is something to lose.
    confirmRegenerate: edited,
    disabledHint: !model
      ? "Choose a model first"
      : scene.trim().length === 0
        ? "Say something first"
        : undefined,
  });

  const derivingEmpty = deriving && prompt.length === 0;
  const disabled = deriving || !model || prompt.trim().length === 0 || showInsufficient;

  const generate = () => {
    if (disabled) return;
    // The prompt is being SPENT on — this is where the run-log outcome is honest.
    recordOutcome(edited ? "edited" : "accepted", prompt);
    onGenerate();
  };

  return (
    <div className="flex flex-col gap-2.5">
      {rosterError ? (
        <p role="alert" className="text-xs text-destructive">
          Couldn’t load the image models. Try again in a moment.
        </p>
      ) : null}
      {!rosterError && !rosterLoading && models.length === 0 ? (
        <p role="status" className="text-xs text-muted-foreground">
          Image generation isn’t available on this instance yet.
        </p>
      ) : null}
      {/* No `failed` banner here. A failure belongs to the PRESS that bought it,
          and the result card renders it (`Batch.failed`) — it can say how many
          are missing, its Try again re-buys exactly those, and it is still there
          after Esc closes this bar. A second copy in the bar was the same news
          twice, in vaguer words. `refused` and `insufficient` stay: those are
          about the prompt in this field and the wallet behind this button. */}
      {notice === "refused" ? (
        <SafetyRefused reason={message} prompt={prompt} onDismiss={onDismissNotice} />
      ) : null}
      {wandPanel}

      {/* Row 1 — ✨ · field · Generate, in Send's exact seat. */}
      <div className="flex items-end gap-2">
        <ImageModeButton active onClick={onExit} />
        <div
          className={cn(
            // py-[9px]: 9 + min-h-6 content (24) + 9 + 2px border = 44px — the
            // single-line field must equal the h-11 ✨/Generate seats beside it.
            "relative flex min-w-0 flex-1 items-end gap-2 rounded-lg border bg-background px-3 py-[9px] text-sm leading-relaxed transition-colors focus-within:border-primary/55",
            // Violet = the wand's words, blue = the user's own.
            suggestion !== null && !edited && "border-remix/40 bg-remix/[0.05]",
            (edited || suggestion === null) && prompt.trim().length > 0 && "border-primary/55",
          )}
        >
          {suggestion !== null && !edited ? (
            <span className="absolute -top-2 left-3 rounded-5 border border-remix/40 bg-remix-deep px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wide text-white">
              ✨ From this scene
            </span>
          ) : null}
          {derivingEmpty ? (
            <span role="status" aria-live="polite" className="flex min-h-6 items-center gap-2.5">
              <span
                aria-hidden
                className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-accent border-t-remix"
              />
              <span className="text-[11.5px] text-muted-foreground">
                writing a prompt from this scene…
              </span>
            </span>
          ) : (
            <textarea
              value={prompt}
              onChange={(e) => onPromptChange(e.target.value)}
              readOnly={deriving}
              rows={1}
              autoFocus
              aria-label="Image prompt"
              placeholder="Describe the image you want…"
              className="field-sizing-content max-h-40 min-h-6 w-full resize-none bg-transparent leading-relaxed outline-none placeholder:text-muted-foreground/60 max-sm:text-base/6"
            />
          )}
          {prompt.trim().length === 0 && !derivingEmpty ? (
            <span className="flex-none">{wandTrigger}</span>
          ) : null}
        </div>
        {/* Send's seat, same size — and still the ONE blue primary here. */}
        <Button
          type="button"
          onClick={generate}
          disabled={disabled}
          aria-label="Generate"
          className="h-11 w-11 shrink-0 rounded-full p-0 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 sm:w-auto sm:rounded-md sm:px-4"
        >
          <span className="sm:hidden" aria-hidden>
            ✦
          </span>
          <span className="hidden sm:inline">Generate</span>
        </Button>
      </div>

      {/* Row 2 — the studio's pills, or the amber shortfall in their place (the
          stepper AND model chip ride the banner so dropping the count back to
          affordable — or switching to a cheaper model — stays one tap away). */}
      {showInsufficient && model ? (
        <InsufficientBalance
          count={count}
          priceMicro={model.priceMicroPerImage}
          availableMicro={availableMicro}
        >
          <ImageModelChip model={model} onClick={onOpenModel} />
          <ImageCountStepper count={count} onBump={onBumpCount} />
        </InsufficientBalance>
      ) : (
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Model on the LEFT — it must not sit directly under Generate, where a
              mis-tap on the seat above changes what a press buys. */}
          {model ? <ImageModelChip model={model} onClick={onOpenModel} /> : null}
          <span className="ml-auto flex flex-wrap items-center gap-2.5">
            {prompt.trim().length > 0 ? <span className="flex-none">{wandTrigger}</span> : null}
            <ImageCountStepper count={count} onBump={onBumpCount} />
          </span>
        </div>
      )}
    </div>
  );
}

// Columns = min(tile count, 4), capped at 2 below `sm` so tiles stay
// readable on a phone. Static strings — Tailwind v4 can't scan `grid-cols-${n}`.
const GRID_COLS_CLASS: Record<number, string> = {
  1: "grid grid-cols-1 gap-2",
  2: "grid grid-cols-2 gap-2",
  3: "grid grid-cols-2 gap-2 sm:grid-cols-3",
  4: "grid grid-cols-2 gap-2 sm:grid-cols-4",
};

/** The payoff, centered in the thread (2c). */
function ImageResultCard({
  batch,
  pending,
  characterName,
  canGenerate,
  onAnother,
  onRegenerate,
  onRetryFailed,
  onDismissFailed,
}: {
  batch: Batch;
  pending: number;
  characterName: string;
  /** The model roster is loaded — otherwise "Another" has nothing to fire. */
  canGenerate: boolean;
  onAnother: () => void;
  onRegenerate: () => void;
  /** Re-fire exactly the generations that never arrived — not another full press. */
  onRetryFailed: () => void;
  /** Accept the short batch: clear the notice without spending again. */
  onDismissFailed: () => void;
}) {
  // A tile has ONE job: open the viewer. There is no "selected image" here —
  // Regenerate and Another both act on the batch's PROMPT, and Download is
  // per-image, so it lives in the viewer where the image actually is. A
  // selection ring would promise a choice that changes nothing.
  const [viewIdx, setViewIdx] = useState<number | null>(null);
  const viewing = viewIdx !== null ? batch.images[viewIdx] : undefined;
  const cycle = (delta: number) =>
    setViewIdx((i) =>
      i === null || batch.images.length === 0
        ? i
        : (i + delta + batch.images.length) % batch.images.length,
    );
  const action =
    "text-[10.5px] text-foreground/80 transition-colors hover:text-foreground touch-zone pointer-coarse:px-1";
  const tileCount = batch.images.length + pending;
  const columns = Math.min(tileCount, 4) || 1;
  return (
    <div
      role="group"
      aria-label={`Generated images of ${characterName}`}
      className={cn(
        "mx-auto flex w-full flex-col gap-2",
        // A lone tile shouldn't stretch to the transcript's full width.
        columns === 1 && "max-w-[330px]",
      )}
    >
      <div className={GRID_COLS_CLASS[columns] ?? "grid grid-cols-1 gap-2"}>
        {batch.images.map((img, i) => (
          <button
            key={img.id}
            type="button"
            onClick={() => setViewIdx(i)}
            aria-label={`View image ${i + 1} of ${batch.images.length}`}
            className="aspect-[3/4] overflow-hidden rounded-11 border bg-muted/30 transition-opacity hover:opacity-90"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash>
                is an authorizing route, not an optimizable static asset. */}
            <img src={img.tileUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
          </button>
        ))}
        {Array.from({ length: pending }, (_, i) => (
          <PendingImageTile key={`pending-${i}`} />
        ))}
      </div>

      {/* The shortfall, on the card that is short. Held until the batch has
          settled, so a card mid-render doesn't announce a gap it is still
          filling — and shown here rather than in the bar because the bar is
          gone the moment the user presses Esc (rule 13). */}
      {batch.failed > 0 && pending === 0 ? (
        <GenerationFailed
          message={`${batch.failed} of ${batch.images.length + batch.failed} didn${"\u2019"}t arrive. ${batch.failMessage}`}
          onRetry={onRetryFailed}
          onDismiss={onDismissFailed}
        />
      ) : null}

      {/* Both act on the batch's prompt, so neither waits on an image landing —
          they stay reachable while the tiles are still rendering. */}
      <div className="flex flex-wrap items-center gap-3">
        {/* Not "Regenerate" — that is what Another does. This one hands the
            prompt back to the composer to CHANGE before spending again. */}
        <button type="button" onClick={onRegenerate} className={action}>
          ✎ Edit prompt
        </button>
        <button
          type="button"
          onClick={onAnother}
          disabled={!canGenerate}
          className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-remix/40 bg-remix/10 px-3 py-1.5 text-[10.5px] font-semibold text-remix transition-colors hover:bg-remix/20 disabled:opacity-50 pointer-coarse:min-h-9"
        >
          <Sparkles className="size-3" aria-hidden />
          Another
        </button>
      </div>

      {viewing ? (
        <ImageLightbox
          src={viewing.viewUrl}
          alt={`Generated image of ${characterName}`}
          open
          onClose={() => setViewIdx(null)}
          nav={
            batch.images.length > 1 && viewIdx !== null
              ? {
                  index: viewIdx,
                  urls: batch.images.map((img) => img.viewUrl),
                  onSelect: setViewIdx,
                }
              : undefined
          }
          action={
            <a
              href={viewing.url}
              download={imageDownloadName(characterName, viewing.hash)}
              className="inline-flex min-h-11 items-center gap-2 rounded-full border border-border/80 bg-background/85 px-4 text-xs font-medium text-foreground transition-colors hover:bg-background"
            >
              <Download className="size-3.5" aria-hidden />
              Download
            </a>
          }
        />
      ) : null}
    </div>
  );
}
