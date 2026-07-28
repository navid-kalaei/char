"use client";

// The image generation studio (community slice 2c — Prompt 8 §01/§02).
//
// ONE component serves both surfaces the wireframe draws, because they are the
// same studio at two scales, not two designs:
//   • the full-page studio (`/characters/[id]/images`), and
//   • the inline avatar modal's generate tab (`compact`), mounted by slices 3/5.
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
// when the user actually spends money on the prompt.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocalStorage } from "usehooks-ts";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { apiSend, ApiError } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import {
  BalanceResponseSchema,
  GenerateImageResponseSchema,
  type GenerateImageResponse,
  type PublicImageModel,
} from "@/lib/validators";
import { useGenerateWand } from "@/components/generate-wand";
import { ImageModelPicker, CollapsedImageModel } from "@/components/images/image-model-picker";
import {
  ExplicitBadge,
  GenerationFailed,
  GenerationProgress,
  InsufficientBalance,
  SafetyRefused,
} from "@/components/images/image-states";
import { usdFromMicro } from "@/components/images/price";
import { PublishImageButton } from "@/components/community/publish-image";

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

/** "single-select model, last choice remembered" (wireframe §01). `useLocalStorage`
 *  already owns the SSR/hydration dance and the private-mode failure, so this is a
 *  key, not a storage layer.
 *
 *  The stored value is untrusted (rule 4) and validated by MEMBERSHIP — it counts
 *  only if it names a model in the live roster. That is stricter than a type check
 *  and also handles the real case: a model that was retired since the last visit. */
const LAST_MODEL_KEY = "char.image.model";

type Phase = "idle" | "generating" | "done" | "failed" | "refused" | "insufficient";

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
  /**
   * Modal mode: the result collapses to this ONE action ("Use as avatar"), which
   * applies it and returns to whatever flow was interrupted. When absent the
   * result shows the full page action set.
   */
  onUse?: (image: GenerateImageResponse) => void | Promise<void>;
  /** Page mode: "Set as avatar" on the result. Absent ⇒ the action is not shown. */
  onSetAsAvatar?: (image: GenerateImageResponse) => void | Promise<void>;
  /**
   * Slice 5c: mount the Publish action on the result (wireframe §04 A). Absent ⇒
   * no publish affordance at all (the avatar modal, the persona studio). Present
   * with `characterPublic: false` ⇒ the button is SHOWN and explains the gate —
   * "publish the character first" is a fix the user can act on, and a vanished
   * control teaches nothing.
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
  const [picked, setPicked] = useState<string | null>(initialModelId ?? null);
  const modelId =
    picked ?? (models.some((m) => m.id === remembered) ? remembered : (models[0]?.id ?? null));
  const [pickerOpen, setPickerOpen] = useState(!compact);
  const [prompt, setPrompt] = useState(initialPrompt ?? "");
  const [phase, setPhase] = useState<Phase>("idle");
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

  // Mirrors the wand's in-flight state so the field's placeholder can say what is
  // happening and Generate stays disabled while the prompt is still being written.
  const [deriving, setDeriving] = useState(false);
  const onDerivingChange = useCallback((v: boolean) => setDeriving(v), []);

  const {
    trigger: wandTrigger,
    panel: wandPanel,
    recordOutcome,
  } = useGenerateWand({
    task: subject.kind === "character" ? "image_prompt_from_character" : "image_prompt_from_persona",
    variables: wandVariables,
    label: "Suggest a prompt",
    onAccept: onSuggestion,
    onGeneratingChange: onDerivingChange,
    // Auto-derive on entry: the field arrives pre-filled (owner call 2026-07-26).
    // Costs one metered task per mount — deliberate, and the reason this mode
    // exists on the wand at all.
    autoStart: !initialPrompt,
    fillOnResult: true,
    confirmRegenerate,
    disabledHint: model ? undefined : "Choose a model first",
  });
  // ── generation ────────────────────────────────────────────────────────────
  // Rule 12: the request must not outlive the component. Aborting on unmount is
  // the point — a 30 s generation whose `setState` lands in an unmounted tree is
  // exactly the leak the guard exists for.
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  const generate = useCallback(async () => {
    if (!model || !prompt.trim() || phase === "generating") return;
    // The prompt is being SPENT on: this is the moment the suggestion became a
    // real choice, so this is where the run-log outcome is honest.
    recordOutcome(edited ? "edited" : "accepted", prompt);

    setPhase("generating");
    setMessage("");
    setResult(null);
    setApplyError(null);
    const controller = new AbortController();
    abortRef.current = controller;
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
      setPhase("done");
      onGenerated?.(image);
    } catch (err) {
      if (controller.signal.aborted) return; // unmounted — nothing to render into
      if (err instanceof ApiError && err.status === 402) {
        setPhase("insufficient");
      } else if (err instanceof ApiError && err.status === 422) {
        // Screen refusal: prompt kept, calm copy, nothing charged.
        setMessage(err.message);
        setPhase("refused");
      } else {
        setMessage(
          err instanceof Error && err.message
            ? err.message
            : "Image generation failed — you were not charged. Please try again.",
        );
        setPhase("failed");
      }
    } finally {
      // Every outcome moves the balance or proves it didn't: refetch either way,
      // so the refund the copy promises is visible rather than asserted.
      void refreshBalance();
    }
  }, [model, prompt, phase, edited, subject, recordOutcome, onGenerated, refreshBalance]);

  const discard = useCallback(async () => {
    if (!result) return;
    setApplyBusy(true);
    try {
      await apiSend("DELETE", `/api/images/${encodeURIComponent(result.id)}`);
      setResult(null);
      setPhase("idle");
      onGenerated?.(result); // the strip must drop it too
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : "Couldn't discard this image.");
    } finally {
      setApplyBusy(false);
    }
  }, [result, onGenerated]);

  const apply = useCallback(
    async (fn: (image: GenerateImageResponse) => void | Promise<void>) => {
      if (!result) return;
      setApplyBusy(true);
      setApplyError(null);
      try {
        await fn(result);
      } catch (err) {
        setApplyError(err instanceof Error ? err.message : "Couldn't apply this image.");
      } finally {
        setApplyBusy(false);
      }
    },
    [result],
  );

  const busy = phase === "generating";
  const price = model ? usdFromMicro(model.priceMicroPerImage) : null;

  // ── render ────────────────────────────────────────────────────────────────
  if (rosterError) {
    return (
      <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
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

  // The result takes over the action area; inputs stay mounted above it so
  // "Generate another" really does keep the prompt and the model.
  return (
    <div className="space-y-5">
      {compact && model && !pickerOpen ? (
        <CollapsedImageModel model={model} onChange={() => setPickerOpen(true)} disabled={busy} />
      ) : (
        <ImageModelPicker models={models} value={modelId} onChange={chooseModel} disabled={busy} />
      )}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium">Prompt</span>
          {wandTrigger}
        </div>
        <Textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          // Locked while a generation is in flight: the studio inputs "stay
          // visible but locked" (wireframe §02), so what produced the image can
          // still be read during the wait.
          readOnly={busy}
          rows={compact ? 3 : 5}
          aria-label="Image prompt"
          placeholder={
            deriving ? "Writing a prompt from the character…" : "Describe the image you want…"
          }
        />
        {wandPanel}
        {suggestion !== null ? (
          <p className="text-xs text-muted-foreground">
            {edited ? "Edited — your own text." : "Suggested from this subject."}
          </p>
        ) : null}
      </div>

      {phase === "insufficient" || cantAfford ? (
        <InsufficientBalance
          priceMicro={model?.priceMicroPerImage ?? 0}
          availableMicro={availableMicro}
        />
      ) : null}
      {phase === "failed" ? (
        <GenerationFailed
          message={message}
          onRetry={() => void generate()}
          onDismiss={() => setPhase("idle")}
        />
      ) : null}
      {phase === "refused" ? (
        <SafetyRefused reason={message} onDismiss={() => setPhase("idle")} />
      ) : null}

      {busy ? <GenerationProgress compact={compact} /> : null}

      {phase === "done" && result ? (
        <div className="space-y-3">
          <div className="relative overflow-hidden rounded-xl border bg-muted/20">
            {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is
                an authorizing route, not an optimizable static asset. */}
            <img
              src={result.url}
              alt="Generated image"
              className="mx-auto block max-h-[70vh] w-auto max-w-full"
            />
            {result.explicit ? (
              <span className="absolute left-2 top-2">
                <ExplicitBadge />
              </span>
            ) : null}
          </div>
          {applyError ? (
            <p role="alert" className="text-sm text-destructive">
              {applyError}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {onUse ? (
              <Button type="button" disabled={applyBusy} onClick={() => void apply(onUse)}>
                {applyBusy ? "Applying…" : "Use as avatar"}
              </Button>
            ) : (
              <>
                <Button type="button" onClick={() => setPhase("idle")}>
                  Save
                </Button>
                {onSetAsAvatar ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={applyBusy}
                    onClick={() => void apply(onSetAsAvatar)}
                  >
                    {applyBusy ? "Applying…" : "Set as avatar"}
                  </Button>
                ) : null}
                {/* Slice 5c: publish straight from the result (wireframe §04 A).
                    Only for a character-rooted image — a persona portrait has no
                    gallery to land in. */}
                {publish && subject.kind === "character" ? (
                  <PublishImageButton
                    imageId={result.id}
                    url={result.url}
                    characterName={subject.name}
                    explicit={result.explicit}
                    characterPublic={publish.characterPublic}
                    characterUrl={publish.characterUrl}
                  />
                ) : null}
                <Button type="button" variant="outline" onClick={() => setPhase("idle")}>
                  Generate another
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={applyBusy}
                  onClick={() => void discard()}
                >
                  Discard
                </Button>
              </>
            )}
          </div>
        </div>
      ) : null}

      {phase !== "done" ? (
        <div className="space-y-1.5">
          <Button
            type="button"
            size={compact ? "default" : "lg"}
            className="min-h-11 w-full"
            disabled={busy || deriving || cantAfford || !model || prompt.trim().length === 0}
            onClick={() => void generate()}
          >
            {busy ? "Generating…" : price ? `Generate — ${price}` : "Generate"}
          </Button>
          {!compact ? (
            <p className="text-center text-xs text-muted-foreground">
              1 image · saved privately to this {subject.kind}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
