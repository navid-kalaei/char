"use client";

import { ViewTransition } from "react";
import { usePageChangePending } from "@/lib/hooks/nav-progress";

/**
 * THE page-body view-transition boundary, mounted once in AppNav around the
 * body slot so the header, tab bar and sidebar sit outside it and never move.
 * Same-layout navigations UPDATE it; a layout change (full ↔ rail shell)
 * EXITs the old one and ENTERs the new — same CSS either way, in globals.css
 * (`--page-transition`).
 *
 * The `page` class is on only while nav-progress says a navigation to another
 * page is in flight — so the commit that lands the new page animates, and a
 * query-only change, a quiet replace, a traverse, or the Suspense reveal that
 * follows a `loading.tsx` skeleton (the URL has committed by then, so the flag
 * is already off) stays a hard swap. Why not React's transition types: see
 * the header of lib/hooks/nav-progress.ts.
 *
 * `ViewTransition` is React canary (vendored by Next); the npm `react` vitest
 * resolves lacks it, so a test that renders AppNav mocks this module.
 */
export function PageTransition({ children }: { children: React.ReactNode }) {
  const cls = usePageChangePending() ? "page" : "none";
  return (
    <ViewTransition name="page-body" share={cls} enter={cls} exit={cls} update={cls} default="none">
      {children}
    </ViewTransition>
  );
}
