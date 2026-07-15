import { MAX_DEPTH_SOURCE_CHARS } from "@/lib/text-limits";
import { cn } from "@/lib/utils";

/**
 * Live character counter for the at-depth prompt fields (author's note,
 * character's note, persona description). Shows how close the text is to the
 * shared guard-rail cap and flips destructive once it exceeds it — the same
 * number the server quotes when the save 400s. Purely informational: the zod
 * schema on the route is the actual gate, this just gives the author feedback
 * BEFORE they hit save (which is exactly what was missing — §11.20).
 */
export function CharCount({
  value,
  max = MAX_DEPTH_SOURCE_CHARS,
}: {
  value: string;
  max?: number;
}) {
  const count = value.length;
  const over = count > max;
  return (
    <span
      className={cn(
        "text-xs tabular-nums",
        over ? "text-destructive" : "text-muted-foreground"
      )}
    >
      {over ? (
        <span role="alert">
          {count.toLocaleString("en-US")} / {max.toLocaleString("en-US")} — too long
        </span>
      ) : (
        <>
          {count.toLocaleString("en-US")} / {max.toLocaleString("en-US")}
        </>
      )}
    </span>
  );
}
