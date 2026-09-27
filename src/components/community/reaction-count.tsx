import { Heart } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A public reaction TOTAL — the passive "N reactions" read-out on tiles, image
 * shelves, highlight cards and the story header. ONE declaration so every
 * surface draws the same mark: the outline lucide Heart that the story rows and
 * the inbox already use, never a typed glyph. It is deliberately NOT the ❤️
 * reaction — a total counts every loved reaction (`lovedTotal`), and a colour
 * emoji here would read as "N people picked ❤️".
 *
 * Callers own the container look (pill, border, size) through `className`; this
 * owns the icon, the number and the word. `labelled` shows the word (a stat row
 * of "N views · N reactions"); a compact pill keeps it for assistive tech only.
 */
export function ReactionCount({
  count,
  labelled = false,
  className,
}: {
  count: number;
  labelled?: boolean;
  className?: string;
}) {
  const word = count === 1 ? "reaction" : "reactions";
  return (
    <span className={cn("inline-flex items-center gap-1 tabular-nums", className)}>
      <Heart aria-hidden className="size-3 shrink-0" strokeWidth={2.25} />
      {/* One text node per audience: React splits `{count} {word}` with comment
          markers, which a screen reader reads as two fragments. */}
      {labelled ? (
        `${count} ${word}`
      ) : (
        <>
          <span aria-hidden>{count}</span>
          <span className="sr-only">{`${count} ${word}`}</span>
        </>
      )}
    </span>
  );
}
