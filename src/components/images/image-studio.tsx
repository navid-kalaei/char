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
import {
  ImageModelPicker,
  CollapsedImageModel,
  FIELD_LABEL,
} from "@/components/images/image-model-picker";
import {
  ExplicitBadge,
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

  // Mirrors the wand's in-flight state so the field can show the derive spinner
  // and Generate stays disabled while the prompt is still being written.
  const [deriving, setDeriving] = useState(false);
  const onDerivingChange = useCallback((v: boolean) => setDeriving(v), []);
  const onWandInsufficient = useCallback(() => setPhase("insufficient"), []);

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
            : "Something went wrong on our side.",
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
  const showInsufficient = phase === "insufficient" || cantAfford;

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
      <CollapsedImageModel model={model} onChange={() => setPickerOpen(true)} disabled={busy} />
    ) : (
      <ImageModelPicker models={models} value={modelId} onChange={chooseModel} disabled={busy} />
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
            // Locked while a generation is in flight: the studio inputs "stay
            // visible but locked" (§02), so what produced the image can still be
            // read during the wait.
            readOnly={busy || deriving}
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
      {phase === "failed" ? (
        <GenerationFailed
          message={message}
          onRetry={() => void generate()}
          onDismiss={() => setPhase("idle")}
        />
      ) : null}
      {phase === "refused" ? (
        <SafetyRefused reason={message} prompt={prompt} onDismiss={() => setPhase("idle")} />
      ) : null}

      {busy ? <GenerationProgress compact={compact} prompt={prompt} /> : null}

      {phase !== "done" ? (
        // Sticky on a phone: §01's "generate is sticky above the keyboard while
        // editing the prompt". Harmless on desktop, where nothing scrolls past it.
        // `flex-col-reverse` is the phone shape (button above its caption) and
        // `sm:flex-row` the desktop one (caption left, button right) from ONE
        // markup — the caption must not exist twice, or it is two facts to keep
        // in sync and two nodes for a test to trip over.
        //
        // §01: "generate is sticky above the keyboard while editing the prompt".
        // It sticks ABOVE the mobile tab bar, not at bottom:0 — the bar is
        // `fixed inset-x-0 bottom-0` and 64px + safe-area tall (app-nav.tsx), so
        // bottom:0 would park the priced CTA underneath it. The offset is an
        // inline style, never a Tailwind arbitrary value: `bottom-[calc(64px+env(…))]`
        // is the class shape Turbopack mangles into a rule that kills the whole
        // stylesheet (see ui/modal.tsx). Not in `compact` — the modal scrolls its
        // own body and has no tab bar under it.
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
              disabled={busy || deriving || cantAfford || !model || prompt.trim().length === 0}
              onClick={() => void generate()}
            >
              {busy ? "Generating…" : price ? `Generate — ${price}` : "Generate"}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );

  // The result takes over the whole area; inputs stay mounted above it so
  // "Generate another" re-runs generation with the same prompt and model
  // immediately (the switch to `generating` swaps the result for the form).
  const resultBlock =
    phase === "done" && result ? (
      <div className="flex flex-col gap-3.5">
        <div className="relative overflow-hidden rounded-xl border bg-muted/20 shadow-[0_16px_40px_rgba(0,0,0,0.45)]">
          {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is
              an authorizing route, not an optimizable static asset. */}
          <img
            src={result.url}
            alt="Generated image"
            className="mx-auto block max-h-[70vh] w-auto max-w-full"
          />
          {result.explicit ? (
            <span className="absolute left-2.5 top-2.5">
              <ExplicitBadge />
            </span>
          ) : null}
        </div>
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
            {/* §02's action row: one blue Save, the rest secondary, Discard quiet
                and pushed to the trailing edge. On a phone Save takes the full
                width and the secondaries pair up under it. */}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" className="min-h-11 max-sm:w-full" onClick={() => setPhase("idle")}>
                Save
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
                  land in. */}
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
              <Button
                type="button"
                variant="outline"
                className="min-h-11 max-sm:w-full"
                disabled={applyBusy}
                onClick={() => void generate()}
              >
                Generate another
              </Button>
              <button
                type="button"
                disabled={applyBusy}
                onClick={() => void discard()}
                className="ml-auto font-mono text-[11px] text-muted-foreground underline-offset-4 hover:underline disabled:opacity-50 pointer-coarse:min-h-11"
              >
                Discard
              </button>
            </div>
          </>
        )}
      </div>
    ) : null;

  if (resultBlock) return resultBlock;

  // §01 desktop: a fixed 300px model column with a hairline against the prompt
  // column. Compact (the avatar modal) keeps the single stacked column.
  return compact ? (
    <div className="flex flex-col gap-3.5">
      {modelColumn}
      {promptColumn}
    </div>
  ) : (
    <div className="grid gap-5 lg:grid-cols-[300px_1fr] lg:gap-0">
      <div className="lg:border-r lg:pr-5">{modelColumn}</div>
      <div className="lg:pl-6">{promptColumn}</div>
    </div>
  );
}
