"use client";

// The /c/[id] hero's ART column: the portrait EXPANDS (paging this character's
// published gallery with ‹ ›, arrow keys and swipe) and a strip of the newest
// gallery images under it, "the ones here → all of them" — the two moves the
// cast Ready card makes (`build-ready-portrait.tsx`), minus the picking. Nothing on a public page is the viewer's to choose, so the viewer's
// action slot holds the doors instead of "Use this portrait": the generate door
// on EVERY image (the portrait included — an action row that appears on some
// images and not others reads as a bug), plus the image's own page when it has
// one.
//
// Why a strip here when the Gallery grid is two sections down: the grid is
// below the fold on every viewport, and the hero art was the one image on this
// page that could not be opened at all. The grid stays what it has to be — a
// crawlable row of links to `/i/<id>`, where the reactions and comments live;
// the strip is the teaser, and its "+N" opens the viewer rather than competing
// with that. Layout is local (CLAUDE.md §18: no shared strip component); the
// "+N" cell and the order are not.
//
// The generate door is a TEXT LINK under the column, not a seat in the strip
// (owner call 2026-09-20). The chat filmstrip leads with a ✨ tile because that
// strip is the viewer's own work with the composer beside it; this strip is
// other people's published images, and "make one" at its head mixed the two —
// and on an empty gallery degraded to a lone violet block under the portrait.
// The cast card hangs its secondary action under the strip the same way
// ("Change portrait in the workbench →"), and keeps the Studio door in the
// lightbox pill; this column does both.

import * as React from "react";
import Link from "next/link";
import { CharacterPortrait } from "@/components/character-portrait";
import { OverflowTile } from "@/components/images/image-states";
import { publishedImageUrl } from "@/lib/community/urls";
import { cn } from "@/lib/utils";

/** Seats in the strip. Four fills the 224px portrait column at a legible size;
 *  past that a tile is a smudge. */
const STRIP_SEATS = 4;

// `max-w-[51px]`: four tiles plus three 6px gaps fill the 224px portrait
// column. The cap is the point — `flex-1` alone let ONE tile stretch to the
// whole 224px, i.e. a second giant crop of the same face under the artwork
// (the cast strip hit this exact trap and fixed it the same way). Tiles shrink
// on a narrow column, never grow past a thumb.
const TILE =
  "relative min-w-0 max-w-[51px] flex-1 overflow-hidden rounded-md border transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";

const LIGHTBOX_PILL =
  "rounded-full border border-white/20 bg-white/10 px-4 py-2 text-[13px] font-medium text-white backdrop-blur-xs transition-colors hover:bg-white/20";

/** One published image of this character, as the hero needs it. */
export interface HeroImage {
  publicId: string;
  /** The 1200 px WebP view (`?view=1`) — what the viewer shows. */
  viewUrl: string;
  /** The WebP tile — what the 50px strip shows. */
  tileUrl: string;
}

/** Where "make an image of this character" leads for THIS viewer: the Studio
 *  for someone holding a copy, otherwise the chat that creates one. Computed
 *  once by the profile so the strip, the viewer and the Gallery empty state
 *  all name the same door in the same words. */
export interface GenerateDoor {
  href: string;
  /** The sentence — "Generate an image", "Start chat to generate images". */
  label: string;
}

export function CharacterHeroArt({
  avatarUrl,
  name,
  images,
  door,
  className,
}: {
  avatarUrl: string;
  name: string;
  /** Live, non-hidden gallery images, newest first. Empty is normal: the
   *  portrait still expands, the strip is simply absent. */
  images: HeroImage[];
  door: GenerateDoor;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  // Index 0 IS the portrait, so gallery image `i` sits at `i + 1`. Closing
  // returns to the portrait, the way every open starts there.
  const [at, setAt] = React.useState(0);
  const urls = React.useMemo(
    () => [avatarUrl, ...images.map((img) => img.viewUrl)],
    [avatarUrl, images],
  );
  const openAt = (index: number) => {
    setAt(index);
    setOpen(true);
  };

  return (
    <div className={cn("flex-col gap-2", className)}>
      <CharacterPortrait
        src={avatarUrl}
        name={name}
        fallback={name.slice(0, 2).toUpperCase()}
        // The hero is the LCP image on this page — never the lazy pass.
        eager
        tapToExpand
        className="aspect-3/4 w-full rounded-xl border border-border shadow-xl shadow-black/40"
        gallery={images.length > 0 ? { urls, index: at } : undefined}
        lightboxOpen={open}
        onLightboxOpenChange={(next) => {
          setOpen(next);
          if (!next) setAt(0);
        }}
        lightboxAction={viewerAction(images, door)}
      />
      {images.length > 0 ? <GalleryStrip images={images} onOpenAt={openAt} /> : null}
      {/* The door, said once in plain words. `pointer-coarse:min-h-11` keeps
          the small text a real target on touch. */}
      <Link
        href={door.href}
        className="flex items-center gap-1 self-start text-[11px] font-medium text-primary underline-offset-2 transition-colors hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring touch-zone"
      >
        <span aria-hidden>✦</span>
        {door.label}
      </Link>
    </div>
  );
}

/** The viewer's action row, the same on every image and in both mounts: the
 *  generate door, then — for a published image, which has a page of its own —
 *  the way there. Index 0 is the portrait. */
function viewerAction(images: HeroImage[], door: GenerateDoor) {
  return function action(index: number) {
    const img = index > 0 ? images[index - 1] : undefined;
    return (
      <span className="flex flex-wrap items-center justify-center gap-2">
        <Link href={door.href} className={LIGHTBOX_PILL}>
          <span aria-hidden>✦ </span>
          {door.label}
        </Link>
        {img ? (
          <Link href={publishedImageUrl(img.publicId)} className={LIGHTBOX_PILL}>
            Open image page →
          </Link>
        ) : null}
      </span>
    );
  };
}

/**
 * The PHONE hero's art (below `sm`, where `CharacterHeroArt` is hidden): the
 * full-bleed banner. A tap opens the same viewer on the same pictures — the
 * portrait, then the gallery — with the same action row (M-14). No strip: the
 * banner IS the hero there, and the Gallery section is the way to the rest.
 * Fills its positioned parent; the parent's chrome (back, ☆, Share) sits above.
 */
export function CharacterHeroBanner({
  avatarUrl,
  name,
  images,
  door,
}: {
  avatarUrl: string;
  name: string;
  images: HeroImage[];
  door: GenerateDoor;
}) {
  const urls = [avatarUrl, ...images.map((img) => img.viewUrl)];
  return (
    <CharacterPortrait
      src={avatarUrl}
      name={name}
      fallback={name.slice(0, 2).toUpperCase()}
      // The phone page's LCP image — never the lazy pass.
      eager
      tapToExpand
      className="absolute inset-0"
      gallery={images.length > 0 ? { urls, index: 0 } : undefined}
      lightboxAction={viewerAction(images, door)}
    />
  );
}

/**
 * The newest gallery images under the artwork — tiles that open the viewer ON
 * the one tapped — then "+N". House order for a picker row (`[action] →
 * pending → thumbs → +N`): this row has no arriving cell (nothing renders on
 * a public page) and no action seat (the door is the link under the column).
 */
function GalleryStrip({
  images,
  onOpenAt,
}: {
  images: HeroImage[];
  /** Takes the LIGHTBOX index (offset by the portrait at 0). */
  onOpenAt: (index: number) => void;
}) {
  // The last seat becomes "+N" only when it would otherwise hide images.
  const overflows = images.length > STRIP_SEATS;
  const thumbs = images.slice(0, overflows ? STRIP_SEATS - 1 : STRIP_SEATS);
  const rest = images.length - thumbs.length;

  return (
    <div className="flex gap-1.5">
      {thumbs.map((img, i) => (
        <button
          key={img.publicId}
          type="button"
          onClick={() => onOpenAt(i + 1)}
          aria-label={`Gallery image ${i + 1} of ${images.length.toLocaleString("en-US")}`}
          className={cn(TILE, "border-border bg-muted hover:border-foreground/40")}
          style={{ aspectRatio: "3 / 4" }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is the app's own serving route */}
          <img
            src={img.tileUrl}
            alt=""
            width={72}
            height={96}
            loading="lazy"
            className="h-full w-full object-cover object-top"
          />
        </button>
      ))}
      {overflows ? (
        <OverflowTile
          count={rest}
          label={`View all ${images.length.toLocaleString("en-US")} gallery images`}
          onClick={() => onOpenAt(thumbs.length + 1)}
          className={cn(TILE, "rounded-md font-mono text-[11px]")}
          style={{ aspectRatio: "3 / 4" }}
        />
      ) : null}
    </div>
  );
}
