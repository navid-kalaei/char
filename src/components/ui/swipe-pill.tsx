"use client";

// The ‹ n / m › pager pill. Lifted from chat's message-row (slice 5 of Creator
// v2 needs the same control for alternate greetings, wireframe §03 Voice) —
// one implementation, two costumes. Chat keeps its "next past the newest
// generates a fresh reply" behavior by leaving `nextDisabled` unset.

import { ChevronLeft, ChevronRight } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";

export function SwipePill({
  idx,
  count,
  onPrev,
  onNext,
  disabled = false,
  nextDisabled = false,
  prevTitle = "Previous version",
  nextTitle = "Next version",
}: {
  idx: number;
  count: number;
  onPrev: () => void;
  onNext: () => void;
  disabled?: boolean;
  /** Bounded pagers (greetings) disable ›  at the end; chat's swipe control
   *  never does — past the newest it generates. */
  nextDisabled?: boolean;
  prevTitle?: string;
  nextTitle?: string;
}) {
  // Audit T2: with one version there is nothing to page — "1 / 1" and a dead ‹
  // are noise. Only › stays, because chat's › past the newest generates.
  const single = count <= 1;
  return (
    <div
      className="flex items-center rounded-full border text-muted-foreground"
      data-testid="swipe-controls"
    >
      {single ? null : (
        <>
      <IconButton
        aria-label={prevTitle}
        title={prevTitle}
        onClick={onPrev}
        disabled={disabled || idx === 0}
        className="h-7 w-7 rounded-full pointer-coarse:h-11 pointer-coarse:w-11"
      >
        <ChevronLeft className="h-3.5 w-3.5" />
      </IconButton>
      <span
        className="min-w-8 px-0.5 text-center text-[11px] tabular-nums text-foreground/80"
        data-testid="swipe-counter"
      >
        {idx + 1} / {count}
      </span>
        </>
      )}
      <IconButton
        aria-label={nextTitle}
        title={nextTitle}
        onClick={onNext}
        disabled={disabled || nextDisabled}
        className="h-7 w-7 rounded-full pointer-coarse:h-11 pointer-coarse:w-11"
      >
        <ChevronRight className="h-3.5 w-3.5" />
      </IconButton>
    </div>
  );
}
