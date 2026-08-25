// Server-side PostHog sink (Layer 3). Jobs outlive pages, so their lifecycle
// events must come from the server seam where state actually changes — this is
// the one client the queues/runners emit through.
//
// Best-effort like every sink here: never throws, no-op without a key, and the
// transport batches out-of-band so a capture never blocks a hot path. Uses the
// SAME project key as the browser SDK (it's a public write-only key, read at
// runtime — not baked like the client bundle) and the userId as distinct_id, so
// server events join client funnels per user.

import { PostHog } from "posthog-node";

// undefined = not yet resolved; null = disabled (no key / init failed).
let client: PostHog | null | undefined;

function getClient(): PostHog | null {
  if (client !== undefined) return client;
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) {
    client = null;
    return client;
  }
  const host = process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com";
  try {
    // flushAt 1: lifecycle events are low-volume (one per job transition), so
    // ship immediately rather than risking a batch lost to a process restart.
    client = new PostHog(key, { host, flushAt: 1, flushInterval: 3_000 });
    // A dead/unreachable PostHog must stay silent — the DB dual-write in
    // analytics-events.ts is the durable copy and has its own failure report.
    client.on("error", () => {});
  } catch {
    client = null;
  }
  return client;
}

/** Capture one server-side event for `userId`. Best-effort, never throws. */
export function captureServer(
  userId: string,
  event: string,
  properties?: Record<string, unknown>
): void {
  try {
    getClient()?.capture({ distinctId: userId, event, properties });
  } catch {
    /* telemetry never breaks a job */
  }
}
