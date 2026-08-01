"use client";

// The image generation studio (community slice 2c — Prompt 8 §01/§02).
//
// ONE component serves both surfaces the design draws, because they are the
// same studio at two scales, not two designs:
//   • the full-page studio (`/characters/[id]/images`) — model column beside the
//     prompt column, priced Generate in the footer row, and
//   • the inline avatar modal's generate tab (`compact`), where the same pieces
//     stack: collapsed model row, tighter progress, one result action.
//
// Generation is always rooted in a SUBJECT — a character or a persona, never a
// blank canvas (§10.2). The subject is a prop, so this component never has to
// ask who it's generating for, and can't be pointed at something the user
// doesn't own (the server re-resolves the id under the session anyway).
//
// The prompt field is DERIVED on entry (owner call 2026-07-26): the wand's
// fill-in-place mode auto-runs the derivation task once per mount and writes the
// suggestion straight into the field, so the field "arrives pre-filled, never
// empty". Typing over it makes it the user's own text; Regenerate replaces it
// after a confirm. The run-log outcome is recorded at the moment that matters —
// when the user actually spends money on the prompt. The field's BORDER carries
// that state: violet while it holds the wand's suggestion, primary once the text
// is the user's own (§01 "wand states").

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useLocalStorage } from "usehooks-ts";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { Textarea } from "@/components/ui/textarea";
import { apiSend, ApiError } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import {
  BalanceResponseSchema,
  GenerateImageResponseSchema,
  ImageListResponseSchema,
  type GenerateImageResponse,
  type PublicImageModel,
} from "@/lib/validators";
import { imageListKey } from "@/components/images/image-library";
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
import { PublishImageButton } from "@/components/community/publish-image";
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

/** The money/safety notices. Generation itself is not a phase any more — it is a
 *  COUNT (`inflight`), because Generate stays live during a generation and every
 *  extra press queues another request with its own skeleton tile. */
type Notice = "idle" | "failed" | "refused" | "insufficient";

/** What the result view and its actions need from an image — satisfied both by a
 *  fresh generation response and by a library row, so the viewer can walk the
 *  whole library, not just this session's results. */
export type StudioImage = Pick<GenerateImageResponse, "id" | "hash" | "url" | "explicit">;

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
  /** Fired after every delivered image, so the library strip can refresh. */
  onGenerated?: (image: GenerateImageResponse) => void;
  /** Mirrors the number of in-flight generations out, so the library strip can
   *  show one arriving-image skeleton tile per queued request. */
  onGeneratingChange?: (inflight: number) => void;
  /**
   * Modal mode: the result collapses to this ONE action ("Use as avatar"), which
   * applies it and returns to whatever flow was interrupted. When absent the
   * result shows the full page action set.
   */
  onUse?: (image: StudioImage) => void | Promise<void>;
  /** Page mode: "Set as avatar" on the result. Absent ⇒ the action is not shown. */
  onSetAsAvatar?: (image: StudioImage) => void | Promise<void>;
  /**
   * Slice 5c: mount the Publish action on the result (§02 "Result · character is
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
  onGeneratingChange,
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
  const [pickerOpen, setPickerOpen] = useState(!compact);
  const [prompt, setPrompt] = useState(initialPrompt ?? "");
  const [notice, setNotice] = useState<Notice>("idle");
  const [inflight, setInflight] = useState(0);
  const [result, setResult] = useState<GenerateImageResponse | null>(null);
  const [message, setMessage] = useState("");
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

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
    model != null && availableMicro != null && availableMicro < model.priceMicroPerImage;

  // The subject's library, newest first — the SAME SWR key as the strip below,
  // so this costs no extra request on the studio page. The result view is a
  // WINDOW onto this list: first visit shows the latest image, arrows walk it.
  // Not in the avatar modal (`onUse`), whose generate tab starts at the form —
  // the "Pick from existing" tab is where old images live there.
  const listKey = onUse
    ? null
    : imageListKey(
        subject.kind === "character"
          ? { kind: "character", lineageId: subject.lineageId }
          : { kind: "persona", personaId: subject.personaId },
      );
  const { data: library, mutate: mutateLibrary } = useApiQuery(listKey, ImageListResponseSchema, {
    revalidateOnFocus: false,
  });
  const images = library?.images ?? [];
  // The image the viewer has navigated to. null = "the latest" (also the first-
  // visit state), which keeps following new arrivals without extra bookkeeping.
  const [viewId, setViewId] = useState<string | null>(null);
  // Tap/click on the inline image opens it full size (ImageLightbox — which
  // also owns the touch swipe between images and the ← → keys).
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const chooseModel = useCallback(
    (id: string) => {
      setPicked(id);
      setRemembered(id);
      setPickerOpen(false);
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
    label: "Suggest a prompt",
    variant: "inline",
    onAccept: onSuggestion,
    onGeneratingChange: onDerivingChange,
    // Auto-derive on entry: the field arrives pre-filled (owner call 2026-07-26).
    // Costs one metered task per mount — deliberate, and the reason this mode
    // exists on the wand at all.
    autoStart: !initialPrompt,
    fillOnResult: true,
    confirmRegenerate,
    disabledHint: model ? undefined : "Choose a model first",
    // Open question 29: on a zero-balance mount the auto-derive 402s. The
    // studio's own gate already renders that fact — route the wand's 402 into
    // it so ONE amber notice shows, not two stacked ones.
    onInsufficient: onWandInsufficient,
  });
  // ── generation ────────────────────────────────────────────────────────────
  // Rule 12: no request outlives the component. Several can be in flight at
  // once (each Generate press queues one), so the unmount teardown aborts the
  // whole set — a 30 s generation whose `setState` lands in an unmounted tree is
  // exactly the leak the guard exists for.
  const abortsRef = useRef(new Set<AbortController>());
  useEffect(() => {
    const aborts = abortsRef.current;
    return () => aborts.forEach((c) => c.abort());
  }, []);

  // In-flight count → parent mirror. Runs on mount too, so a remount (the reuse
  // key bump) resets a stale count in the parent even though this instance never
  // generated anything.
  useEffect(() => {
    onGeneratingChange?.(inflight);
  }, [inflight, onGeneratingChange]);

  const generate = useCallback(async () => {
    if (!model || !prompt.trim()) return;
    // The prompt is being SPENT on: this is the moment the suggestion became a
    // real choice, so this is where the run-log outcome is honest.
    recordOutcome(edited ? "edited" : "accepted", prompt);

    // Deliberately NOT gated on an in-flight request: pressing Generate again
    // queues another generation (prompt + model captured here, so editing the
    // field meanwhile doesn't change what was paid for).
    setNotice("idle");
    setMessage("");
    setApplyError(null);
    setInflight((n) => n + 1);
    const controller = new AbortController();
    abortsRef.current.add(controller);
    try {
      const image = await apiSend(
        "POST",
        "/api/images/generate",
        {
          modelId: model.id,
          subject:
            subject.kind === "character"
              ? { characterLineageId: subject.lineageId }
              : { personaId: subject.personaId },
          prompt: prompt.trim(),
        },
        GenerateImageResponseSchema,
        { signal: controller.signal },
      );
      setResult(image);
      // Jump the viewer to the delivered image (it may not be in the list until
      // the mutate lands — `shown` falls back to `result` for that gap).
      setViewId(image.id);
      void mutateLibrary();
      onGenerated?.(image);
    } catch (err) {
      if (controller.signal.aborted) return; // unmounted — nothing to render into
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
    } finally {
      abortsRef.current.delete(controller);
      if (!controller.signal.aborted) {
        setInflight((n) => n - 1);
        // Every outcome moves the balance or proves it didn't: refetch either
        // way, so the refund the copy promises is visible rather than asserted.
        void refreshBalance();
      }
    }
  }, [model, prompt, edited, subject, recordOutcome, onGenerated, refreshBalance, mutateLibrary]);

  // What the result view shows: the navigated-to image, else the just-delivered
  // one (whose list refresh may still be in flight), else the latest ever —
  // which is also the first-visit state.
  const selected = viewId != null ? images.find((i) => i.id === viewId) : undefined;
  const shown =
    selected ??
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

  const price = model ? usdFromMicro(model.priceMicroPerImage) : null;
  const showInsufficient = notice === "insufficient" || cantAfford;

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

  const modelColumn =
    compact && model && !pickerOpen ? (
      <CollapsedImageModel model={model} onChange={() => setPickerOpen(true)} />
    ) : (
      <ImageModelPicker models={models} value={modelId} onChange={chooseModel} />
    );

  // §01's "Deriving · on entry": while the wand is writing the FIRST suggestion
  // there is nothing in the field to preserve, so the spinner takes its place —
  // "field arrives pre-filled, never empty". A regenerate over existing text
  // keeps the textarea (read-only) instead, so the text stays readable.
  const derivingEmpty = deriving && prompt.length === 0;

  const promptColumn = (
    <div className="flex min-w-0 flex-col gap-3.5">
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
            rows={compact ? 4 : 6}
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

      {showInsufficient ? (
        <InsufficientBalance
          priceMicro={model?.priceMicroPerImage ?? 0}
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

      {/* Sticky on a phone: §01's "generate is sticky above the keyboard while
          editing the prompt". Harmless on desktop, where nothing scrolls past it.
          `flex-col-reverse` is the phone shape (button above its caption) and
          `sm:flex-row` the desktop one (caption left, button right) from ONE
          markup — the caption must not exist twice, or it is two facts to keep
          in sync and two nodes for a test to trip over.

          It sticks ABOVE the mobile tab bar, not at bottom:0 — the bar is
          `fixed inset-x-0 bottom-0` and 64px + safe-area tall (app-nav.tsx), so
          bottom:0 would park the priced CTA underneath it. The offset is an
          inline style, never a Tailwind arbitrary value: `bottom-[calc(64px+env(…))]`
          is the class shape Turbopack mangles into a rule that kills the whole
          stylesheet (see ui/modal.tsx). Not in `compact` — the modal scrolls its
          own body and has no tab bar under it. */}
      <div
          style={compact ? undefined : { bottom: "calc(64px + env(safe-area-inset-bottom))" }}
          className={cn(
            "z-10 flex flex-col-reverse gap-2 sm:mx-0 sm:flex-row sm:items-center sm:gap-3 sm:bg-transparent sm:px-0 sm:pb-0 sm:backdrop-blur-none",
            !compact && "-mx-1 px-1 pb-1 pt-2 max-sm:sticky max-sm:bg-background/95 max-sm:backdrop-blur-sm",
          )}
        >
          {!compact ? (
            <span className="text-center font-mono text-[10.5px] text-muted-foreground sm:text-left">
              1 image · saved privately to this {subject.kind}
            </span>
          ) : null}
          <div className="flex gap-2 sm:ml-auto">
            {showInsufficient ? (
              <Link href="/settings/billing" className="flex-1 sm:flex-none">
                <Button type="button" className="min-h-11 w-full">
                  Top up
                </Button>
              </Link>
            ) : null}
            <Button
              type="button"
              size={compact ? "default" : "lg"}
              className={cn(
                "min-h-11 flex-1 sm:flex-none",
                // Disabled reads MUTED, not translucent blue (§01's `btn dis`,
                // and step 1's precedent on the publish CTA): a dimmed blue
                // button still says "press me", which is the opposite of true
                // when the wallet can't cover it.
                "disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-none",
                !showInsufficient && "shadow-lg shadow-primary/25",
              )}
              disabled={deriving || cantAfford || !model || prompt.trim().length === 0}
              onClick={() => void generate()}
            >
              {price ? `Generate — ${price}` : "Generate"}
            </Button>
          </div>
        </div>
    </div>
  );

  // In the library but which one is shown only matters for the Publish action:
  // a published library image swaps the button for its "view it" link.
  const shownPublishedId = shown && "publishedId" in shown ? shown.publishedId : null;

  // The result view renders BELOW the always-mounted form (never replacing it),
  // so the user can keep queueing generations while looking at the last one. It
  // is a window onto the whole library — Newer/Older walk it. Only the avatar
  // modal (`onUse`) still swaps the form for the result — there the whole point
  // is picking ONE image and returning to the interrupted flow.
  const goTo = (i: number) => {
    const target = images[i];
    if (target) setViewId(target.id);
  };
  const nav =
    images.length > 1 && shownIndex >= 0
      ? {
          index: shownIndex,
          count: images.length,
          onPrev: () => goTo(shownIndex - 1), // newer
          onNext: () => goTo(shownIndex + 1), // older
        }
      : null;

  const resultBlock = shown ? (
      <div className="flex flex-col gap-3.5">
        <div className="relative overflow-hidden rounded-xl border bg-muted/20 shadow-[0_16px_40px_rgba(0,0,0,0.45)]">
          {/* Tap/click anywhere on the artwork → full size. */}
          <button
            type="button"
            aria-label="View full image"
            onClick={() => setLightboxOpen(true)}
            className="block w-full cursor-zoom-in focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash>
                is an authorizing route, not an optimizable static asset. */}
            <img
              src={shown.url}
              alt="Generated image"
              className="mx-auto block max-h-[70vh] w-auto max-w-full"
            />
          </button>
          {nav ? (
            // Glass chevrons ON the image (the lightbox's own affordance, at
            // studio scale) + the position pill along the bottom edge.
            <>
              <IconButton
                variant="glass"
                aria-label="Previous image"
                disabled={shownIndex <= 0}
                onClick={nav.onPrev}
                className="absolute left-2 top-1/2 size-9 -translate-y-1/2 pointer-coarse:size-11"
              >
                <ChevronLeft className="size-5" />
              </IconButton>
              <IconButton
                variant="glass"
                aria-label="Next image"
                disabled={shownIndex >= images.length - 1}
                onClick={nav.onNext}
                className="absolute right-2 top-1/2 size-9 -translate-y-1/2 pointer-coarse:size-11"
              >
                <ChevronRight className="size-5" />
              </IconButton>
              <span className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-black/55 px-2.5 py-0.5 text-[11px] tabular-nums text-white backdrop-blur-xs">
                {shownIndex + 1} / {images.length}
              </span>
            </>
          ) : null}
        </div>
        <ImageLightbox
          src={shown.url}
          alt="Generated image"
          open={lightboxOpen}
          onClose={() => setLightboxOpen(false)}
          {...(nav ? { nav } : {})}
        />
        {applyError ? (
          <p role="alert" className="text-sm text-destructive">
            {applyError}
          </p>
        ) : null}
        {onUse ? (
          <Button
            type="button"
            className="min-h-11 w-full"
            disabled={applyBusy}
            onClick={() => void apply(onUse)}
          >
            {applyBusy ? "Applying…" : "Use as avatar"}
          </Button>
        ) : (
          <>
            {/* §02's action row: one blue Generate another (the loop we want the
                user in), the rest secondary, Discard a quiet ghost at the
                trailing edge. On a phone the primary takes the full width and
                the secondaries pair up under it. */}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                className="min-h-11 max-sm:w-full"
                disabled={applyBusy}
                onClick={() => void generate()}
              >
                Generate another
              </Button>
              {onSetAsAvatar ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 max-sm:flex-1"
                  disabled={applyBusy}
                  onClick={() => void apply(onSetAsAvatar)}
                >
                  {applyBusy ? "Applying…" : "Set as avatar"}
                </Button>
              ) : null}
              {/* Slice 5c: publish straight from the result. Only for a
                  character-rooted image — a persona portrait has no gallery to
                  land in. A library image that is already published shows its
                  state instead (published is forever, §10.3). */}
              {publish && subject.kind === "character" ? (
                shownPublishedId ? (
                  <Link
                    href={`${publish.characterUrl ?? ""}?img=${encodeURIComponent(shownPublishedId)}`}
                    className="inline-flex min-h-11 items-center rounded-md border px-3 text-sm font-medium transition-colors hover:bg-secondary"
                  >
                    Published ✓ — view it
                  </Link>
                ) : (
                  <PublishImageButton
                    imageId={shown.id}
                    url={shown.url}
                    characterName={subject.name}
                    explicit={shown.explicit}
                    characterPublic={publish.characterPublic}
                    characterUrl={publish.characterUrl}
                  />
                )
              ) : null}
              <Button
                type="button"
                variant="ghost"
                className="ml-auto min-h-11 text-muted-foreground hover:text-destructive max-sm:w-full"
                disabled={applyBusy}
                onClick={() => void discard()}
              >
                Discard
              </Button>
            </div>
          </>
        )}
      </div>
    ) : null;

  // Modal mode: the result takes over, collapsed to the one "Use as avatar"
  // action — the flow it interrupted is waiting.
  if (onUse && resultBlock) return resultBlock;

  // §01 desktop: a fixed 300px model column with a hairline against the prompt
  // column. Compact (the avatar modal) keeps the single stacked column. The
  // result (if any) sits under the form, which stays live for the next queue-up.
  return compact ? (
    <div className="flex flex-col gap-3.5">
      {modelColumn}
      {promptColumn}
      {resultBlock}
    </div>
  ) : (
    <div className="flex flex-col gap-5">
      <div className="grid gap-5 lg:grid-cols-[300px_1fr] lg:gap-0">
        <div className="lg:border-r lg:pr-5">{modelColumn}</div>
        <div className="lg:pl-6">{promptColumn}</div>
      </div>
      {resultBlock}
    </div>
  );
}
