"use client";

// Keyboard paging for the server-rendered image lightbox (character hi-fi §04:
// "‹ › or arrow keys page the gallery; ✕ / backdrop / swipe-down dismisses").
// The lightbox is a PAGE (`?img=`), so the keys just drive the same URLs the
// rendered ‹ › links carry. Renders nothing.

import * as React from "react";
import { useRouter } from "next/navigation";

export function LightboxKeys({
  prevHref,
  nextHref,
  closeHref,
}: {
  prevHref: string | null;
  nextHref: string | null;
  closeHref: string;
}) {
  const router = useRouter();

  React.useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Never steal keys from a focused field (the comment composer).
      const t = e.target;
      if (
        t instanceof HTMLElement &&
        (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)
      ) {
        return;
      }
      if (e.key === "ArrowLeft" && prevHref) router.push(prevHref);
      else if (e.key === "ArrowRight" && nextHref) router.push(nextHref);
      else if (e.key === "Escape") router.push(closeHref);
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, prevHref, nextHref, closeHref]);

  return null;
}
