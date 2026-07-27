"use client";

import * as React from "react";

/**
 * Dismiss a popover/menu on Escape or an outside click. The NON-modal sibling of
 * `useDialogChrome`: no scroll lock, no focus trap, no backdrop — Tab is
 * supposed to walk out of a menu, and trapping it there is a bug.
 *
 * Returns the ref callback for the popover's container; "outside" means outside
 * that element, so put it on the wrapper that holds BOTH the trigger and the
 * panel — otherwise the click that opens the menu reads as an outside click and
 * closes it again on the same gesture.
 *
 * `mousedown`, not `click`: a `click` listener fires after the target has
 * already handled it, so a menu item inside a panel that unmounts on select can
 * lose its own event.
 */
export function usePopoverDismiss<T extends HTMLElement = HTMLElement>(
  open: boolean,
  onClose: () => void,
): (el: T | null) => void {
  const [node, setNode] = React.useState<T | null>(null);
  const ref = React.useCallback((el: T | null) => setNode(el), []);

  // Same latest-value-in-a-ref reason as useDialogChrome: `onClose` is normally
  // an inline arrow, and depending on it re-registers the listeners every render.
  const onCloseRef = React.useRef(onClose);
  React.useEffect(() => {
    onCloseRef.current = onClose;
  });

  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!node?.contains(e.target as Node)) onCloseRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, node]);

  return ref;
}
