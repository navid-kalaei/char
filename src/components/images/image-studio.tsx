"use client";

// The avatar modal's generate form (community slice 2c). This used to also be
// the full-page studio at /characters/[id]/images; that page was retired in
// favour of the chat-driven Studio (/studio, 2026-08-17), so what remains is
// the pre-Hi-Fi stacked form the AvatarGenerationModal mounts: model row,
// prompt, priced Generate, one "Use as avatar" result action.
//
// Generation is always rooted in a SUBJECT — a character or a persona, never a
// blank canvas (§10.2). The subject is a prop, so this component never has to
// ask who it's generating for, and can't be pointed at something the user
// doesn't own (the server re-resolves the id under the session anyway).
//
// The ✨ wand keeps its derive-on-open behaviour here: the modal opens on an
// explicit "generate an avatar" intent, which is the tap.

import { useCallback, useMemo, useState } from "react";
import { useLocalStorage } from "usehooks-ts";
import { Button } from "@/components/ui/button";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { Textarea } from "@/components/ui/textarea";
import {
  type GenerateImageResponse,
  type PublicImageModel,
} from "@/lib/validators";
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
import { useImageGeneration } from "@/components/images/use-image-generation";
import { cn } from "@/lib/utils";

/** What a generation is rooted in. The wand variables come straight off it, so a
 *  caller supplies real card/persona text once and the studio never re-fetches. */
/**
 * What a generation is rooted in. Two ids per variant on purpose: the internal
 * one is what the generate POST's `subject` body carries (the server keys rows
 * on it), and `ref` is the humane short id the images sub-collection is
 * addressed by since §10 A4 — a path segment, so it cannot be a uuid.
 */
export type StudioSubject =
  | {
      kind: "character";
      ref: string;
      name: string;
      description: string;
      personality: string;
      tags: string;
    }
  | { kind: "persona"; ref: string; name: string; description: string };

/** "single-select model, last choice remembered" (§01). `useLocalStorage`
 *  already owns the SSR/hydration dance and the private-mode failure, so this is a
 *  key, not a storage layer.
 *
 *  The stored value is untrusted (rule 4) and validated by MEMBERSHIP — it counts
 *  only if it names a model in the live roster. That is stricter than a type check
 *  and also handles the real case: a model that was retired since the last visit. */
const LAST_MODEL_KEY = "char.image.model";

/** What the result action needs from an image. */
export type StudioImage = Pick<GenerateImageResponse, "id" | "hash" | "url" | "explicit">;

/** Always-visible glass chip ON the artwork (Hi-Fi v2: dim, never hide).
 *  Exported for the chat-driven studio's canvas — one pill style, two mounts. */
export const GLASS_PILL =
  // Fixed h-8: every pill in a cluster is the SAME height regardless of what
  // renders it (raw span, <a>, or a shadcn Button whose variant geometry
  // tailwind-merge must lose to this class).
  "inline-flex h-8 items-center gap-1.5 rounded-full border border-white/15 bg-black/55 px-3 text-xs font-semibold text-white opacity-90 shadow-none backdrop-blur-sm transition-all hover:bg-black/70 hover:opacity-100 focus-visible:opacity-100 disabled:opacity-60";

export interface ImageStudioProps {
  subject: StudioSubject;
  /** Enabled roster. Empty is a REAL answer ("no models configured"); a failed
   *  load is the caller's to distinguish (rule 13) — see `rosterError`. */
  models: PublicImageModel[];
  /** Set when the roster couldn't be loaded, so the studio says "couldn't load"
   *  instead of "nothing available". */
  rosterError?: boolean;
  /** The roster request hasn't answered yet. REQUIRED (unlike `rosterError`):
   *  an empty `models` while loading must read as "loading", never as "not
   *  available on this instance" (rule 13) — the avatar modal used to pass
   *  `roster?.models ?? []` and say exactly that for the length of the fetch. */
  rosterLoading: boolean;
  /** Pre-load the field (skips the wand's derive-on-open). */
  initialPrompt?: string;
  /** Fired after every delivered image, so the caller (the avatar modal's pick
   *  tab) can refresh its own list. */
  onGenerated?: (image: GenerateImageResponse) => void;
  /** The result collapses to this ONE action ("Use as avatar"), which applies
   *  it and returns to whatever flow was interrupted. */
  onUse: (image: StudioImage) => void | Promise<void>;
}

export function ImageStudio({
  subject,
  models,
  rosterError = false,
  rosterLoading,
  initialPrompt,
  onGenerated,
  onUse,
}: ImageStudioProps) {
  // Selection precedence, DERIVED (no restore effect, so no cascading render):
  // this session's pick → the remembered one, if it is still in the roster →
  // the first model.
  const [remembered, setRemembered] = useLocalStorage(LAST_MODEL_KEY, "", {
    initializeWithValue: false,
  });
  const [picked, setPicked] = useState<string | null>(null);
  const modelId =
    picked ?? (models.some((m) => m.id === remembered) ? remembered : (models[0]?.id ?? null));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [prompt, setPrompt] = useState(initialPrompt ?? "");
  const [result, setResult] = useState<GenerateImageResponse | null>(null);
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  // The last text the wand produced. `prompt !== suggestion` is the whole
  // "Suggested vs. Edited" distinction — no extra state to keep in sync.
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const edited = suggestion !== null && prompt.trim() !== suggestion.trim();

  const model = useMemo(() => models.find((m) => m.id === modelId) ?? null, [models, modelId]);

  // ── generation (the shared engine — POST loop, rate brake, notices, wallet) ─
  const genSubject = useMemo(
    () =>
      subject.kind === "character"
        ? { characterRef: subject.ref }
        : { personaRef: subject.ref },
    [subject],
  );
  const onDelivered = useCallback(
    (image: GenerateImageResponse) => {
      setResult(image);
      onGenerated?.(image);
    },
    [onGenerated],
  );
  const {
    generate: runGeneration,
    pendingTotal: inflight,
    notice,
    setNotice,
    message,
    availableMicro,
  } = useImageGeneration(genSubject, onDelivered);

  // Pre-emptive only when we actually KNOW the balance. An unknown balance must
  // not disable the button (rule 13): the server re-checks and answers 402.
  const cantAfford =
    model != null && availableMicro != null && availableMicro < model.priceMicroPerImage;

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

  // Mirrors the wand's in-flight state so the field can show the derive spinner
  // and Generate stays disabled while the prompt is still being written.
  const [deriving, setDeriving] = useState(false);
  const onDerivingChange = useCallback((v: boolean) => setDeriving(v), []);
  const onWandInsufficient = useCallback(() => setNotice("insufficient"), [setNotice]);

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
    // Derive-on-open: the modal opens on an explicit generate intent, and
    // "arrives pre-filled" is its design.
    autoStart: !initialPrompt,
    fillOnResult: true,
    // Only ever asks when there is something to lose.
    confirmRegenerate: edited,
    disabledHint: model ? undefined : "Choose a model first",
    // Open question 29: on a zero-balance derive the wand 402s. The studio's
    // own gate already renders that fact — route the wand's 402 into it so ONE
    // amber notice shows, not two stacked ones.
    onInsufficient: onWandInsufficient,
  });
  const generate = useCallback(() => {
    if (!model || !prompt.trim()) return;
    // The prompt is being SPENT on: this is the moment the suggestion became a
    // real choice, so this is where the run-log outcome is honest.
    recordOutcome(edited ? "edited" : "accepted", prompt);

    // Deliberately NOT gated on an in-flight request: pressing Generate again
    // queues another generation (prompt + model captured here, so editing the
    // field meanwhile doesn't change what was paid for).
    setApplyError(null);
    runGeneration(prompt, model, 1);
  }, [model, prompt, edited, recordOutcome, runGeneration]);

  const apply = useCallback(async () => {
    if (!result) return;
    setApplyBusy(true);
    setApplyError(null);
    try {
      await onUse(result);
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : "Couldn't apply this image.");
    } finally {
      setApplyBusy(false);
    }
  }, [result, onUse]);

  const price = model ? usdFromMicro(model.priceMicroPerImage) : null;
  const showInsufficient = notice === "insufficient" || cantAfford;

  // ── render ────────────────────────────────────────────────────────────────
  if (rosterError) {
    return (
      <div
        role="alert"
        className="rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive"
      >
        Couldn’t load the image models. Reload to try again.
      </div>
    );
  }
  if (rosterLoading) {
    return (
      <div role="status" className="rounded-xl border bg-muted/30 p-4 text-sm text-muted-foreground">
        Loading image models…
      </div>
    );
  }
  if (models.length === 0) {
    return (
      <div role="status" className="rounded-xl border bg-muted/30 p-4 text-sm text-muted-foreground">
        Image generation isn’t available on this instance yet.
      </div>
    );
  }

  // §01's "Deriving · on entry": while the wand is writing into an empty field
  // there is nothing to preserve, so the spinner takes the field's place. A
  // regenerate over existing text keeps the textarea (read-only) instead.
  const derivingEmpty = deriving && prompt.length === 0;

  const generateDisabled = deriving || cantAfford || !model || prompt.trim().length === 0;

  const modelColumn =
    model && !pickerOpen ? (
      <CollapsedImageModel model={model} onChange={() => setPickerOpen(true)} />
    ) : (
      <ImageModelPicker models={models} value={modelId} onChange={chooseModel} />
    );


  // The result takes over, collapsed to the one "Use as avatar" action — the
  // flow it interrupted is waiting.
  if (result) {
    return (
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
              src={result.viewUrl}
              alt="Generated image"
              className="mx-auto block max-h-[70vh] w-auto max-w-full"
            />
          </button>
        </div>
        <ImageLightbox
          src={result.viewUrl}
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
          onClick={() => void apply()}
        >
          {applyBusy ? "Applying…" : "Use as avatar"}
        </Button>
      </div>
    );
  }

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
