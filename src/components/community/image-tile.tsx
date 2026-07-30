import Link from "next/link";
import { characterImageUrl } from "@/lib/community/urls";
import type { GalleryTile } from "@/lib/community/gallery";

/**
 * ONE published-image tile — the cell of `/gallery`'s masonry and of
 * `/t/[tag]`'s mixed grid. Both render the same thing (art, the public ♥ count,
 * the 18+ badge, a link into the lightbox), so both render THIS (rule 3).
 *
 * Deliberately borderless: in the tag page's mixed grid the BORDER is what says
 * "this cell is a character, not an image" (wireframe §4a), and on the gallery
 * every cell is an image so a border adds nothing.
 *
 * No `"use client"` — it holds no state, so the client masonry and the server
 * tag page can each render it.
 */
export function ImageTile({ tile, name }: { tile: GalleryTile; name?: string }) {
  return (
    <Link
      href={characterImageUrl(tile.characterPublicId, tile.publicId, name)}
      className="group relative mb-3 block break-inside-avoid overflow-hidden rounded-lg focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
    >
      {/* Content-addressed bytes — immutable, so no cache-buster.
          eslint-disable-next-line @next/next/no-img-element */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={tile.url}
        alt={name ? `Published image of ${name}` : "Published image"}
        loading="lazy"
        className="w-full transition-transform group-hover:scale-[1.02]"
      />
      {/* §1a: the ♥ count is a passive overlay pinned bottom-RIGHT; the 18+ flag
          takes the opposite corner so neither ever covers the other. */}
      {tile.reactionCount > 0 ? (
        // One text node, not "♥ " + {count}: React splits an interpolation with
        // comment markers, which a screen reader reads as two fragments.
        <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded-full border border-border/60 bg-background/80 px-2.5 py-[3px] text-[10.5px] tabular-nums text-foreground/90 backdrop-blur">
          {`♥ ${tile.reactionCount}`}
        </span>
      ) : null}
      {tile.explicit ? (
        <span className="pointer-events-none absolute right-1.5 top-1.5 rounded-full border border-border/60 bg-background/80 px-2 py-[3px] text-[10px] font-semibold backdrop-blur">
          18+
        </span>
      ) : null}
    </Link>
  );
}
