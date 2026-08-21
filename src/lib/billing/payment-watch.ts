// Payment watch — the PATTERN half of payment anomaly detection, provider-
// agnostic by construction. The per-EVENT smells (wrong currency, unattributable
// money, forged signature on a single request) already alert at their call
// sites via alertPaymentAnomaly; what nothing watched until now is counts,
// rates, and silence:
//
//   1. webhook-signature-burst — repeated invalid-signature posts at a webhook
//      route (someone probing/forging). One stray is noise; a burst is a probe.
//   2. webhook-replay-burst — settled-event credits rejected by the ledger's
//      (source, ref_id) idempotency. A few are normal provider redeliveries; a
//      burst is a replay attack.
//   3. topup-stuck — a payment_topup row sitting in a non-terminal status past
//      the age where its provider should long have settled or expired it: the
//      webhook never arrived (misconfigured/lost IPN — the "user paid, credit
//      never landed" silent failure).
//   4. topup-velocity — many checkout creations per user per hour: the
//      card-testing pattern (the per-checkout max bounds SIZE, this bounds
//      FREQUENCY beyond the route's double-click cooldown).
//   5. clawback-rate — refunds+chargebacks vs provider credits over a window:
//      the ratio card networks terminate accounts over, pushed as an alert
//      instead of waiting to be noticed on the admin risk page.
//
// Detectors 1–2 are in-process counters fed by the webhook routes / credit
// path (per-rail wiring is a §9 runbook item). Detectors 3–5 are SQL sweeps
// over payment_topup / wallet_ledger, grouped or filtered by the provider
// registry, so a new rail is covered with zero edits here. Sweeps run on the
// instrumentation-node payment-watch loop (hourly, fleet advisory-locked).
//
// Everything here is ADDITIVE observability: no money-path writes, and a
// failure inside the watch must never break billing (the loop catches).

import { sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): also loaded by the strip-only script
// loader (scripts/ts-register.mjs), which honours neither alias nor dir import.
import { db } from "@/db/index";
import { numEnv } from "@/lib/env-flags";
import { providerSourcesSql } from "@/lib/billing/margin-sql";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { resolveAppUrl } from "@/lib/billing/app-url";
import { alertPaymentAnomaly } from "@/lib/report-error";
import { adminBillingUrl } from "@/lib/app-urls";
import { userRefFor } from "@/lib/auth/user-refs";
import { assertNever, sweepMap } from "@/lib/utils";
import { nowMs, MS_PER_DAY } from "@/lib/now";

/** Deep link into the admin billing page preselecting the user — every alert
 * that names a user carries one, so "investigate" is one click, not a lookup.
 * ABSOLUTE (the alert leaves the app), so it wraps the builder's path.
 *
 * The page selects by `user.short_id` since §10 A2, and callers here hold the
 * uuid — so this resolves. A miss degrades to the un-preselected page rather
 * than emitting a link that 404s: an alert must always be clickable. */
async function adminBillingLink(userId: string): Promise<string> {
  const ref = await userRefFor(userId);
  return `${resolveAppUrl()}${adminBillingUrl(ref ?? undefined)}`;
}

// --- burst counters (detectors 1–2) -----------------------------------------

/** Events within the window that count as a burst. */
const BURST_THRESHOLD = 5;
const BURST_WINDOW_MS = 10 * 60_000; // 10 min
/** Re-alert at most this often per (kind, provider) — a sustained probe keeps
 * tripping the threshold; one alert per hour is signal, fifty are noise. */
const BURST_COOLDOWN_MS = 60 * 60_000;

type BurstKind = "webhook-signature-burst" | "webhook-replay-burst" | "promo-redeem-burst";

/** Each burst event carries WHO it came from (an IP for signature failures, a
 * `userId·refId` pair for blocked replays) so the alert names the actor, not
 * just a count — a count you can't act on is noise with a siren. */
const burstEvents = new Map<string, { t: number; who: string | null }[]>();
const burstLastAlert = new Map<string, number>();

function noteBurst(
  kind: BurstKind,
  provider: string,
  who: string | null,
  whoKey: "ips" | "credits",
  at: number
): boolean {
  const key = `${kind}:${provider}`;
  const cutoff = at - BURST_WINDOW_MS;
  const events = (burstEvents.get(key) ?? []).filter((e) => e.t > cutoff);
  events.push({ t: at, who });
  burstEvents.set(key, events);
  // Bound both maps on a long-lived process (stale = nothing recent in-window).
  sweepMap(burstEvents, 100, (es) => (es.at(-1)?.t ?? 0) <= cutoff);
  sweepMap(burstLastAlert, 100, (t) => at - t > BURST_COOLDOWN_MS);
  if (events.length < BURST_THRESHOLD) return false;
  const last = burstLastAlert.get(key) ?? 0;
  if (at - last < BURST_COOLDOWN_MS) return false;
  burstLastAlert.set(key, at);
  burstEvents.set(key, []);
  const whos = [...new Set(events.map((e) => e.who).filter((w): w is string => !!w))].slice(0, 8);
  alertPaymentAnomaly(kind, {
    provider,
    count: events.length,
    windowMinutes: BURST_WINDOW_MS / 60_000,
    [whoKey]: whos,
  });
  return true;
}

/** Call from a webhook route's signature-rejection branches (missing header,
 * failed verify) with the requester's IP — the burst alert lists the distinct
 * IPs so the action (block at the proxy/firewall) is immediate. Returns
 * whether this call tripped a burst alert. `at` is injectable for tests. */
export function noteWebhookSignatureFailure(
  provider: string,
  ip?: string | null,
  at = nowMs()
): boolean {
  return noteBurst("webhook-signature-burst", provider, ip ?? null, "ips", at);
}

/** Call when a provider-settled credit comes back applied:false — i.e. the
 * ledger's (source, ref_id) idempotency rejected a duplicate. NOT for
 * cumulative-clawback no-ops (those are routine partial-refund math, not
 * replays). The alert lists the targeted `userId·refId` pairs. Returns
 * whether this call tripped a burst alert. */
export function noteBlockedReplay(
  provider: string,
  info?: { userId?: string; refId?: string },
  at = nowMs()
): boolean {
  const who = info?.userId || info?.refId ? `${info?.userId ?? "?"}·${info?.refId ?? "?"}` : null;
  return noteBurst("webhook-replay-burst", provider, who, "credits", at);
}

/** Call from /api/promo/redeem on every FAILED redemption attempt (invalid/
 * expired/exhausted code) with the requester's hashed IP. A burst means someone
 * is guessing codes — and because the DB rate limiter fails OPEN, this
 * in-memory counter is the alerting backstop that still fires under DB
 * pressure. Detection only; the entropy policy in promo-config.ts is what makes
 * guessing infeasible. Returns whether this call tripped a burst alert. */
export function notePromoRedeemFailure(ip?: string | null, at = nowMs()): boolean {
  return noteBurst("promo-redeem-burst", "promo", ip ?? null, "ips", at);
}

// --- sweeps (detectors 3–5) --------------------------------------------------

/** Age after which a non-terminal topup row means "the webhook never came".
 * Default clears Stripe's 24h Checkout-session expiry (an abandoned session
 * gets its `expired` event at ~24h — a row still `created` past 25h means we
 * missed even that). A faster-settling rail can tighten via the env knob. */
export const STUCK_TOPUP_HOURS_DEFAULT = 25;
export const TOPUPS_PER_HOUR_DEFAULT = 5;
export const CLAWBACKS_WINDOW_DEFAULT = 3;
/** Hard cap on checkout creations per user per hour — the velocity detector's
 * ENFORCEMENT half (alert at 5, block at 10: the alarm fires before the wall,
 * and no legitimate user tops up ten times in an hour). */
export const TOPUP_CAP_PER_HOUR_DEFAULT = 10;
const CLAWBACK_WINDOW_DAYS = 7;
const VELOCITY_WINDOW_MINUTES = 60;

export type PaymentWatchFinding =
  | {
      scope: "topup-stuck";
      topupId: string;
      provider: string;
      status: string;
      ageHours: number;
      userId: string;
      amountUsd: number;
    }
  | {
      scope: "topup-velocity";
      userId: string;
      count: number;
      windowMinutes: number;
      /** Total the user tried to move in the window (USD). */
      amountUsd: number;
    }
  | {
      scope: "clawback-rate";
      clawbacks: number;
      credits: number;
      /** Clawbacks per 100 provider credits; null when there are no credits. */
      ratioPct: number | null;
      clawedMicro: number;
      creditedMicro: number;
      windowDays: number;
      /** Heaviest clawback sources in the window — who to look at first. */
      topUsers: Array<{ userId: string; clawbacks: number; clawedUsd: number }>;
    };

/** Read-only detection pass; returns findings WITHOUT alerting or deduping so
 * tests can assert against real Postgres and the runner owns the alert policy. */
export async function collectPaymentWatchFindings(): Promise<PaymentWatchFinding[]> {
  const stuckHours = numEnv(process.env.CHAR_PAYWATCH_STUCK_HOURS, STUCK_TOPUP_HOURS_DEFAULT);
  const velocityN = numEnv(process.env.CHAR_PAYWATCH_TOPUPS_PER_HOUR, TOPUPS_PER_HOUR_DEFAULT);
  const clawbacksN = numEnv(process.env.CHAR_PAYWATCH_CLAWBACKS_7D, CLAWBACKS_WINDOW_DEFAULT);
  const findings: PaymentWatchFinding[] = [];

  const stuck = await db.execute<{
    id: string;
    provider: string;
    status: string;
    age_hours: string;
    user_id: string;
    amount_micro: string;
  }>(
    sql`SELECT id, provider, status, user_id, amount_micro,
               EXTRACT(EPOCH FROM (now() - created_at)) / 3600 AS age_hours
        FROM payment_topup
        WHERE status IN ('created', 'waiting')
          AND created_at < now() - make_interval(hours => ${stuckHours})`
  );
  for (const r of stuck.rows) {
    findings.push({
      scope: "topup-stuck",
      topupId: r.id,
      provider: r.provider,
      status: r.status,
      ageHours: Math.round(Number(r.age_hours)),
      userId: r.user_id,
      amountUsd: Number(r.amount_micro) / MICRO_PER_USD,
    });
  }

  const velocity = await db.execute<{ user_id: string; n: string; total_micro: string }>(
    sql`SELECT user_id, COUNT(*) AS n, COALESCE(SUM(amount_micro), 0) AS total_micro
        FROM payment_topup
        WHERE created_at > now() - make_interval(mins => ${VELOCITY_WINDOW_MINUTES})
        GROUP BY user_id
        HAVING COUNT(*) >= ${velocityN}`
  );
  for (const r of velocity.rows) {
    findings.push({
      scope: "topup-velocity",
      userId: r.user_id,
      count: Number(r.n),
      windowMinutes: VELOCITY_WINDOW_MINUTES,
      amountUsd: Number(r.total_micro) / MICRO_PER_USD,
    });
  }

  const claw = await db.execute<{
    claws: string;
    clawed_micro: string;
    credits: string;
    credited_micro: string;
  }>(
    sql`SELECT
          COUNT(*) FILTER (WHERE kind IN ('refund','chargeback')) AS claws,
          COALESCE(-SUM(amount_micro) FILTER (WHERE kind IN ('refund','chargeback')), 0) AS clawed_micro,
          COUNT(*) FILTER (WHERE kind = 'credit' AND source IN ${sql.raw(providerSourcesSql())}) AS credits,
          COALESCE( SUM(amount_micro) FILTER (WHERE kind = 'credit' AND source IN ${sql.raw(providerSourcesSql())}), 0) AS credited_micro
        FROM wallet_ledger
        WHERE created_at > now() - make_interval(days => ${CLAWBACK_WINDOW_DAYS})`
  );
  const c = claw.rows[0];
  const clawbacks = Number(c?.claws ?? 0);
  if (clawbacks >= clawbacksN) {
    const credits = Number(c?.credits ?? 0);
    // Who to look at first: the heaviest clawback sources in the window.
    const offenders = await db.execute<{ user_id: string; n: string; clawed: string }>(
      sql`SELECT user_id, COUNT(*) AS n, COALESCE(-SUM(amount_micro), 0) AS clawed
          FROM wallet_ledger
          WHERE kind IN ('refund','chargeback')
            AND created_at > now() - make_interval(days => ${CLAWBACK_WINDOW_DAYS})
          GROUP BY user_id
          ORDER BY COUNT(*) DESC, COALESCE(-SUM(amount_micro), 0) DESC
          LIMIT 3`
    );
    findings.push({
      scope: "clawback-rate",
      clawbacks,
      credits,
      ratioPct: credits > 0 ? Math.round((clawbacks / credits) * 1000) / 10 : null,
      clawedMicro: Number(c?.clawed_micro ?? 0),
      creditedMicro: Number(c?.credited_micro ?? 0),
      windowDays: CLAWBACK_WINDOW_DAYS,
      topUsers: offenders.rows.map((r) => ({
        userId: r.user_id,
        clawbacks: Number(r.n),
        clawedUsd: Number(r.clawed) / MICRO_PER_USD,
      })),
    });
  }

  return findings;
}

/** Checkout creations for this user inside the velocity window (rows only
 * exist for successfully created checkouts, so rejected requests never count).
 * The topup route enforces the hourly cap against this; the velocity detector
 * alerts off the same table — one concept, two consumers. */
export async function recentTopupCreations(userId: string): Promise<number> {
  const { rows } = await db.execute<{ n: string }>(
    sql`SELECT COUNT(*) AS n
        FROM payment_topup
        WHERE user_id = ${userId}
          AND created_at > now() - make_interval(mins => ${VELOCITY_WINDOW_MINUTES})`
  );
  return Number(rows[0]?.n ?? 0);
}

// --- topup-creation gate (shared by topup/create and topup/intent) ----------

/** Light in-process throttle to absorb duplicate top-up clicks. IP-scoped rate
 * limiting belongs at the proxy; this just stops a double-submit from opening
 * two checkouts/intents. (Single-instance app — see lib/auth/db.ts.) Shared
 * across BOTH creation routes so switching rails doesn't reset the clock. */
const lastTopupCreate = new Map<string, number>();
const TOPUP_CREATE_COOLDOWN_MS = 2000;

/**
 * The one pre-create gate every top-up creation route runs: the double-click
 * cooldown plus the hourly card-testing cap (counted from payment_topup rows —
 * a creation path that skips its row is invisible to this cap, so every path
 * MUST insert one). Returns the 429 reason, or null to proceed.
 */
export async function topupCreateGate(
  userId: string,
  at = nowMs()
): Promise<"cooldown" | "hourly_cap" | null> {
  const prev = lastTopupCreate.get(userId) ?? 0;
  if (at - prev < TOPUP_CREATE_COOLDOWN_MS) return "cooldown";
  lastTopupCreate.set(userId, at);
  // Bound the throttle map on a long-lived process.
  sweepMap(lastTopupCreate, 1000, (ts) => at - ts >= TOPUP_CREATE_COOLDOWN_MS);
  // Card-testing wall — the velocity detector's enforcement half: the sweep
  // ALERTS at 5 creations/hour, this BLOCKS past the cap (default 10). `=0`
  // disables.
  const capPerHour = numEnv(process.env.CHAR_TOPUP_MAX_PER_HOUR, TOPUP_CAP_PER_HOUR_DEFAULT);
  if (capPerHour > 0) {
    const recent = await recentTopupCreations(userId);
    if (recent >= capPerHour) {
      await noteTopupCapBlocked(userId, capPerHour, recent, at);
      return "hourly_cap";
    }
  }
  return null;
}

const capBlockedAlerted = new Map<string, number>(); // userId → hour bucket

/** Call when the topup route 429s a user at the hourly cap. Alerts
 * `topup-cap-blocked` once per user per hour (a hammering bot would otherwise
 * generate an alert per request). Returns whether this call alerted. */
export async function noteTopupCapBlocked(
  userId: string,
  capPerHour: number,
  recentCount?: number,
  at = nowMs()
): Promise<boolean> {
  // The dedupe bookkeeping stays SYNCHRONOUS and happens before the first
  // await, so two concurrent calls in the same bucket can't both alert.
  const bucket = Math.floor(at / 3_600_000);
  if (capBlockedAlerted.get(userId) === bucket) return false;
  capBlockedAlerted.set(userId, bucket);
  sweepMap(capBlockedAlerted, 1000, (b) => b !== bucket);
  const adminUrl = await adminBillingLink(userId);
  alertPaymentAnomaly("topup-cap-blocked", {
    userId,
    capPerHour,
    recentCount,
    adminUrl,
  });
  return true;
}

// Alert dedupe — in-process, resets on restart (a redeploy re-alerting on a
// STILL-stuck topup is a feature, not a bug: it's still stuck).
const alertedStuck = new Set<string>();
const alertedVelocity = new Map<string, number>(); // userId → hour bucket
let lastClawbackAlertDay = -1;

/** One watch pass: collect findings, alert each NEW one (per-process dedupe:
 * a stuck topup alerts once, velocity once per user per hour, clawback-rate
 * once per day). Returns both lists for tests/callers. */
export async function runPaymentWatchSweep(
  at = nowMs()
): Promise<{ findings: PaymentWatchFinding[]; alerted: PaymentWatchFinding[] }> {
  const findings = await collectPaymentWatchFindings();
  const alerted: PaymentWatchFinding[] = [];
  for (const f of findings) {
    switch (f.scope) {
      case "topup-stuck": {
        if (alertedStuck.has(f.topupId)) break;
        // Bound the set; a clear only risks a re-alert, never a missed one.
        if (alertedStuck.size > 1000) alertedStuck.clear();
        alertedStuck.add(f.topupId);
        alertPaymentAnomaly("topup-stuck", { ...f, adminUrl: await adminBillingLink(f.userId) });
        alerted.push(f);
        break;
      }
      case "topup-velocity": {
        const bucket = Math.floor(at / 3_600_000);
        if (alertedVelocity.get(f.userId) === bucket) break;
        alertedVelocity.set(f.userId, bucket);
        sweepMap(alertedVelocity, 1000, (b) => b !== bucket);
        alertPaymentAnomaly("topup-velocity", { ...f, adminUrl: await adminBillingLink(f.userId) });
        alerted.push(f);
        break;
      }
      case "clawback-rate": {
        const day = Math.floor(at / MS_PER_DAY);
        if (lastClawbackAlertDay === day) break;
        lastClawbackAlertDay = day;
        // Aggregate finding — topUsers carry the per-user ids; link the risk page.
        alertPaymentAnomaly("clawback-rate", { ...f, adminUrl: `${resolveAppUrl()}/admin/billing` });
        alerted.push(f);
        break;
      }
      default:
        assertNever(f);
    }
  }
  return { findings, alerted };
}
