"use client";

import * as React from "react";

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
 * Returns a ref callback to put on the dialog's own element (the card/panel,
 * NOT the backdrop) — that element defines what "inside" means for the trap.
 *
 * `locked` suppresses Escape only (a dialog mid-save shouldn't vanish under
 * the user); the trap and the scroll lock stay on, because a busy dialog is
 * still the thing that owns the keyboard.
 *
 * For a MENU use `ui/dropdown-menu` (Radix: Escape, outside click, roving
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

  // `onClose` is almost always an inline arrow at the call site, so its identity
  // changes every render. Depending on it directly makes this effect tear down
  // and re-run constantly — and since teardown RESTORES focus and setup RE-READS
  // `document.activeElement`, the dialog ends up handing focus back to <body>
  // and never getting it again. Latest-value-in-a-ref keeps the deps honest:
  // this effect must run exactly once per open/close.
  const onCloseRef = React.useRef(onClose);
  React.useEffect(() => {
    onCloseRef.current = onClose;
  });

  React.useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement as HTMLElement | null;

    // Move focus IN. `aria-modal` tells a screen reader the rest of the page is
    // inert; it does not move the caret, so without this the first Tab walks
    // the page behind the overlay. `[data-autofocus]` lets a dialog elect its
    // own landing control (a search box) instead of the first focusable (the
    // header ✕) — a mount-effect rAF in the CONTENT loses this race whenever
    // the portal is `useIsClient`-gated, because the input doesn't exist yet.
    const initial =
      node?.querySelector<HTMLElement>("[data-autofocus]") ?? focusablesIn(node)[0];
    if (initial) initial.focus();
    else node?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (!locked) onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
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
    };

    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      // Back to whatever opened the dialog — otherwise closing drops focus to
      // <body> and a keyboard user restarts from the top of the page.
      restoreRef.current?.focus?.();
    };
  }, [open, locked, node]);

  return ref;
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
  return [...root.querySelectorAll<HTMLElement>(selector)].filter(
    // offsetParent is null for display:none subtrees — a hidden control must
    // not be a tab stop. `position: fixed` elements also report null, hence the
    // activeElement escape hatch (whatever is focused is by definition visible).
    (el) => el.offsetParent !== null || el === document.activeElement,
  );
}
