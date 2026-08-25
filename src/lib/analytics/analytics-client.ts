"use client";

import posthog from "posthog-js";
import { numEnv } from "@/lib/env-flags";

/**
 * Identity helpers for the "anonymous now, users later" model. PostHog tracks
 * every visitor under an anonymous distinct_id from the first event, so
 * analytics works before auth exists. These are the two hooks to wire in once
 * an auth layer lands — nothing else about the event pipeline changes.
 */

/**
 * Fraction of sessions that get a replay recording (0..1). 0 disables replay
 * entirely (the operator kill switch, no deploy needed); the error-triggered
 * start below respects it too. Read here (the one place) and imported by the
 * provider — the env var must stay a literal for Next to inline it.
 */
export const REPLAY_SAMPLE_RATE = Math.min(
  1,
  Math.max(0, numEnv(process.env.NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE, 0.1))
);

/**
 * Call once, right after a user authenticates. PostHog re-keys the anonymous
 * visitor to `userId` and back-stitches their prior anonymous events to the
 * identified person, so pre-signup behavior isn't lost.
 */
export function identifyUser(userId: string, properties?: Record<string, unknown>): void {
  if (!userId) return;
  posthog.identify(userId, properties);
}

/**
 * Call on logout. Clears the identified person and starts a fresh anonymous
 * id, so the next (possibly different) user on a shared device isn't merged
 * into the previous account.
 */
export function resetAnalytics(): void {
  posthog.reset();
}

// Client error events that force-start a replay recording even for sessions the
// sample roll skipped — so error sessions are always watchable (from the error
// onward; PostHog can't retro-record an unsampled session client-side).
const REPLAY_TRIGGER_EVENTS = new Set(["message_send_failed", "balance_exhausted"]);

/** Generic escape hatch for any other product event you want to capture. */
export function track(event: string, properties?: Record<string, unknown>): void {
  try {
    if (REPLAY_SAMPLE_RATE > 0 && REPLAY_TRIGGER_EVENTS.has(event)) {
      // No-op when a recording is already running.
      posthog.startSessionRecording();
    }
    posthog.capture(event, properties);
  } catch {
    /* telemetry never breaks the app */
  }
}

/**
 * The "what is the user in the middle of" super-property (Layer 4). While set,
 * EVERY PostHog event — crucially the SDK's `$pageleave` — carries
 * `activity: { name, status, job_id? }` plus `activity_started_at`, so
 * "left the page while a render was in flight" is a queryable fact, no replay
 * needed. Callers set it when long-running work starts and MUST clear it
 * (setActivity(null)) on completion AND in their effect destructor, so stale
 * state never leaks onto later events.
 */
export interface Activity {
  /** What kind of work — use a JobKind from job-events.ts where one fits. */
  name: string;
  status: "rendering" | "streaming" | "building" | "uploading" | "analyzing" | "committing";
  job_id?: string;
}

export function setActivity(activity: Activity | null): void {
  try {
    // Session-scoped on purpose: plain register() persists to localStorage, so
    // a tab closed mid-render would stamp "rendering" onto every event for
    // weeks. The provider also clears activity once per boot — a fresh page
    // load means no client-held work is in flight.
    if (activity) {
      posthog.register_for_session({ activity, activity_started_at: Date.now() });
    } else {
      posthog.unregister_for_session("activity");
      posthog.unregister_for_session("activity_started_at");
    }
  } catch {
    /* telemetry never breaks the app */
  }
}
