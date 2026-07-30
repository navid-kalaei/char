"use client";

// The money & safety states of the generation flow (Prompt 8 §02), as small
// self-contained pieces so the studio reads as a state machine instead of a wall
// of conditional JSX.
//
// Two rules run through all of them:
//   • A failure is its OWN state (fragility rule 13) — never an empty result and
//     never a disappearing studio. Everything here renders beside inputs that
//     keep their values.
//   • If the user wasn't charged, the copy SAYS SO, unprompted, in GREEN. The
//     refund is real (lib/images/generate.ts releases the hold on every failure
//     path); a user who has to ask has already lost trust in the meter.
//
// Colour semantics (README): amber = insufficient balance + safety refusal, red =
// the failure moment, green = money and "you were not charged", After-Dark
// gradient = the 18+ flag (informational, never a warning).

import { Button } from "@/components/ui/button";
import { usdFromMicro } from "@/components/images/price";
import { cn } from "@/lib/utils";

/** The doc's small uppercase state caption above each money/safety card. */
function StateLabel({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "font-mono text-[9px] font-semibold uppercase tracking-[0.06em]",
        className ?? "text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

/** The doc's 20–22px rounded-square glyph that opens each card. */
function CardGlyph({ tone, children }: { tone: "warning" | "destructive"; children: React.ReactNode }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-[22px] shrink-0 items-center justify-center rounded-md border text-[12px] leading-none",
        tone === "warning"
          ? "border-warning/40 bg-warning/15 text-warning"
          : "border-destructive/40 bg-destructive/15 text-destructive",
      )}
    >
      {children}
    </span>
  );
}

/** "You were not charged." — the design requirement, in money green, bound to the
 *  real refund (every path that renders it released the wallet hold). */
function NotCharged() {
  return <strong className="font-semibold text-success">You were not charged.</strong>;
}

/** The 18+ chip on an explicit-flagged image: the After-Dark gradient pill.
 *  Informational, NOT a warning and NOT a gate — the flag matters later, at
 *  publish time (§10.1 allow-and-flag). The whole platform is 18+, so this labels
 *  the image, it doesn't restrict it. */
export function ExplicitBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "rounded bg-after-dark px-1.5 py-[3px] font-mono text-[9px] font-semibold uppercase tracking-[0.05em] text-white",
        className,
      )}
      title="Flagged as explicit by the content check"
    >
      18+
    </span>
  );
}

/**
 * Insufficient balance — §01's "generate disabled, never hidden". This card is
 * the MESSAGE only; the Top up button and the still-priced, still-visible
 * Generate button live in the studio's action row, exactly as the frame draws
 * them. Nothing here unmounts the prompt or the model, so they survive the
 * top-up round-trip.
 */
export function InsufficientBalance({
  priceMicro,
  availableMicro,
}: {
  priceMicro: number;
  availableMicro: number | null;
}) {
  return (
    <div
      role="status"
      className="flex items-start gap-2.5 rounded-[10px] border border-warning/35 bg-warning/[0.07] px-3 py-3 text-sm"
    >
      <CardGlyph tone="warning">$</CardGlyph>
      <span className="min-w-0 flex-1 leading-relaxed">
        This image costs <strong className="font-semibold text-success">{usdFromMicro(priceMicro)}</strong>
        {availableMicro != null ? (
          <> — your balance is {usdFromMicro(Math.max(0, availableMicro))}.</>
        ) : (
          <> — you don&rsquo;t have enough credit.</>
        )}{" "}
        <strong className="font-semibold text-foreground">Top up</strong> to generate.
      </span>
    </div>
  );
}

/**
 * A failed generation. Our fault, refunded, one tap to retry — and the inputs
 * above are untouched, so "Try again" really is one tap. `message` is already
 * sanitized server-side (upstream-error.ts); no provider body ever reaches here.
 */
export function GenerationFailed({
  message,
  onRetry,
  onDismiss,
}: {
  message: string;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  return (
    <div role="alert" className="flex flex-col gap-2">
      <StateLabel className="text-destructive">Generation failed</StateLabel>
      <div className="flex items-start gap-2.5 rounded-[10px] border border-destructive/35 bg-destructive/[0.06] px-3 py-3 text-sm">
        <CardGlyph tone="destructive">!</CardGlyph>
        <span className="min-w-0 flex-1 leading-relaxed">
          {message} <NotCharged />
        </span>
      </div>
      <div className="flex items-center gap-3">
        <Button type="button" size="sm" onClick={onRetry}>
          Try again
        </Button>
        {/* DESIGN-DEVIATION: the frame draws only "Try again". Dismiss is
            pre-existing behaviour (clear the notice without spending again), kept
            as a quiet text control so the frame's one-button hierarchy holds. */}
        <button
          type="button"
          onClick={onDismiss}
          className="font-mono text-[10.5px] text-muted-foreground underline-offset-4 hover:underline pointer-coarse:min-h-11"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

/**
 * Refused by the content screen. Calm and non-accusatory by design: no policy
 * lecture, no accusation, no dead end — the prompt stays in the field, editable,
 * and the user pays nothing. `reason` comes from the screen task and is shown as
 * given (it is model-authored guidance, not a verdict to argue with).
 */
export function SafetyRefused({
  reason,
  prompt,
  onDismiss,
}: {
  reason: string;
  /** Echoed back as §02's "Prompt · kept" card — the reassurance that nothing
   *  the user wrote was thrown away. */
  prompt?: string;
  onDismiss: () => void;
}) {
  return (
    <div role="status" className="flex flex-col gap-2">
      <StateLabel className="text-warning">Refused by safety check</StateLabel>
      <div className="flex items-start gap-2.5 rounded-[10px] border border-warning/35 bg-warning/[0.07] px-3 py-3 text-sm">
        <CardGlyph tone="warning">◒</CardGlyph>
        <span className="min-w-0 flex-1 leading-relaxed">
          This image couldn&rsquo;t be created. <NotCharged /> Adjust the prompt and try again.
          {reason ? <span className="mt-1 block text-muted-foreground">{reason}</span> : null}
        </span>
      </div>
      {prompt ? (
        <div className="flex flex-col gap-1.5 rounded-[10px] border bg-card/60 px-3 py-2.5">
          <StateLabel>Prompt · kept</StateLabel>
          <p className="line-clamp-3 text-[11.5px] leading-relaxed text-foreground/85">{prompt}</p>
        </div>
      ) : null}
      <button
        type="button"
        onClick={onDismiss}
        className="self-start font-mono text-[10.5px] text-muted-foreground underline-offset-4 hover:underline pointer-coarse:min-h-11"
      >
        Dismiss
      </button>
    </div>
  );
}

/** In-place progress (§02). No cancel: the charge settles only on success, so
 *  stopping the wait would buy the user nothing and lose them the image they
 *  paid for. The prompt stays readable underneath — what produced this image is
 *  the one thing worth showing during a 30 s wait. */
export function GenerationProgress({
  compact = false,
  prompt,
}: {
  compact?: boolean;
  prompt?: string;
}) {
  return (
    <div className="flex flex-col gap-3.5">
      <div
        role="status"
        aria-live="polite"
        className={cn(
          "flex flex-col items-center justify-center gap-3 rounded-xl border bg-card/60",
          compact ? "min-h-[160px] px-4 py-6" : "min-h-[300px] px-4 py-10",
        )}
      >
        <span
          className="size-6 shrink-0 animate-spin rounded-full border-[3px] border-accent border-t-primary"
          aria-hidden="true"
        />
        <span className="font-mono text-[11.5px] text-muted-foreground">
          Generating… usually 10–30 s
        </span>
        {/* Indeterminate on purpose: the provider reports no progress, so a bar
            that looked determinate would be inventing a number. */}
        <span aria-hidden className="h-1.5 w-[180px] overflow-hidden rounded-full bg-accent">
          <span className="block h-full w-2/5 animate-pulse rounded-full bg-primary" />
        </span>
      </div>
      {prompt ? (
        <div className="flex flex-col gap-1.5 rounded-[10px] border bg-card/60 px-3 py-2.5">
          <StateLabel>Prompt</StateLabel>
          <p className="line-clamp-3 text-[11px] leading-relaxed text-muted-foreground">{prompt}</p>
        </div>
      ) : null}
    </div>
  );
}
