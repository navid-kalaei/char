"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "@/lib/auth/client";
import { recordEvent, normalizePath } from "@/lib/analytics/analytics-events-client";

/**
 * Always-mounted behavioral tracker that writes to OUR Postgres (independent of
 * whether PostHog is configured). Captures `page_view` on each App Router
 * navigation and a periodic `app_heartbeat` while the tab is visible — the raw
 * material for visit frequency, pages navigated, and time-on-platform. Only
 * fires for signed-in users (events are per-user; the endpoint is auth-gated).
 */
const HEARTBEAT_MS = 60_000;

export function AnalyticsTracker() {
  const pathname = usePathname();
  const { data: session } = useSession();
  const userId = session?.user?.id;

  // page_view on navigation (path normalized to a route pattern).
  useEffect(() => {
    if (!userId || !pathname) return;
    recordEvent("page_view", undefined, normalizePath(pathname));
  }, [userId, pathname]);

  // Heartbeat while the tab is visible → session duration / time on platform.
  const lastBeat = useRef(0);
  useEffect(() => {
    if (!userId) return;
    const beat = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastBeat.current < HEARTBEAT_MS - 1000) return;
      lastBeat.current = now;
      recordEvent("app_heartbeat");
    };
    beat(); // one on mount/login
    const t = setInterval(beat, HEARTBEAT_MS);
    document.addEventListener("visibilitychange", beat);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", beat);
    };
  }, [userId]);

  return null;
}
