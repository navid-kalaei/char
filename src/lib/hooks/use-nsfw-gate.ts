"use client";

import * as React from "react";
import type { useRouter } from "next/navigation";
import { useLocalStorage } from "usehooks-ts";

// NSFW gate persistence. localStorage (not user settings) because Discover also
// serves logged-out visitors, and the age confirmation is a soft client gate.
const SHOW_NSFW_KEY = "char:show-nsfw";
const AGE_KEY = "char:age-confirmed-18";
// The age-gate answer, mirrored into a cookie the SSR layer reads to decide
// whether NSFW cards are sent at all (see page.tsx hideNsfw). Cookie (not just
// localStorage) so the server can act on it before rendering.
const AGE_COOKIE = "char_age";
const AGE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year
function setAgeCookie(value: "adult" | "minor") {
  try {
    document.cookie = `${AGE_COOKIE}=${value}; path=/; max-age=${AGE_COOKIE_MAX_AGE}; samesite=lax`;
  } catch {
    /* cookies disabled — the modal will simply ask again next visit */
  }
}

export interface NsfwGate {
  /** Client preference (the toggle, persisted in localStorage). */
  showNsfw: boolean;
  /** Effective unlock — the AND of server permission (`hasNsfw`) and preference. */
  nsfwUnlocked: boolean;
  /** "Step into After Dark" confirm dialog (first toggle-on without prior age confirm). */
  ageOpen: boolean;
  closeAge: () => void;
  confirmAge: () => void;
  /** First-visit age gate (logged-out viewer who hasn't answered yet). */
  ageGateOpen: boolean;
  requestToggleNsfw: () => void;
  onAgeAdult: () => void;
  onAgeMinor: () => void;
  onAgeDismiss: () => void;
}

/**
 * The NSFW / age-gate state machine for Discover. `hasNsfw` is the server's
 * permission signal (the page strips NSFW cards from the payload for viewers
 * who aren't allowed them), and `showNsfw` is a separate client preference; the
 * effective unlock is the AND of the two so a stale localStorage flag never
 * surfaces After Dark affordances the server already excluded.
 */
export function useNsfwGate({
  hasNsfw,
  needsAgeConfirm,
  router,
}: {
  hasNsfw: boolean;
  needsAgeConfirm: boolean;
  router: ReturnType<typeof useRouter>;
}): NsfwGate {
  const [ageOpen, setAgeOpen] = React.useState(false);

  // The toggle preference lives in localStorage (the source of truth, via
  // usehooks-ts useLocalStorage with `initializeWithValue: false`): SSR + first
  // client render see it off (no hydration mismatch), then the stored value is
  // read after hydration. We AND it with `hasNsfw` so a leftover flag never
  // lights up dead After Dark UI (chip/shelf) for a viewer the server sent no
  // NSFW content to.
  const [storedShow, setStoredShow] = useLocalStorage(SHOW_NSFW_KEY, "0", {
    serializer: (v) => v,
    deserializer: (v) => v,
    initializeWithValue: false,
  });
  const showNsfw = hasNsfw && storedShow === "1";
  const nsfwUnlocked = showNsfw && hasNsfw;

  const setShowNsfwPersisted = React.useCallback(
    (next: boolean) => {
      setStoredShow(next ? "1" : "0");
    },
    [setStoredShow],
  );

  // Turning NSFW on the first time triggers the one-time age confirmation;
  // once confirmed (persisted) it toggles immediately. Turning off is free.
  const requestToggleNsfw = React.useCallback(() => {
    if (showNsfw) {
      setShowNsfwPersisted(false);
      return;
    }
    const confirmed =
      typeof window !== "undefined" && window.localStorage.getItem(AGE_KEY) === "1";
    if (confirmed) setShowNsfwPersisted(true);
    else setAgeOpen(true);
  }, [showNsfw, setShowNsfwPersisted]);

  const confirmAge = React.useCallback(() => {
    try {
      window.localStorage.setItem(AGE_KEY, "1");
    } catch {
      /* ignore */
    }
    setShowNsfwPersisted(true);
    setAgeOpen(false);
  }, [setShowNsfwPersisted]);

  // First-visit age check (logged-out only). Mounted client-side so it animates
  // in and never causes an SSR/CSR mismatch. Closing without answering leaves the
  // catalog SFW and re-asks next visit — we never record a non-answer as adult.
  // Open on first render when the server says confirmation is needed, and again
  // if that flips true later — tracked during render (the alternative to a sync
  // effect). The portaled AgeGateModal guards its own mount, so initializing
  // `true` here causes no SSR/CSR mismatch.
  const [ageGateOpen, setAgeGateOpen] = React.useState(needsAgeConfirm);
  const [prevNeeds, setPrevNeeds] = React.useState(needsAgeConfirm);
  if (prevNeeds !== needsAgeConfirm) {
    setPrevNeeds(needsAgeConfirm);
    if (needsAgeConfirm) setAgeGateOpen(true);
  }

  const onAgeAdult = React.useCallback(() => {
    setAgeCookie("adult");
    // Mirror into the client gate so the After Dark toggle starts unlocked and
    // never re-prompts, then refresh so the server re-renders WITH the NSFW cards
    // it withheld while we were unconfirmed.
    try {
      window.localStorage.setItem(AGE_KEY, "1");
    } catch {
      /* ignore */
    }
    setShowNsfwPersisted(true);
    setAgeGateOpen(false);
    router.refresh();
  }, [router, setShowNsfwPersisted]);

  const onAgeMinor = React.useCallback(() => {
    setAgeCookie("minor");
    setAgeGateOpen(false);
    // Nothing to reveal — the payload is already SFW-only.
  }, []);

  const onAgeDismiss = React.useCallback(() => setAgeGateOpen(false), []);
  const closeAge = React.useCallback(() => setAgeOpen(false), []);

  return {
    showNsfw,
    nsfwUnlocked,
    ageOpen,
    closeAge,
    confirmAge,
    ageGateOpen,
    requestToggleNsfw,
    onAgeAdult,
    onAgeMinor,
    onAgeDismiss,
  };
}
