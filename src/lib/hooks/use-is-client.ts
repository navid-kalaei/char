"use client";

import { useSyncExternalStore } from "react";

// Stable no-op subscription: whether we're on the client never changes after the
// first commit, so there's nothing to subscribe to.
const subscribe = () => () => {};

/**
 * True once running in the browser, false during SSR and the first (hydration)
 * render. The blessed replacement for the `const [m, setM] = useState(false);
 * useEffect(() => setM(true), [])` portal guard — same two-pass behavior (server
 * + first client render agree on `false`, so `createPortal` never runs during
 * SSR), but without a synchronous setState in an effect.
 */
export function useIsClient(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true, // client snapshot
    () => false, // server snapshot
  );
}
