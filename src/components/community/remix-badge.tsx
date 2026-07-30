import Link from "next/link";
import { CornerUpRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { profileUrl } from "@/lib/community/urls";

/**
 * The remix badge (Epic H3, character wireframe §07) — "↗ remix of *Original* by
 * *@creator*". NON-OPTIONAL wherever a remix is shown: it is the credit the
 * original creator was promised at publish time, and the funnel back up the
 * chain that makes a remix outgrowing its original a win rather than a theft
 * (H5). On dense grids it SHRINKS to a corner glyph — it never disappears.
 *
 * Server component (no hooks), like AttributionChip: both variants render inside
 * server-rendered pages and cards.
 */

export interface RemixBadgeSource {
  /** The original's name at the pinned version — provenance, not its current
   *  name (see `RemixSource` in lib/community/remix.ts). */
  name: string;
  /** Canonical `/c/[id]/[slug]` of the original (a tombstoned one renders a
   *  stub — the link is still correct, and §1.3 wants it kept). */
  url: string;
  /** The original creator's handle, when they have one and are still around. */
  handle: string | null;
}

/**
 * `full` — hero and roomy cards: the whole "remix of X by @y" sentence.
 * Truncates to the original's NAME where width is tight; the name is the one
 * part that is always present.
 */
export function RemixBadge({
  source,
  className,
}: {
  source: RemixBadgeSource;
  className?: string;
}) {
  return (
    <span
      className={cn(
        // Violet owns the remix concept (hi-fi §07): --remix text on a faint
        // remix tint, never the neutral grey it shipped with.
        "inline-flex max-w-full items-center gap-1.5 rounded-full border border-remix/40 bg-remix/10 px-2.5 py-1 text-[11px] leading-4 text-remix",
        className,
      )}
    >
      <CornerUpRight className="h-3 w-3 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">
        remix of{" "}
        <Link
          href={source.url}
          className="font-semibold underline decoration-remix/50 underline-offset-2 hover:decoration-remix"
        >
          {source.name}
        </Link>
        {source.handle ? (
          <>
            {" by "}
            <Link
              href={profileUrl(source.handle)}
              className="font-medium underline decoration-remix/50 underline-offset-2 hover:decoration-remix"
            >
              {`@${source.handle}`}
            </Link>
          </>
        ) : null}
      </span>
    </span>
  );
}

/**
 * `glyph` — dense grids (Discover): a single ↗ corner mark that expands to the
 * full "remix of …" on hover/focus. Not a link (it lives inside a card that is
 * one big stretched link, and a nested anchor is invalid HTML) — the text is
 * still in the DOM, so it is readable to a crawler and a screen reader.
 */
export function RemixGlyph({
  source,
  className,
}: {
  source: RemixBadgeSource;
  className?: string;
}) {
  return (
    <span
      className={cn(
        // Collapsed to the glyph at rest; the label expands on card hover/focus.
        // grid-cols-[0fr]→[1fr] animates a width the content defines, so no
        // magic pixel width has to be kept in sync with the name.
        // Deep-violet backdrop on art (§07 corner glyph) — violet owns remix
        // even at glyph size.
        "pointer-events-none inline-flex max-w-full items-center gap-1 rounded-full border border-remix/50 bg-remix-deep/80 px-1.5 py-0.5 text-[10px] font-medium leading-4 text-remix shadow-xs backdrop-blur-sm",
        className,
      )}
      title={`Remix of ${source.name}`}
    >
      <CornerUpRight className="h-3 w-3 shrink-0" aria-hidden />
      <span className="grid grid-cols-[0fr] overflow-hidden transition-[grid-template-columns] duration-300 ease-out group-hover:grid-cols-[1fr] group-focus-within:grid-cols-[1fr] pointer-coarse:grid-cols-[1fr]">
        <span className="min-w-0 truncate">
          <span className="pr-1">remix of {source.name}</span>
        </span>
      </span>
    </span>
  );
}
