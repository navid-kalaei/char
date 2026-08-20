"use client";

// Touch paging for the mobile lightbox (lightbox hi-fi 2a): a transparent layer
// over the full-bleed art. Swipe left/right pages the SAME prev/next URLs the
// desktop ‹ › links carry (the lightbox stays a server-rendered `?img=` view),
// swipe down dismisses to the gallery, and a plain tap tells the bottom sheet
// to drop back to peek (2b: "tapping the art drops the sheet back to peek").
//
// The tap crosses to `LightboxRail` as a window event rather than lifted state:
// the two are siblings in a SERVER page, so there is no client parent to own
// the state without wrapping the whole lightbox in a client boundary.

import * as React from "react";
import { useRouter } from "next/navigation";
import { closeLightbox } from "@/components/community/lightbox-close";

export const LIGHTBOX_ART_TAP = "char:lightbox-art-tap";

const SWIPE_MIN_PX = 60;
/** Dominant-axis ratio: a diagonal flick shouldn't both page and dismiss. */
const SWIPE_AXIS_RATIO = 1.5;
const TAP_MAX_PX = 10;

export function LightboxTouch({
  prevHref,
  nextHref,
  closeHref,
  className,
}: {
  prevHref: string | null;
  nextHref: string | null;
  closeHref: string;
  className?: string;
}) {
  const router = useRouter();
  const start = React.useRef<{ x: number; y: number } | null>(null);

  function onTouchStart(e: React.TouchEvent) {
    const t = e.touches[0];
    if (t) start.current = { x: t.clientX, y: t.clientY };
  }

  function onTouchEnd(e: React.TouchEvent) {
    const s = start.current;
    start.current = null;
    const t = e.changedTouches[0];
    if (!s || !t) return;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (Math.abs(dx) > SWIPE_MIN_PX && Math.abs(dx) > Math.abs(dy) * SWIPE_AXIS_RATIO) {
      const href = dx < 0 ? nextHref : prevHref;
      // Paging REPLACES so the lightbox visit stays one history entry.
      if (href) router.replace(href);
    } else if (dy > SWIPE_MIN_PX && dy > Math.abs(dx) * SWIPE_AXIS_RATIO) {
      closeLightbox(router, closeHref);
    } else if (Math.abs(dx) < TAP_MAX_PX && Math.abs(dy) < TAP_MAX_PX) {
      window.dispatchEvent(new CustomEvent(LIGHTBOX_ART_TAP));
    }
  }

  return (
    <div
      aria-hidden
      className={className}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    />
  );
}
