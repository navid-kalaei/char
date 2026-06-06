"use client";

import { useSyncExternalStore } from "react";

const QUERY = "(pointer: coarse)";

function subscribe(onChange: () => void): () => void {
  const mql = window.matchMedia(QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function getSnapshot(): boolean {
  return window.matchMedia(QUERY).matches;
}

// SSR renders the hover-capable (desktop) variant; the store corrects on
// hydration. Matches the CSS-side convention of treating fine pointers as
// the default and layering [@media(pointer:coarse)] overrides on top.
function getServerSnapshot(): boolean {
  return false;
}

/**
 * True when the primary input is a coarse pointer (touch screen). Use for
 * behavior that CSS media queries can't express — e.g. keyboard handlers.
 * For pure styling, prefer the `[@media(pointer:coarse)]:` Tailwind variant.
 */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
