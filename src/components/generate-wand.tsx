"use client";

// The magic-wand generation affordance (U1) + the Accept/Regenerate/Edit result
// pattern (U2) that DOUBLES as the run-log outcome instrumentation (R5). One
// component, reused by every task feature — a user who learns it once recognizes
// it everywhere. Built from the existing icon-button + button primitives and the
// coarse-pointer tooltip convention; no new primitives invented.
//
// Non-destructive (U5): a generated result lives in this component's state and a
// preview panel — the field is NEVER written until the user Accepts. The three
// controls map 1:1 onto the outcome enum:
//   Accept          → PATCH outcome 'accepted' on the current attempt row
//   Regenerate      → PATCH 'regenerated' on the current row, POST a new attempt
//   Edit-then-accept→ PATCH 'edited' + final_text (the kept text)
//   dismiss/abandon → PATCH 'rejected' (V1: an abandoned generation reads as reject)
//
// State gates (design-decisions matrix): BYOK ⇒ wand DISABLED + upgrade tooltip
// (U3); $0 managed wallet ⇒ wand ENABLED, click surfaces the top-up state (U4,
// distinct from BYOK); in-progress ⇒ spinner on the wand, field non-editable and
// preserved, cancelable; error ⇒ sanitized message + retry (U4).

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Wand2, Loader2, RefreshCw, X } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Textarea } from "@/components/ui/textarea";
import { cn, uuid } from "@/lib/utils";
import { apiGet, apiSend, ApiError } from "@/lib/api-client";
import { recordEvent } from "@/lib/analytics/analytics-events-client";
import type { PromptFunnelEvent } from "@/lib/analytics/prompt-funnel-events";
import type { LlmTask, TaskOutcome } from "@/lib/prompts/tasks";
import { TASK_ENTITLEMENT_API, TASK_GENERATIONS_API } from "@/lib/api-urls";
import { TaskGenerationResponseSchema } from "@/lib/validators";

const UPGRADE_TOOLTIP = "Update your tier to use this feature.";

type Phase = "idle" | "loading" | "result" | "error" | "topup" | "filled";

export interface GenerateWandProps {
  task: LlmTask;
  /** The render variables (validated server-side against the task schema). */
  variables: Record<string, unknown>;
  /** The chat this task runs for, when it runs inside one. Sent so the server
   *  can refuse a private chat even if a caller forgets its own check. */
  chatRef?: string;
  /** Accessible name + hover/focus tooltip (e.g. "Enhance description"). */
  label: string;
  /** Called with the kept text when the user Accepts (edited or as-is). */
  onAccept: (text: string) => void;
  /** Fired on loading start/stop so the parent can make the field non-editable (U5). */
  onGeneratingChange?: (generating: boolean) => void;
  /** When set, the wand is disabled with this tooltip (e.g. an empty draft). The
   *  entitlement (BYOK) disable is computed internally and takes precedence. */
  disabledHint?: string;
  /**
   * Presentation only — the behaviour, instrumentation and non-destructive
   * preview are identical in both.
   *   "button" (default) — the ghost wand button under its field. Every
   *                        pre-existing caller gets exactly this, unchanged.
   *   "inline"           — the compact accent pill that sits on the field's
   *                        LABEL row, with a tighter result panel.
   */
  variant?: "button" | "inline";

  // ── fill-in-place mode (the image studio, Prompt 8) ───────────────────────
  // The studio's prompt field is DERIVED on entry, not offered as a preview: it
  // "arrives pre-filled, never empty" and the user edits it in place. The three
  // controls are the same three — the suggestion IS the field, typing over it is
  // the Edit, and Regenerate replaces it — so the outcome enum still maps 1:1;
  // only WHERE the proposal lands changes.

  /**
   * Fire one generation automatically, once, as soon as the entitlement probe
   * resolves and nothing disables the trigger. Costs a metered task per mount —
   * only turn this on where a pre-filled field is the design (owner call
   * 2026-07-26 for the studio), never on an ordinary form field.
   */
  autoStart?: boolean;
  /**
   * Deliver the result straight to `onAccept` (the field) instead of the preview
   * panel. Non-destructive still holds in the mode that uses it: the field is
   * empty on the auto-derive, and a Regenerate over user text goes through
   * {@link confirmRegenerate} first.
   *
   * The outcome is deliberately NOT patched here — the user hasn't chosen
   * anything yet. The caller records the real outcome at commit time via the
   * returned `recordOutcome` (accepted / edited), so an abandoned field stays
   * null and reads as rejected, exactly like the preview flow.
   */
  fillOnResult?: boolean;
  /** True while a Regenerate would overwrite text the user hand-wrote (the
   *  studio's field diverges from the suggestion): the wand then asks in its own
   *  dialog, rendered with `panel`, before replacing it. Not consulted for the
   *  first generation. */
  confirmRegenerate?: boolean;
  /**
   * The host surface already renders the insufficient-balance fact (the image
   * studio's `InsufficientBalance` gate). On a 402 the wand calls this and stays
   * idle instead of showing its own top-up banner — otherwise a zero-balance
   * auto-derive puts two notices for one fact on screen (open question 29).
   */
  onInsufficient?: () => void;
}

/**
 * The wand's whole behaviour, exposed as `{ trigger, panel }` so a caller can place
 * the two in DIFFERENT positions — the redesigned creator puts the trigger on the
 * field's label row and the panel directly above the textarea, which one contiguous
 * component can't express. {@link GenerateWand} is the thin wrapper that stacks them
 * for everyone else.
 *
 * Call it once per field from a per-field component — never in a `.map()`, which
 * would be a conditional-hook hazard.
 */
export function useGenerateWand({
  task,
  variables,
  chatRef,
  label,
  onAccept,
  onGeneratingChange,
  disabledHint,
  variant = "button",
  autoStart = false,
  fillOnResult = false,
  confirmRegenerate = false,
  onInsufficient,
}: GenerateWandProps): {
  trigger: React.ReactNode;
  panel: React.ReactNode;
  /** Record the run-log outcome for the CURRENT generation (fill-in-place mode:
   *  the caller owns the moment of commitment). No-ops when nothing is pending. */
  recordOutcome: (outcome: TaskOutcome, finalText?: string) => void;
} {
  // Entitlement (U3): null until probed. `false` ⇒ BYOK ⇒ disabled + upgrade tip.
  const [managed, setManaged] = useState<boolean | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [proposal, setProposal] = useState("");
  const [editing, setEditing] = useState(false);
  const [editedText, setEditedText] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [showTip, setShowTip] = useState(false);

  // The generation chain: one group per request, attempts increment on Regenerate.
  const groupRef = useRef<string>("");
  const attemptRef = useRef(0);
  const runRefRef = useRef<string>("");
  const abortRef = useRef<AbortController | null>(null);
  // Synchronous single-flight latch (R20): set at the top of generate BEFORE any
  // await, so two clicks dispatched in the same frame (before React flushes the
  // `phase` state the onClick guard reads) can't each mint a fresh group_id and
  // bill twice. The unique (group_id, attempt) index can't catch that — the ids
  // would differ — so the guard must live here, not only in the index.
  const inFlightRef = useRef(false);

  // R22 feature-adoption funnel (separate from the run-log outcome). `openRef` is
  // true while a generation is shown but not yet resolved (accepted/abandoned), so
  // navigating away mid-preview counts as abandoned (V1). Metadata only — the event
  // props carry the task name, never any generated text.
  const openRef = useRef(false);
  const funnel = useCallback(
    (name: PromptFunnelEvent) => recordEvent(name, { task }),
    [task],
  );

  useEffect(() => {
    funnel("prompt_wand_shown");
  }, [funnel]);

  useEffect(() => {
    let alive = true;
    apiGet<{ managed: boolean }>(TASK_ENTITLEMENT_API)
      .then((r) => alive && setManaged(r.managed))
      .catch(() => alive && setManaged(true)); // fail open to enabled; the API still gates
    return () => {
      alive = false;
    };
  }, []);

  // Unmount while a preview is unresolved → abandoned (keepalive survives nav).
  useEffect(
    () => () => {
      if (openRef.current) funnel("prompt_generation_abandoned");
    },
    [funnel],
  );

  useEffect(() => {
    // An autoStart wand that is still waiting on the entitlement probe WILL
    // derive in a moment — report that wait as generating too, so the host
    // shows its spinner from first paint instead of a misleading empty field.
    onGeneratingChange?.(
      phase === "loading" || (autoStart && managed === null && disabledHint == null),
    );
  }, [phase, autoStart, managed, disabledHint, onGeneratingChange]);

  // Abort any in-flight request on unmount (the server row, if written, keeps
  // outcome null → treated as rejected in analytics; nothing is charged twice).
  useEffect(() => () => abortRef.current?.abort(), []);

  const byok = managed === false;
  const disabled = byok || disabledHint != null;
  const tip = byok ? UPGRADE_TOOLTIP : disabledHint ?? label;

  // POST one attempt. `regenerate` reuses the group and bumps the attempt; a fresh
  // call (initial / retry) starts a new group at attempt 1.
  const generate = useCallback(
    async (regenerate: boolean) => {
      if (inFlightRef.current) return; // single-flight latch, before any await (R20)
      inFlightRef.current = true;
      if (regenerate) {
        attemptRef.current += 1;
      } else {
        groupRef.current = uuid();
        attemptRef.current = 1;
        funnel("prompt_wand_clicked"); // funnel: the initial click, not a regenerate
      }
      setEditing(false);
      setPhase("loading");
      setErrorMsg("");
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const r = await apiSend(
          "POST",
          TASK_GENERATIONS_API,
          { task, variables, groupId: groupRef.current, attempt: attemptRef.current, ...(chatRef ? { chatRef } : {}) },
          TaskGenerationResponseSchema,
          { signal: controller.signal },
        );
        runRefRef.current = r.runRef;
        setProposal(r.output);
        // Fill-in-place: the field IS the preview. `openRef` still opens — the
        // generation is shown but unresolved until the caller commits, so
        // navigating away without using it counts as abandoned either way.
        if (fillOnResult) {
          setPhase("filled");
          onAccept(r.output);
        } else {
          setPhase("result");
        }
        openRef.current = true; // a preview is now shown, awaiting accept/abandon
        funnel("prompt_generation_shown");
      } catch (err) {
        if (controller.signal.aborted) return; // user canceled → stay idle
        if (err instanceof ApiError && err.status === 402) {
          if (onInsufficient) {
            setPhase("idle"); // the host's balance gate renders the fact — no second banner
            onInsufficient();
          } else {
            setPhase("topup"); // $0 balance — recoverable, not an error (U4)
          }
          return;
        }
        setErrorMsg(err instanceof Error ? err.message : "Generation failed.");
        setPhase("error");
      } finally {
        inFlightRef.current = false; // runs on success, error, AND the abort-return
      }
    },
    [task, variables, chatRef, funnel, fillOnResult, onAccept, onInsufficient],
  );

  // Auto-derive (fill-in-place mode): ONE generation per mount, fired only once
  // the entitlement probe has answered — firing before it would spend a BYOK
  // user's click on a request the API is going to refuse anyway. The ref is set
  // synchronously so React 19's double-invoked effects (and any re-render from
  // the probe resolving) can't bill twice.
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (!autoStart || autoStartedRef.current) return;
    if (managed === null) return; // probe still in flight
    if (managed === false || disabledHint != null) return; // disabled: nothing to spend
    autoStartedRef.current = true;
    void generate(false);
  }, [autoStart, managed, disabledHint, generate]);

  // Fire-and-forget outcome PATCH (R5). Never blocks the UI; the PG row is
  // authoritative and a failed PATCH just leaves outcome null (reads as rejected).
  const patchOutcome = useCallback((outcome: TaskOutcome, finalText?: string) => {
    const runRef = runRefRef.current;
    if (!runRef) return;
    void apiSend("PATCH", TASK_GENERATIONS_API, { runRef, outcome, finalText }).catch(() => {});
  }, []);

  function reset() {
    setPhase("idle");
    setEditing(false);
    setProposal("");
    setEditedText("");
    runRefRef.current = "";
    // Clear the funnel latch: dismissing an error/topup/preview (all route through
    // reset) means no preview is live, so unmount must NOT fire a phantom
    // 'abandoned'. Regenerate deliberately does NOT call reset, so it stays open.
    openRef.current = false;
  }

  function accept() {
    patchOutcome("accepted");
    openRef.current = false;
    funnel("prompt_generation_accepted");
    onAccept(proposal);
    reset();
  }

  function acceptEdited() {
    patchOutcome("edited", editedText);
    openRef.current = false;
    funnel("prompt_generation_accepted"); // edited-then-kept is still an acceptance
    onAccept(editedText);
    reset();
  }

  // Fill-in-place: the pending text lives in the caller's field, so replacing
  // it can destroy hand-written work — ask first (the caller only sets
  // `confirmRegenerate` when the field actually diverges from the suggestion).
  const [askingRegenerate, setAskingRegenerate] = useState(false);
  function regenerate() {
    if (confirmRegenerate) {
      setAskingRegenerate(true);
      return;
    }
    regenerateNow();
  }

  function regenerateNow() {
    // Still inside the funnel — the next generation_shown reopens it; don't count
    // a regenerate as abandoned. openRef stays true through the reload.
    patchOutcome("regenerated");
    void generate(true);
  }

  /**
   * Fill-in-place commit: the caller decides when the suggestion became a real
   * choice (the user pressed Generate with it) and whether it was kept as-is or
   * edited. Mirrors what {@link accept}/{@link acceptEdited} do in the preview
   * flow — same enum, same funnel event, same "null reads as rejected" default.
   */
  const recordOutcome = useCallback(
    (outcome: TaskOutcome, finalText?: string) => {
      if (!runRefRef.current) return;
      patchOutcome(outcome, finalText);
      if (outcome === "accepted" || outcome === "edited") funnel("prompt_generation_accepted");
      else funnel("prompt_generation_abandoned");
      openRef.current = false;
      runRefRef.current = ""; // one commit per generation; a re-press is a no-op
    },
    [patchOutcome, funnel],
  );

  function dismiss() {
    patchOutcome("rejected");
    openRef.current = false;
    funnel("prompt_generation_abandoned");
    reset();
  }

  function cancelLoading() {
    abortRef.current?.abort();
    reset();
  }

  const inline = variant === "inline";

  // Fill-in-place: once the field holds a suggestion the trigger becomes the
  // REGENERATE control (the wireframe's "↻ Regenerate suggestion"). It never
  // disappears — the field is the result panel, so this is the only way back.
  const filled = phase === "filled";
  const triggerLabel = filled ? "Regenerate suggestion" : label;

  const trigger =
    // Trigger: one self-labeled button (wand + action). Shown while idle, loading,
    // or filled — the result/error/topup panels carry their own controls.
    phase === "idle" || phase === "loading" || filled ? (
      <div
        className={cn(
          "flex items-center gap-1",
          inline ? "min-w-0 flex-wrap" : "justify-end",
        )}
      >
          {phase === "loading" ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={cancelLoading}
              data-attr="wand:cancel"
            >
              Cancel
            </Button>
          ) : null}
          <div
            className="relative inline-flex"
            onMouseEnter={() => setShowTip(true)}
            onMouseLeave={() => setShowTip(false)}
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              // When disabled, fold the reason into the accessible name so assistive
              // tech announces WHY (the visual tooltip isn't programmatically linked).
              aria-label={disabled ? `${triggerLabel}: ${tip}` : triggerLabel}
              aria-disabled={disabled || phase === "loading"}
              data-attr="wand:trigger"
              onFocus={() => setShowTip(true)}
              onBlur={() => setShowTip(false)}
              onClick={() => {
                // A disabled trigger stays tappable (coarse-pointer a11y, U3): the
                // tap surfaces the tooltip instead of generating.
                if (disabled) {
                  setShowTip((v) => !v);
                  return;
                }
                if (phase === "loading") return;
                if (filled) regenerate();
                else void generate(false);
              }}
              className={cn(
                inline
                  ? // The design's label-row pill: rounded-full, violet-tinted, and
                    // dimmed rather than hidden when it can't act yet.
                    "h-6 gap-1 rounded-full border px-2.5 text-[11px] font-semibold pointer-coarse:h-8"
                  : "h-7 gap-1.5 px-2 text-xs font-medium",
                // VIOLET is the wand's identity (README §Color semantics: violet =
                // remix + the AI wand). It is deliberately NOT primary blue: blue is
                // the ONE primary action per surface, which on the image studio is
                // the priced Generate button sitting inches away.
                disabled
                  ? inline
                    ? "border-remix/20 bg-remix/5 text-remix/60"
                    : "text-muted-foreground/70"
                  : inline
                    ? "border-remix/40 bg-remix/10 text-remix hover:bg-remix/20 hover:text-remix"
                    : "text-remix hover:bg-remix/10 hover:text-remix",
              )}
            >
              {phase === "loading" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : filled ? (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {phase === "loading" ? "Generating…" : triggerLabel}
            </Button>
            {/* Tooltip only explains a DISABLED trigger; enabled, the label is visible. */}
            {showTip && disabled ? (
              <div
                role="tooltip"
                className={cn(
                  "absolute top-full z-20 mt-1 w-max max-w-[16rem] rounded-md border bg-card px-2 py-1 text-xs text-card-foreground shadow-lg",
                  inline ? "left-0" : "right-0",
                )}
              >
                {tip}
              </div>
            ) : null}
          </div>
      </div>
    ) : null;

  const panel = (
    <>
      {/* Error (U4): sanitized message + retry. */}
      {phase === "error" ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          <span className="flex-1">{errorMsg}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void generate(false)}>
            Retry
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={reset}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {/* Insufficient balance (U4): ENABLED-wand → top-up, NOT an error. Amber,
          not neutral: the pack's colour semantics give insufficient balance to
          amber, and the studio's own gate (images/image-states.tsx
          `InsufficientBalance`) already renders the same fact that way. Neutral
          here made one condition read as two different things on one screen. */}
      {phase === "topup" ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-warning/35 bg-warning/[0.07] px-3 py-2 text-sm">
          <span className="flex-1">
            You’re out of credit. Add funds to keep generating.
          </span>
          <Link href="/settings/billing" className={buttonVariants({ size: "sm" })}>Top up</Link>
          <Button type="button" variant="ghost" size="sm" onClick={reset}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {/* Result (U2/U5): the proposal is PREVIEWED here; the field is untouched
          until Accept. */}
      {phase === "result" ? (
        <div
          role="group"
          aria-label="Generated suggestion"
          className="rounded-md border border-remix/25 bg-remix/[0.04] p-3 text-sm"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-medium text-remix">
              <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
              Suggestion
            </span>
            <IconButton variant="muted" aria-label="Discard suggestion" onClick={dismiss} data-attr="wand:dismiss">
              <X className="h-4 w-4" />
            </IconButton>
          </div>
          {editing ? (
            <Textarea
              value={editedText}
              onChange={(e) => setEditedText(e.target.value)}
              rows={8}
              autoFocus
              aria-label="Edit the suggestion before accepting"
            />
          ) : (
            <p className="ph-no-capture whitespace-pre-wrap text-foreground">{proposal}</p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {editing ? (
              <>
                <Button type="button" size="sm" onClick={acceptEdited} data-attr="wand:accept-edited">
                  Use this
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setEditing(false)}
                >
                  Cancel edit
                </Button>
              </>
            ) : (
              // The design labels these ✓ Accept / ↻ Regenerate / ✎ Edit. Same three
              // controls, same outcome enum — only the glyphs and density are new.
              <>
                <Button type="button" size="sm" onClick={accept} data-attr="wand:accept">
                  {inline ? "✓ Accept" : "Accept"}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={regenerate} data-attr="wand:regenerate">
                  {inline ? "↻ Regenerate" : "Regenerate"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setEditedText(proposal);
                    setEditing(true);
                  }}
                >
                  {inline ? "✎ Edit" : "Edit"}
                </Button>
              </>
            )}
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={askingRegenerate}
        title="Replace your edited prompt?"
        description="A new suggestion takes the place of what you wrote."
        confirmLabel="Replace prompt"
        cancelLabel="Keep mine"
        destructive
        onConfirm={() => {
          setAskingRegenerate(false);
          regenerateNow();
        }}
        onCancel={() => setAskingRegenerate(false)}
      />
    </>
  );

  return { trigger, panel, recordOutcome };
}

/**
 * The stacked wand: trigger above, result panel below. This is the pre-existing
 * component and its markup is unchanged — every caller that isn't the redesigned
 * creator renders exactly what it always did.
 */
export function GenerateWand(props: GenerateWandProps) {
  const { trigger, panel } = useGenerateWand(props);
  return (
    // Pulled up (-mt) against the section's space-y so the trigger visually
    // belongs to ITS field, not floats equidistant between two fields — and
    // right-aligned like the CharCount/TokenBadge field utilities. The wand is a
    // field-level assist, not a page-level command: quiet ghost trigger, accent
    // color as its AI identity, no border competing with real form actions.
    <div className="-mt-2 flex flex-col gap-2" aria-live="polite">
      {trigger}
      {panel}
    </div>
  );
}
