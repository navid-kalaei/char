"use client";

import { useEffect, useRef } from "react";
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
/** The zen toggle chord, as the tooltips spell it. */
export const ZEN_SHORTCUT_LABEL = "Ctrl/⌘ .";

/**
 * Is this keydown the zen toggle (Cmd/Ctrl + .)? A chord types nothing, so it
 * is honoured with the composer focused too. It is refused while a MODAL is
 * open (the character sheet, model picker, confirm, lightbox, publish modals):
 * those own the keyboard. The closed character sheet stays mounted with
 * aria-hidden, hence the `:not`. The non-modal right-hand panels (memory,
 * gallery) do not block it — entering zen closes them.
 */
export function isZenShortcut(
  e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat">,
  doc: Pick<Document, "querySelector">,
): boolean {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.repeat) return false;
  if (e.key !== ".") return false;
  return doc.querySelector('[aria-modal="true"]:not([aria-hidden="true"])') === null;
}

/** Wire the zen chord to `onToggle` for as long as the room is mounted. */
export function useZenShortcut(onToggle: () => void) {
  const onToggleRef = useRef(onToggle);
  useEffect(() => {
    onToggleRef.current = onToggle;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isZenShortcut(e, document)) return;
      e.preventDefault();
      onToggleRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}

/** Zen's "cinematic" variant (audit Z6): the portrait as a blurred, low-opacity
 *  full-bleed background. Persisted beside the zen flag; off by default; only
 *  toggled from the strip inside zen, and independent of the zen flag itself
 *  (leaving zen keeps the choice for next time). */
const CINEMATIC_STORAGE_KEY = "char.chat.zen.cinematic";

export function useZenCinematic(): [boolean, (on: boolean) => void] {
  const [cinematic, setCinematic] = useLocalStorage<boolean>(CINEMATIC_STORAGE_KEY, false, {
    initializeWithValue: false,
  });
  return [cinematic, setCinematic];
}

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
