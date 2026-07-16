"use client";

import * as React from "react";
import { useLocalStorage } from "usehooks-ts";

// The After Dark toggle preference. localStorage (not user settings) because
// Discover also serves logged-out visitors. This is a DISCRETION filter now —
// Char is an 18+-only platform and the per-visit consent modal (ConsentGate)
// carries the 18+ attestation, so After Dark is ON by default once the server
// sends NSFW cards (post-consent; see page.tsx hideNsfw). Toggling it OFF is
// "SFW mode" for browsing in public — an explicit stored "0" is respected.
const SHOW_NSFW_KEY = "char:show-nsfw";
const SHOW_NSFW_DEFAULT = "1";
// Legacy keys from the old conditional age model (`char:age-confirmed-18`
// localStorage + `char_age` cookie) are simply no longer read — left to expire.
// A stored "0" from the old model was an explicit off choice there too, so
// keeping it honors the same intent.

export interface NsfwGate {
  /** Client preference (the toggle, persisted in localStorage). */
  showNsfw: boolean;
  /** Effective unlock — the AND of server permission (`hasNsfw`) and preference. */
  nsfwUnlocked: boolean;
  toggleNsfw: () => void;
}

/**
 * The After Dark preference for Discover. `hasNsfw` is the server's permission
 * signal (the page strips NSFW cards from the payload until the consent cookie
 * is set), and `showNsfw` is a separate client preference; the effective unlock
 * is the AND of the two so a stale localStorage flag never surfaces After Dark
 * affordances the server already excluded.
 */
export function useNsfwGate({ hasNsfw }: { hasNsfw: boolean }): NsfwGate {
  // The toggle preference lives in localStorage (the source of truth, via
  // usehooks-ts useLocalStorage with `initializeWithValue: false`): SSR + first
  // client render see the default (no hydration mismatch), then any stored
  // value is read after hydration.
  const [storedShow, setStoredShow] = useLocalStorage(SHOW_NSFW_KEY, SHOW_NSFW_DEFAULT, {
    serializer: (v) => v,
    deserializer: (v) => v,
    initializeWithValue: false,
  });
  const showNsfw = hasNsfw && storedShow === "1";
  const nsfwUnlocked = showNsfw && hasNsfw;

  const toggleNsfw = React.useCallback(() => {
    setStoredShow(showNsfw ? "0" : "1");
  }, [showNsfw, setStoredShow]);

  return { showNsfw, nsfwUnlocked, toggleNsfw };
}
