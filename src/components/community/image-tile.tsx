import Link from "next/link";
import { FadeInImage } from "@/components/fade-in-image";
import {
  ReactionBar,
  type ReactionBarProps,
} from "@/components/community/reaction-bar";
import { publishedImageUrl } from "@/lib/community/urls";
import { GENERAL_REACTIONS, type ImageOrigin, type ReactionEmoji } from "@/lib/community/types";
import { ReactionCount } from "@/components/community/reaction-count";
import type { GalleryTile } from "@/lib/community/gallery";
import { cn } from "@/lib/utils";

/**
 * ONE published-image tile — the cell of `/i`'s masonry and of
 * `/t/[tag]`'s mixed grid. Both render the same thing (art, a hover-revealed
 * character name, a link to the image page `/i/<id>`), so both
 * render THIS
 * (rule 3).
 *
 * Two modes:
 *
 *  - **Passive** (no `quickReact` — the tag page, the profile tab): today's
 *    original cell, the whole tile one `<Link>` with a read-only reaction-total pill.
 *  - **Quick-react** (`/i`): the wireframe-§2a concern — a react tap must
 *    never be confusable with the navigate tap — is answered STRUCTURALLY: the
 *    `<Link>` wraps only the art, and the `ReactionBar` is a *sibling* footer
 *    below it (name left, three pinned pills + "+" right — always visible).
 *    No button-inside-anchor. The passive total pill is dropped
 *    here because the bar's per-glyph pills ARE the counts. The private ☆ still
 *    never appears on any grid.
 *
 * Deliberately borderless: in the tag page's mixed grid the BORDER is what says
 * "this cell is a character, not an image" (wireframe §4a), and on the gallery
 * every cell is an image so a border adds nothing.
 *
 * No `"use client"` — the tile holds no state (ReactionBar is its own client
 * island), so the client masonry and the server tag page can each render it.
 */
/** The three emoji a gallery tile always offers (❤️ 😂 😮 — the palette's lead);
 *  the rest live behind "+". Three fits beside a truncated name even in a
 *  2-column mobile grid. Derived, never retyped: the heart's variation selector
 *  must match the stored string exactly. */
const PINNED_REACTIONS: readonly ReactionEmoji[] = GENERAL_REACTIONS.slice(0, 3);

export function ImageTile({
  tile,
  name,
  origin,
  quickReact,
}: {
  tile: GalleryTile;
  name?: string;
  /** WHICH SHELF this grid is — threaded into the image page so its ‹ ›,
   *  filmstrip and ✕ are this grid's, not the character gallery's. Omit only
   *  where the character page IS the shelf. */
  origin?: ImageOrigin;
  /** Opt-in (gallery only): renders art-link + ReactionBar footer and drops the
   *  passive total pill. Absent = the original passive tile (tag page, profile). */
  quickReact?: {
    counts: ReactionBarProps["counts"];
    mine: ReactionBarProps["mine"];
    signedIn: boolean;
    /** The CURRENT gallery URL incl. sort — the sign-in prompt's return target. */
    returnTo: string;
  };
}) {
  // The passive total pill, bottom-right — the caption pads clear of it only
  // when it is there (quick-react tiles drop it, so their name gets the width).
  const showTotal = !quickReact && tile.reactionCount > 0;
  const art = (
    <Link
      href={publishedImageUrl(tile.publicId, origin)}
      data-attr="gallery:image-tile"
      className="group relative block overflow-hidden rounded-lg focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
    >
      {/* Content-addressed bytes — immutable, so no cache-buster. The real
          pixel dims give the <img> its intrinsic aspect ratio, so the box is
          reserved (and the skeleton pulses in it) BEFORE the bytes land —
          otherwise every arriving image reflows the whole column. */}
      <FadeInImage
        src={tile.tileUrl}
        alt={name ? `Published image of ${name}` : "Published image"}
        loading="lazy"
        width={tile.width ?? undefined}
        height={tile.height ?? undefined}
        className="h-auto w-full transition-transform group-hover:scale-[1.02]"
      />
      {/* Attribution: the character's name, revealed on hover AND keyboard focus
          (touch has neither — the image page names the character there). */}
      {name ? (
        <span
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent pl-2 pt-6 pb-1.5 text-[11px] font-medium text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100",
            showTotal ? "pr-16" : "pr-2",
          )}
        >
          <span className="block truncate">{name}</span>
        </span>
      ) : null}
      {/* §1a: the reaction total is a passive overlay pinned bottom-RIGHT. On
          quick-react tiles the bar's own pills replace it. No 18+ badge: the
          platform is 18+ by construction. */}
      {showTotal ? (
        <ReactionCount
          count={tile.reactionCount}
          className="pointer-events-none absolute bottom-1.5 right-1.5 rounded-full border border-border/60 bg-background/80 px-2.5 py-[3px] text-[10.5px] text-foreground/90 backdrop-blur"
        />
      ) : null}
    </Link>
  );

  if (!quickReact) {
    return <div className="mb-3 break-inside-avoid">{art}</div>;
  }

  return (
    <div className="mb-3 break-inside-avoid">
      {art}
      {/* The familiar card footer (Pinterest / ArtStation): always visible,
          just a short fixed row of reaction pills; the name stays a hover
          reveal over the art, as on every other grid. A sibling of the
          link, never inside it, so a react tap is never a navigate tap. */}
      <div className="mt-2">
        <ReactionBar
          targetKind="image"
          targetId={tile.publicId}
          counts={quickReact.counts}
          mine={quickReact.mine}
          signedIn={quickReact.signedIn}
          returnTo={quickReact.returnTo}
          pinned={PINNED_REACTIONS}
        />
      </div>
    </div>
  );
}
