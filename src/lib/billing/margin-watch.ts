// Catalog margin watch — the DYNAMIC half of the price-below-cost guard.
//
// Three layers keep a mispriced model from bleeding money:
//   1. Admin writes: mutateCatalog rejects a price below a backend's DECLARED
//      cost (char-catalog assertPriceCoversDeclaredCosts) — deterministic.
//   2. Deploys: `npm run check:catalog` fails when the YAML seed prices below a
//      declared cost OR OpenRouter's published pricing — but only at deploys.
//   3. THIS sweep: the same live-pricing comparison, daily, in-process, against
//      the LIVE (DB) catalog — so an UPSTREAM REPRICE between deploys, or a
//      pre-guard doc, surfaces as a `catalog-margin-risk` payment anomaly
//      within a day instead of on the next deploy. The per-debit
//      `negative-margin` anomaly (wallet.ts) remains the per-turn backstop.
//
// Fetch failure is logged and skipped — layers 1/2 still hold, and a flaky
// network must never page anyone about pricing it couldn't read.

import { sql } from "drizzle-orm";
// Relative-safe alias + explicit /index, matching payment-watch.ts: the
// strip-only script loader honours neither a bare alias nor a dir import.
import { db } from "@/db/index";
import { providerPriceHistory } from "@/db/schema/billing";
import { loadCharConfig, getCredentialFrom, type CharModel, type CharConfig } from "@/lib/billing/char-catalog";
import { pricedDebitPredicateSql } from "@/lib/billing/margin-sql";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { alertPaymentAnomaly, postDiscordBilling } from "@/lib/report-error";
import { nowMs, MS_PER_DAY } from "@/lib/now";

export interface BackendPricing {
  /** USD per 1M prompt tokens. */
  inputPerMillion: number;
  /** USD per 1M completion tokens. */
  outputPerMillion: number;
}

export interface MarginRisk {
  modelId: string;
  backendModel: string;
  /** "declared cost" | "openrouter pricing" */
  source: string;
  priceIn: number;
  priceOut: number;
  costIn: number;
  costOut: number;
}

/** OpenRouter /models pricing is USD PER TOKEN (strings); "-1" is the
 * dynamic-pricing sentinel (unknown, not a real cost). */
function perMillion(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n * 1_000_000 : null;
}

/** Fetch OpenRouter's published per-model pricing (per 1M tokens). Empty map on
 * any failure — the caller treats that as "nothing verifiable today". */
export async function fetchOpenRouterPricing(apiKey?: string): Promise<Map<string, BackendPricing>> {
  const map = new Map<string, BackendPricing>();
  try {
    const res = await fetch("https://openrouter.ai/api/v1/models", {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json: unknown = await res.json();
    const data = (json as { data?: unknown }).data;
    if (!Array.isArray(data)) return map;
    for (const m of data as Array<{ id?: unknown; pricing?: { prompt?: unknown; completion?: unknown } }>) {
      if (typeof m.id !== "string") continue;
      const input = perMillion(m.pricing?.prompt);
      const output = perMillion(m.pricing?.completion);
      if (input != null && output != null) map.set(m.id, { inputPerMillion: input, outputPerMillion: output });
    }
  } catch (err) {
    console.warn("[margin-watch] OpenRouter pricing fetch failed (skipping live comparison):", err);
  }
  return map;
}

// ── Cost history (margin-integrity-plan P6) ─────────────────────────────────
// The sweep already fetches OpenRouter's whole /models payload and throws it
// away, so "what did this backend cost last week?" was answerable only by
// archaeology. Persist the rows it USED — the backends our catalog references,
// ~10 a day, not the ~400 OpenRouter lists — and prune at a year on the same
// tick. Diagnostic, not protective: it makes the next incident faster to
// understand, it does not make one less likely.

/** How long a price observation is kept. A year is what makes "creep or jump?"
 *  mechanical: it covers a full cycle of promo discounts lapsing and returning. */
export const PRICE_HISTORY_RETENTION_DAYS = 365;

/** The backend model ids this catalog actually routes to, deduped — the "rows it
 *  used" filter. Pure + exported so the row set is testable without a DB. */
export function catalogBackendModels(cfg: CharConfig): string[] {
  return [...new Set(cfg.catalog.flatMap((m) => m.backends.map((b) => b.model)))];
}

/**
 * Append today's observed price for every catalog backend OpenRouter priced, and
 * prune past the retention window. One row per (day, model): the PK makes that
 * true at the database rather than by app-side dedup, so a second sweep in the
 * same day (a restart, a manual run) is a no-op instead of a duplicate.
 *
 * Best-effort and never throws — a history write must not be able to break the
 * guard it rides along with.
 */
export async function recordPriceHistory(
  cfg: CharConfig,
  pricing: Map<string, BackendPricing>
): Promise<number> {
  try {
    const rows = catalogBackendModels(cfg)
      .map((modelId) => ({ modelId, price: pricing.get(modelId) }))
      .filter((r): r is { modelId: string; price: BackendPricing } => r.price != null);
    if (rows.length === 0) return 0;
    await db
      .insert(providerPriceHistory)
      .values(
        rows.map((r) => ({
          // current_date, evaluated by Postgres — the row's day must not depend
          // on the app instance's clock/timezone.
          observedAt: sql`current_date` as unknown as string,
          modelId: r.modelId,
          inputPerMMicro: Math.round(r.price.inputPerMillion * MICRO_PER_USD),
          outputPerMMicro: Math.round(r.price.outputPerMillion * MICRO_PER_USD),
        }))
      )
      // Append-only: the FIRST observation of a day stands. A same-day re-run
      // must not silently rewrite history.
      .onConflictDoNothing();
    // ponytail: prune on every sweep rather than on a schedule of its own — it
    // is a PK range scan over a table that holds ~10 rows a day. (EXPLAINed at
    // 200k rows per fragility rule 14: Index Scan on the PK, 0.15 ms, for the
    // selective cutoff this always is in steady state. A cutoff that matches
    // nearly every row plans as a seq scan, which is correct for that shape and
    // is not the shape this ever runs in.)
    //
    // `make_interval(days => …)`, NOT `current_date - ${n}`: drizzle interpolates
    // the number as a BIND PARAMETER, and Postgres then refuses `date - $1`
    // ("is of type date but expression is of type integer"). tsc cannot see that
    // — rule 15, and test:billing:history is what caught it.
    await db.execute(
      sql`DELETE FROM provider_price_history
           WHERE observed_at < current_date - make_interval(days => ${PRICE_HISTORY_RETENTION_DAYS})`
    );
    return rows.length;
  } catch (err) {
    console.warn("[margin-watch] price-history write failed (swallowed):", err);
    return 0;
  }
}

/** The cost side of one (model, backend) pair: operator-declared `cost` first
 * (deterministic), else the live pricing map for an openrouter backend; neither
 * → null (unverifiable, skipped by every caller). ONE resolution shared by the
 * risk scan, the heartbeat's worst-ratio and the realized sweep's repricing
 * suggestion, so the three can't disagree. */
export function resolveBackendCost(
  cfg: CharConfig,
  backend: CharModel["backends"][number],
  pricing: Map<string, BackendPricing>
): { costIn: number; costOut: number; source: string } | null {
  if (backend.cost) {
    return {
      costIn: backend.cost.inputPerMillion,
      costOut: backend.cost.outputPerMillion,
      source: "declared cost",
    };
  }
  let provider: string | null = null;
  try {
    provider = getCredentialFrom(cfg, backend.credential).provider;
  } catch {
    provider = null;
  }
  const live = provider === "openrouter" ? pricing.get(backend.model) : undefined;
  if (!live) return null;
  return {
    costIn: live.inputPerMillion,
    costOut: live.outputPerMillion,
    source: "openrouter pricing",
  };
}

/**
 * Pure comparison: every (model, backend) pair whose branded price sits below
 * the backend's cost on either leg.
 */
export function findMarginRisks(
  cfg: CharConfig,
  models: CharModel[],
  pricing: Map<string, BackendPricing>
): MarginRisk[] {
  const risks: MarginRisk[] = [];
  for (const m of models) {
    const priceIn = m.price.inputPerMillion;
    const priceOut = m.price.outputPerMillion;
    for (const b of m.backends) {
      const cost = resolveBackendCost(cfg, b, pricing);
      if (!cost) continue;
      if (priceIn < cost.costIn || priceOut < cost.costOut) {
        risks.push({
          modelId: m.id,
          backendModel: b.model,
          source: cost.source,
          priceIn,
          priceOut,
          costIn: cost.costIn,
          costOut: cost.costOut,
        });
      }
    }
  }
  return risks;
}

/** The thinnest margin anywhere in the catalog: min(price/cost) across both
 * legs of every verifiable (model, backend) pair. This is the number the weekly
 * heartbeat carries — a guard that only ever says "no risks" cannot tell
 * "healthy" from "eroding to 1.01×". Null when nothing was verifiable. */
export function worstPriceCostRatio(
  cfg: CharConfig,
  models: CharModel[],
  pricing: Map<string, BackendPricing>
): { modelId: string; backendModel: string; ratio: number } | null {
  let worst: { modelId: string; backendModel: string; ratio: number } | null = null;
  for (const m of models) {
    for (const b of m.backends) {
      const cost = resolveBackendCost(cfg, b, pricing);
      if (!cost) continue;
      // A zero-cost leg (a free backend) is not a margin signal — skip it
      // rather than reporting Infinity as the "worst".
      const legs = [
        cost.costIn > 0 ? m.price.inputPerMillion / cost.costIn : null,
        cost.costOut > 0 ? m.price.outputPerMillion / cost.costOut : null,
      ].filter((r): r is number => r != null);
      if (legs.length === 0) continue;
      const ratio = Math.min(...legs);
      if (!worst || ratio < worst.ratio) worst = { modelId: m.id, backendModel: b.model, ratio };
    }
  }
  return worst;
}

export interface MarginSweepResult {
  checked: number;
  risks: MarginRisk[];
  /** True when the live pricing fetch failed (only declared costs compared). */
  pricingUnavailable: boolean;
  /** Thinnest margin in the catalog this run; null when nothing was verifiable. */
  worst: { modelId: string; backendModel: string; ratio: number } | null;
}

// ── Detector health (margin-integrity-plan N6) ───────────────────────────────
// `pricingUnavailable` was returned and watched by nobody: a pricing fetch that
// fails every day (API shape change, revoked key) leaves the live-pricing layer
// silently blind FOREVER, which reads exactly like "no risks found". Count the
// consecutive blind sweeps and alert once the streak proves it isn't a flake.
const BLIND_SWEEPS_BEFORE_ALERT = 3;
const health = { lastSuccessAt: null as number | null, unavailableStreak: 0 };

/** Live pricing-fetch health — last sweep that actually read prices, and how
 * many consecutive sweeps have been blind. In-process (it resets on restart,
 * which is honest: a fresh process HAS no streak yet). */
export function getMarginWatchHealth(): { lastSuccessAt: number | null; unavailableStreak: number } {
  return { ...health };
}

/** One margin sweep over the LIVE catalog. Alerts one `catalog-margin-risk`
 * anomaly per losing (model, backend) pair — the payload IS the repricing
 * evidence — plus `margin-watch-blind` once the pricing fetch has failed
 * BLIND_SWEEPS_BEFORE_ALERT times running. Read-only; never throws. */
export async function runCatalogMarginSweep(): Promise<MarginSweepResult> {
  try {
    const cfg = await loadCharConfig();
    if (!cfg || cfg.catalog.length === 0)
      return { checked: 0, risks: [], pricingUnavailable: false, worst: null };
    const anyOpenRouter = cfg.catalog.some((m) =>
      m.backends.some((b) => {
        try {
          return getCredentialFrom(cfg, b.credential).provider === "openrouter";
        } catch {
          return false;
        }
      })
    );
    const key = Object.values(cfg.credentials).find((c) => c.provider === "openrouter")?.apiKey;
    const pricing = anyOpenRouter ? await fetchOpenRouterPricing(key) : new Map<string, BackendPricing>();
    // P6: persist what this ALREADY-FETCHED payload said today, then prune.
    const recorded = await recordPriceHistory(cfg, pricing);
    if (recorded > 0) console.log(`[margin-watch] recorded ${recorded} backend price observation(s)`);
    const risks = findMarginRisks(cfg, cfg.catalog, pricing);
    for (const r of risks) {
      alertPaymentAnomaly("catalog-margin-risk", { ...r });
    }
    if (risks.length > 0) {
      console.error(`[margin-watch] ${risks.length} model/backend pair(s) priced BELOW cost — see catalog-margin-risk anomalies`);
    }
    const pricingUnavailable = anyOpenRouter && pricing.size === 0;
    noteSweepHealth(pricingUnavailable);
    return {
      checked: cfg.catalog.length,
      risks,
      pricingUnavailable,
      worst: worstPriceCostRatio(cfg, cfg.catalog, pricing),
    };
  } catch (err) {
    console.error("[margin-watch] sweep failed (will retry next tick):", err);
    noteSweepHealth(true);
    return { checked: 0, risks: [], pricingUnavailable: true, worst: null };
  }
}

/** Record one sweep's pricing-fetch outcome and alert once the blind streak
 * reaches the threshold. Exported for tests (the streak is the whole point of
 * N6 and is otherwise only reachable through three real sweeps). */
export function noteSweepHealth(pricingUnavailable: boolean): void {
  if (!pricingUnavailable) {
    health.lastSuccessAt = nowMs();
    health.unavailableStreak = 0;
    return;
  }
  health.unavailableStreak += 1;
  if (health.unavailableStreak < BLIND_SWEEPS_BEFORE_ALERT) return;
  // Once per streak-crossing sweep; the 10-min alert throttle collapses a
  // restart loop, and the daily cadence gives the "still blind" re-alert.
  alertPaymentAnomaly("margin-watch-blind", {
    consecutiveUnavailableSweeps: health.unavailableStreak,
    lastSuccessAt: health.lastSuccessAt ? new Date(health.lastSuccessAt).toISOString() : null,
    detail: "OpenRouter pricing fetch keeps failing — the live-pricing margin layer is blind",
  });
}

/** Test-only: forget the pricing-fetch health so one case's streak can't leak
 * into the next. Not called by app code. */
export function resetMarginWatchHealth(): void {
  health.lastSuccessAt = null;
  health.unavailableStreak = 0;
}

// ── Unresolved below-floor groups (margin-integrity-plan R6) ─────────────────
// P0 proves a message is SENT; the heartbeat proves the channel is ALIVE;
// neither proves a human READ one. So the weekly message carries the realized
// sweep's still-underwater count — an alert nobody acted on resurfaces inside
// the message designed to be routine. The realized sweep pushes its summary in
// here (rather than the heartbeat pulling) so the dependency stays one-way:
// realized-margin-watch → margin-watch, no import cycle.
//
// ponytail: in-process, like the pricing-fetch health above. Both sweeps run in
// every instance and only the advisory lock decides who does the work, so in a
// multi-instance fleet the heartbeat can land on an instance that never ran the
// realized sweep — it then reports `ran: false` ("unknown"), never a false 0.
// Persist to a table only if we ever run more than one app instance.
const unresolvedBelowFloor = { ran: false, groups: 0, oldestSince: null as number | null };

/** Record the realized sweep's still-below-floor summary for the next heartbeat.
 * `oldestSince` is when the longest-running breach was FIRST seen (ms). */
export function noteUnresolvedBelowFloor(groups: number, oldestSince: number | null): void {
  unresolvedBelowFloor.ran = true;
  unresolvedBelowFloor.groups = groups;
  unresolvedBelowFloor.oldestSince = oldestSince;
}

/** `ran: false` = the realized sweep hasn't reported in this process yet, which
 * is NOT the same as "nothing is underwater" (fragility rule 7). */
export function getUnresolvedBelowFloor(): { ran: boolean; groups: number; oldestDays: number | null } {
  const { ran, groups, oldestSince } = unresolvedBelowFloor;
  return {
    ran,
    groups,
    oldestDays: oldestSince == null ? null : Math.floor((nowMs() - oldestSince) / MS_PER_DAY),
  };
}

/** Test-only: forget the unresolved summary between cases. */
export function resetUnresolvedBelowFloor(): void {
  unresolvedBelowFloor.ran = false;
  unresolvedBelowFloor.groups = 0;
  unresolvedBelowFloor.oldestSince = null;
}

// ── Weekly heartbeat (margin-integrity-plan P0.3) ────────────────────────────
// "An alert that fires on nothing but failure is indistinguishable from a broken
// alert" (§3 principle 3). One routine Discord message proves the channel is
// still alive and carries the numbers a silent week cannot: how many models were
// compared, the thinnest margin anywhere, priced-debit volume, and the sweep's
// own health.
const HEARTBEAT_EVERY_MS = 7 * MS_PER_DAY;
// ponytail: in-process cadence — a restart re-arms it, so a deploy day gets one
// extra heartbeat. That is the cheap direction to be wrong in (a duplicate is
// noise; a missed one is the failure mode this exists to catch), and it doubles
// as proof the channel survived the deploy. Persist a last-sent timestamp only
// if the duplicates ever annoy.
let lastHeartbeatAt = 0;

export interface MarginHeartbeat {
  checked: number;
  worst: { modelId: string; backendModel: string; ratio: number } | null;
  /** null = the count query FAILED — never rendered as 0 (a "$0/no data" read of
   * an outage is the bug fragility-audit rule 7 exists for). */
  pricedDebits7d: number | null;
  pricingUnavailable: boolean;
  unavailableStreak: number;
  lastSuccessAt: number | null;
  /** R6: how many (product, model) groups the realized sweep still finds below
   *  MARGIN_FLOOR, and how old the longest-running one is. */
  unresolved: { ran: boolean; groups: number; oldestDays: number | null };
}

/** Render the heartbeat — pure, exported for tests. */
export function marginHeartbeatMessage(h: MarginHeartbeat): string {
  const env = process.env.CHAR_ENV || "dev";
  const worst = h.worst
    ? `worst ratio ${h.worst.ratio.toFixed(2)}× (${h.worst.modelId} → ${h.worst.backendModel})`
    : "worst ratio n/a (no comparable backend)";
  const debits =
    h.pricedDebits7d == null ? "priced debits 7d: unavailable" : `${h.pricedDebits7d} priced debits in 7d`;
  const fetchState = h.pricingUnavailable
    ? `⚠️ pricing fetch FAILING (${h.unavailableStreak} sweep(s) running)`
    : "pricing fetch OK";
  const since = h.lastSuccessAt ? new Date(h.lastSuccessAt).toISOString() : "never this process";
  const u = h.unresolved;
  const unresolved = !u.ran
    ? "below-floor groups: unknown (realized sweep hasn't reported yet)"
    : u.groups === 0
      ? "0 groups below floor"
      : `⚠️ ${u.groups} group(s) still below floor${u.oldestDays == null ? "" : `, oldest ${u.oldestDays}d`}`;
  return [
    `📊 **[${env}] margin watch heartbeat**`,
    `${h.checked} model(s) checked · ${worst} · ${debits}`,
    `${fetchState} · last successful pricing read: ${since}`,
    unresolved,
  ].join("\n");
}

/** Count of priced debit rows in the trailing 7 days — the "is anything even
 * selling?" number. Null on failure (see MarginHeartbeat.pricedDebits7d). */
async function countPricedDebits7d(): Promise<number | null> {
  try {
    // ponytail: seq scan by design — no index covers (kind, meta ?, created_at).
    // Measured with `db:explain --rows 200000`: 17 ms. It runs once a WEEK; a
    // partial index only becomes worth it an order of magnitude past that.
    const { rows } = await db.execute<{ n: string }>(
      sql`SELECT COUNT(*) AS n FROM wallet_ledger
           WHERE ${sql.raw(pricedDebitPredicateSql())}
             AND created_at > now() - make_interval(days => 7)`
    );
    const n = Number(rows[0]?.n);
    return Number.isFinite(n) ? n : null;
  } catch (err) {
    console.error("[margin-watch] priced-debit count failed (heartbeat will say so):", err);
    return null;
  }
}

/** Post the weekly heartbeat if one is due. Called by the margin-watch tick
 * with that run's sweep result, so it costs one COUNT query a week and no
 * second scheduler. Returns whether it posted. Never throws. */
export async function maybePostMarginHeartbeat(sweep: MarginSweepResult): Promise<boolean> {
  try {
    const now = nowMs();
    if (now - lastHeartbeatAt < HEARTBEAT_EVERY_MS) return false;
    lastHeartbeatAt = now;
    const h: MarginHeartbeat = {
      checked: sweep.checked,
      worst: sweep.worst,
      pricedDebits7d: await countPricedDebits7d(),
      pricingUnavailable: sweep.pricingUnavailable,
      unresolved: getUnresolvedBelowFloor(),
      ...getMarginWatchHealth(),
    };
    postDiscordBilling(marginHeartbeatMessage(h));
    console.log(`[margin-watch] heartbeat posted — ${h.checked} model(s) checked`);
    return true;
  } catch (err) {
    console.error("[margin-watch] heartbeat failed (will retry next tick):", err);
    return false;
  }
}
