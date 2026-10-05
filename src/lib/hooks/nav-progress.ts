// "A navigation has started and has not landed yet" — ONE signal, two readers:
// the shell lights the destination's tab the moment it is tapped, and
// `NavProgress` draws the top bar when the wait gets long. Without it a tap on
// a page with no `loading.tsx` changed nothing on screen until the new page
// was ready, which read as a frozen app (mobile finding M-6).
//
// The start comes from Next's `onRouterTransitionStart` (`instrumentation-client`),
// which fires for every client navigation — <Link>, router.push/replace, back.
// The end is `NavProgress` seeing the committed URL change.

import { useSyncExternalStore } from "react";

let pending: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

// A navigation that never lands (cancelled, or the same URL pushed again) must
// not leave the bar up or a tab lit forever.
const STUCK_MS = 10_000;

function set(next: string | null) {
  if (timer) clearTimeout(timer);
  timer = next === null ? null : setTimeout(() => set(null), STUCK_MS);
  if (pending === next) return;
  pending = next;
  for (const fn of listeners) fn();
}

/** Called by Next with the destination href. */
export function navigationStarted(href: string) {
  const to = new URL(href, window.location.href);
  // Same URL (a re-tap, a no-op replace): nothing will change, so nothing to
  // wait for. A query-only change is a navigation but not a different PLACE —
  // the bar may show, the path the shell lights stays the same.
  if (to.pathname === window.location.pathname && to.search === window.location.search) return;
  set(to.pathname);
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
    () => pending,
    () => null,
  );
}
