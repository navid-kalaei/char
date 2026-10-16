import { useSyncExternalStore } from "react";

/**
 * The in-page delivery trigger (docs/features/celebrations.md §Delivery,
 * decision 5). `<Moments/>` GETs `/api/moments` once per pathname change; an
 * achievement unlocked on a page the user STAYS on (first message in the room,
 * first publish, first cast member ready) would otherwise ride the next
 * navigation. A client success path calls `refetchMoments()` and the ONE mount
 * re-runs the SAME effect — same AbortController, same zod parse, same queueing;
 * there is no second fetch path.
 *
 * Best-effort by contract: a guest mount ignores the tick, a failed GET is
 * silent, and the pathname GET still runs on the next navigation. A module
 * store, so a tick bumped while the mount is between shells is simply the value
 * the next mount's own first GET already covers.
 */

let tick = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const getTick = (): number => tick;
const getServerTick = (): number => 0;

/** Ask the one `<Moments/>` mount to re-run its GET now. */
export function refetchMoments(): void {
  tick += 1;
  for (const listener of listeners) listener();
}

/** The mount's half: a dependency that changes on every `refetchMoments()`. */
export function useMomentsRefetchTick(): number {
  return useSyncExternalStore(subscribe, getTick, getServerTick);
}
