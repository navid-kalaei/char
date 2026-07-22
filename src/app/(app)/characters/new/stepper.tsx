"use client";

// The design's −/n/+ batch-size stepper. Used by both the nominee count and the
// avatar batch, so the clamping lives in one place.

export function Stepper({
  value,
  min,
  max,
  onChange,
  label,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
  /** What is being counted, for the buttons' accessible names ("nominees"). */
  label: string;
}) {
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const btn =
    "px-3 py-1.5 text-sm font-semibold text-muted-foreground transition hover:text-foreground disabled:opacity-40 pointer-coarse:px-4 pointer-coarse:py-2.5";

  return (
    <span className="inline-flex items-center overflow-hidden rounded-lg border bg-background/40">
      <button
        type="button"
        onClick={() => onChange(clamp(value - 1))}
        disabled={value <= min}
        aria-label={`Fewer ${label}`}
        className={`${btn} border-r`}
      >
        −
      </button>
      <span aria-live="polite" className="px-3 text-sm font-semibold tabular-nums">
        {value}
      </span>
      <button
        type="button"
        onClick={() => onChange(clamp(value + 1))}
        disabled={value >= max}
        aria-label={`More ${label}`}
        className={`${btn} border-l`}
      >
        +
      </button>
    </span>
  );
}
