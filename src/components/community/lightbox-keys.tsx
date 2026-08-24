"use client";

// Keyboard paging for the server-rendered image lightbox (character hi-fi §04:
// "‹ › or arrow keys page the gallery; ✕ / backdrop / swipe-down dismisses").
// The lightbox is a PAGE (`/i/<id>`, `/images/<ref>`), so the keys just drive
// the same URLs the rendered ‹ › links carry. Renders nothing.

import * as React from "react";
import { useRouter } from "next/navigation";
import { closeLightbox } from "@/components/community/lightbox-close";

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
      // Escape belongs to an open menu/dialog first (they close on it) — a
      // single press must not ALSO dismiss the whole lightbox underneath it.
      // Paging REPLACES so the whole lightbox visit is one history entry —
      // ✕/Esc/back exit in one step instead of unwinding every image seen.
      if (e.key === "ArrowLeft" && prevHref) router.replace(prevHref);
      else if (e.key === "ArrowRight" && nextHref) router.replace(nextHref);
      else if (e.key === "Escape" && !document.querySelector("[role='menu'],[role='dialog']"))
        closeLightbox(router, closeHref);
      else return;
      e.preventDefault();
    }
    // CAPTURE phase: the open-menu/dialog check must run before the popover's
    // own document-level Escape handler unmounts the menu — in the bubble
    // phase the menu is already gone and Escape would dismiss the lightbox too.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [router, prevHref, nextHref, closeHref]);

  return null;
}
