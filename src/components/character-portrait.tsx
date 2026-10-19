"use client";

import * as React from "react";
import { Maximize2 } from "lucide-react";
import { ImageLightbox, ZoomButton } from "@/components/ui/image-lightbox";
import { cn } from "@/lib/utils";

interface CharacterPortraitProps {
  /** The grid art — a card/tile box, so the caller passes the TILE tier. */
  src: string;
  /** What the lightbox opens when no `gallery` is paged: an open view, so the
   *  MASTER (image-derivatives-webp-2026-10-18.md §4.7 pitfall 2 — one `src`
   *  feeding both boxes put a 400 px upscale in the full-screen viewer).
   *  Defaults to `src` for a caller that already passes the master. */
  lightboxSrc?: string;
  name: string;
  /** Initials shown if the artwork is missing or fails to load. */
  fallback: string;
  className?: string;
  /**
   * Shift the expand control left to leave the top-right corner free for an
   * overlaid actions menu (the library grid's ⋯ button). Without this the two
   * controls stack on hover.
   */
  reserveActionSlot?: boolean;
  /**
   * Sibling renders of this artwork (e.g. the creator's portrait candidates):
   * expanding then pages through them with the lightbox's ‹ › arrows, ← →
   * keys, and touch swipes, starting at `index` (where `src` sits in `urls`).
   */
  gallery?: { urls: string[]; index: number };
  /** Pill centered under the expanded image — replaces the name caption. A
   *  function receives the gallery index on screen, so the action can be about
   *  THAT image ("Use this portrait"). */
  lightboxAction?: React.ReactNode | ((index: number) => React.ReactNode);
  /** Above-the-fold artwork (a page's hero): fetch it with the document rather
   *  than lazily. The default suits a grid of cards; an LCP image that waits
   *  for the lazy pass is a measurable regression on a public page. */
  eager?: boolean;
  /** Controlled lightbox — lets a control OUTSIDE the artwork (the Ready card's
   *  candidate strip) open the same viewer. Pair it with a controlled
   *  `gallery.index` to open ON a chosen image: the viewer reads that index
   *  whenever it has not been paged. Uncontrolled when omitted. */
  lightboxOpen?: boolean;
  onLightboxOpenChange?: (open: boolean) => void;
  /** The whole artwork opens the viewer — what a thumb tries first. For a
   *  portrait that stands on its own (the cast card, a character page's hero).
   *  NOT for one inside a link (the library grid): there a tap on the art must
   *  stay the card's navigation, and the corner button is the only way in. */
  tapToExpand?: boolean;
}

/**
 * Poster-style character artwork for the grid: shows the upper portion of the
 * card art (object-top so faces stay in frame) with a rounded frame, and a
 * hover/focus "expand" control that opens the full, uncropped image full-size.
 */
export function CharacterPortrait({
  src,
  lightboxSrc = src,
  name,
  fallback,
  className,
  reserveActionSlot = false,
  gallery,
  eager = false,
  lightboxAction,
  lightboxOpen,
  onLightboxOpenChange,
  tapToExpand = false,
}: CharacterPortraitProps) {
  const [ownOpen, setOwnOpen] = React.useState(false);
  const open = lightboxOpen ?? ownOpen;
  const [errored, setErrored] = React.useState(false);
  // null = "not paged yet": the viewer sits on the CURRENT artwork, which also
  // makes an outside (controlled) open start there with no effect to sync it.
  const [paged, setPaged] = React.useState<number | null>(null);
  const count = gallery?.urls.length ?? 0;
  const galleryIdx = paged ?? gallery?.index ?? 0;
  const setOpen = (next: boolean) => {
    // Every open starts at the CURRENT artwork, wherever the last viewing
    // session left off.
    if (!next) setPaged(null);
    setOwnOpen(next);
    onLightboxOpenChange?.(next);
  };
  const action =
    typeof lightboxAction === "function" ? lightboxAction(galleryIdx) : lightboxAction;
  const art = (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={name}
      // Intrinsic 3:4 hint (the portrait aspect) — CSS sizes the box; this
      // only reserves the ratio before the bytes land (no CLS).
      width={768}
      height={1024}
      loading={eager ? "eager" : "lazy"}
      fetchPriority={eager ? "high" : undefined}
      onError={() => setErrored(true)}
      className="h-full w-full object-cover object-top transition-transform duration-300 group-hover/portrait:scale-[1.03]"
    />
  );

  return (
    <div className={cn("group/portrait relative overflow-hidden bg-muted", className)}>
      {errored ? (
        <div className="flex h-full w-full items-center justify-center bg-linear-to-br from-muted to-accent text-3xl font-semibold text-muted-foreground">
          {fallback}
        </div>
      ) : (
        <>
          {tapToExpand ? (
            <button
              type="button"
              onClick={() => setOpen(true)}
              aria-label={`View ${name} full size`}
              className="block h-full w-full cursor-zoom-in focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {art}
            </button>
          ) : (
            art
          )}
          {/* Subtle bottom scrim so overlaid text/controls stay legible. */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/3 bg-linear-to-t from-black/35 to-transparent opacity-0 transition-opacity group-hover/portrait:opacity-100" />
          <ZoomButton
            onClick={() => setOpen(true)}
            // With tapToExpand the artwork is the control: this stays only as a
            // mouse user's hover hint, out of the tab order and the a11y tree.
            tabIndex={tapToExpand ? -1 : undefined}
            aria-hidden={tapToExpand || undefined}
            className={cn(
              "absolute top-2 h-8 w-8 opacity-0 transition-opacity group-hover/portrait:opacity-100 focus-visible:opacity-100",
              // Touch screens can't hover-reveal — keep the control visible,
              // unless the artwork itself is the control (then it is clutter).
              tapToExpand ? "pointer-coarse:hidden" : "pointer-coarse:opacity-100",
              // Sit left of the always-visible ⋯ menu when one is overlaid.
              reserveActionSlot ? "right-12" : "right-2"
            )}
          >
            <Maximize2 className="h-4 w-4" />
          </ZoomButton>
        </>
      )}
      <ImageLightbox
        src={gallery?.urls[galleryIdx] ?? lightboxSrc}
        alt={name}
        caption={action ? undefined : name}
        action={action}
        nav={
          count > 1
            ? { index: galleryIdx, urls: gallery?.urls ?? [], onSelect: setPaged }
            : undefined
        }
        open={open}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}
