"use client";

// Audit T5: before the user's first turn the room offers the opening picker
// (when the card has alternate greetings). Nothing here sends. The three fixed
// starter chips were removed 2026-09-26: generic strings never fit the scene.

export function EmptyChatStarters({
  greetingCount,
  greetingIdx,
  onPickGreeting,
  disabled,
}: {
  /** Openings to choose between; under 2 renders nothing. */
  greetingCount: number;
  greetingIdx: number;
  onPickGreeting: (i: number) => void;
  disabled: boolean;
}) {
  if (greetingCount < 2) return null;
  return (
    <div
      role="group"
      aria-label="Choose an opening"
      className="flex flex-wrap items-center gap-1.5"
      data-testid="empty-chat-starters"
    >
      <span className="mr-1 text-xs text-muted-foreground">Opening</span>
      {Array.from({ length: greetingCount }, (_, i) => (
        <button
          key={i}
          type="button"
          aria-pressed={i === greetingIdx}
          aria-label={`Opening ${i + 1} of ${greetingCount}`}
          onClick={() => onPickGreeting(i)}
          disabled={disabled}
          className="h-7 min-w-7 rounded-full border px-2 text-xs tabular-nums text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 aria-pressed:border-primary/60 aria-pressed:bg-primary/10 aria-pressed:text-foreground pointer-coarse:h-11 pointer-coarse:min-w-11"
        >
          {i + 1}
        </button>
      ))}
    </div>
  );
}
