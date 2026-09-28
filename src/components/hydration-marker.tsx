"use client";

import { useEffect } from "react";

/**
 * Sets `<html data-hydrated="1">` once React has hydrated the root layout. It
 * is the visual crawl's "the client branch is on screen" signal
 * (docs/testing/visual-regression.md §4.4): `useCoarsePointer` and
 * `useMediaQuery` SSR the desktop branch and only correct on hydration, so a
 * capture taken at `load` shows the wrong layout on a phone. No listeners and
 * nothing to tear down; it renders nothing.
 */
export function HydrationMarker() {
  useEffect(() => {
    document.documentElement.dataset.hydrated = "1";
  }, []);
  return null;
}
