"use client";

import { useEffect } from "react";

/** Close a popover/menu on Escape while it's open — the app's dialog
 * convention (see ui/modal.tsx), shared by the chat header popovers. */
export function useEscapeToClose(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
}
