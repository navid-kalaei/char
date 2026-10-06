"use client";

import { useEffect, useRef } from "react";

/**
 * Run a dropdown-menu row's action only once the menu has closed and handed
 * focus back to its trigger — so a dialog the action opens records the trigger
 * as the place to restore focus to, instead of a menu item that no longer
 * exists.
 *
 * Base UI returns focus to the trigger in a MICROTASK after the menu unmounts,
 * so the queued action runs one macrotask later: opened any sooner, a dialog
 * would take focus and then lose it straight back to the trigger (finding M-4).
 *
 *   const after = useAfterMenuClose();
 *   <DropdownMenu onOpenChangeComplete={after.onOpenChangeComplete}>
 *     <DropdownMenuItem onClick={() => after.queue(openDialog)}>…
 */
export function useAfterMenuClose() {
  const pending = useRef<(() => void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return {
    queue(fn: () => void) {
      pending.current = fn;
    },
    onOpenChangeComplete(open: boolean) {
      if (open) return;
      const fn = pending.current;
      pending.current = null;
      if (fn) timer.current = setTimeout(fn, 0);
    },
  };
}
