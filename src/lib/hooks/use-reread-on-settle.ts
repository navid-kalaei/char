"use client";

import { useEffect, useEffectEvent, useRef } from "react";

/**
 * Re-read something a background job writes AFTER a request settles: once when
 * `pending` goes false (and on mount), and ONCE more `delayMs` after a real
 * pending → settled edge. The timer dies with the next turn or the component
 * (rule 12).
 */
export function useRereadOnSettle(pending: boolean, reread: () => void, delayMs: number) {
  const onReread = useEffectEvent(reread);
  const wasPending = useRef(false);
  useEffect(() => {
    if (pending) {
      wasPending.current = true;
      return;
    }
    onReread();
    if (!wasPending.current) return;
    wasPending.current = false;
    const timer = setTimeout(onReread, delayMs);
    return () => clearTimeout(timer);
  }, [pending, delayMs]);
}
