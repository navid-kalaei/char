"use client";

import { useEffect } from "react";
import { WELCOME_PARAM } from "@/lib/auth/auth-paths";
import { celebrate, resetCelebrations, WELCOME_TOAST_MS } from "./celebrate";
import { CelebrationToastHost, showCelebrationToast } from "./celebration-toast";

/**
 * THE celebrations mount — rendered once by AppShell, so every shell (full and
 * rail) has the toast host and the welcome trigger. `handle` comes from the
 * session the shell already read; null for guests, which fires nothing.
 *
 * Welcome: the last onboarding step lands here with `?welcome=1`. Fire once,
 * then strip the flag with `history.replaceState` (not router.replace — no
 * re-render, no refetch), so a reload or a shared link never fires again.
 */
// The path the welcome fired on (the param is gone by the time a sibling asks).
let welcomePath: string | null = null;

/**
 * True on the page that is throwing the signup welcome. Other first-visit asks
 * (the Discord invite modal) wait for the next page instead of covering the
 * toast — a brand-new user's landing is exactly when that ask first fires.
 */
export function isWelcomeLanding(pathname: string): boolean {
  return (
    welcomePath === pathname || new URLSearchParams(window.location.search).get(WELCOME_PARAM) === "1"
  );
}

export function Celebrations({ handle }: { handle: string | null }) {
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get(WELCOME_PARAM) !== "1") return;
    url.searchParams.delete(WELCOME_PARAM);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    if (!handle) return;
    welcomePath = url.pathname;
    celebrate("welcome");
    showCelebrationToast({
      title: `Welcome, @${handle}`,
      body: "Pick a character to start.",
      icon: "🎉",
      ms: WELCOME_TOAST_MS,
    });
  }, [handle]);

  // Stop the stream and clear the paper if the shell unmounts mid-celebration.
  useEffect(() => () => resetCelebrations(), []);

  return <CelebrationToastHost />;
}

