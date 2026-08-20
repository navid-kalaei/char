"use client";

// Dismissing the `?img=` lightbox. Users expect ✕ / Esc / swipe-down to mean
// "back to where I was" (the gallery feed, a tag page, the character page —
// scroll position intact), but the lightbox is also a shareable URL that can be
// the FIRST page of a visit, where there is nowhere to go back to. So: go back
// when the current history entry was reached client-side (the previous entry is
// then guaranteed in-app), else fall through to the server-rendered closeHref.
//
// "Reached client-side" is read off the document's navigation timing entry: its
// `name` is the URL the document was LOADED at, so it differing from the current
// URL means a client-side navigation happened since. `img` and the hash are
// ignored in the comparison because ‹ › paging replaces within the lightbox —
// a direct load onto image A paged to image B is still a cold visit.

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

type Router = ReturnType<typeof useRouter>;

function reachedClientSide(): boolean {
  const nav = performance.getEntriesByType("navigation")[0];
  if (!(nav instanceof PerformanceNavigationTiming)) return false;
  const loaded = new URL(nav.name);
  const here = new URL(window.location.href);
  for (const u of [loaded, here]) {
    u.searchParams.delete("img");
    u.hash = "";
  }
  return loaded.href !== here.href;
}

export function closeLightbox(router: Router, closeHref: string) {
  if (reachedClientSide()) router.back();
  else router.push(closeHref);
}

/** The ✕ button — a real link to `closeHref` (works without JS, crawlable),
 *  upgraded to back-with-fallback on click. */
export function LightboxClose({ closeHref, className }: { closeHref: string; className?: string }) {
  const router = useRouter();
  return (
    <Link
      href={closeHref}
      aria-label="Close"
      className={className}
      onClick={(e) => {
        e.preventDefault();
        closeLightbox(router, closeHref);
      }}
    >
      ✕
    </Link>
  );
}
