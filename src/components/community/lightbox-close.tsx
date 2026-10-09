"use client";

// Dismissing the image lightbox (`/i/<id>`, `/images/<ref>`). Users expect
// ✕ / Esc / swipe-down to mean "back to where I was" (the gallery feed, a tag
// page, My images — scroll position intact), but the lightbox is also a
// shareable URL that can be the FIRST page of a visit, where there is nowhere
// to go back to. So: go back when the current history entry was reached
// client-side (the previous entry is then guaranteed in-app), else fall through
// to the server-rendered closeHref.
//
// "Reached client-side" is read off the document's navigation timing entry: its
// `name` is the URL the document was LOADED at. Paging (‹ ›, keys, swipe, the
// filmstrip) REPLACES within the viewer's own namespace, so a load at /i/A paged
// to /i/B is still a cold visit — hence the comparison is on the namespace
// (`/i/`, `/images/`), never on the full URL.

import { X } from "lucide-react";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

type Router = ReturnType<typeof useRouter>;

/**
 * Cold visit = the document was loaded INSIDE this viewer's namespace: the
 * directory of `herePathname` (`/i/A` → `/i/`) is a prefix of the load URL.
 * `/i` → `/i/A` and `/images` → `/images/B` are warm (the index has no trailing
 * slash); `/images/B` → `/i/P?from=m` is warm too, so ✕ on the public page
 * returns to the private viewer it was opened from.
 * ponytail: cold `/i/A` → ✕ (push `/i`) → tile `/i/C` → ✕ is judged cold again
 * and pushes `/i` — right landing, one extra history entry. Track our own
 * navigations in history.state if that ever matters.
 */
export function isColdVisit(loadedPathname: string, herePathname: string): boolean {
  const dir = herePathname.slice(0, herePathname.lastIndexOf("/") + 1);
  return loadedPathname.startsWith(dir);
}

function loadedPathname(): string | null {
  const nav = performance.getEntriesByType("navigation")[0];
  if (!(nav instanceof PerformanceNavigationTiming)) return null;
  return new URL(nav.name).pathname;
}

export function closeLightbox(router: Router, closeHref: string) {
  const loaded = loadedPathname();
  // No timing entry (an odd browser) reads as cold — the push is the safe
  // direction: it always lands somewhere sensible, back() may leave the site.
  if (loaded === null || isColdVisit(loaded, window.location.pathname)) router.push(closeHref);
  else router.back();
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
      <X className="h-4 w-4" aria-hidden />
    </Link>
  );
}
