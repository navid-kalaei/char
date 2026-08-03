"use client";

// "New images since your last visit" — the unseen-dot clock, shared by the
// surfaces that RAISE the dot and the surface that CLEARS it.
//
// Two scopes, same mechanism (entry points 1a + 4b):
//   • global   — the sidebar's ✨ My images dot; cleared by opening /images.
//   • per chat — the chat header's ▤ Gallery dot; cleared by opening the panel.
//
// A timestamp, not a count: an image is unseen when it finished AFTER the last
// time you looked at the surface that shows it. That survives deletes, needs no
// server column, and cannot drift out of sync with the list it describes.
//
// `useSyncExternalStore` (not an effect) because the writer and the reader are
// in different subtrees — /images clears while the sidebar is mounted beside it
// — and because SSR must render the resting state rather than a hydration
// mismatch. The `storage` event keeps other tabs honest for free.

import { useSyncExternalStore } from "react";

const GLOBAL_KEY = "char:images-seen-at";
const chatKey = (lineageId: string) => `char:chat-images-seen-at:${lineageId}`;

/**
 * How many times the user has followed the NEW label. The label is a teaching
 * device on the same teach-then-collapse ladder as the ✨ button: it pairs with
 * the dot for the first two follows, then drops away for good.
 */
const FOLLOWED_KEY = "char:images-new-followed";
export const NEW_LABEL_FOLLOWS = 2;

const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

function readNumber(key: string): number {
  try {
    // Untrusted stored value (rule 4): anything unparseable means "never
    // looked", which shows the dot — the safe direction to fail.
    const n = Number(window.localStorage.getItem(key));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

function writeNumber(key: string, value: number) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    /* storage full or blocked — the dot just doesn't stick */
  }
  notify();
}

/** Mark the global image library as seen (called when /images opens). */
export function markImagesSeen(at: number): void {
  writeNumber(GLOBAL_KEY, at);
}

/** Mark one character's chat gallery as seen (called when the panel opens). */
export function markChatImagesSeen(lineageId: string, at: number): void {
  writeNumber(chatKey(lineageId), at);
}

/** The user followed the NEW label — one step along the collapse ladder. */
export function recordNewLabelFollowed(): void {
  writeNumber(FOLLOWED_KEY, readNumber(FOLLOWED_KEY) + 1);
}

const zero = () => 0;

/** When the global library was last looked at (0 = never). */
export function useImagesSeenAt(): number {
  return useSyncExternalStore(subscribe, () => readNumber(GLOBAL_KEY), zero);
}

/** When this character's chat gallery was last looked at (0 = never). */
export function useChatImagesSeenAt(lineageId: string): number {
  return useSyncExternalStore(subscribe, () => readNumber(chatKey(lineageId)), zero);
}

/** Whether the NEW label still rides beside the dot. */
export function useShowNewLabel(): boolean {
  const followed = useSyncExternalStore(subscribe, () => readNumber(FOLLOWED_KEY), zero);
  return followed < NEW_LABEL_FOLLOWS;
}
