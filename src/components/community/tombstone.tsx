import { assertNever, cn } from "@/lib/utils";
import type { RemovalKind } from "@/lib/community/types";

/**
 * The shared tombstone primitive (community §6, wireframe "Community library"
 * §04, hi-fi Community Hi-Fi §04): what renders where content used to be. ONE
 * visual pattern — dashed frame + ⌀ — in two densities:
 *
 *   `page` — a direct URL whose content is gone: centred, roomy, and it keeps
 *            what survived (the attribution chip, frozen stats).
 *   `line` — a slot inside a list (a removed comment today): the ⌀ mark and one
 *            italic label, nothing else. The slot KEEPS ITS PLACE so replies keep
 *            an anchor and a chain never loses its trail.
 *
 * ponytail: no third "list row" density (the doc's poster-shaped fork/lineage/
 * gallery row) until those lists are restyled — the surfaces that own them are
 * later steps, and a variant with no mount is a guess about what they need.
 *
 * The mount owns the copy — per-type titles differ ("This chat was deleted by
 * its author") — but the four short labels are `tombstoneLabel()` below so three
 * surfaces can't spell them three ways. A moderation removal passes no chip
 * (§5: scrubbed).
 */
export function Tombstone({
  title,
  detail,
  variant = "page",
  children,
  className,
}: {
  title: string;
  detail?: string;
  variant?: "page" | "line";
  /** What survives the removal (attribution chip, frozen stats). */
  children?: React.ReactNode;
  className?: string;
}) {
  if (variant === "line") {
    return (
      <div className={cn("flex items-center gap-2.5", className)}>
        <Glyph className="size-7.5 rounded-lg text-[13px]" />
        <p className="min-w-0 truncate text-xs italic text-muted-foreground">{title}</p>
        {children}
      </div>
    );
  }

  return (
    <div
      className={cn(
        // --sidebar: one step BEHIND the page, so a tombstone reads as a hole
        // rather than a card with content in it.
        "flex flex-col items-center gap-4 rounded-xl border border-border bg-sidebar px-6 py-9 text-center sm:py-12",
        className,
      )}
    >
      <Glyph className="size-12 rounded-[14px] text-2xl sm:size-15" />
      <div className="flex flex-col items-center gap-1.5">
        <p className="text-base font-semibold text-muted-foreground">{title}</p>
        {detail ? (
          <p className="max-w-[19rem] text-xs leading-relaxed text-muted-foreground/70">{detail}</p>
        ) : null}
      </div>
      {children}
    </div>
  );
}

/** The mark itself — dashed, hollow, the same at every size. */
function Glyph({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        // The dash sits ABOVE --accent/--border (both 18% L) — at border level it
        // disappears against the sunken --sidebar plane. muted-foreground at low
        // alpha lands on the doc's hsl(222 18% 26%) without a token for one stroke.
        "flex shrink-0 items-center justify-center border-[1.5px] border-dashed border-muted-foreground/30 bg-card/60 text-muted-foreground/70",
        className,
      )}
    >
      ⌀
    </span>
  );
}

/**
 * The design's four labels, in one switch. `hidden` is the creator's gallery
 * hide (`published_image.hidden_by_character_creator`) — the content survives
 * elsewhere, so it is NOT a removal kind; hence the wider parameter.
 *
 * `RemovalKind` ends in assertNever: a new removal kind is a compile error here,
 * never an unlabelled placeholder.
 */
export function tombstoneLabel(kind: RemovalKind | "hidden"): string {
  switch (kind) {
    case "author":
      return "Deleted by author";
    case "moderation":
      return "Removed by moderation";
    case "account":
      return "Deleted user";
    case "hidden":
      return "Hidden by creator";
    default:
      return assertNever(kind);
  }
}
