"use client";

import { Suspense, useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import posthog from "posthog-js";
import { PostHogProvider as PHProvider } from "posthog-js/react";
import { useSession } from "@/lib/auth/client";
import { disabledEnv } from "@/lib/env-flags";
import {
  identifyUser,
  resetAnalytics,
  setActivity,
  REPLAY_SAMPLE_RATE,
} from "@/lib/analytics/analytics-client";

/**
 * Client-side PostHog bootstrap, mounted once in the root layout.
 *
 * Analytics is OPT-IN by config: with no NEXT_PUBLIC_POSTHOG_KEY (e.g. local
 * single-user dev) this renders children untouched and never loads PostHog, so
 * the app runs with zero analytics setup. Set the key in hosted environments.
 *
 * Identity model is "anonymous now, users later": PostHog mints a stable
 * anonymous distinct_id immediately, so every event is attributable and
 * orderable per visitor today. When auth lands, call identifyUser() (see
 * lib/analytics-client) once on login and PostHog stitches the prior anonymous
 * history to the real user — no event-model change needed.
 */

const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY;
// Cloud default (US). EU is https://eu.i.posthog.com; a self-hosted instance is
// just its own URL — switching is this one env var, nothing in code.
const POSTHOG_HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://us.i.posthog.com";
// Autocapture is default-ON when a key is present; NEXT_PUBLIC_POSTHOG_AUTOCAPTURE=off
// kills it without a deploy (disabledEnv: only an explicit off-token disables).
const AUTOCAPTURE_ON = !disabledEnv(process.env.NEXT_PUBLIC_POSTHOG_AUTOCAPTURE);

export function PostHogProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    if (!POSTHOG_KEY) return;
    // posthog is a browser singleton; guard against re-init on fast refresh.
    if ((posthog as unknown as { __loaded?: boolean }).__loaded) return;
    posthog.init(POSTHOG_KEY, {
      api_host: POSTHOG_HOST,
      // App Router does client-side navigation, so the SDK's automatic
      // full-load pageview misses route changes. We capture $pageview manually
      // below instead.
      capture_pageview: false,
      // Pairs with each $pageview to record dwell time => "time on each page".
      capture_pageleave: true,
      // Anonymous events stay event-level (cheaper, no inflated person count);
      // identify() promotes a visitor to a full person profile when they log
      // in. Flip to "always" if you want anonymous person profiles too.
      person_profiles: "identified_only",
      // Layer 1 — every click/submit/change on product chrome, retroactively
      // queryable. Bounded: only those three DOM events, and anything inside a
      // `ph-no-capture` element (chat transcript, editors, studio) is excluded
      // so user content never rides an $el_text.
      autocapture: AUTOCAPTURE_ON ? { dom_event_allowlist: ["click", "submit", "change"] } : false,
      // Layer 2 — session replay, MASKED BY DEFAULT. 18+ platform: every input
      // and ALL text is masked and image/video/canvas pixels are blocked, so a
      // replay shows layout + interaction, never chat/persona/prompt text or
      // generated images. posthog-js has no unmask-text selector, so the
      // blanket mask is the only fail-safe posture; readable labels come from
      // autocapture data-attrs instead. Recording starts below (sampled), not
      // at init.
      disable_session_recording: true,
      session_recording: {
        maskAllInputs: true,
        maskTextSelector: "*",
        blockSelector: "img, video, canvas",
      },
    });
    // Cost control: record a fraction of sessions (NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE,
    // 0 disables). Error events force-start recording for unsampled sessions —
    // see track() in analytics-client.ts.
    if (REPLAY_SAMPLE_RATE > 0 && Math.random() < REPLAY_SAMPLE_RATE) {
      posthog.startSessionRecording();
    }
    // A page (re)load means no client-held work is in flight — drop any
    // activity super-property a closed tab left in session storage.
    setActivity(null);
  }, []);

  if (!POSTHOG_KEY) return <>{children}</>;

  return (
    <PHProvider client={posthog}>
      {/* useSearchParams must sit under Suspense or it opts the whole route
          into client rendering. */}
      <Suspense fallback={null}>
        <PageviewTracker />
      </Suspense>
      <IdentityTracker />
      {children}
    </PHProvider>
  );
}

/**
 * Ties PostHog's anonymous distinct_id to the logged-in account so events are
 * attributable per user, not just per browser.
 *
 * We identify by the opaque Better Auth userId only — no email or other PII is
 * sent to PostHog. Cross-reference the id against the user table when you need
 * to know "who". On logout we reset(), starting a fresh anonymous id so a second
 * user on a shared device isn't merged into the first account.
 */
function IdentityTracker() {
  const { data: session } = useSession();
  const userId = session?.user?.id;
  // Track the last id we acted on so we identify/reset only on actual change,
  // not on every session re-fetch.
  const lastId = useRef<string | null>(null);

  useEffect(() => {
    if (userId) {
      if (lastId.current !== userId) {
        identifyUser(userId);
        lastId.current = userId;
      }
    } else if (lastId.current !== null) {
      // Was logged in, now logged out.
      resetAnalytics();
      lastId.current = null;
    }
  }, [userId]);

  return null;
}

/** Fires a $pageview on every App Router navigation -> "pages viewed". */
function PageviewTracker() {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    if (!pathname) return;
    let url = window.location.origin + pathname;
    const qs = searchParams?.toString();
    if (qs) url += `?${qs}`;
    posthog.capture("$pageview", { $current_url: url });
  }, [pathname, searchParams]);

  return null;
}
