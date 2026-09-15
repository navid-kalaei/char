"use client";

import { useDialogLayer } from "@/lib/hooks/dialog-stack";

/** Close a non-modal popover/panel on Escape while it's open — the app's dialog
 * convention (see ui/modal.tsx). Registers with `dialog-stack`, so only the
 * topmost open layer acts on Escape; `onClose` may be an inline arrow (it is
 * read through a latest-value ref, never re-registered). A menu should use
 * `ui/dropdown-menu` instead, which brings Escape, arrow keys and focus
 * handling with it (audit A2). */
export function useEscapeToClose(open: boolean, onClose: () => void) {
  useDialogLayer(open, { onEscape: onClose });
}
