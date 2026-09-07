"use client";

import { useEffect } from "react";
import { useLocalStorage } from "usehooks-ts";

/** Persisted per browser: zen is a reading preference, not a per-chat toggle,
 *  so switching chats via the history dropdown (a remount) keeps it on. */
const STORAGE_KEY = "char.chat.zen";

/**
 * The chat room's zen mode — transcript + composer, nothing else. The room
 * hides its own chrome from the returned flag; the nav RAIL is rendered by the
 * layout above the room (`AppNav`), so it is reached the way the theme shell
 * reaches portaled content: a `data-zen` attribute mirrored onto <html>, which
 * the rail's `[[data-zen]_&]:hidden` class reads. The destructor removes it, so
 * leaving the room restores the rail for whatever page comes next.
 *
 * ponytail: `initializeWithValue: false` (house rule for localStorage feeding
 * SSR-ed markup) means a zen user sees one rail→no-rail shift per hard load —
 * the same trade the theme shell accepts. A cookie read in the RSC is the fix
 * if that ever grates.
 */
export function useZenMode(): [boolean, (on: boolean) => void] {
  const [zen, setZen] = useLocalStorage<boolean>(STORAGE_KEY, false, {
    initializeWithValue: false,
  });
  useEffect(() => {
    const root = document.documentElement;
    if (zen) root.setAttribute("data-zen", "");
    else root.removeAttribute("data-zen");
    return () => root.removeAttribute("data-zen");
  }, [zen]);
  return [zen, setZen];
}
