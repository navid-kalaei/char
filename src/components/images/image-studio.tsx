"use client";

// The image generation studio (community slice 2c, relaid to Hi-Fi v2 —
// docs/design_handoff_image_studio/README.md).
//
// ONE component serves both surfaces, because they are the same studio at two
// scales, not two designs:
//   • the full-page studio (`/characters/[id]/images`) — a canvas-first,
//     chat-parity stack: viewer band → filmstrip → docked composer, top to
//     bottom, nothing beside anything. The image is the hero; the composer is
//     the chat bar, retrained.
//   • the inline avatar modal's generate tab (`compact`) — the pre-Hi-Fi
//     stacked form (model row, prompt, priced Generate, one result action),
//     deliberately untouched by the redesign.
//
// Generation is always rooted in a SUBJECT — a character or a persona, never a
// blank canvas (§10.2). The subject is a prop, so this component never has to
// ask who it's generating for, and can't be pointed at something the user
// doesn't own (the server re-resolves the id under the session anyway).
//
// Money speaks in exactly two places on the page: the model chip's green price,
// and the amber shortfall banner. No wallet readout anywhere (owner call).
//
// The ✨ wand is a METERED task and runs only on the user's tap — never on page
// load. (`compact` keeps its pre-existing auto-derive: the avatar modal opens on
// an explicit "generate an avatar" intent, which is the tap.) The field's BORDER
// carries the wand state: violet + "✨ Suggested" tag while the text is the
// wand's, primary once the user types over it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { z } from "zod";
import { useLocalStorage } from "usehooks-ts";
import { ChevronLeft, ChevronRight, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { Modal } from "@/components/ui/modal";
import { Textarea } from "@/components/ui/textarea";
import { apiSend, ApiError } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import {
  BalanceResponseSchema,
  GenerateImageResponseSchema,
  ImageListResponseSchema,
  type GenerateImageResponse,
  type GeneratedImageView,
  type PublicImageModel,
} from "@/lib/validators";
import {
  imageListKey,
  ImageFilmstrip,
  ImageGridView,
  PendingImageTile,
} from "@/components/images/image-library";
import { useGenerateWand } from "@/components/generate-wand";
import {
  ImageModelPicker,
  CollapsedImageModel,
  FIELD_LABEL,
} from "@/components/images/image-model-picker";
import {
  GenerationFailed,
  GenerationProgress,
  InsufficientBalance,
  SafetyRefused,
} from "@/components/images/image-states";
import { usdFromMicro } from "@/components/images/price";
import { PublishImageButton, PublishImagesModal } from "@/components/community/publish-image";
import { cn } from "@/lib/utils";

/** What a generation is rooted in. The wand variables come straight off it, so a
 *  caller supplies real card/persona text once and the studio never re-fetches. */
export type StudioSubject =
  | {
      kind: "character";
      lineageId: string;
      name: string;
      description: string;
      personality: string;
      tags: string;
    }
  | { kind: "persona"; personaId: string; name: string; description: string };

/** "single-select model, last choice remembered" (§01). `useLocalStorage`
 *  already owns the SSR/hydration dance and the private-mode failure, so this is a
 *  key, not a storage layer.
 *
 *  The stored value is untrusted (rule 4) and validated by MEMBERSHIP — it counts
 *  only if it names a model in the live roster. That is stricter than a type check
 *  and also handles the real case: a model that was retired since the last visit. */
const LAST_MODEL_KEY = "char.image.model";

/** The count stepper's last value, remembered beside the model. Untrusted like
 *  the model key: validated by RANGE, so a garbage value falls back to the
 *  default instead of buying 0 or 400 images. */
const LAST_COUNT_KEY = "char.image.count";
const COUNT_MIN = 1;
const COUNT_MAX = 10;
const COUNT_DEFAULT = 2;
function clampCount(raw: unknown): number {
  const n = typeof raw === "number" ? Math.round(raw) : NaN;
  if (!Number.isFinite(n)) return COUNT_DEFAULT;
  return Math.min(COUNT_MAX, Math.max(COUNT_MIN, n));
}

/** The money/safety notices. Generation itself is not a phase any more — it is a
 *  COUNT (`inflight`), because Generate stays live during a generation and every
 *  extra press queues more requests with their own skeleton tiles. */
type Notice = "idle" | "failed" | "refused" | "insufficient";

/** A queued generation that trips the per-user rate brake waits out the server's
 *  Retry-After and resumes — that is what makes "queue `count` requests" honest
 *  past the per-minute limit. Only up to this ceiling: a minute-window 429 is a
 *  short wait, a day-window one (hours) surfaces as the failure it is. */
const RETRY_MAX_SEC = 120;
const RateLimitedBodySchema = z.object({ retryAfterSec: z.number().positive() });

/** What the result view and its actions need from an image — satisfied both by a
 *  fresh generation response and by a library row, so the viewer can walk the
 *  whole library, not just this session's results. */
export type StudioImage = Pick<GenerateImageResponse, "id" | "hash" | "url" | "explicit">;

/** Always-visible glass chip ON the artwork (Hi-Fi v2: dim, never hide). */
const GLASS_PILL =
  "inline-flex items-center gap-1 rounded-full border border-white/15 bg-black/55 px-3 py-1.5 text-xs font-semibold text-white opacity-90 backdrop-blur-sm transition-all hover:bg-black/70 hover:opacity-100 focus-visible:opacity-100 disabled:opacity-60";

/** The composer's settings-row chip (model, stepper cells). */
const SETTINGS_CHIP =
  "inline-flex h-9 flex-none items-center gap-1 rounded-full border bg-card px-4 text-xs font-medium text-foreground/85 transition-colors hover:border-primary/30 max-sm:h-8 max-sm:px-3";

export interface ImageStudioProps {
  subject: StudioSubject;
  /** Enabled roster. Empty is a REAL answer ("no models configured"); a failed
   *  load is the caller's to distinguish (rule 13) — see `rosterError`. */
  models: PublicImageModel[];
  /** Set when the roster couldn't be loaded, so the studio says "couldn't load"
   *  instead of "nothing available". */
  rosterError?: boolean;
  /** Modal scale: collapsed model row, tighter progress, one result action. */
  compact?: boolean;
  /** Pre-load the field + model (the library's "reuse this prompt"). */
  initialPrompt?: string;
  initialModelId?: string;
  /** Fired after every delivered image, so a caller (the avatar modal's pick
   *  tab) can refresh its own list. */
  onGenerated?: (image: GenerateImageResponse) => void;
  /**
   * Modal mode: the result collapses to this ONE action ("Use as avatar"), which
   * applies it and returns to whatever flow was interrupted. When absent the
   * result shows the full page action set.
   */
  onUse?: (image: StudioImage) => void | Promise<void>;
  /** Page mode: "Set avatar" on the viewer + batch bar. Absent ⇒ not shown. */
  onSetAsAvatar?: (image: StudioImage) => void | Promise<void>;
  /**
   * Slice 5c: mount the Publish action on the viewer (§02 "Result · character is
   * public"). Absent ⇒ no publish affordance at all (the avatar modal, the
   * persona studio). Present with `characterPublic: false` ⇒ the button is SHOWN
   * and explains the gate — "publish the character first" is a fix the user can
   * act on, and a vanished control teaches nothing.
   */
  publish?: { characterPublic: boolean; characterUrl?: string };
}

export function ImageStudio({
  subject,
  models,
  rosterError = false,
  compact = false,
  initialPrompt,
  initialModelId,
  onGenerated,
  onUse,
  onSetAsAvatar,
  publish,
}: ImageStudioProps) {
  // Selection precedence, DERIVED (no restore effect, so no cascading render):
  // an explicit request (reuse-this-prompt) → this session's pick → the
  // remembered one, if it is still in the roster → the first model.
  const [remembered, setRemembered] = useLocalStorage(LAST_MODEL_KEY, "");
  // Membership-validated like `remembered`: a reused image's model may have left
  // the roster since it was generated, and honoring it would dead-end Generate.
  const [picked, setPicked] = useState<string | null>(
    initialModelId != null && models.some((m) => m.id === initialModelId) ? initialModelId : null,
  );
  const modelId =
    picked ?? (models.some((m) => m.id === remembered) ? remembered : (models[0]?.id ?? null));
  const [pickerOpen, setPickerOpen] = useState(!compact); // compact's inline picker
  const [modelOpen, setModelOpen] = useState(false); // the page's model-chip modal
  const [prompt, setPrompt] = useState(initialPrompt ?? "");
  const [notice, setNotice] = useState<Notice>("idle");
  const [inflight, setInflight] = useState(0);
  const [result, setResult] = useState<GenerateImageResponse | null>(null);
  const [message, setMessage] = useState("");
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  // How many images one press buys (page scale only — the modal generates one).
  const [storedCount, setStoredCount] = useLocalStorage<number>(LAST_COUNT_KEY, COUNT_DEFAULT);
  const count = compact ? 1 : clampCount(storedCount);
  const bumpCount = useCallback(
    (delta: number) => {
      setStoredCount((c) => clampCount(clampCount(c) + delta));
      // A server 402 pins the notice; changing the count changes the math, so
      // let the derived `cantAfford` gate re-decide instead of a stale banner.
      setNotice((n) => (n === "insufficient" ? "idle" : n));
    },
    [setStoredCount],
  );

  // The last text the wand produced. `prompt !== suggestion` is the whole
  // "Suggested vs. Edited" distinction — no extra state to keep in sync.
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const edited = suggestion !== null && prompt.trim() !== suggestion.trim();

  const model = useMemo(() => models.find((m) => m.id === modelId) ?? null, [models, modelId]);

  const { data: balance, mutate: refreshBalance } = useApiQuery(
    "/api/billing/balance",
    BalanceResponseSchema,
    { revalidateOnFocus: false },
  );
  const availableMicro = balance?.availableMicro ?? null;
  // Pre-emptive only when we actually KNOW the balance. An unknown balance must
  // not disable the button (rule 13): the server re-checks and answers 402.
  const cantAfford =
    model != null && availableMicro != null && availableMicro < model.priceMicroPerImage * count;

  // The subject's library, newest first — the SAME SWR key as the filmstrip, so
  // the strip costs no extra request. The viewer is a WINDOW onto this list:
  // first visit shows the latest image, arrows walk it. Not in the avatar modal
  // (`onUse`), whose generate tab starts at the form — the "Pick from existing"
  // tab is where old images live there.
  const listKey = onUse
    ? null
    : imageListKey(
        subject.kind === "character"
          ? { kind: "character", lineageId: subject.lineageId }
          : { kind: "persona", personaId: subject.personaId },
      );
  const {
    data: library,
    error: libraryError,
    mutate: mutateLibrary,
  } = useApiQuery(listKey, ImageListResponseSchema, {
    revalidateOnFocus: false,
  });
  const images = useMemo(() => library?.images ?? [], [library]);
  // The image the viewer has navigated to. null = "the latest" (also the first-
  // visit state), which keeps following new arrivals without extra bookkeeping.
  const [viewId, setViewId] = useState<string | null>(null);
  // Tap/click on the inline image opens it full size (ImageLightbox — which
  // also owns the touch swipe between images and the ← → keys).
  const [lightboxOpen, setLightboxOpen] = useState(false);

  // ── grid mode + implicit multi-select (page scale) ────────────────────────
  const [view, setView] = useState<"viewer" | "grid">("viewer");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchPublish, setBatchPublish] = useState<GeneratedImageView[] | null>(null);
  const selectedImages = useMemo(
    () => images.filter((i) => selected.has(i.id)),
    [images, selected],
  );

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Esc dismisses the selection first, then leaves the grid — no Done button.
  useEffect(() => {
    if (compact) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (selected.size > 0) setSelected(new Set());
      else if (view === "grid") setView("viewer");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [compact, selected.size, view]);

  const chooseModel = useCallback(
    (id: string) => {
      setPicked(id);
      setRemembered(id);
      setPickerOpen(false);
      setModelOpen(false);
    },
    [setRemembered],
  );

  // ── the derivation wand ───────────────────────────────────────────────────
  const wandVariables = useMemo(
    () =>
      subject.kind === "character"
        ? {
            name: subject.name,
            description: subject.description,
            personality: subject.personality,
            tags: subject.tags,
            prompt_format: model?.promptFormat ?? "booru",
            hint_tag: model?.hintTag ?? "",
          }
        : {
            name: subject.name,
            description: subject.description,
            prompt_format: model?.promptFormat ?? "booru",
            hint_tag: model?.hintTag ?? "",
          },
    [subject, model],
  );

  const onSuggestion = useCallback((text: string) => {
    setSuggestion(text);
    setPrompt(text);
  }, []);

  const confirmRegenerate = useCallback(() => {
    // Only ever asks when there is something to lose.
    if (!edited) return true;
    return window.confirm("Replace your edited prompt with a new suggestion?");
  }, [edited]);

  // Mirrors the wand's in-flight state so the field can show the derive spinner
  // and Generate stays disabled while the prompt is still being written.
  const [deriving, setDeriving] = useState(false);
  const onDerivingChange = useCallback((v: boolean) => setDeriving(v), []);
  const onWandInsufficient = useCallback(() => setNotice("insufficient"), []);

  const {
    trigger: wandTrigger,
    panel: wandPanel,
    recordOutcome,
  } = useGenerateWand({
    task: subject.kind === "character" ? "image_prompt_from_character" : "image_prompt_from_persona",
    variables: wandVariables,
    // Page scale: "Suggest a prompt" while the field is empty (the trigger sits
    // IN the field), "Rewrite prompt" once the text is the user's own (it sits
    // in the settings row). The wand itself swaps to "Regenerate suggestion"
    // while its own text fills the field.
    label: !compact && prompt.trim().length > 0 && suggestion === null ? "Rewrite prompt" : "Suggest a prompt",
    variant: "inline",
    onAccept: onSuggestion,
    onGeneratingChange: onDerivingChange,
    // The wand is metered and user-initiated on the page (Hi-Fi v2 hard rule).
    // Only the avatar modal keeps the derive-on-open behaviour: it opens on an
    // explicit generate intent, and "arrives pre-filled" is its design.
    autoStart: compact && !initialPrompt,
    fillOnResult: true,
    confirmRegenerate,
    disabledHint: model ? undefined : "Choose a model first",
    // Open question 29: on a zero-balance derive the wand 402s. The studio's
    // own gate already renders that fact — route the wand's 402 into it so ONE
    // amber notice shows, not two stacked ones.
    onInsufficient: onWandInsufficient,
  });
  // ── generation ────────────────────────────────────────────────────────────
  // Rule 12: no request outlives the component. Several can be in flight at
  // once (each Generate press queues `count`), so the unmount teardown aborts
  // the whole set — a 30 s generation whose `setState` lands in an unmounted
  // tree is exactly the leak the guard exists for.
  const abortsRef = useRef(new Set<AbortController>());
  useEffect(() => {
    const aborts = abortsRef.current;
    return () => aborts.forEach((c) => c.abort());
  }, []);

  /** One image: POST, deliver into the viewer, map 402/422/other to notices. */
  const generateOne = useCallback(
    async (promptText: string, generateModel: PublicImageModel) => {
      setInflight((n) => n + 1);
      const controller = new AbortController();
      abortsRef.current.add(controller);
      try {
        for (;;) {
          try {
            const image = await apiSend(
              "POST",
              "/api/images/generate",
              {
                modelId: generateModel.id,
                subject:
                  subject.kind === "character"
                    ? { characterLineageId: subject.lineageId }
                    : { personaId: subject.personaId },
                prompt: promptText,
              },
              GenerateImageResponseSchema,
              { signal: controller.signal },
            );
            setResult(image);
            // Jump the viewer to the delivered image (it may not be in the list
            // until the mutate lands — `shown` falls back to `result` for that gap).
            setViewId(image.id);
            // Hold this generation's skeleton tile until the refreshed list
            // actually CONTAINS the image: decrementing `inflight` first opened a
            // gap where the card vanished before the thumb appeared. A failed
            // refresh must not turn a delivered image into a "failed" notice.
            await mutateLibrary().catch(() => {});
            onGenerated?.(image);
            break;
          } catch (err) {
            if (controller.signal.aborted) return; // unmounted — nothing to render into
            if (err instanceof ApiError && err.status === 429) {
              const retry = RateLimitedBodySchema.safeParse(err.body);
              if (retry.success && retry.data.retryAfterSec <= RETRY_MAX_SEC) {
                // Rate-braked, not failed: keep the tile, wait out the window,
                // go again. The sleep aborts with the component (rule 12).
                await new Promise<void>((res) => {
                  const t = setTimeout(res, retry.data.retryAfterSec * 1000);
                  controller.signal.addEventListener(
                    "abort",
                    () => {
                      clearTimeout(t);
                      res();
                    },
                    { once: true },
                  );
                });
                if (controller.signal.aborted) return;
                continue;
              }
            }
            if (err instanceof ApiError && err.status === 402) {
              setNotice("insufficient");
            } else if (err instanceof ApiError && err.status === 422) {
              // Screen refusal: prompt kept, calm copy, nothing charged.
              setMessage(err.message);
              setNotice("refused");
            } else {
              setMessage(
                err instanceof Error && err.message
                  ? err.message
                  : "Something went wrong on our side.",
              );
              setNotice("failed");
            }
            break;
          }
        }
      } finally {
        abortsRef.current.delete(controller);
        if (!controller.signal.aborted) {
          setInflight((n) => n - 1);
          // Every outcome moves the balance or proves it didn't: refetch either
          // way, so the refund the copy promises is visible rather than asserted.
          void refreshBalance();
        }
      }
    },
    [subject, onGenerated, refreshBalance, mutateLibrary],
  );

  const generate = useCallback(() => {
    if (!model || !prompt.trim()) return;
    // The prompt is being SPENT on: this is the moment the suggestion became a
    // real choice, so this is where the run-log outcome is honest.
    recordOutcome(edited ? "edited" : "accepted", prompt);

    // Deliberately NOT gated on an in-flight request: pressing Generate again
    // queues more generations (prompt + model captured here, so editing the
    // field meanwhile doesn't change what was paid for). One press = `count`
    // sibling requests, each with its own abort controller and spinner tile.
    setNotice("idle");
    setMessage("");
    setApplyError(null);
    const promptText = prompt.trim();
    for (let i = 0; i < count; i++) void generateOne(promptText, model);
  }, [model, prompt, edited, count, recordOutcome, generateOne]);

  // What the viewer shows: the navigated-to image, else the just-delivered one
  // (whose list refresh may still be in flight), else the latest ever — which
  // is also the first-visit state.
  const selectedView = viewId != null ? images.find((i) => i.id === viewId) : undefined;
  const shown =
    selectedView ??
    (result && (viewId == null || viewId === result.id) ? result : null) ??
    images[0] ??
    null;
  const shownIndex = shown ? images.findIndex((i) => i.id === shown.id) : -1;

  const discard = useCallback(async () => {
    if (!shown) return;
    // The just-delivered image keeps its one-tap discard; an image navigated to
    // from the library is history, so deleting it asks first.
    if (shown.id !== result?.id && !window.confirm("Delete this image? This can't be undone."))
      return;
    setApplyBusy(true);
    try {
      await apiSend("DELETE", `/api/images/${encodeURIComponent(shown.id)}`);
      if (result?.id === shown.id) setResult(null);
      setViewId(null); // fall back to the (new) latest
      setSelected((prev) => {
        if (!prev.has(shown.id)) return prev;
        const next = new Set(prev);
        next.delete(shown.id);
        return next;
      });
      void mutateLibrary(); // the strip shares this key, so it drops it too
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : "Couldn't discard this image.");
    } finally {
      setApplyBusy(false);
    }
  }, [shown, result, mutateLibrary]);

  const apply = useCallback(
    async (fn: (image: StudioImage) => void | Promise<void>) => {
      if (!shown) return;
      setApplyBusy(true);
      setApplyError(null);
      try {
        await fn(shown);
      } catch (err) {
        setApplyError(err instanceof Error ? err.message : "Couldn't apply this image.");
      } finally {
        setApplyBusy(false);
      }
    },
    [shown],
  );

  // ── batch actions (the selection bar) ─────────────────────────────────────
  const clearSelection = useCallback(() => setSelected(new Set()), []);

  const batchDelete = useCallback(async () => {
    const ids = selectedImages.map((i) => i.id);
    if (ids.length === 0) return;
    const label = ids.length === 1 ? "this image" : `${ids.length} images`;
    if (!window.confirm(`Delete ${label}? This can't be undone.`)) return;
    setBatchBusy(true);
    setApplyError(null);
    try {
      for (const id of ids) {
        await apiSend("DELETE", `/api/images/${encodeURIComponent(id)}`);
        if (result?.id === id) setResult(null);
      }
      setViewId(null);
      clearSelection();
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : "Couldn't delete the selection.");
    } finally {
      setBatchBusy(false);
      void mutateLibrary();
    }
  }, [selectedImages, result, clearSelection, mutateLibrary]);

  const batchSetAvatar = useCallback(async () => {
    const image = selectedImages[0];
    if (!image || !onSetAsAvatar) return;
    setBatchBusy(true);
    setApplyError(null);
    try {
      await onSetAsAvatar(image);
      clearSelection();
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : "Couldn't apply this image.");
    } finally {
      setBatchBusy(false);
    }
  }, [selectedImages, onSetAsAvatar, clearSelection]);

  const price = model ? usdFromMicro(model.priceMicroPerImage) : null;
  const showInsufficient = notice === "insufficient" || cantAfford;
  const floorMicro =
    models.length > 0 ? Math.min(...models.map((m) => m.priceMicroPerImage)) : null;

  // ── render ────────────────────────────────────────────────────────────────
  if (rosterError) {
    return (
      <div
        role="alert"
        className="rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive"
      >
        Couldn&rsquo;t load the image models. Reload to try again.
      </div>
    );
  }
  if (models.length === 0) {
    return (
      <div role="status" className="rounded-xl border bg-muted/30 p-4 text-sm text-muted-foreground">
        Image generation isn&rsquo;t available on this instance yet.
      </div>
    );
  }

  // §01's "Deriving · on entry" (and the page's tap-to-derive): while the wand
  // is writing into an empty field there is nothing to preserve, so the spinner
  // takes the field's place. A regenerate over existing text keeps the textarea
  // (read-only) instead, so the text stays readable.
  const derivingEmpty = deriving && prompt.length === 0;

  const generateDisabled = deriving || cantAfford || !model || prompt.trim().length === 0;

  // ════════════════════════════════════════════════════════════════════════
  // COMPACT — the avatar modal's stacked form, pre-Hi-Fi and out of the
  // redesign's scope. Same state machine, smaller clothes.
  // ════════════════════════════════════════════════════════════════════════
  if (compact) {
    const modelColumn =
      model && !pickerOpen ? (
        <CollapsedImageModel model={model} onChange={() => setPickerOpen(true)} />
      ) : (
        <ImageModelPicker models={models} value={modelId} onChange={chooseModel} />
      );

    const resultBlock =
      onUse && result ? (
        <div className="flex flex-col gap-3.5">
          <div className="relative overflow-hidden rounded-xl border bg-muted/20 shadow-[0_16px_40px_rgba(0,0,0,0.45)]">
            <button
              type="button"
              aria-label="View full image"
              onClick={() => setLightboxOpen(true)}
              className="block w-full cursor-zoom-in focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash>
                  is an authorizing route, not an optimizable static asset. */}
              <img
                src={result.url}
                alt="Generated image"
                className="mx-auto block max-h-[70vh] w-auto max-w-full"
              />
            </button>
          </div>
          <ImageLightbox
            src={result.url}
            alt="Generated image"
            open={lightboxOpen}
            onClose={() => setLightboxOpen(false)}
          />
          {applyError ? (
            <p role="alert" className="text-sm text-destructive">
              {applyError}
            </p>
          ) : null}
          <Button
            type="button"
            className="min-h-11 w-full"
            disabled={applyBusy}
            onClick={() => void apply(onUse)}
          >
            {applyBusy ? "Applying…" : "Use as avatar"}
          </Button>
        </div>
      ) : null;

    // Modal mode: the result takes over, collapsed to the one "Use as avatar"
    // action — the flow it interrupted is waiting.
    if (resultBlock) return resultBlock;

    return (
      <div className="flex flex-col gap-3.5">
        {modelColumn}
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className={FIELD_LABEL}>Prompt</span>
            <span className="ml-auto">{wandTrigger}</span>
          </div>
          {derivingEmpty ? (
            <div
              role="status"
              aria-live="polite"
              className="flex min-h-[120px] items-center gap-2.5 rounded-md border bg-card/60 px-3 py-3"
            >
              <span
                aria-hidden
                className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-accent border-t-remix"
              />
              <span className="text-[11.5px] text-muted-foreground">
                writing a prompt from the {subject.kind}…
              </span>
            </div>
          ) : (
            <Textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              // Locked only while the WAND is writing into it. A generation in
              // flight does not lock the field: each Generate press captured its
              // own prompt, so the user is free to edit and queue the next one.
              readOnly={deriving}
              rows={4}
              aria-label="Image prompt"
              placeholder="Describe the image you want…"
              className={cn(
                "min-h-[120px] leading-relaxed",
                // The wand-state border (§01): violet while the text is still the
                // suggestion, primary once it is the user's own.
                suggestion !== null && !edited && "border-remix/35 bg-remix/[0.05]",
                (edited || suggestion === null) && prompt.length > 0 && "border-primary/55",
              )}
            />
          )}
          {wandPanel}
          <p className="font-mono text-[10px] leading-relaxed text-muted-foreground">
            {suggestion === null
              ? "plain text, freely editable — no tag-builder"
              : edited
                ? "your own text · regenerate replaces it after a confirm"
                : `suggested from the ${subject.kind}'s appearance & personality · plain text, freely editable`}
          </p>
        </div>

        {showInsufficient && model ? (
          <InsufficientBalance
            count={1}
            priceMicro={model.priceMicroPerImage}
            availableMicro={availableMicro}
          />
        ) : null}
        {notice === "failed" ? (
          <GenerationFailed
            message={message}
            onRetry={() => void generate()}
            onDismiss={() => setNotice("idle")}
          />
        ) : null}
        {notice === "refused" ? (
          <SafetyRefused reason={message} prompt={prompt} onDismiss={() => setNotice("idle")} />
        ) : null}
        {inflight > 0 ? <GenerationProgress count={inflight} /> : null}

        <div className="flex items-center gap-2">
          <Button
            type="button"
            className={cn(
              "min-h-11 flex-1",
              // Disabled reads MUTED, not translucent blue: a dimmed blue button
              // still says "press me", which is the opposite of true when the
              // wallet can't cover it.
              "disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-none",
              !showInsufficient && "shadow-lg shadow-primary/25",
            )}
            disabled={generateDisabled}
            onClick={() => void generate()}
          >
            {price ? `Generate — ${price}` : "Generate"}
          </Button>
        </div>
      </div>
    );
  }

  // ════════════════════════════════════════════════════════════════════════
  // PAGE — Hi-Fi v2: viewer band → filmstrip → docked composer, one vertical
  // stack, nothing beside anything.
  // ════════════════════════════════════════════════════════════════════════

  const shownPublishedId = shown && "publishedId" in shown ? shown.publishedId : null;

  const goTo = (i: number) => {
    const target = images[i];
    if (target) setViewId(target.id);
  };
  const nav =
    images.length > 1 && shownIndex >= 0
      ? {
          index: shownIndex,
          count: images.length,
          // The gallery is a LOOP: stepping past either end wraps around, so
          // the arrows never dead-end (and never need a disabled state).
          onPrev: () => goTo((shownIndex - 1 + images.length) % images.length), // newer
          onNext: () => goTo((shownIndex + 1) % images.length), // older
        }
      : null;

  // The viewer band's faces: load error (its OWN state — rule 13: "couldn't
  // load" must never read as "no images yet", which would sell the user an
  // image they may already have) → still-loading → teaching card (empty,
  // nothing charged) → canvas skeletons (first press, no filmstrip yet to hold
  // the wait) → the image itself with its always-visible glass actions.
  const libraryLoading = library === undefined && libraryError == null;
  const emptyLibrary = images.length === 0 && !result;

  const viewerBand = (
    // From `lg` up the page column is h-dvh, so this band's height is the
    // DERIVED leftover (flex-1 min-h-0) and the image caps to it — the page
    // never scrolls. On a phone the stack flows, so the image falls back to a
    // viewport cap instead (percentage heights don't resolve there).
    <div className="relative flex min-h-[320px] flex-1 items-center justify-center px-4 py-6 sm:px-16 lg:min-h-0">
      {libraryError != null && images.length === 0 ? (
        <div role="alert" className="flex flex-col items-center gap-3 text-sm text-destructive">
          <span>Couldn&rsquo;t load your images.</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void mutateLibrary()}>
            Retry
          </Button>
        </div>
      ) : libraryLoading && emptyLibrary ? (
        <span
          role="status"
          aria-label="Loading your images"
          className="size-5 animate-spin rounded-full border-2 border-accent border-t-primary"
        />
      ) : emptyLibrary ? (
        inflight > 0 ? (
          <div className="flex flex-wrap items-center justify-center gap-4">
            {Array.from({ length: inflight }, (_, i) => (
              <span key={i} className="w-36">
                <PendingImageTile className="rounded-xl">
                  <span className="font-mono text-xs text-muted-foreground">arriving…</span>
                </PendingImageTile>
              </span>
            ))}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2.5 py-9 text-center">
            <span
              aria-hidden
              className="flex h-12 w-12 items-center justify-center rounded-xl border-2 border-dashed border-border text-lg text-remix"
            >
              ✦
            </span>
            <p className="text-sm font-bold">No images of {subject.name} yet</p>
            <p className="max-w-[320px] font-mono text-xs leading-relaxed text-muted-foreground">
              Portraits in their style
              {floorMicro != null ? (
                <>
                  , from <span className="text-success">{usdFromMicro(floorMicro)}</span> an image
                </>
              ) : null}
              . ✨ Suggest writes the first prompt for you — start below ↓
            </p>
          </div>
        )
      ) : shown ? (
        <>
          {/* The h-full/max-h-full chain needs every hop to be a definite-height
              flex container, or the img's percentage cap silently stops
              resolving (and a plain max-height on a flex ITEM squashes the
              ratio). w-fit keeps the wrapper hugging the image so the glass
              overlays anchor to the artwork's corners, not the band's. */}
          <div className="relative flex max-w-full items-center lg:h-full lg:w-fit">
            {/* Tap/click anywhere on the artwork → full size. */}
            <button
              type="button"
              aria-label="View full image"
              onClick={() => setLightboxOpen(true)}
              className="flex cursor-zoom-in items-center focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary lg:h-full"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash>
                  is an authorizing route, not an optimizable static asset. */}
              <img
                src={shown.url}
                alt="Generated image"
                className="block max-h-[70vh] w-auto max-w-full rounded-xl border shadow-2xl shadow-black/50 lg:max-h-full"
              />
            </button>
            {/* Constructive glass actions, top-right ON the image; Delete lives
                ALONE in the bottom-right corner — destructive never sits beside
                constructive. All always visible: dim, never hide. */}
            <div className="absolute right-3 top-3 flex gap-1.5">
              {onSetAsAvatar ? (
                <button
                  type="button"
                  disabled={applyBusy}
                  onClick={() => void apply(onSetAsAvatar)}
                  className={GLASS_PILL}
                >
                  {applyBusy ? "Applying…" : "Set avatar"}
                </button>
              ) : null}
              {publish && subject.kind === "character" ? (
                shownPublishedId ? (
                  <Link
                    href={`${publish.characterUrl ?? ""}?img=${encodeURIComponent(shownPublishedId)}`}
                    className={GLASS_PILL}
                  >
                    Published ✓
                  </Link>
                ) : (
                  <PublishImageButton
                    imageId={shown.id}
                    url={shown.url}
                    characterName={subject.name}
                    explicit={shown.explicit}
                    characterPublic={publish.characterPublic}
                    {...(publish.characterUrl != null
                      ? { characterUrl: publish.characterUrl }
                      : {})}
                    className={cn(GLASS_PILL, "h-auto border-white/15 hover:text-white")}
                  />
                )
              ) : null}
            </div>
            <button
              type="button"
              aria-label="Delete image"
              disabled={applyBusy}
              onClick={() => void discard()}
              className={cn(GLASS_PILL, "absolute bottom-3 right-3 px-2 text-red-300")}
            >
              <Trash2 className="size-4" aria-hidden />
            </button>
            {nav ? (
              <span className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-white/15 bg-black/55 px-2.5 py-0.5 font-mono text-[11px] tabular-nums text-white backdrop-blur-xs">
                {shownIndex + 1} / {images.length}
              </span>
            ) : null}
          </div>
          {nav ? (
            // Glass chevrons at the band's edges walk the whole library.
            <>
              <IconButton
                variant="glass"
                aria-label="Previous image"
                onClick={nav.onPrev}
                className="absolute left-4 top-1/2 size-10 -translate-y-1/2 pointer-coarse:size-11"
              >
                <ChevronLeft className="size-5" />
              </IconButton>
              <IconButton
                variant="glass"
                aria-label="Next image"
                onClick={nav.onNext}
                className="absolute right-4 top-1/2 size-10 -translate-y-1/2 pointer-coarse:size-11"
              >
                <ChevronRight className="size-5" />
              </IconButton>
            </>
          ) : null}
          <ImageLightbox
            src={shown.url}
            alt="Generated image"
            open={lightboxOpen}
            onClose={() => setLightboxOpen(false)}
            {...(nav ? { nav } : {})}
          />
        </>
      ) : null}
    </div>
  );

  const publishableSelection = selectedImages.filter((i) => !i.publishedId);

  const batchBar =
    selected.size > 0 ? (
      <div className="flex flex-none items-center gap-2.5 border-t bg-card px-4 py-2.5">
        <span className="font-mono text-xs font-semibold">{selected.size} selected</span>
        {/* Destructive stays on the far side of the bar, away from Publish. */}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={batchBusy}
          onClick={() => void batchDelete()}
          className="pointer-coarse:min-h-11"
        >
          Delete
        </Button>
        <div className="ml-auto flex items-center gap-2">
          {selected.size === 1 && onSetAsAvatar ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={batchBusy}
              onClick={() => void batchSetAvatar()}
              className="pointer-coarse:min-h-11"
            >
              Set as avatar
            </Button>
          ) : null}
          {publish && publishableSelection.length > 0 ? (
            <Button
              type="button"
              size="sm"
              disabled={batchBusy}
              onClick={() => setBatchPublish(publishableSelection)}
              className="pointer-coarse:min-h-11"
            >
              Publish {publishableSelection.length}
            </Button>
          ) : null}
        </div>
      </div>
    ) : null;

  const stepper = (
    <div className="inline-flex h-9 flex-none items-stretch divide-x overflow-hidden rounded-full border bg-card max-sm:h-8">
      <button
        type="button"
        aria-label="Fewer images"
        disabled={count <= COUNT_MIN}
        onClick={() => bumpCount(-1)}
        className="px-3 text-sm text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
      >
        −
      </button>
      <span className="flex items-center px-3 text-xs font-semibold">
        {`${count} image${count > 1 ? "s" : ""}`}
      </span>
      <button
        type="button"
        aria-label="More images"
        disabled={count >= COUNT_MAX}
        onClick={() => bumpCount(1)}
        className="px-3 text-sm text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
      >
        +
      </button>
    </div>
  );

  const composer = (
    // Sticky on a phone, ABOVE the fixed 64px tab bar. The offset is an inline
    // style, never a Tailwind arbitrary value: `bottom-[calc(64px+env(…))]` is
    // the class shape Turbopack mangles into a rule that kills the whole
    // stylesheet (see ui/modal.tsx).
    <div
      style={{ bottom: "calc(64px + env(safe-area-inset-bottom))" }}
      className="z-10 flex flex-none flex-col gap-3 border-t bg-card p-4 max-sm:sticky"
    >
      {applyError ? (
        <p role="alert" className="text-sm text-destructive">
          {applyError}
        </p>
      ) : null}
      {notice === "failed" ? (
        <GenerationFailed
          message={message}
          onRetry={() => void generate()}
          onDismiss={() => setNotice("idle")}
        />
      ) : null}
      {notice === "refused" ? (
        <SafetyRefused reason={message} prompt={prompt} onDismiss={() => setNotice("idle")} />
      ) : null}
      {wandPanel}

      {/* Row 1 — the field + Generate, chat-Send parity. */}
      <div className="flex items-end gap-2.5">
        <div
          className={cn(
            "relative flex min-w-0 flex-1 items-end gap-2 rounded-xl border bg-background p-3 text-sm leading-relaxed transition-colors focus-within:border-primary/55",
            // Violet = the wand's words, blue = the user's own (§01).
            suggestion !== null && !edited && "border-remix/35 bg-remix/[0.05]",
            (edited || suggestion === null) && prompt.trim().length > 0 && "border-primary/55",
          )}
        >
          {suggestion !== null && !edited ? (
            <span className="absolute -top-2 left-3 rounded border border-remix/40 bg-remix-deep px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wide text-white">
              ✨ Suggested
            </span>
          ) : null}
          {derivingEmpty ? (
            <span role="status" aria-live="polite" className="flex min-h-6 items-center gap-2.5">
              <span
                aria-hidden
                className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-accent border-t-remix"
              />
              <span className="text-[11.5px] text-muted-foreground">
                writing a prompt from the {subject.kind}…
              </span>
            </span>
          ) : (
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              // Locked only while the WAND is writing into it — a generation in
              // flight never locks the field, so the next press can be queued.
              readOnly={deriving}
              rows={1}
              aria-label="Image prompt"
              placeholder="Describe the image you want…"
              className="field-sizing-content max-h-40 min-h-6 w-full resize-none bg-transparent leading-relaxed outline-none placeholder:text-muted-foreground/60"
            />
          )}
          {/* The empty field carries the Suggest chip IN the field; once there
              is text the trigger moves down to the settings row as Rewrite. */}
          {prompt.trim().length === 0 && !derivingEmpty ? (
            <span className="flex-none">{wandTrigger}</span>
          ) : null}
        </div>
        <Button
          type="button"
          aria-label="Generate"
          disabled={generateDisabled}
          onClick={() => void generate()}
          className={cn(
            "h-11 flex-none px-6 text-sm font-semibold",
            "disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-none",
            !showInsufficient && "shadow-lg shadow-primary/25",
            // Chat's circular mobile send — 44px hit target, never smaller.
            "max-sm:w-11 max-sm:rounded-full max-sm:px-0 max-sm:shadow-primary/30",
          )}
        >
          <span className="max-sm:hidden">Generate</span>
          <span className="sm:hidden" aria-hidden>
            ✦
          </span>
        </Button>
      </div>

      {/* Row 2 — settings chips… or the amber shortfall banner in their place
          (the ONLY unprompted money UI). The stepper rides the banner so
          dropping the count back to affordable stays one tap away. */}
      {showInsufficient && model ? (
        <InsufficientBalance
          count={count}
          priceMicro={model.priceMicroPerImage}
          availableMicro={availableMicro}
        >
          {stepper}
        </InsufficientBalance>
      ) : (
        <div className="flex items-center justify-end gap-2.5 max-sm:-mx-1 max-sm:overflow-x-auto max-sm:px-1 sm:gap-5 sm:pr-28">
          {prompt.trim().length > 0 ? <span className="flex-none">{wandTrigger}</span> : null}
          {model ? (
            <button
              type="button"
              onClick={() => setModelOpen(true)}
              aria-label={`Model: ${model.name}, ${price ?? ""} per image — change`}
              className={SETTINGS_CHIP}
            >
              <span className="max-w-[140px] truncate">{model.name}</span>
              <span aria-hidden>·</span>
              <span className="font-mono text-success">{price}</span>
              <span aria-hidden className="text-muted-foreground">
                ▾
              </span>
            </button>
          ) : null}
          {stepper}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {view === "grid" ? (
        <ImageGridView
          images={images}
          pending={inflight}
          selected={selected}
          onToggleSelect={toggleSelect}
          onOpen={(img) => {
            setViewId(img.id);
            setView("viewer");
          }}
          onBack={() => setView("viewer")}
        />
      ) : (
        viewerBand
      )}
      {view === "viewer" && !emptyLibrary ? (
        <ImageFilmstrip
          images={images}
          pending={inflight}
          currentId={shown?.id ?? null}
          selected={selected}
          onToggleSelect={toggleSelect}
          onOpen={(img) => setViewId(img.id)}
          onOpenGrid={() => setView("grid")}
        />
      ) : null}
      {batchBar}
      {composer}

      {modelOpen ? (
        <Modal open title="Choose a model" onClose={() => setModelOpen(false)} className="sm:max-w-md">
          <ImageModelPicker models={models} value={modelId} onChange={chooseModel} />
        </Modal>
      ) : null}
      {batchPublish && batchPublish.length > 0 ? (
        <PublishImagesModal
          images={batchPublish.map((i) => ({ id: i.id, url: i.url, explicit: i.explicit }))}
          characterName={subject.name}
          characterPublic={publish?.characterPublic ?? false}
          {...(publish?.characterUrl != null ? { characterUrl: publish.characterUrl } : {})}
          onClose={() => setBatchPublish(null)}
          onPublished={() => {
            clearSelection();
            void mutateLibrary();
          }}
        />
      ) : null}
    </div>
  );
}
