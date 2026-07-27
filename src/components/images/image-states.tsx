"use client";

// The money & safety states of the generation flow (Prompt 8 §02), as small
// self-contained pieces so the studio reads as a state machine instead of a wall
// of conditional JSX.
//
// Two rules run through all of them:
//   • A failure is its OWN state (fragility rule 13) — never an empty result and
//     never a disappearing studio. Everything here renders beside inputs that
//     keep their values.
//   • If the user wasn't charged, the copy SAYS SO, unprompted. The refund is
//     real (lib/images/generate.ts releases the hold on every failure path); a
//     user who has to ask has already lost trust in the meter.

import Link from "next/link";
import { AlertTriangle, ShieldAlert, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usdFromMicro } from "@/components/images/price";

/** The 18+ chip on an explicit-flagged image. Informational, NOT a warning and
 *  NOT a gate — the flag matters later, at publish time (§10.1 allow-and-flag).
 *  The whole platform is 18+, so this labels the image, it doesn't restrict it. */
export function ExplicitBadge({ className }: { className?: string }) {
  return (
    <span
      className={
        className ??
        "rounded-md border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-400"
      }
      title="Flagged as explicit by the content check"
    >
      18+
    </span>
  );
}

/**
 * Insufficient balance — the wireframe's "generate disabled, never hidden". The
 * price stays legible, the nudge is inline (not a blocking modal), and the model
 * + prompt survive the top-up round-trip because nothing here unmounts them.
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
      className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm"
    >
      <Wallet className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        This image costs <strong>{usdFromMicro(priceMicro)}</strong>
        {availableMicro != null ? (
          <> — your balance is {usdFromMicro(Math.max(0, availableMicro))}.</>
        ) : (
          <> — you don&rsquo;t have enough credit.</>
        )}{" "}
        Top up to generate.
      </span>
      <Link href="/settings/billing">
        <Button type="button" size="sm">
          Top up
        </Button>
      </Link>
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
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <strong>Generation failed.</strong> {message}
      </span>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        Try again
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>
        Dismiss
      </Button>
    </div>
  );
}

/**
 * Refused by the content screen. Calm and non-accusatory by design: no policy
 * lecture, no accusation, no dead end — the prompt stays in the field, editable,
 * and the user pays nothing. `reason` comes from the screen task and is shown as
 * given (it is model-authored guidance, not a verdict to argue with).
 */
export function SafetyRefused({ reason, onDismiss }: { reason: string; onDismiss: () => void }) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-sm"
    >
      <ShieldAlert
        className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1">
        <strong>This image couldn&rsquo;t be created.</strong> You were not charged. Adjust the
        prompt and try again.
        {reason ? <span className="mt-1 block text-muted-foreground">{reason}</span> : null}
      </span>
      <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>
        Dismiss
      </Button>
    </div>
  );
}

/** In-place progress. No cancel: the charge settles only on success, so stopping
 *  the wait would buy the user nothing and lose them the image they paid for. */
export function GenerationProgress({ compact = false }: { compact?: boolean }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={
        compact
          ? "flex items-center gap-3 rounded-lg border bg-muted/30 px-3 py-3 text-sm"
          : "flex items-center gap-3 rounded-xl border bg-muted/30 px-4 py-6 text-sm"
      }
    >
      <span
        className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-primary border-t-transparent"
        aria-hidden="true"
      />
      <span>Generating… usually 10–30 s</span>
    </div>
  );
}
