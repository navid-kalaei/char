"use client";

// Audit T5: before the user's first turn the room offers a way in instead of a
// grey "say hi" line — the opening picker (when the card has alternate
// greetings) and a few starters that FILL the composer. Nothing here sends.

export const STARTER_PROMPTS = [
  "Hi! Tell me a little about yourself.",
  "*looks around* Where are we?",
  "What were you doing before I got here?",
] as const;

export function EmptyChatStarters({
  greetingCount,
  greetingIdx,
  onPickGreeting,
  onStarter,
  disabled,
}: {
  /** Openings to choose between; under 2 hides the picker. */
  greetingCount: number;
  greetingIdx: number;
  onPickGreeting: (i: number) => void;
  onStarter: (text: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-col gap-3" data-testid="empty-chat-starters">
      {greetingCount > 1 ? (
        <div role="group" aria-label="Choose an opening" className="flex flex-wrap items-center gap-1.5">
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
      ) : null}
      <div className="flex flex-wrap gap-2">
        {STARTER_PROMPTS.map((text) => (
          <button
            key={text}
            type="button"
            onClick={() => onStarter(text)}
            className="rounded-full border border-border/60 bg-card px-3 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground pointer-coarse:min-h-11"
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}
