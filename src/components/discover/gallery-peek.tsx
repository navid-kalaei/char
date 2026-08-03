"use client";

// The gallery peek overlay — image entry points 3b + 5b.
//
// An OVERLAY, not a page: it opens over the browse grid and esc / click-out
// lands the visitor back at the same scroll position, which is the whole reason
// it exists (a page navigation loses the row you were reading).
//
// Deliberately NOT `character-peek.tsx`: that is the full-profile dialog
// (description, personality, scenario) and it stays exactly as it is. This one
// answers a different question — "what does this character LOOK like, and can I
// make more?" — and so carries exactly two exits, in the frames' order: violet
// ✨ Generate images on the LEFT, blue Start chatting on the RIGHT (the primary
// position). The /c/ page door is the avatar + name in the header, the universal
// profile convention; there is deliberately no "View full character page"
// footer row competing with the two real decisions.

import * as React from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { type Attribution } from "@/components/community/attribution-chip";
import { profileUrl } from "@/lib/community/urls";
import { cn } from "@/lib/utils";

/** How many thumbs the grid shows before the last cell becomes "+N". */
const PEEK_TILES = 8;

/** One published shot, as the card and the peek both need it. */
export interface PeekImage {
  /** The publication's public id — the lightbox's share target. */
  publicId: string;
  url: string;
}

/** A character's public gallery, as far as a browse surface needs it. */
export interface GalleryPeekData {
  /** Newest first, already capped for the wire (the card cycles these too). */
  images: PeekImage[];
  /** The TRUE live total — the pill and the header count both say this, which
   *  is not the same as `images.length` once the wire cap bites. */
  total: number;
}

export function GalleryPeek({
  data,
  name,
  avatarPath,
  characterHref,
  chatHref,
  generateHref,
  attribution,
  onClose,
}: {
  data: GalleryPeekData;
  name: string;
  avatarPath: string;
  characterHref: string;
  chatHref: string;
  generateHref: string;
  attribution: Attribution | null;
  onClose: () => void;
}) {
  const [lightbox, setLightbox] = React.useState<number | null>(null);

  // Esc closes — unless the lightbox is on top, which owns Escape while open.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && lightbox === null) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, lightbox]);

  // Lock the page behind the overlay and RESTORE the exact scroll position on
  // close — "lands back at the same scroll" is the frame's caption, and a naive
  // `overflow:hidden` alone silently jumps a long grid back to the top on some
  // browsers.
  React.useEffect(() => {
    const { body } = document;
    const y = window.scrollY;
    const prev = body.style.overflow;
    body.style.overflow = "hidden";
    return () => {
      body.style.overflow = prev;
      window.scrollTo(0, y);
    };
  }, []);

  const tiles = data.images.slice(0, PEEK_TILES);
  const overflow = data.total - tiles.length;
  const shown = lightbox !== null ? data.images[lightbox] : undefined;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${name} — gallery`}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-xs duration-150 animate-in fade-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-[460px] flex-col overflow-hidden rounded-15 border bg-card shadow-2xl shadow-black/65 duration-200 animate-in zoom-in-95"
      >
        {/* ── header: the avatar + name ARE the /c/ page door ─────────────── */}
        <div className="flex items-center gap-2.5 border-b px-[15px] py-2.5">
          <Link
            href={characterHref}
            className="group/door flex min-w-0 items-center gap-2.5 focus-visible:outline-hidden"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- avatar routes
                authorize per-user; not an optimizable static asset. */}
            <img
              src={avatarPath}
              alt=""
              className="size-7 flex-none rounded-full border object-cover object-top"
            />
            <span className="truncate text-[13.5px] font-bold text-primary underline decoration-primary/50 underline-offset-[3px]">
              {name}
              <span aria-hidden className="ml-1 font-normal text-muted-foreground">
                →
              </span>
            </span>
          </Link>
          <span className="truncate font-mono text-[10px] text-muted-foreground">
            {`${data.total} ${data.total === 1 ? "image" : "images"}`}
            {attribution?.kind === "user" ? (
              <>
                {" · "}
                <Link
                  href={profileUrl(attribution.handle)}
                  className="text-foreground/70 underline decoration-border underline-offset-2"
                >
                  {`by @${attribution.handle}`}
                </Link>
              </>
            ) : null}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close gallery"
            className="ml-auto flex size-8 flex-none items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground pointer-coarse:size-11"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* ── body: 4-col grid of 3:4 thumbs ──────────────────────────────── */}
        {tiles.length === 0 ? (
          <p className="px-[15px] py-8 text-center text-xs text-muted-foreground">
            {`No public images of ${name} yet.`}
          </p>
        ) : (
          <div className="grid grid-cols-4 gap-2 px-[15px] py-[13px]">
            {tiles.map((img, i) => {
              const last = i === tiles.length - 1;
              return (
                <button
                  key={img.publicId}
                  type="button"
                  onClick={() => setLightbox(i)}
                  aria-label={`View image ${i + 1} of ${data.total}`}
                  className="relative aspect-[3/4] overflow-hidden rounded-9 border bg-muted/30 transition-colors hover:border-primary/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash>
                      is an authorizing route, not an optimizable static asset. */}
                  <img src={img.url} alt="" loading="lazy" className="h-full w-full object-cover" />
                  {last && overflow > 0 ? (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/70 font-mono text-xs font-bold text-white">
                      {`+${overflow}`}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}

        {/* ── footer: exactly two exits, violet left / blue right ─────────── */}
        <div className="flex gap-2.5 border-t px-[15px] pb-3.5 pt-2.5">
          <Link
            href={generateHref}
            className={cn(
              "flex h-[38px] flex-1 items-center justify-center rounded-9 border border-remix/40 bg-remix/10 text-[12.5px] font-semibold text-remix transition-colors hover:bg-remix/20",
              "pointer-coarse:min-h-11",
            )}
          >
            ✨ Generate images
          </Link>
          <Link
            href={chatHref}
            className="flex h-[38px] flex-1 items-center justify-center rounded-9 bg-primary text-[12.5px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90 pointer-coarse:min-h-11"
          >
            Start chatting
          </Link>
        </div>
      </div>

      {/* The existing lightbox — this peek links INTO it, it never reimplements
          one (arrow keys, touch swipe and the close affordance all live there). */}
      {shown ? (
        <ImageLightbox
          src={shown.url}
          alt={`${name} — generated image`}
          open
          onClose={() => setLightbox(null)}
          {...(data.images.length > 1 && lightbox !== null
            ? {
                nav: {
                  index: lightbox,
                  count: data.images.length,
                  onPrev: () =>
                    setLightbox((i) =>
                      i === null ? i : (i - 1 + data.images.length) % data.images.length,
                    ),
                  onNext: () =>
                    setLightbox((i) => (i === null ? i : (i + 1) % data.images.length)),
                },
              }
            : {})}
        />
      ) : null}
    </div>
  );
}
