// Image-failure spike watch — the alert docs/features/image-studio.md has
// recommended since the 2026-08-02 screen outage: 20 generations each hit the
// provider, produced bytes, then failed CLOSED at the screen — users were
// fully refunded (perfect on their side) while the platform silently ate full
// COGS at zero revenue. The user-side experience being flawless is exactly why
// nobody notices without an alert; multi-image studio turns multiply the burn.
//
// Signal: `image_generation_failed` analytics events (generate.ts records one
// per failed generation, any stage). Counted over a short window against an
// env threshold; a breach reports ONE alert per cooldown to the error backend.
// Runs on the reconcile loop's tick (advisory-locked to one instance, so the
// in-process cooldown holds fleet-wide).

import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { numEnv } from "@/lib/env-flags";
import { postDiscordBilling, reportError } from "@/lib/report-error";

/** Failures within this window trip the alert. */
const WINDOW_MINUTES = 15;
/** Default trip count — ~2 users' worth of failed turns, far above noise. */
const DEFAULT_THRESHOLD = 5;
/** At most one alert per hour — a sustained outage re-alerts, ticks don't spam. */
const ALERT_COOLDOWN_MS = 60 * 60_000;

let lastAlertAt = 0;

export interface FailureSpikeResult {
  count: number;
  threshold: number;
  alerted: boolean;
}

/** Count recent failed generations and alert on a spike. Never throws (the
 *  reconcile tick must survive it); `CHAR_IMAGE_FAILURE_ALERT_THRESHOLD=0`
 *  disables. `now` is injectable for tests. */
export async function sweepImageFailureSpike(now = Date.now()): Promise<FailureSpikeResult> {
  const threshold = numEnv(process.env.CHAR_IMAGE_FAILURE_ALERT_THRESHOLD, DEFAULT_THRESHOLD);
  if (threshold <= 0) return { count: 0, threshold, alerted: false };
  try {
    // Walks the (name, ts) index — a handful of rows in the healthy case.
    const res = await db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM analytics_event
      WHERE name = 'image_generation_failed'
        AND ts > now() - make_interval(mins => ${WINDOW_MINUTES})
    `);
    const count = res.rows[0]?.n ?? 0;
    if (count < threshold || now - lastAlertAt < ALERT_COOLDOWN_MS) {
      return { count, threshold, alerted: false };
    }
    lastAlertAt = now;
    reportError(
      "images.failure-spike",
      new Error(
        `${count} failed image generations in ${WINDOW_MINUTES}min (threshold ${threshold}) — ` +
          "users are being refunded but the platform is paying provider COGS for nothing; " +
          "check the screen model and the image provider",
      ),
    );
    // Mirror to Discord — a COGS-burn signal must reach a human on a channel
    // INDEPENDENT of the error backend (if GlitchTip is the thing that broke,
    // reportError above is exactly what gets dropped). No-ops without the
    // webhook; the 1h cooldown above throttles both channels together.
    postDiscordBilling(
      `🚨 **[${process.env.CHAR_ENV || "dev"}] image failure spike** — ${count} failed generations in ${WINDOW_MINUTES}min (threshold ${threshold}). ` +
        "Users are refunded but the platform pays provider COGS for nothing; check the screen model and the image provider.",
    );
    console.error(`[image-failure-watch] SPIKE: ${count} failures in ${WINDOW_MINUTES}min`);
    return { count, threshold, alerted: true };
  } catch (err) {
    console.error("[image-failure-watch] sweep failed (will retry next tick):", err);
    return { count: 0, threshold, alerted: false };
  }
}

/** Test seam: reset the in-process cooldown. */
export function __resetFailureWatchForTest(): void {
  lastAlertAt = 0;
}
