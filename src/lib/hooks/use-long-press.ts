"use client";

import * as React from "react";

const LONG_PRESS_MS = 450;
/** Finger travel (px) that cancels a long-press. */
const MOVE_CANCEL_PX = 10;

/**
 * Long-press → action (bottom sheet), touch screens only. Movement cancels.
 * Spread the returned handlers onto the pressable element; pass `enabled=false`
 * to render none at all (fine pointers, editing states). Also suppresses the
 * native context menu so the press doesn't fight text selection.
 */
export function useLongPress(onLongPress: () => void, enabled: boolean) {
  const timer = React.useRef<number | null>(null);
  const start = React.useRef<{ x: number; y: number } | null>(null);
  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    start.current = null;
  };
  // A press that outlives the element must not fire into an unmounted tree.
  React.useEffect(() => clear, []);
  if (!enabled) return {};
  // React bubbles a portal's events through the REACT tree, so a touch on the
  // bottom sheet this press opened (rendered inside the pressable, portaled to
  // body) arrived here and re-armed the timer: a swipe-down or a held tap on
  // the sheet reopened it, over and over (A52, 2026-10-06). Only a touch that
  // starts inside this element's own DOM counts.
  const own = (e: React.SyntheticEvent) => e.currentTarget.contains(e.target as Node);
  return {
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0];
      if (!t || !own(e)) return;
      start.current = { x: t.clientX, y: t.clientY };
      timer.current = window.setTimeout(onLongPress, LONG_PRESS_MS);
    },
    onTouchMove: (e: React.TouchEvent) => {
      const t = e.touches[0];
      const s = start.current;
      if (!t || !s) return;
      if (
        Math.abs(t.clientX - s.x) > MOVE_CANCEL_PX ||
        Math.abs(t.clientY - s.y) > MOVE_CANCEL_PX
      ) {
        clear();
      }
    },
    onTouchEnd: clear,
    onTouchCancel: clear,
    onContextMenu: (e: React.MouseEvent) => {
      if (own(e)) e.preventDefault();
    },
  };
}
