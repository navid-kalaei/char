"use client";

import * as React from "react";
import { useDialogLayer } from "@/lib/hooks/dialog-stack";

/**
 * The behaviour every modal dialog in this app needs, in ONE place.
 *
 * It exists because the recipe — Escape to close, body scroll lock, focus into
 * the dialog, focus trapped inside it, focus restored to the trigger on close —
 * was hand-copied into six components (`ui/modal`, `ui/confirm-dialog`,
 * `ui/image-lightbox`, `model-picker-dialog`, `discord-invite-modal`,
 * `discover/character-peek`, `chat/[id]/character-sheet`). Every copy got the
 * first two right and **none of them did anything about focus**, so a keyboard
 * user could Tab straight out of an `aria-modal="true"` dialog into the page
 * behind it. `ui/modal.tsx` was extracted to end the copying and nothing
 * adopted it, because the copies differ in MARKUP (a lightbox is not a confirm
 * box is not a side drawer) — but they don't differ in behaviour. So the
 * behaviour is what gets shared; each component keeps its own shape.
 *
 * Escape, Tab and the scroll lock are OWNED by `dialog-stack` (one keydown
 * listener, topmost layer wins), so a dialog nested inside another — the Remix
 * confirm inside the Discover character overlay — closes alone on Escape and
 * is the only trap running. This hook contributes the trap body and the
 * focus in / focus restore, which need the element.
 *
 * Returns a ref callback to put on the dialog's own element (the card/panel,
 * NOT the backdrop) — that element defines what "inside" means for the trap.
 *
 * `locked` suppresses Escape only (a dialog mid-save shouldn't vanish under
 * the user); the trap and the scroll lock stay on, because a busy dialog is
 * still the thing that owns the keyboard.
 *
 * For a MENU use `ui/dropdown-menu` (Base UI: Escape, outside click, roving
 * arrow keys and focus containment built in — audit A2). For a non-modal
 * popover that isn't a menu, `useEscapeToClose` is the lighter option.
 */
export function useDialogChrome<T extends HTMLElement = HTMLElement>(
  open: boolean,
  onClose: () => void,
  opts: { locked?: boolean } = {},
): (el: T | null) => void {
  // A CALLBACK ref, not a plain one, and that is load-bearing. Several of these
  // dialogs gate their portal on `useIsClient()`, so the render where `open`
  // first becomes true returns null — the effect would fire against a ref that
  // is still empty and silently skip the focus move (the scroll lock, which
  // needs no element, would work, which is exactly why this looked fine).
  // Routing the node through state re-runs the effect when it actually attaches.
  const [node, setNode] = React.useState<T | null>(null);
  const ref = React.useCallback((el: T | null) => setNode(el), []);
  const restoreRef = React.useRef<HTMLElement | null>(null);
  const { locked = false } = opts;

  // The stack reads these through a latest-value ref, so `onClose` being an
  // inline arrow, `locked` toggling mid-save, or `node` attaching a render
  // late never re-registers the layer (which would hoist it to the top).
  useDialogLayer(open, {
    onEscape: () => {
      if (!locked) onClose();
    },
    onTab: (e) => trapTab(node, e),
  });

  // Focus in on open, back to the trigger on close. Depends on `node` (not on
  // `onClose`): this must run exactly once per open/close plus once when the
  // element attaches — re-running it restores focus to <body> and re-reads
  // `document.activeElement`, and the dialog never gets focus again.
  React.useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement as HTMLElement | null;

    // Move focus IN. `aria-modal` tells a screen reader the rest of the page is
    // inert; it does not move the caret, so without this the first Tab walks
    // the page behind the overlay. `[data-autofocus]` lets a dialog elect its
    // own landing control (a search box) instead of the first focusable (the
    // header ✕) — a mount-effect rAF in the CONTENT loses this race whenever
    // the portal is `useIsClient`-gated, because the input doesn't exist yet.
    // The target must be VISIBLE: `focus()` on a display:none control fails
    // silently, which is how the Discover sheet on phones (desktop ✕ is
    // `hidden sm:flex`) left focus on <body> (overlay audit F13). A dialog can
    // mark one control per breakpoint; the first visible one wins.
    const initial =
      [...(node?.querySelectorAll<HTMLElement>("[data-autofocus]") ?? [])].find(isVisible) ??
      focusablesIn(node)[0];
    if (initial) initial.focus();
    else node?.focus();

    return () => {
      // Back to whatever opened the dialog — otherwise closing drops focus to
      // <body> and a keyboard user restarts from the top of the page.
      restoreRef.current?.focus?.();
    };
  }, [open, node]);

  return ref;
}

/** The focus trap: Tab past the last control wraps to the first and back. */
function trapTab(node: HTMLElement | null, e: KeyboardEvent) {
  const items = focusablesIn(node);
  const first = items[0];
  const last = items.at(-1);
  if (!first || !last) return;
  const active = document.activeElement;
  const outside = !node?.contains(active);
  if (e.shiftKey && (active === first || outside)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (active === last || outside)) {
    e.preventDefault();
    first.focus();
  }
}

/**
 * Tabbable descendants in DOM order. Queried live on every Tab rather than
 * cached: dialog content changes (a step advances, a field appears behind a
 * radio, a button stops being disabled) and a stale list would trap focus on a
 * control that no longer exists.
 */
function focusablesIn(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  const selector =
    'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  return [...root.querySelectorAll<HTMLElement>(selector)].filter(isVisible);
}

// offsetParent is null for display:none subtrees — a hidden control must not be
// a tab stop or a focus target. `position: fixed` elements also report null,
// hence the activeElement escape hatch (whatever is focused is by definition
// visible).
function isVisible(el: HTMLElement): boolean {
  return el.offsetParent !== null || el === document.activeElement;
}
