"use client";

import { ANALYTICS_EVENTS_API } from "@/lib/api-urls";

/**
 * Client → Postgres behavioral-event sink. Mirrors what we send to PostHog, but
 * lands in our own DB so the admin dashboard owns the data. Fire-and-forget and
 * never throws; uses `keepalive` so an in-flight event survives a navigation.
 */
export function recordEvent(name: string, props?: Record<string, unknown>, path?: string): void {
  if (typeof window === "undefined") return;
  try {
    void fetch(ANALYTICS_EVENTS_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, props: props ?? null, path: path ?? null }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* never let analytics break the app */
  }
}

/**
 * Normalize a pathname into a route pattern so "top pages" groups properly:
 * id-like segments (uuids, long tokens, numbers) collapse to ":id".
 */
export function normalizePath(pathname: string): string {
  return (
    pathname
      .split("/")
      .map((seg) => {
        if (!seg) return seg;
        if (/^[0-9a-fA-F-]{16,}$/.test(seg)) return ":id"; // uuid / long hex
        if (/^[0-9]+$/.test(seg)) return ":id";
        if (seg.length > 24) return ":id"; // long opaque token
        return seg;
      })
      .join("/") || "/"
  );
}
