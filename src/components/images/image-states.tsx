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
// the failure moment, green = money and "you were not charged".

import Link from "next/link";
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

/**
 * Insufficient balance — the ONLY unprompted money UI (Hi-Fi v2 state 3), and
 * §01's "generate disabled, never hidden". It sits where the composer's settings
 * row was, with the fix (Top up) beside the fact. Nothing here unmounts the
 * prompt or the model, so they survive the top-up round-trip. `children` is the
 * studio's count stepper riding along, so "drop the count to afford it" stays
 * one tap away while the chips are hidden.
 */
export function InsufficientBalance({
  count = 1,
  priceMicro,
  availableMicro,
  noun = "image",
  children,
}: {
  /** How many images the press would buy — the banner prices the whole press. */
  count?: number;
  priceMicro: number;
  availableMicro: number | null;
  /** What the press buys. The creator reuses this banner for suggestions and
   *  characters, and "6 images need …" on a screen with no images in it is a
   *  lie about what the money is for. Regular plural only — every noun this
   *  takes has one. */
  noun?: string;
  children?: React.ReactNode;
}) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2.5 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2.5 text-xs text-warning"
    >
      <CardGlyph tone="warning">$</CardGlyph>
      {/* min-w keeps the sentence a readable column on a phone — the stepper
          and Top up wrap below it instead of squeezing it one word per line. */}
      <span className="min-w-40 flex-1 leading-relaxed">
        {count} {noun}
        {count > 1 ? "s" : ""} need{count > 1 ? "" : "s"}{" "}
        <strong className="font-mono font-bold">{usdFromMicro(count * priceMicro)}</strong>
        {availableMicro != null ? (
          <>
            {" "}
            — you have <strong className="font-mono font-bold">{usdFromMicro(Math.max(0, availableMicro))}</strong>.
          </>
        ) : (
          <> — you don’t have enough credit.</>
        )}{" "}
        Nothing was charged.
      </span>
      {children}
      {/* ml-auto: when the banner wraps (phones), Top up right-aligns on its row
          instead of landing bottom-left under the floating nav avatar. */}
      <Link href="/settings/billing" className="ml-auto shrink-0">
        <Button type="button" size="sm" className="min-h-9 px-3.5 text-xs pointer-coarse:min-h-11">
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
    <div role="alert" className="flex flex-col gap-2">
      <StateLabel className="text-destructive">Generation failed</StateLabel>
      <div className="flex items-start gap-2.5 rounded-md border border-destructive/35 bg-destructive/[0.06] px-3 py-3 text-sm">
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
      <div className="flex items-start gap-2.5 rounded-md border border-warning/35 bg-warning/[0.07] px-3 py-3 text-sm">
        <CardGlyph tone="warning">◒</CardGlyph>
        <span className="min-w-0 flex-1 leading-relaxed">
          This image couldn’t be created. <NotCharged /> Adjust the prompt and try again.
          {reason ? <span className="mt-1 block text-muted-foreground">{reason}</span> : null}
        </span>
      </div>
      {prompt ? (
        <div className="flex flex-col gap-1.5 rounded-md border bg-card/60 px-3 py-2.5">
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
 *  paid for. A slim status row — the arriving images' skeleton tiles in the
 *  library strip are where the wait is actually shown (owner call 2026-07-31);
 *  the prompt field above stays editable so the next generation can be queued. */
export function GenerationProgress({ count = 1 }: { count?: number }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-3 rounded-md border bg-card/60 px-3 py-2.5"
    >
      <span
        className="size-4 shrink-0 animate-spin rounded-full border-2 border-accent border-t-primary"
        aria-hidden="true"
      />
      <span className="font-mono text-[11.5px] text-muted-foreground">
        {count > 1 ? `Generating ${count} images…` : "Generating… usually 10–30 s"}
      </span>
      {/* Indeterminate on purpose: the provider reports no progress, so a bar
          that looked determinate would be inventing a number. */}
      <span aria-hidden className="ml-auto h-1.5 w-[120px] overflow-hidden rounded-full bg-accent">
        <span className="block h-full w-2/5 animate-pulse rounded-full bg-primary" />
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The thumbnail-strip tile vocabulary.
//
// Five surfaces show a row of generated-image thumbs — the chat filmstrip, the
// studio library strip, the character image library, the creator's portrait rail
// and the cast Ready card. Each row is laid out locally (fixed quarters, flex-1,
// a scroll track, a wrapping row, a two-column grid), but the NON-thumb cells in
// it are the same two things everywhere, and they are declared HERE and nowhere
// else. `npm run test:image-strips` enforces that.
//
// Reading order in every picker row: what is ARRIVING, then what is HERE, then
// the DOOR to all of it — `[action] → pending → thumbs → +N`, with the overflow
// tile in the terminator seat. (A transcript row like the studio thread is not a
// picker: it appends chronologically and trails its pending tiles.) That order
// drifted in the cast strip and put the door mid-row; the guard pins it now.
// ---------------------------------------------------------------------------

/** The dashed arriving-image tile — filmstrip/grid scale by default; the studio
 *  reuses it at canvas scale (empty-library first press) via `className`. */
export function PendingImageTile({
  className,
  children,
  waiting = false,
}: {
  className?: string;
  /** Extra caption under the spinner (the canvas-scale "arriving…"). */
  children?: React.ReactNode;
  /** The job is PARKED behind a brake — rate limit, full queue — not working.
   *  The spinner STOPS: a tile spinning through a 60 s penalty box tells the
   *  same lie as the word "rendering", and the honest wait is the whole point
   *  of `waitingLabel`. The caller still owns the sentence saying why. */
  waiting?: boolean;
}) {
  return (
    <span
      role="status"
      // The rendering name is load-bearing — surfaces count their in-flight
      // tiles by it. A parked tile says something different because it IS
      // something different.
      aria-label={waiting ? "Waiting to generate image" : "Generating image"}
      className={cn(
        "flex aspect-[3/4] w-full flex-col items-center justify-center gap-2 rounded-9 border-2 border-dashed border-border bg-muted/30",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-3.5 shrink-0 rounded-full border-2 border-accent border-t-remix",
          !waiting && "animate-spin motion-reduce:animate-none",
        )}
      />
      {children}
    </span>
  );
}

/** The `+N` tile that CLOSES a thumbnail row — the door to the full grid.
 *
 *  An EMPTY dashed card, never a thumbnail under a scrim (owner call
 *  2026-08-01): a scrimmed image still reads as "an image", and gives no clue
 *  that tapping it opens everything. It shares `border-dashed` with the pending
 *  tiles beside it and stays distinct the way it does in the studio strip —
 *  this one carries a count, a pending tile carries a spinner.
 *
 *  Geometry (radius, width basis, type scale) belongs to the row and rides
 *  `className`; the dashed-empty LOOK belongs here. */
export function OverflowTile({
  count,
  label,
  onClick,
  className,
  style,
}: {
  count: number;
  /** The accessible name — "See all 44 portraits", "View all 44 images". It
   *  carries the TOTAL, which the visible `+N` (the hidden remainder) does not. */
  label: string;
  onClick: () => void;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      style={style}
      className={cn(
        "flex items-center justify-center rounded-9 border border-dashed bg-card font-semibold tabular-nums text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground",
        className,
      )}
    >
      +{count.toLocaleString("en-US")}
    </button>
  );
}
