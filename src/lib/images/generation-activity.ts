"use client";

// "Is a batch rendering right now?", as a tiny module-scoped store.
//
// The sidebar's "Your latest" strip shows a live spinner tile while a batch is
// in flight (entry point 1a), but the sidebar is a sibling of whatever surface
// fired it — the chat's image mode, the studio, the avatar modal — with no
// common React ancestor to hold the state. `useSyncExternalStore` over a module
// counter is the whole solution: no context provider threaded through the shell,
// no polling, no dependency.
//
// Deliberately per-TAB and non-persistent. "A generation you started is still
// running" is a fact about this tab's session; a batch fired in another tab is
// not something this sidebar should claim to be watching.

import { useSyncExternalStore } from "react";
import { setActivity } from "@/lib/analytics/analytics-client";

let inflight = 0;
const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

/** Called by the generation engine around every request. */
export function beginImageGeneration(): void {
  inflight += 1;
  // Layer-4 exit state: this counter is the ONE choke point every image render
  // (studio, chat image mode, avatar modal) passes through, so the "rendering"
  // activity super-property lives here — a $pageleave while it's set IS the
  // "abandoned mid-render" fact.
  if (inflight === 1) setActivity({ name: "image", status: "rendering" });
  notify();
}

export function endImageGeneration(): void {
  // Floored: an abort teardown can outlive its begin in exotic unmount orders,
  // and a negative counter would latch the spinner off forever.
  inflight = Math.max(0, inflight - 1);
  if (inflight === 0) setActivity(null);
  notify();
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

const read = () => inflight;
/** SSR renders the resting state — nothing is in flight on the server. */
const readOnServer = () => 0;

/** How many image generations this tab currently has in flight. */
export function useImagesInFlight(): number {
  return useSyncExternalStore(subscribe, read, readOnServer);
}
