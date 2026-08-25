// The ONE server emitter for job-lifecycle events (Layer 3): every queue/runner
// transition calls this, which dual-writes PostHog (funnels, joins with client
// events by userId) and the Postgres analytics_event store (the admin
// dashboard's source of truth) — same shape, one call. Best-effort throughout.

import { captureServer } from "@/lib/analytics/analytics-server";
import { recordEvent } from "@/lib/analytics/analytics-events";
import type { JobEventProps, JobLifecycleEvent } from "@/lib/analytics/job-events";

export function emitJobEvent(
  userId: string,
  phase: JobLifecycleEvent,
  props: JobEventProps,
  opts?: {
    /** false = PostHog only — for flows whose PG truth already exists under
     *  another event name (image_generated / image_generation_failed). */
    pg?: boolean;
  }
): void {
  captureServer(userId, phase, props);
  if (opts?.pg !== false) void recordEvent({ userId, name: phase, props });
}
