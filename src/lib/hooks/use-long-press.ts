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
  if (!enabled) return {};
  return {
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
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
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  };
}
