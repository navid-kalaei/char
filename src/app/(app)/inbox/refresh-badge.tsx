"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Re-render the app shell after this page marks notifications read.
 *
 * The bell's badge is a server prop on a LAYOUT, and Next reuses a layout across
 * a soft navigation that doesn't change it — so without this, reading the inbox
 * and walking away leaves the badge reporting the pre-read count. Measured
 * (slice 6b `/browse` pass): a soft nav within `(app)` keeps the stale number; a
 * hard load, or a nav that crosses into another route group (Discover's
 * `PublicShell` ↔ `(app)`), renders it fresh. "I just read these and it still
 * says 2" is the case worth spending a request on.
 *
 * It fires at most once per visit: the refreshed render has nothing unread left,
 * so `cleared` comes back false and the effect does not re-arm. Nothing to tear
 * down on unmount (fragility rule 12 is about subscriptions, timers and
 * in-flight requests that outlive the component — `router.refresh()` is none of
 * those; React drops the update if the tree is gone).
 *
 * Accepted consequence: the rows you just read lose their unread dot a beat
 * after the page paints. That reads as "marked read" feedback rather than a
 * defect, and it costs far less than teaching the shell a client-side watermark
 * of what the server prop is stale about.
 *
 * The freshness gap in the OTHER direction — a notification arriving while you
 * sit in the app — is deliberately not solved here: that is polling or push,
 * which architecture §11.5 parks post-program.
 */
export function RefreshBadge({ cleared }: { cleared: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (cleared) router.refresh();
  }, [cleared, router]);
  return null;
}
