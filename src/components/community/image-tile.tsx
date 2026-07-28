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
      className="group relative mb-3 block break-inside-avoid overflow-hidden rounded-xl focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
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
      <div className="pointer-events-none absolute inset-x-1.5 bottom-1.5 flex items-end justify-between gap-1">
        {/* One text node, not "♥ " + {count}: React splits an interpolation with
            comment markers, which a screen reader reads as two fragments. */}
        {tile.reactionCount > 0 ? (
          <span className="rounded-full bg-background/85 px-1.5 py-0.5 text-[11px] font-medium tabular-nums backdrop-blur">
            {`♥ ${tile.reactionCount}`}
          </span>
        ) : (
          <span />
        )}
        {tile.explicit ? (
          <span className="rounded-full bg-background/85 px-1.5 py-0.5 text-[10px] font-semibold backdrop-blur">
            18+
          </span>
        ) : null}
      </div>
    </Link>
  );
}
