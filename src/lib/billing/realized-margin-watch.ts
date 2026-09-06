// Realized-margin sweep — the daily "did we actually make money" check.
//
// Every priced debit records revenue (`amount_micro`) and true provider COGS
// (`meta.baseCostMicro`, provider-reported where available), so the ledger
// itself answers whether a product is underwater — per (product, model), over a
// trailing 7-day window. The per-debit `negative-margin` anomaly (wallet.ts) is
// the instant, per-turn detector; this sweep is what catches slow erosion no
// single turn trips (each turn slightly thin, the aggregate below policy).
// A group re-alerts on every daily tick while it stays below policy — that IS
// the re-alert mechanism; the alertPaymentAnomaly throttle handles bursts.
//
// The pure/impure split: findRealizedMarginRisks() is a pure function over
// aggregate rows, so every threshold case is a unit test with no DB.
//
// ponytail: single 7d window — re-add a 1d step-change leg only if a provider
// reprice ever costs real money before the 7d blend surfaces it.
// ponytail: refund rows are NOT netted from the revenue leg, so blended margin
// reads slightly better than reality. Bounded and small at current refund
// volume; stamp refund rows with `meta.kind` and net them if that changes.

import { sql } from "drizzle-orm";
// Relative-safe alias + explicit /index: the strip-only script loader honours
// neither a bare alias nor a dir import.
import { db } from "@/db/index";
import {
  COST_PLUS_DRIFT_HIGH,
  COST_PLUS_DRIFT_LOW,
  MARGIN_FLOOR,
  MARGIN_TARGET,
  MARGIN_WARN,
  MIN_ALERT_VOLUME_MICRO,
} from "@/lib/billing/margin-policy";
import { costMicroSql, costPlusDebitsSql, pricedDebitPredicateSql, revenueMicroSql } from "@/lib/billing/margin-sql";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { alertPaymentAnomaly } from "@/lib/report-error";
import { assertNever } from "@/lib/utils";

/** Trailing window, in days. 7 days because a single day is noisy at our volume. */
export const MARGIN_WINDOW_DAYS = 7;

/** One (product, model) group's totals over the window — the SQL's output row. */
export interface MarginGroupRow {
  /** `meta.kind`, defaulted to "chat" (chat's settle meta carries no kind). */
  product: string;
  /** Branded catalog model id; NULL for creator rows, which carry no model key. */
  model: string | null;
  revenueMicro: number;
  costMicro: number;
  debits: number;
  /** How many of `debits` were priced cost-plus off a real provider cost
   *  (chargeBasis provider_cost|ceiling). The drift band applies only when
   *  (nearly) all were — a mixed group mid-cutover has no single expected ratio. */
  costPlusDebits: number;
}

/** loss/thin: below the warn band (any mode). drift: a cost-plus group whose
 *  blended ratio left the band around MARGIN_TARGET — the proof that cost-plus
 *  is (not) doing what it says, model by model. */
export type MarginSeverity = "loss" | "thin" | "drift";

/** Share of a group's debits that must be cost-plus before the drift band
 *  judges it. 0.9, not 1.0: a lone estimate-basis row (provider sent no cost)
 *  is itself a signal the band should still see. */
export const COST_PLUS_DRIFT_MIN_SHARE = 0.9;

export interface RealizedMarginRisk {
  product: string;
  model: string | null;
  /** `product|model` — the alert's dedup axis. */
  group: string;
  severity: MarginSeverity;
  /** Blended revenue/cost over the window. */
  ratio: number;
  revenueMicro: number;
  costMicro: number;
  debits: number;
  /** Loss per day over the window, µUSD (0 when profitable). */
  lossMicroPerDay: number;
}

const SCOPE: Record<MarginSeverity, string> = {
  loss: "realized-margin-loss",
  thin: "realized-margin-thin",
  drift: "realized-margin-drift",
};

/** What to DO about a below-policy group. Static on purpose: the reprice script
 * computes the actual numbers at act time, and generating them inside the alert
 * once cost us the whole message (a catalog load failure ate the sweep). */
export const MARGIN_REMEDY = `reprice at ${MARGIN_TARGET}× via npm run catalog:reprice (docs/operations/price-drift.md §5a; images: docs/operations/image-model-pricing.md)`;
/** A cost-plus group off its band: low ⇒ the ceiling clamp / estimate fallback
 * is binding (check max_price is enforced, the estimate is not stale-low);
 * high ⇒ the estimate fallback is over-charging (provider not reporting cost). */
export const DRIFT_REMEDY = `cost-plus ratio outside [${MARGIN_TARGET - COST_PLUS_DRIFT_LOW}, ${MARGIN_TARGET + COST_PLUS_DRIFT_HIGH}] — check the cost-plus-margin-* anomalies for this model and npm run provider:survey (docs/operations/provider-selection.md §5)`;

function severityRank(s: MarginSeverity): number {
  switch (s) {
    case "loss":
      return 3;
    case "thin":
      return 2;
    case "drift":
      return 1;
    default:
      return assertNever(s);
  }
}

export function marginGroupKey(product: string, model: string | null): string {
  return `${product}|${model ?? "-"}`;
}

/**
 * The pure core: which (product, model) groups are underwater (below
 * MARGIN_FLOOR) or thin (below MARGIN_WARN). The volume floor applies to
 * `max(revenue, cost)`, never revenue alone — a product selling below cost
 * accrues revenue slowly and LOSS quickly, so a revenue-denominated floor hides
 * the worst mispricings the longest. Worst first, so a truncated read still
 * shows the money.
 */
export function findRealizedMarginRisks(rows: MarginGroupRow[]): RealizedMarginRisk[] {
  const risks: RealizedMarginRisk[] = [];
  for (const row of rows) {
    const { revenueMicro, costMicro, debits } = row;
    if (Math.max(revenueMicro, costMicro) < MIN_ALERT_VOLUME_MICRO) continue;
    // A zero-cost group (a free backend) has no margin signal.
    if (costMicro <= 0) continue;
    const ratio = revenueMicro / costMicro;
    let severity: MarginSeverity | null = null;
    if (ratio < MARGIN_WARN) severity = ratio < MARGIN_FLOOR ? "loss" : "thin";
    else if (
      debits > 0 &&
      row.costPlusDebits / debits >= COST_PLUS_DRIFT_MIN_SHARE &&
      (ratio < MARGIN_TARGET - COST_PLUS_DRIFT_LOW || ratio > MARGIN_TARGET + COST_PLUS_DRIFT_HIGH)
    )
      severity = "drift";
    if (!severity) continue;
    risks.push({
      product: row.product,
      model: row.model,
      group: marginGroupKey(row.product, row.model),
      severity,
      ratio,
      revenueMicro,
      costMicro,
      debits,
      lossMicroPerDay: Math.max(0, costMicro - revenueMicro) / MARGIN_WINDOW_DAYS,
    });
  }
  return risks.sort(
    (a, b) => severityRank(b.severity) - severityRank(a.severity) || a.ratio - b.ratio
  );
}

/**
 * The window's (product, model) totals over the priced-debit subset.
 *
 * The grouping keys are verified against every debit producer:
 *  - `COALESCE(meta->>'kind', 'chat')` — chat's settle meta carries NO `kind`
 *    key; summary / extraction / llm_task / creator_suggestion / creator_build /
 *    image_generation each carry theirs.
 *  - `COALESCE(meta->>'model', meta->>'modelId')` — chat/summary/extraction/
 *    tasks write `model` (the BRANDED catalog id); images write `modelId`;
 *    creator deal + build rows carry NO model key at all, so they group by kind
 *    alone.
 *
 * Never group by the ledger `source` column: it is hardcoded 'inference' for
 * everything that settles through settleTurn, so it is not a discriminator —
 * `meta.kind` is.
 *
 * Exported so the DB-backed suite can execute the real SQL (fragility rule 15:
 * tsc cannot validate a raw SQL fragment; only running it can).
 */
export async function loadRealizedMarginRows(): Promise<MarginGroupRow[]> {
  // ponytail: seq scan by design — no index covers (kind, meta ? …, created_at).
  // Measured with `npm run db:explain -- --table wallet_ledger --rows 200000`:
  // 12 ms, once a day. If ledger volume ever makes it matter, the fix is a
  // partial index on the hottest write path in the app — measure first.
  const { rows } = await db.execute<{
    product: string;
    model: string | null;
    revenue: string;
    cost: string;
    debits: string;
    cost_plus_debits: string;
  }>(
    sql`SELECT COALESCE(meta->>'kind', 'chat') AS product,
               COALESCE(meta->>'model', meta->>'modelId') AS model,
               ${sql.raw(revenueMicroSql())} AS revenue,
               ${sql.raw(costMicroSql())} AS cost,
               COUNT(*) AS debits,
               ${sql.raw(costPlusDebitsSql())} AS cost_plus_debits
          FROM wallet_ledger
         WHERE ${sql.raw(pricedDebitPredicateSql())}
           AND created_at > now() - make_interval(days => ${MARGIN_WINDOW_DAYS})
         GROUP BY 1, 2`
  );
  return rows.map((r) => ({
    product: r.product,
    model: r.model,
    revenueMicro: Number(r.revenue),
    costMicro: Number(r.cost),
    debits: Number(r.debits),
    costPlusDebits: Number(r.cost_plus_debits),
  }));
}

export interface RealizedMarginSweepResult {
  /** False when the sweep itself failed — "0 groups" from a failed sweep must
   * never read as "nothing is underwater" (fragility rule 7). */
  ok: boolean;
  /** (product, model) groups seen over the window. */
  groups: number;
  risks: RealizedMarginRisk[];
}

/**
 * One realized-margin sweep. Read-only; never throws (a background sweep that
 * throws takes its scheduler's tick down with it).
 */
export async function runRealizedMarginSweep(): Promise<RealizedMarginSweepResult> {
  try {
    const rows = await loadRealizedMarginRows();
    const risks = findRealizedMarginRisks(rows);
    for (const risk of risks) {
      alertPaymentAnomaly(SCOPE[risk.severity], {
        // Ordered so the head of the (truncated) Discord JSON blob is the part a
        // human acts on.
        group: risk.group,
        remedy: risk.severity === "drift" ? DRIFT_REMEDY : MARGIN_REMEDY,
        product: risk.product,
        model: risk.model,
        ratio: round2(risk.ratio),
        revenueMicro: risk.revenueMicro,
        costMicro: risk.costMicro,
        lossMicroPerDay: Math.round(risk.lossMicroPerDay),
        debits: risk.debits,
        floor: MARGIN_FLOOR,
        warn: MARGIN_WARN,
      });
    }
    if (risks.length > 0) {
      console.error(
        `[realized-margin] ${risks.length} group(s) below policy — see realized-margin-* anomalies`
      );
    }
    return { ok: true, groups: rows.length, risks };
  } catch (err) {
    console.error("[realized-margin] sweep failed (will retry next tick):", err);
    return { ok: false, groups: 0, risks: [] };
  }
}

/** The weekly channel-aliveness line (posted by the billing-watch tick on
 * Mondays). Stateless and pure — built entirely from the tick's own results.
 * `cogs24hMicro` null = the COGS read FAILED and says so, never 0 (rule 7). */
export function billingHeartbeatMessage(
  sweep: RealizedMarginSweepResult,
  cogs24hMicro: number | null
): string {
  const env = process.env.CHAR_ENV || "dev";
  const swept = sweep.ok
    ? `${sweep.groups} group(s) swept · ${sweep.risks.length} below policy`
    : "⚠️ sweep FAILED this tick";
  const cogs =
    cogs24hMicro == null
      ? "platform COGS 24h: unavailable"
      : `platform COGS 24h: $${(cogs24hMicro / MICRO_PER_USD).toFixed(2)}`;
  return [`📊 **[${env}] billing watch heartbeat**`, `${swept} · ${cogs}`].join("\n");
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
