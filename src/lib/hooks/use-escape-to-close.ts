"use client";

import { useEffect } from "react";

/** Close a non-modal popover/panel on Escape while it's open — the app's dialog
 * convention (see ui/modal.tsx). A menu should use `ui/dropdown-menu` instead,
 * which brings Escape, arrow keys and focus handling with it (audit A2). */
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
