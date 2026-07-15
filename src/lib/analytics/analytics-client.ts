"use client";

import posthog from "posthog-js";

/**
 * Identity helpers for the "anonymous now, users later" model. PostHog tracks
 * every visitor under an anonymous distinct_id from the first event, so
 * analytics works before auth exists. These are the two hooks to wire in once
 * an auth layer lands — nothing else about the event pipeline changes.
 */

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

/** Generic escape hatch for any other product event you want to capture. */
export function track(event: string, properties?: Record<string, unknown>): void {
  posthog.capture(event, properties);
}
