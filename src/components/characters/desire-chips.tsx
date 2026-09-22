// "Into / Not into" — the character's kinks, turn-ons and turn-offs as two
// chip rows. ONE declaration for every sheet that shows them (the chat room's
// character sheet, the cast card), so the vocabulary and the read order can't
// drift: what they are into first, then the limits. Renders nothing when the
// card has no desire block. Pure presentational — the caller decides where the
// row sits and whether it is inside a `ph-no-capture` container (it must be:
// this is character content).

import { cn } from "@/lib/utils";
import type { CharacterDesire } from "@/lib/characters/character-card";

export const INTO_LABEL = "Into";
export const NOT_INTO_LABEL = "Not into";

function ChipRow({ label, items, tone }: { label: string; items: string[]; tone: "into" | "not" }) {
  if (items.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground">{label}</span>
      <ul aria-label={label} className="flex flex-wrap gap-1.5">
        {items.map((item) => (
          <li
            key={item}
            className={cn(
              "rounded-full border px-2.5 py-0.5 text-[11px]",
              tone === "into"
                ? "border-primary/30 bg-primary/10 text-foreground/90"
                : "border-border bg-background/40 text-muted-foreground line-through decoration-muted-foreground/60",
            )}
          >
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DesireChips({ desire, className }: { desire: CharacterDesire | undefined; className?: string }) {
  if (!desire) return null;
  // Kinks and turn-ons read as one "into" list: the split is the builder's,
  // not the reader's. Order is kept (kinks first — the named ones).
  const into = [...desire.kinks, ...desire.turnOns.filter((t) => !desire.kinks.includes(t))];
  if (into.length === 0 && desire.turnOffs.length === 0) return null;
  return (
    <div className={cn("flex min-w-0 flex-col gap-2.5", className)}>
      <ChipRow label={INTO_LABEL} items={into} tone="into" />
      <ChipRow label={NOT_INTO_LABEL} items={desire.turnOffs} tone="not" />
    </div>
  );
}
