// Observability heartbeat — closes the MID-RUN outage blind spot the boot gate
// can't see: the gate proves the error pipe at startup, but a GlitchTip outage
// (or a dead worker) DURING steady state silently drops every event — the
// Sentry SDK doesn't durably queue, and reportError never throws. So a
// periodic canary rides the REAL SDK path and is then verified STORED via the
// GlitchTip API; if it isn't, the app itself screams through the channels that
// don't depend on the broken backend (container log + Discord).
//
// Send-only degradation: without GLITCHTIP_API_TOKEN (forwarded by compose
// since 2026-08-22) the canary is still sent — visible in GlitchTip as a
// liveness trace — but absence can't be detected; that limitation is warned
// once per process. Runs from startObservabilityHeartbeatLoop
// (instrumentation-node.ts), advisory-locked to one instance per fleet.

import * as Sentry from "@sentry/nextjs";
import { truthyEnv } from "@/lib/env-flags";
import { parseDsn } from "@/lib/observability-gate";
import { postDiscordBilling } from "@/lib/report-error";

export type HeartbeatResult =
  | { status: "skipped"; reason: string }
  | { status: "sent-only"; eventId: string }
  | { status: "ok"; eventId: string }
  | { status: "failed"; reason: string };

/** Poll cadence while waiting for the async ingestion worker (~40 s observed). */
const STORE_POLL_MS = 5_000;
const STORE_DEADLINE_MS = 90_000;

let warnedSendOnly = false;

/** Injectable seams for the vitest suite: fetch, the SDK send, and the waiter. */
export interface HeartbeatDeps {
  fetchImpl?: typeof fetch;
  capture?: () => string | undefined;
  flush?: () => Promise<unknown>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export async function runObservabilityHeartbeat(deps: HeartbeatDeps = {}): Promise<HeartbeatResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;

  if (truthyEnv(process.env.CHAR_ALLOW_NO_OBSERVABILITY)) {
    return { status: "skipped", reason: "CHAR_ALLOW_NO_OBSERVABILITY" };
  }
  const dsn = parseDsn((process.env.SENTRY_DSN ?? "").trim());
  if ("error" in dsn) return { status: "skipped", reason: "no usable SENTRY_DSN" };

  // 1. Send through the REAL SDK path — the exact pipe reportError uses.
  // Guarded like report-error.ts: in a bare-node/pre-init context the Sentry
  // exports are not functions — the heartbeat must degrade, never throw.
  const capture =
    deps.capture ??
    (() => {
      try {
        return Sentry.captureMessage("observability-heartbeat", {
          level: "info",
          tags: { scope: "observability-heartbeat" },
        });
      } catch {
        return undefined;
      }
    });
  const flush = deps.flush ?? (() => Sentry.flush(5_000).catch(() => false));
  const eventId = capture();
  try {
    await flush();
  } catch {
    /* never throw out of the heartbeat */
  }
  if (!eventId) return { status: "failed", reason: "SDK returned no event id (not initialized?)" };

  // 2. Verify STORED via the GlitchTip API (the async worker is the half a
  //    2xx from ingest can't prove).
  const token = (process.env.GLITCHTIP_API_TOKEN ?? "").trim();
  if (!token) {
    if (!warnedSendOnly) {
      warnedSendOnly = true;
      console.warn(
        "[observability-heartbeat] GLITCHTIP_API_TOKEN not set — heartbeat is SEND-ONLY (a dead ingestion worker cannot be detected). Forward the token to enable store-verification.",
      );
    }
    return { status: "sent-only", eventId };
  }

  const api = async (pathname: string) =>
    fetchImpl(`${dsn.origin}${pathname}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });

  const fail = (reason: string): HeartbeatResult => {
    // The pipe is dead while the app is alive — scream through the channels
    // that DON'T depend on the broken backend.
    console.error(`[observability-heartbeat] FAILED: ${reason} — errors are being DROPPED silently.`);
    postDiscordBilling(
      `🚨 **[${process.env.CHAR_ENV || "dev"}] observability heartbeat FAILED** — ${reason}. ` +
        "Errors are being DROPPED: check GlitchTip (web/worker/redis) now.",
    );
    return { status: "failed", reason };
  };

  try {
    const res = await api("/api/0/projects/");
    if (res.status === 401 || res.status === 403) return fail(`API token rejected (HTTP ${res.status})`);
    if (!res.ok) return fail(`project lookup answered HTTP ${res.status}`);
    const projects: unknown = await res.json();
    const hit = Array.isArray(projects)
      ? (projects as Array<{ id?: unknown; slug?: unknown; organization?: { slug?: unknown } }>).find(
          (p) => String(p?.id) === dsn.projectId,
        )
      : null;
    const org = hit?.organization?.slug;
    const project = hit?.slug;
    if (typeof org !== "string" || typeof project !== "string") {
      return fail(`no project with id ${dsn.projectId} visible to the token`);
    }
    const deadline = now() + STORE_DEADLINE_MS;
    while (now() < deadline) {
      try {
        const ev = await api(`/api/0/projects/${org}/${project}/events/${eventId}/`);
        if (ev.ok) return { status: "ok", eventId };
      } catch {
        /* transient; keep polling until the deadline */
      }
      await sleep(STORE_POLL_MS);
    }
    return fail(`canary ${eventId} was sent but never STORED within ${STORE_DEADLINE_MS / 1000}s (ingestion worker/redis down?)`);
  } catch (err) {
    return fail(`GlitchTip API unreachable (${err instanceof Error ? err.message : String(err)})`);
  }
}

/** Test seam: reset the one-time send-only warning. */
export function __resetHeartbeatForTest(): void {
  warnedSendOnly = false;
}
