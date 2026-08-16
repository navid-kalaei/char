// Platform-COGS spike alarm (margin-integrity-plan.md P8, promoting
// billing-open-gaps.md §O2).
//
// Every other money guard we have is PER-EVENT: a debit's margin, a group's
// realized ratio, a catalog price against a headline rate. Nothing anywhere says
// "the platform spent 3× its normal COGS today." That is the class of bug no
// per-event guard can see — a retry loop, a screen firing on every request, a
// prompt whose context exploded — because each individual call looks perfectly
// normal.
//
// It is also the ONLY watcher platform-paid spend has. Screens (image_screen,
// publish_screen) and the studio opener are recorded in `usage_event`, NEVER in
// the wallet ledger (decided policy: they are platform COGS, never charged), so
// the realized-margin sweep is structurally blind to them — revenue is $0 by
// design and "margin" doesn't apply. Total spend is the only question you can
// ask about them, and this asks it.
//
// Pure/impure split matches the rest of the billing watches: cogsSpike() is a
// pure function over daily totals, so every threshold case is a unit test with
// no DB.

import { sql } from "drizzle-orm";
// Relative-safe alias + explicit /index, matching margin-watch.ts: the
// strip-only script loader honours neither a bare alias nor a dir import.
import { db } from "@/db/index";
import { MIN_ALERT_VOLUME_MICRO } from "@/lib/billing/margin-policy";
import { costMicroSql, pricedDebitPredicateSql } from "@/lib/billing/margin-sql";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { numEnv } from "@/lib/env-flags";
import { alertPaymentAnomaly } from "@/lib/report-error";

/** How many trailing 24h buckets to compare against (bucket 0 = the last 24h). */
const COGS_WINDOW_DAYS = 15;
/** Buckets of history required before a median means anything. Below this the
 *  alarm stays silent rather than calling a new deployment's second day a spike. */
const MIN_HISTORY_BUCKETS = 5;

/** Alert when the last 24h exceeds this multiple of the trailing median.
 *  3× is the §O2 number; the knob exists because it is a guess until a month of
 *  real spend tunes it, and a too-noisy alarm is worse than none (principle 4). */
export const cogsSpikeMultiple = (): number =>
  numEnv(process.env.CHAR_PLATFORM_COGS_SPIKE_X, 3);

/** One 24h bucket of total platform COGS. Bucket 0 = the last 24 hours. */
export interface CogsBucket {
  bucket: number;
  micro: number;
}

export interface CogsSpike {
  todayMicro: number;
  medianMicro: number;
  multiple: number;
  buckets: number;
}

/**
 * Is the most recent 24h an outlier against the trailing median? Returns null
 * when it is not, or when the question can't be answered honestly yet.
 *
 * MEDIAN, not mean: one prior spike in the window would drag a mean up far
 * enough to hide the next one — the exact failure mode an "is this unusual"
 * alarm cannot afford.
 *
 * Two silences are deliberate. Too little history → no answer (a median over two
 * days is noise). A trailing median under MIN_ALERT_VOLUME_MICRO → no answer: at
 * $0.30/day of baseline spend every ordinary day is "3× the median", and an
 * alarm that fires on 90¢ trains people to ignore the channel.
 *
 * A day with NO spend produces no bucket at all, so it raises the median rather
 * than dragging it to 0 — deliberately the quiet direction. On a platform that
 * only spends a few days a week, "normal" is what a spending day costs, not the
 * average including the silent ones.
 */
export function cogsSpike(buckets: CogsBucket[], multiple: number): CogsSpike | null {
  const today = buckets.find((b) => b.bucket === 0)?.micro ?? 0;
  const history = buckets
    .filter((b) => b.bucket > 0)
    .map((b) => b.micro)
    .sort((a, b) => a - b);
  if (history.length < MIN_HISTORY_BUCKETS) return null;
  const mid = Math.floor(history.length / 2);
  const lo = history[mid - 1];
  const hi = history[mid];
  if (hi === undefined) return null;
  const median = history.length % 2 === 0 && lo !== undefined ? (lo + hi) / 2 : hi;
  if (median < MIN_ALERT_VOLUME_MICRO) return null;
  if (today <= median * multiple) return null;
  return {
    todayMicro: today,
    medianMicro: Math.round(median),
    multiple: Math.round((today / median) * 100) / 100,
    buckets: history.length,
  };
}

/**
 * Total platform COGS per trailing 24h bucket — BOTH halves of what we pay
 * providers:
 *  - `usage_event` COGS for the platform-paid kinds (screens + the studio
 *    opener), which never reach the ledger at all;
 *  - `wallet_ledger` COGS on priced debits (`meta.baseCostMicro`), i.e. every
 *    user-billed call, via the same one-definition fragment the margin sweep uses.
 *
 * The `dedup_key IS NULL` on the task leg is what keeps the two halves DISJOINT:
 * `usage_event.kind='task'` has two producers — the studio opener (platform-paid,
 * via recordInternalTaskUsage, no dedup key) and the wand/prompt task executor
 * (user-billed, `dedupKey = 'task:<runId>'`, and already counted in the ledger
 * leg). Without it, every metered task's COGS is counted twice. Screens have only
 * the platform-paid producer, so they need no such filter.
 *
 * 24h buckets from `now()`, NOT calendar days: the current calendar day is always
 * PARTIAL, so comparing it against full-day history under-reports the live day by
 * up to 24h and hides the spike until it is nearly over.
 */
async function loadCogsBuckets(): Promise<CogsBucket[]> {
  // ponytail: two seq-scan-ish aggregates over 15 days, ONCE A DAY. usage_event
  // has usage_event_created_idx; the ledger leg is the same scan the realized
  // sweep already pays for. Not worth an index until it shows up in a plan.
  const { rows } = await db.execute<{ bucket: number; micro: string }>(
    sql`WITH legs AS (
          SELECT floor(extract(epoch FROM now() - created_at) / 86400)::int AS bucket,
                 SUM(cost_usd) * ${MICRO_PER_USD} AS micro
            FROM usage_event
           WHERE created_at > now() - make_interval(days => ${COGS_WINDOW_DAYS})
             AND (kind = 'screen' OR (kind = 'task' AND dedup_key IS NULL))
           GROUP BY 1
          UNION ALL
          SELECT floor(extract(epoch FROM now() - created_at) / 86400)::int AS bucket,
                 ${sql.raw(costMicroSql())} AS micro
            FROM wallet_ledger
           WHERE created_at > now() - make_interval(days => ${COGS_WINDOW_DAYS})
             AND ${sql.raw(pricedDebitPredicateSql())}
           GROUP BY 1
        )
        SELECT bucket, SUM(micro)::bigint AS micro FROM legs GROUP BY bucket ORDER BY bucket`
  );
  return rows.map((r) => ({ bucket: Number(r.bucket), micro: Number(r.micro) }));
}

export interface PlatformCogsSweepResult {
  buckets: CogsBucket[];
  spike: CogsSpike | null;
}

/**
 * One platform-COGS sweep. Read-only; never throws (a background sweep that
 * throws takes its scheduler's tick down with it).
 */
export async function runPlatformCogsSweep(): Promise<PlatformCogsSweepResult> {
  try {
    const buckets = await loadCogsBuckets();
    const multiple = cogsSpikeMultiple();
    const spike = cogsSpike(buckets, multiple);
    if (spike) {
      const usd = (micro: number): string => `$${(micro / MICRO_PER_USD).toFixed(2)}`;
      alertPaymentAnomaly("platform-cogs-spike", {
        action: `platform COGS in the last 24h is ${spike.multiple}× the ${spike.buckets}-day median — check /admin/analytics for the product that moved, then the ledger and usage_event for a retry loop or a runaway screen`,
        todayMicro: spike.todayMicro,
        medianMicro: spike.medianMicro,
        today: usd(spike.todayMicro),
        median: usd(spike.medianMicro),
        multiple: spike.multiple,
        threshold: multiple,
        historyDays: spike.buckets,
      });
    }
    return { buckets, spike };
  } catch (err) {
    console.error("[platform-cogs] sweep failed (will retry next tick):", err);
    return { buckets: [], spike: null };
  }
}
