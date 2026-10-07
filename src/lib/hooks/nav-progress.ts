// "A navigation has started and has not landed yet" — ONE signal, three readers:
// the shell lights the destination's tab the moment it is tapped, `NavProgress`
// draws the top bar when the wait gets long, and `PageTransition` animates
// the page body when the new page lands. Without it a tap on a page with no
// `loading.tsx` changed nothing on screen until the new page was ready, which
// read as a frozen app (mobile finding M-6).
//
// The start comes from Next's `onRouterTransitionStart` (`instrumentation-client`),
// which fires for every client navigation — <Link>, router.push/replace, back.
// The end is `NavProgress` seeing the committed URL change.
//
// The same start classifies the navigation as a PAGE CHANGE or not, for the
// body's view transition — `isPageChange` below is the ONE place that rule
// lives. Why a store flag and not React's `addTransitionType`: React hands the
// transition types to the FIRST eligible commit after the tap, and for a
// dynamic page Next's router commits an interim transition before the page
// lands, so the landing commit saw `types: null` (measured, mobile session 6).
// The flag here is still set when the new page commits, because `NavProgress`
// settles it only after the URL has changed.

import { useSyncExternalStore } from "react";
import { isCharacterPage, isPublicGroupPage, isPublishedImagePage } from "@/lib/community/urls";
import { isMyImagePage } from "@/lib/app-urls";

export type NavigationType = "push" | "replace" | "traverse";

/**
 * Does this navigation take the person to another PAGE, so the body should
 * animate? Not a page change:
 * - a query-only change (a sort, a tab, a filter): same place, different view;
 * - a TRAVERSE (browser back/forward, `router.back()`): Android and iOS draw
 *   their own back-swipe motion, and the bell's back and the /c sheet's close
 *   are both `router.back()`;
 * - the character sheet opening over a browse grid: from inside `(public)`,
 *   Next intercepts `/c/…` into the layout's modal slot and the page beneath
 *   stays mounted (`@modal/(.)c`);
 * - paging inside an image viewer (`/i/<id>` → `/i/<id>`, `/images/<ref>` →
 *   `/images/<ref>`): a swipe or arrow REPLACES the URL and the same picture
 *   stays on screen (finding M-15, part two).
 */
export function isPageChange(from: string, to: string, navigationType: NavigationType): boolean {
  if (navigationType === "traverse" || from === to) return false;
  if (isCharacterPage(to) && isPublicGroupPage(from)) return false;
  if (isPublishedImagePage(from) && isPublishedImagePage(to)) return false;
  if (isMyImagePage(from) && isMyImagePage(to)) return false;
  return true;
}

type Pending = { path: string; pageChange: boolean };

let pending: Pending | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

// A navigation that never lands (cancelled, or the same URL pushed again) must
// not leave the bar up or a tab lit forever.
const STUCK_MS = 10_000;

function set(next: Pending | null) {
  if (timer) clearTimeout(timer);
  timer = next === null ? null : setTimeout(() => set(null), STUCK_MS);
  if (pending?.path === next?.path && pending?.pageChange === next?.pageChange) return;
  pending = next;
  for (const fn of listeners) fn();
}

/** Called by Next with the destination href and how it was reached. */
export function navigationStarted(href: string, navigationType: NavigationType) {
  const to = new URL(href, window.location.href);
  // Same URL (a re-tap, a no-op replace): nothing will change, so nothing to
  // wait for. A query-only change is a navigation but not a different PLACE —
  // the bar may show, the path the shell lights stays the same.
  if (to.pathname === window.location.pathname && to.search === window.location.search) return;
  set({
    path: to.pathname,
    pageChange: !document.hidden && isPageChange(window.location.pathname, to.pathname, navigationType),
  });
}

// A view transition cannot run on a hidden document: Chrome rejects it with
// InvalidStateError ("Transition was aborted because of invalid state. Document
// hidden"), and React only swallows the exact messages it knows, which Chrome
// 154 no longer sends — so the rejection surfaced as a recoverable error on
// every tab switch mid-navigation. Drop the page-change flag the moment the tab
// hides; the tab highlight and bar keep the path. The landing commit is then a
// plain swap, which is what a hidden tab would have shown anyway.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && pending?.pageChange) set({ path: pending.path, pageChange: false });
  });
}

export function navigationSettled() {
  set(null);
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The pathname being navigated TO, or null when nothing is in flight. */
export function usePendingPath(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => pending?.path ?? null,
    () => null,
  );
}

/** True while a navigation to another PAGE is in flight (`isPageChange`). */
export function usePageChangePending(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => pending?.pageChange ?? false,
    () => false,
  );
}
