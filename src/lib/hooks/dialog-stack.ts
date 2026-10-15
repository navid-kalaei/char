"use client";

import * as React from "react";

/**
 * The ONE owner of Escape, Tab and the body scroll lock for every dialog and
 * popover in the app. `useDialogChrome`, `usePopoverDismiss` and
 * `useEscapeToClose` all register here instead of each adding their own
 * `document` keydown listener.
 *
 * Why: three independent listeners meant one Escape closed EVERYTHING that was
 * open — a Remix dialog inside the Discover character overlay and the overlay
 * itself in the same keystroke — and two modal focus traps fought over every
 * Tab (discover-character-overlay-audit RC3 / F12). A stack makes ownership a
 * property of "who opened last", never of listener registration order and
 * never of `stopImmediatePropagation`.
 *
 * Rules:
 * - Escape goes to the TOP entry only (modal or not).
 * - Tab goes to the topmost entry that TRAPS (i.e. the topmost modal); a
 *   non-modal popover above a modal leaves Tab to the modal beneath it.
 * - A keydown that arrived `defaultPrevented` is ignored: whoever prevented
 *   it has handled it.
 * - A Base UI menu/popover (`ui/dropdown-menu`, `ui/popover`) REGISTERS as a
 *   non-modal layer while open, with a no-op Escape: it closes itself, and the
 *   layer only stops that Escape from also closing the dialog beneath it. A
 *   drawer (`ui/drawer`) does the opposite — it cancels Base UI's own Escape
 *   and closes through its caller's layer here.
 * - The body scroll lock is a refcount over MODAL entries: taken by the first,
 *   the ORIGINAL overflow restored by the last — correct in any unmount order
 *   (per-hook save/restore was only right when closes were strictly LIFO, and
 *   an overlay unmounting under a still-open dialog left the page unscrollable).
 *
 * The consent gate is deliberately NOT a layer: it is rendered inline for
 * first-paint and owns nothing but its own buttons.
 *
 * ponytail: two layers whose `open` flips true in the SAME commit register
 * child-first (React effect order), so a modal that MOUNTS already open inside
 * another already-open modal would sit under it. No call site does that today
 * — nested dialogs open from a click after mount. If one ever does, register
 * with an explicit parent handle instead of relying on effect order.
 */
export interface DialogLayer {
  /** Escape → close. Called only while this layer is the top entry. */
  onEscape: () => void;
  /** Present only on MODAL layers: the focus trap. Called only on the topmost
   *  modal. Its presence is also what takes the body scroll lock. */
  onTab?: (e: KeyboardEvent) => void;
}

const layers: DialogLayer[] = [];
let prevOverflow: string | null = null;

function modalCount(): number {
  return layers.filter((l) => l.onTab).length;
}

// The attention slot (components/moments/moments-store.ts) holds while a MODAL
// layer is open — the Discord card used to paint over the open "More" sheet.
// Fed from here, the one owner of "what is open", so the slot never scans the
// DOM for aria-modal. Menus and popovers are non-modal and do not count.
const modalListeners = new Set<(open: boolean) => void>();
function notifyModal(): void {
  const open = modalCount() > 0;
  for (const listener of modalListeners) listener(open);
}
/** Is any modal layer open? Called at once with the current value; returns the unsubscribe. */
export function subscribeModalOpen(listener: (open: boolean) => void): () => void {
  modalListeners.add(listener);
  listener(modalCount() > 0);
  return () => {
    modalListeners.delete(listener);
  };
}

function onKey(e: KeyboardEvent) {
  if (e.defaultPrevented) return;
  if (e.key === "Escape") {
    layers.at(-1)?.onEscape();
    return;
  }
  if (e.key === "Tab") {
    for (let i = layers.length - 1; i >= 0; i--) {
      const trap = layers[i]?.onTab;
      if (trap) {
        trap(e);
        return;
      }
    }
  }
}

/** Push a layer; the returned function pops it (idempotent). */
export function pushDialogLayer(layer: DialogLayer): () => void {
  if (layers.length === 0) document.addEventListener("keydown", onKey);
  if (layer.onTab && modalCount() === 0) {
    prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  layers.push(layer);
  if (layer.onTab) notifyModal();
  return () => {
    const i = layers.lastIndexOf(layer);
    if (i === -1) return;
    layers.splice(i, 1);
    if (layer.onTab && modalCount() === 0 && prevOverflow !== null) {
      document.body.style.overflow = prevOverflow;
      prevOverflow = null;
    }
    if (layer.onTab) notifyModal();
    if (layers.length === 0) document.removeEventListener("keydown", onKey);
  };
}

/**
 * Register `layer` for as long as `open` is true. The layer's callbacks are
 * read through a latest-value ref, so an inline arrow at the call site never
 * re-registers — a re-push would hoist the entry to the top of the stack and
 * silently steal Escape from whatever really opened last.
 */
export function useDialogLayer(open: boolean, layer: DialogLayer): void {
  const layerRef = React.useRef(layer);
  React.useEffect(() => {
    layerRef.current = layer;
  });
  // Whether the layer traps is part of its identity (it decides the scroll
  // lock), so it is captured at registration, not read live.
  const traps = Boolean(layer.onTab);
  React.useEffect(() => {
    if (!open) return;
    return pushDialogLayer({
      onEscape: () => layerRef.current.onEscape(),
      onTab: traps ? (e) => layerRef.current.onTab?.(e) : undefined,
    });
  }, [open, traps]);
}

/** Test-only: the number of registered layers. */
export function dialogLayerCount(): number {
  return layers.length;
}
