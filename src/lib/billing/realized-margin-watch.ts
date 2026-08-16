// Realized-margin sweep — the ENFORCEMENT half of price-vs-cost
// (margin-integrity-plan.md P1, with R1/R3/R8 and N3/N5/N8/N10 folded in).
//
// Every other guard we have compares a HAND-SET price against a PUBLISHED
// headline cost. Both sides are proxies. The real numbers are already in the
// ledger: each priced debit records revenue (`amount_micro`) and true COGS
// (`meta.baseCostMicro`, provider-reported where available). This sweep is the
// thing that finally WATCHES them — daily, per (product, model), over two
// windows — so a product sliding from 2× to 1.01× across thousands of rows
// stops being silent. The per-debit `negative-margin` anomaly stays the
// per-turn backstop; it fires per ROW and only below break-even, which is a
// flood, not a signal.
//
// Shape is a copy of provider-snapshots.ts (daily, fleet advisory-locked,
// env-interval knob, scheduled from instrumentation-node.ts) and the pure/impure
// split is the one margin-watch.ts already uses: findRealizedMarginRisks() is a
// pure function over rows, so every threshold case is a unit test with no DB.
//
// KNOWN BIAS, deliberately not fixed (N10): refund rows are NOT netted from the
// revenue leg. The extraction refund-on-refusal (and any future product refund)
// reverses revenue AFTER the COGS was spent, but the revenue leg counts debit
// rows only — so blended margin reads slightly BETTER than reality. Bounded and
// small at current refund volume. If it ever matters, stamp refund rows with the
// same `meta.kind` and net them; don't build it before it does.

import { sql } from "drizzle-orm";
// Relative-safe alias + explicit /index, matching margin-watch.ts: the
// strip-only script loader honours neither a bare alias nor a dir import.
import { db } from "@/db/index";
import {
  breakerDisableModel,
  loadCharConfig,
  type BreakerTrip,
  type CharConfig,
  type CharModel,
} from "@/lib/billing/char-catalog";
import {
  BREAKER_LOSS_FLOOR_MICRO_PER_DAY,
  MARGIN_FLOOR,
  MARGIN_TARGET,
  MARGIN_WARN,
  MIN_ALERT_VOLUME_MICRO,
  suggestedPriceMicro,
} from "@/lib/billing/margin-policy";
import {
  costMicroSql,
  pricedDebitPredicateSql,
  promoFundedMicroSql,
  revenueMicroSql,
} from "@/lib/billing/margin-sql";
import {
  fetchOpenRouterPricing,
  noteUnresolvedBelowFloor,
  resolveBackendCost,
  type BackendPricing,
} from "@/lib/billing/margin-watch";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { alertPaymentAnomaly } from "@/lib/report-error";
import { nowMs } from "@/lib/now";
import { assertNever } from "@/lib/utils";

/** Trailing windows, in days (R3). The 7-day leg is the erosion detector — a
 * single day is noisy at our volume. The 1-day leg is the STEP-CHANGE detector:
 * a jump from 2.0× to 0.84× needs ~3 days of bad data to drag a 7-day blended
 * ratio under 1.5×, so on the 7-day leg alone we would hear about a provider
 * reprice three to six days late. Both legs run the SAME SQL. */
export const MARGIN_WINDOW_DAYS = { "7d": 7, "1d": 1 } as const;
export type MarginWindow = keyof typeof MARGIN_WINDOW_DAYS;
/** 7d first: on an equal severity it is the leg we report, being the stable one. */
const WINDOW_ORDER: MarginWindow[] = ["7d", "1d"];

/** One (product, model) group's totals over ONE window — the SQL's output row. */
export interface MarginGroupRow {
  window: MarginWindow;
  /** `meta.kind`, defaulted to "chat" (chat's settle meta carries no kind). */
  product: string;
  /** Branded catalog model id; NULL for creator rows, which carry no model key. */
  model: string | null;
  revenueMicro: number;
  costMicro: number;
  /** Of `revenueMicro`, how much was funded by promo grants rather than cash. */
  promoFundedMicro: number;
  debits: number;
  /** Debits whose COGS came from the substring table rather than a quote. */
  estimatedDebits: number;
}

export interface MarginWindowStat {
  window: MarginWindow;
  revenueMicro: number;
  costMicro: number;
  debits: number;
  /** Blended revenue/cost. DRIVES severity (N3): a promo-funded turn still
   *  debits the wallet at the branded price, so blended is what correctly
   *  detects a provider reprice mid-campaign. Infinity when cost is 0. */
  ratio: number;
  /** (revenue − promo-funded) / cost. REPORTED ONLY (N3) — it answers "how much
   *  cash did the platform net", which is a campaign-burn question. Enforcing on
   *  it would trip the guard during every promo. */
  cashRatio: number;
  /** 0..1 — how much of this group's alert rests on COGS guesses. */
  estimatedFraction: number;
  /** 0..1 — the giveaway share of the revenue leg. */
  promoFraction: number;
  /** Loss per day over this window, µUSD (0 when profitable) — the input R2's
   *  breaker compares against BREAKER_LOSS_FLOOR_MICRO_PER_DAY. */
  lossMicroPerDay: number;
  /** R8: max(revenue, cost) cleared MIN_ALERT_VOLUME_MICRO over THIS window.
   *  Floored on the max, never revenue alone — a product selling below cost
   *  accrues revenue slowly and loss quickly, so a revenue-denominated floor
   *  hides the worst mispricings the longest. */
  eligible: boolean;
}

export type MarginSeverity = "loss" | "thin";

export interface RealizedMarginRisk {
  product: string;
  model: string | null;
  /** `product|model` — the alert's dedup axis and the unresolved-tracker key. */
  group: string;
  severity: MarginSeverity;
  /** The window whose ratio drove the severity (also present in `windows`). */
  driver: MarginWindowStat;
  /** Every window we have numbers for, 7d first. */
  windows: MarginWindowStat[];
  /** What to DO about it — filled by the sweep, which holds the catalog and the
   *  live rates at alert time. Null until then. */
  remedy: string | null;
}

const SCOPE: Record<MarginSeverity, string> = {
  loss: "realized-margin-loss",
  thin: "realized-margin-thin",
};

function severityRank(s: MarginSeverity): number {
  switch (s) {
    case "loss":
      return 2;
    case "thin":
      return 1;
    default:
      return assertNever(s);
  }
}

export function marginGroupKey(product: string, model: string | null): string {
  return `${product}|${model ?? "-"}`;
}

function statOf(row: MarginGroupRow): MarginWindowStat {
  const { revenueMicro, costMicro, debits, promoFundedMicro } = row;
  const cashMicro = Math.max(0, revenueMicro - promoFundedMicro);
  const days = MARGIN_WINDOW_DAYS[row.window];
  return {
    window: row.window,
    revenueMicro,
    costMicro,
    debits,
    ratio: costMicro > 0 ? revenueMicro / costMicro : Infinity,
    cashRatio: costMicro > 0 ? cashMicro / costMicro : Infinity,
    estimatedFraction: debits > 0 ? row.estimatedDebits / debits : 0,
    promoFraction: revenueMicro > 0 ? promoFundedMicro / revenueMicro : 0,
    lossMicroPerDay: Math.max(0, costMicro - revenueMicro) / days,
    eligible: Math.max(revenueMicro, costMicro) >= MIN_ALERT_VOLUME_MICRO,
  };
}

function severityOf(stat: MarginWindowStat): MarginSeverity | null {
  // Each window applies its OWN volume floor (R3 amendment): a single quiet day
  // must not fire on three cheap turns just because the week was busy.
  if (!stat.eligible || !Number.isFinite(stat.ratio)) return null;
  if (stat.ratio < MARGIN_FLOOR) return "loss";
  if (stat.ratio < MARGIN_WARN) return "thin";
  return null;
}

/**
 * The pure core: which (product, model) groups are underwater or thin.
 *
 * Rows from BOTH windows come in together; a group is judged on whichever
 * window breaches worst, and reports both. That is R3's divergence detector in
 * its useful form — a step change that drops the 1-day ratio below a threshold
 * surfaces in ~24h while the 7-day leg is still absorbing it — without inventing
 * a third alert scope for "1d is materially below 7d but both are healthy",
 * which is a shape, not yet a money problem (principle 4: noise is the enemy).
 *
 * At most ONE risk per group, so "alert once per (scope, group) per sweep run"
 * (N5) needs no bookkeeping. Deliberately NO module-level alerted-once set: on a
 * long-lived process that turns one unread message into a permanently missed
 * alert, which is R6's whole finding. The daily cadence is the re-alert; the
 * alertPaymentAnomaly throttle handles bursts.
 */
export function findRealizedMarginRisks(rows: MarginGroupRow[]): RealizedMarginRisk[] {
  const byGroup = new Map<string, MarginGroupRow[]>();
  for (const row of rows) {
    const key = marginGroupKey(row.product, row.model);
    const bucket = byGroup.get(key);
    if (bucket) bucket.push(row);
    else byGroup.set(key, [row]);
  }

  const risks: RealizedMarginRisk[] = [];
  for (const [group, groupRows] of byGroup) {
    const first = groupRows[0];
    if (!first) continue;
    const windows = WINDOW_ORDER.flatMap((w) => {
      const row = groupRows.find((r) => r.window === w);
      return row ? [statOf(row)] : [];
    });
    let worst: { severity: MarginSeverity; stat: MarginWindowStat } | null = null;
    for (const stat of windows) {
      const severity = severityOf(stat);
      if (!severity) continue;
      if (!worst || severityRank(severity) > severityRank(worst.severity)) {
        worst = { severity, stat };
      }
    }
    if (!worst) continue;
    risks.push({
      product: first.product,
      model: first.model,
      group,
      severity: worst.severity,
      driver: worst.stat,
      windows,
      remedy: null,
    });
  }
  // Worst first, so a truncated read still shows the money.
  return risks.sort(
    (a, b) =>
      severityRank(b.severity) - severityRank(a.severity) || a.driver.ratio - b.driver.ratio
  );
}

// ── The aggregation ─────────────────────────────────────────────────────────

/**
 * One window's (product, model) totals over the priced-debit subset.
 *
 * The grouping keys are N8, verified against every debit producer:
 *  - `COALESCE(meta->>'kind', 'chat')` — chat's settle meta carries NO `kind`
 *    key; summary / extraction / llm_task / creator_suggestion / creator_build /
 *    image_generation each carry theirs.
 *  - `COALESCE(meta->>'model', meta->>'modelId')` — chat/summary/extraction/
 *    tasks write `model` (the BRANDED catalog id); images write `modelId`;
 *    creator deal + build rows carry NO model key at all, so they group by kind
 *    alone and can never be mapped to a catalog model mechanically.
 *
 * Never group by the ledger `source` column: it is hardcoded 'inference' for
 * everything that settles through settleTurn (tasks, creator and images
 * included), so it is not a discriminator — `meta.kind` is.
 */
async function loadGroupRows(window: MarginWindow): Promise<MarginGroupRow[]> {
  // ponytail: SEQ SCAN by design — no index covers (kind, meta ? …, created_at),
  // the same call the heartbeat's priced-debit count already makes. Measured
  // with `npm run db:explain -- --table wallet_ledger --rows 200000`: full scan,
  // 3100 buffers, 12 ms. This runs TWICE A DAY. If ledger volume ever makes it
  // matter, the index is
  //   CREATE INDEX … ON wallet_ledger (created_at DESC)
  //     WHERE kind = 'debit' AND meta ? 'baseCostMicro';
  // (a partial index whose predicate the WHERE below implies exactly) — but
  // that is an index on the hottest write path in the app, so it needs a review
  // and a measurement, not a guess.
  const days = MARGIN_WINDOW_DAYS[window];
  const { rows } = await db.execute<{
    product: string;
    model: string | null;
    revenue: string;
    cost: string;
    promo_funded: string;
    debits: string;
    estimated: string;
  }>(
    sql`SELECT COALESCE(meta->>'kind', 'chat') AS product,
               COALESCE(meta->>'model', meta->>'modelId') AS model,
               ${sql.raw(revenueMicroSql())} AS revenue,
               ${sql.raw(costMicroSql())} AS cost,
               ${sql.raw(promoFundedMicroSql())} AS promo_funded,
               COUNT(*) AS debits,
               COUNT(*) FILTER (WHERE (meta->>'baseCostEstimated')::boolean) AS estimated
          FROM wallet_ledger
         WHERE ${sql.raw(pricedDebitPredicateSql())}
           AND created_at > now() - make_interval(days => ${days})
         GROUP BY 1, 2`
  );
  return rows.map((r) => ({
    window,
    product: r.product,
    model: r.model,
    revenueMicro: Number(r.revenue),
    costMicro: Number(r.cost),
    promoFundedMicro: Number(r.promo_funded),
    debits: Number(r.debits),
    estimatedDebits: Number(r.estimated),
  }));
}

/** Both windows, tagged — the pure core's input. Exported so the DB-backed
 *  suite can execute the real SQL (fragility rule 15: tsc cannot validate a raw
 *  SQL fragment; only running it can). */
export async function loadRealizedMarginRows(): Promise<MarginGroupRow[]> {
  const perWindow = await Promise.all(WINDOW_ORDER.map((w) => loadGroupRows(w)));
  return perWindow.flat();
}

// ── The remedy (price-drift.md §5a) ─────────────────────────────────────────

const usd = (micro: number): string => `$${(micro / MICRO_PER_USD).toFixed(2)}`;

/**
 * What to DO about this group, computed at alert time because that is the only
 * moment every input is in hand: the catalog price, the pinned backend's live
 * list rate, and the model's other configured backends. This attacks the
 * `human_response_time` half of total loss — the admin's job collapses from
 * running an investigation to picking a lever.
 *
 * Token-catalog models get the number (2× the pinned backend's undiscounted list
 * rate, rounded up to a dime) plus the cheapest alternative backend. Flat-price
 * products — creator suggestion/build, images — get the re-measure runbook
 * instead: no payload can shortcut a measurement, and their debit rows carry no
 * catalog model to price anyway.
 *
 * Pure (the catalog and the live rates are passed in), so every branch is a unit
 * test — exported for that.
 */
export function remedyFor(
  risk: RealizedMarginRisk,
  cfg: CharConfig | null,
  models: CharModel[],
  pricing: Map<string, BackendPricing>
): string {
  const model = risk.model == null ? undefined : models.find((m) => m.id === risk.model);
  if (!cfg || !model) {
    return `flat-price product — re-measure per-action cost, then reprice at ${MARGIN_TARGET}× (docs/operations/price-drift.md §5a; images: docs/operations/image-model-pricing.md)`;
  }
  const pinned = model.backends[0];
  const pinnedCost = pinned ? resolveBackendCost(cfg, pinned, pricing) : null;
  if (!pinned || !pinnedCost) {
    return `no readable cost for the pinned backend — repin from /admin/prompts or declare a cost, then reprice at ${MARGIN_TARGET}× (price-drift.md §5a)`;
  }
  const inSuggested = suggestedPriceMicro(pinnedCost.costIn);
  const outSuggested = suggestedPriceMicro(pinnedCost.costOut);
  const parts = [
    `suggested: in ${usd(inSuggested)}/M · out ${usd(outSuggested)}/M ` +
      `(${MARGIN_TARGET}× ${pinned.model} ${pinnedCost.source} in $${pinnedCost.costIn}/M · out $${pinnedCost.costOut}/M; ` +
      `catalog is in $${model.price.inputPerMillion}/M · out $${model.price.outputPerMillion}/M)`,
  ];
  // Rung 1 of the §5 ladder is REPIN, not reprice — name the cheapest other
  // configured backend so that option is one line away rather than an
  // investigation.
  const alternatives = model.backends
    .slice(1)
    .flatMap((b) => {
      const cost = resolveBackendCost(cfg, b, pricing);
      return cost ? [{ model: b.model, ...cost }] : [];
    })
    .sort((a, b) => a.costIn + a.costOut - (b.costIn + b.costOut));
  const cheapest = alternatives[0];
  if (cheapest && cheapest.costIn + cheapest.costOut < pinnedCost.costIn + pinnedCost.costOut) {
    parts.push(`or repin: ${cheapest.model} lists in $${cheapest.costIn}/M · out $${cheapest.costOut}/M`);
  }
  return parts.join(" — ");
}

// ── The breaker (R2 — decided AUTO-TRIP, plan §6.7) ─────────────────────────
//
// Every other guard in this plan terminates in a Discord message, so total loss
// is `detection_time + human_response_time` and the second term is unbounded —
// a correct alert delivered Friday night still bleeds all weekend. This is the
// half that ACTS: a proven-underwater user-facing chat model is flipped to
// `enabled: false`, which is not a repricing (nobody's bill changes; the model
// simply stops being offered) and so does not touch the "never auto-reprice"
// policy.
//
// The whole risk here is that the breaker BECOMES the outage, so the guardrails
// below (plan N2) are the safety envelope and every one of them is required.
// Anything failing any of them is alert-only — which is still the full P1 alert
// with the binding reason attached, never silence.

/** Why a risk did NOT auto-trip — carried on the alert so "the breaker looked at
 *  this and stood down, because X" is visible rather than inferred. */
export type BreakerHold =
  | "not-a-proven-7d-loss"
  | "flat-price-product-no-model-key"
  | "no-readable-catalog"
  | "not-a-catalog-model"
  | "already-disabled"
  | "internal-model-repin-at-/admin/prompts"
  | "is-the-default-model"
  | "is-the-extraction-model"
  | "cogs-partly-estimated"
  | "below-the-$5/day-loss-floor";

export type BreakerDecision =
  | { action: "trip"; modelId: string; stat: MarginWindowStat }
  | { action: "hold"; reason: BreakerHold };

/**
 * Should this risk auto-disable its model? Pure — the catalog is passed in — so
 * every guardrail is a unit test with no DB and no catalog write.
 *
 * ALL conditions must hold. In order:
 *  1. **The 7-day leg is below the floor and over the volume floor.** The 1-day
 *     leg alerts (R3's step-change detector) but never TRIPS: one bad day is a
 *     Discord message, and an outage-grade automatic action wants the stable leg.
 *  2. **It maps to a catalog model.** Creator/build debits carry no model key
 *     (N8), so a losing flat-price product cannot be mapped to a catalog entry
 *     mechanically — alert + the re-measure runbook is the whole response there.
 *  3. **It is user-facing** (`showToUsers`). Internal pins are where auto-disable
 *     does maximum damage for minimum saving: killing the publish_screen pin
 *     takes publishing down platform-wide (it is fail-closed by design), the
 *     screen pin kills image generation. Those repin at /admin/prompts.
 *  4. **It is neither the default nor the extraction pin.** `validateConfig`
 *     rejects disabling either, so this is also the case the write path would
 *     throw on — we catch that too, but not reaching it is better than recovering.
 *  5. **The COGS is not estimated.** Strictly zero estimated debits: a trip is
 *     the one action we cannot take back cheaply, so it may not rest on a
 *     substring-table guess. One estimated row makes the group alert-only.
 *  6. **The absolute bleed clears $5/day** (BREAKER_LOSS_FLOOR_MICRO_PER_DAY, the
 *     owner's number in margin-policy.ts). A 0.9× ratio on $0.40 of weekly
 *     volume is a message, not an outage.
 */
export function breakerDecision(risk: RealizedMarginRisk, cfg: CharConfig | null): BreakerDecision {
  const stat = risk.windows.find((w) => w.window === "7d");
  if (!stat || !stat.eligible || !(stat.ratio < MARGIN_FLOOR))
    return { action: "hold", reason: "not-a-proven-7d-loss" };
  if (risk.model == null) return { action: "hold", reason: "flat-price-product-no-model-key" };
  if (!cfg) return { action: "hold", reason: "no-readable-catalog" };
  const model = cfg.catalog.find((m) => m.id === risk.model);
  if (!model) return { action: "hold", reason: "not-a-catalog-model" };
  // Already off: nothing to trip. This is ALSO what stops a second sweep from
  // re-tripping (and re-alerting) a model the first one took down — the 7-day
  // window keeps reporting the loss for a week after the model stops serving.
  if (!model.enabled) return { action: "hold", reason: "already-disabled" };
  if (!model.showToUsers) return { action: "hold", reason: "internal-model-repin-at-/admin/prompts" };
  if (model.id === cfg.defaultModelId) return { action: "hold", reason: "is-the-default-model" };
  if (model.id === cfg.extractionModelId) return { action: "hold", reason: "is-the-extraction-model" };
  if (stat.estimatedFraction > 0) return { action: "hold", reason: "cogs-partly-estimated" };
  if (stat.lossMicroPerDay <= BREAKER_LOSS_FLOOR_MICRO_PER_DAY)
    return { action: "hold", reason: "below-the-$5/day-loss-floor" };
  return { action: "trip", modelId: model.id, stat };
}

/** The durable record's evidence line — what an admin reads a week later when
 *  deciding whether the model may come back. */
export function breakerWhy(risk: RealizedMarginRisk, stat: MarginWindowStat): string {
  return (
    `realized margin ${stat.ratio.toFixed(2)}× over 7d (floor ${MARGIN_FLOOR}×) on ${risk.group}: ` +
    `revenue ${usd(stat.revenueMicro)} vs COGS ${usd(stat.costMicro)} across ${stat.debits} debit(s), ` +
    `losing ${usd(stat.lossMicroPerDay)}/day`
  );
}

// ── Unresolved tracking (R6) ────────────────────────────────────────────────
//
// How long each group has been below the floor, so the weekly heartbeat can say
// "3 groups still below floor, oldest 6 days" — an unread alert resurfacing
// inside the message designed to be routine. In-process and bounded by the
// number of (product, model) pairs; a restart honestly reports "no history yet"
// rather than a wrong age.
const belowFloorSince = new Map<string, number>();

function trackUnresolved(risks: RealizedMarginRisk[], at: number): void {
  const live = new Set(risks.filter((r) => r.severity === "loss").map((r) => r.group));
  for (const group of live) if (!belowFloorSince.has(group)) belowFloorSince.set(group, at);
  for (const group of [...belowFloorSince.keys()]) if (!live.has(group)) belowFloorSince.delete(group);
  const ages = [...belowFloorSince.values()];
  noteUnresolvedBelowFloor(belowFloorSince.size, ages.length > 0 ? Math.min(...ages) : null);
}

/** Test-only: forget how long groups have been underwater. */
export function resetRealizedMarginState(): void {
  belowFloorSince.clear();
}

// ── The sweep ───────────────────────────────────────────────────────────────

export interface RealizedMarginSweepResult {
  /** (product, model) groups seen over the 7-day window. */
  groups: number;
  risks: RealizedMarginRisk[];
  /** Catalog model ids the breaker auto-disabled on THIS run (R2). */
  tripped: string[];
}

/**
 * One realized-margin sweep. Read-only; never throws (a background sweep that
 * throws takes its scheduler's tick down with it).
 */
export async function runRealizedMarginSweep(): Promise<RealizedMarginSweepResult> {
  try {
    const rows = await loadRealizedMarginRows();
    const risks = findRealizedMarginRisks(rows);
    const groups = rows.filter((r) => r.window === "7d").length;
    if (risks.length === 0) {
      trackUnresolved(risks, nowMs());
      return { groups, risks, tripped: [] };
    }

    // Only pay for the catalog + a live pricing fetch when something is actually
    // wrong and at least one risk maps to a token-priced model.
    //
    // Isolated on purpose: the remedy is a CONVENIENCE and the alert is the
    // point, so a catalog that won't decrypt or an OpenRouter fetch that fails
    // must cost us the suggested price, never the message. (It cost us the whole
    // message once — loadCharConfig throwing landed in the outer catch and the
    // sweep returned zero risks while three groups were underwater.)
    let cfg: CharConfig | null = null;
    let pricing = new Map<string, BackendPricing>();
    try {
      cfg = risks.some((r) => r.model != null) ? await loadCharConfig() : null;
      if (cfg && risks.some((r) => cfg?.catalog.some((m) => m.id === r.model))) {
        pricing = await fetchOpenRouterPricing(
          Object.values(cfg.credentials).find((c) => c.provider === "openrouter")?.apiKey
        );
      }
    } catch (err) {
      console.error("[realized-margin] catalog/pricing unavailable — alerting without a price suggestion:", err);
      cfg = null;
    }
    const models = cfg?.catalog ?? [];

    const tripped: string[] = [];
    for (const risk of risks) {
      risk.remedy = remedyFor(risk, cfg, models, pricing);
      const stat = risk.driver;
      const week = risk.windows.find((w) => w.window === "7d");
      // R2 runs BEFORE the group's alert so the alert can report what the
      // breaker actually did (or the reason it stood down) rather than leaving a
      // human to guess whether the model is still serving.
      const breaker = await applyBreaker(risk, cfg, tripped);
      if (breaker === "tripped" && risk.model != null) tripped.push(risk.model);
      alertPaymentAnomaly(SCOPE[risk.severity], {
        // Ordered so the head of the (truncated) Discord JSON blob is the part a
        // human acts on.
        group: risk.group,
        remedy: risk.remedy,
        breaker,
        product: risk.product,
        model: risk.model,
        window: stat.window,
        ratio: round2(stat.ratio),
        ratio7d: week ? round2(week.ratio) : null,
        cashRatio: round2(stat.cashRatio),
        revenueMicro: stat.revenueMicro,
        costMicro: stat.costMicro,
        lossMicroPerDay: Math.round(stat.lossMicroPerDay),
        debits: stat.debits,
        estimatedFraction: round2(stat.estimatedFraction),
        promoFraction: round2(stat.promoFraction),
        floor: MARGIN_FLOOR,
        warn: MARGIN_WARN,
      });
    }
    console.error(
      `[realized-margin] ${risks.length} group(s) below policy — see realized-margin-* anomalies`
    );
    trackUnresolved(risks, nowMs());
    return { groups, risks, tripped };
  } catch (err) {
    console.error("[realized-margin] sweep failed (will retry next tick):", err);
    return { groups: 0, risks: [], tripped: [] };
  }
}

/** What the breaker did with one risk: trip it, or the reason it stood down.
 *  `trip-failed` is the degraded path — it WANTED to trip and the catalog write
 *  refused. Never throws: the alert is the point, the trip is the bonus. */
async function applyBreaker(
  risk: RealizedMarginRisk,
  cfg: CharConfig | null,
  alreadyTripped: string[]
): Promise<BreakerHold | "tripped" | "trip-failed"> {
  const decision = breakerDecision(risk, cfg);
  if (decision.action === "hold") return decision.reason;
  // `cfg` was read ONCE for the whole run, so its `enabled` flags are stale for
  // anything this run already took down — and one model can be underwater under
  // two products (chat + summary). Without this, the second group re-trips it
  // and posts a second "went dark" alert for a model that is already dark.
  if (alreadyTripped.includes(decision.modelId)) return "already-disabled";
  const { modelId, stat } = decision;
  const trip: BreakerTrip = {
    at: new Date(nowMs()).toISOString(),
    ratio: round2(stat.ratio) ?? 0,
    why: breakerWhy(risk, stat),
  };
  try {
    await breakerDisableModel(modelId, trip);
  } catch (err) {
    // The one case the guardrails above are supposed to have excluded — a
    // racing admin edit that made this the default/extraction pin between the
    // sweep's catalog read and its write, or any other validation refusal.
    // Degrade to alert-only, LOUDLY: "wanted to trip, could not" is a different
    // operational state from "tripped" and from "held".
    alertPaymentAnomaly("margin-breaker-failed", {
      model: modelId,
      group: risk.group,
      error: err instanceof Error ? err.message : String(err),
      why: trip.why,
      action: `AUTOMATIC DISABLE FAILED — disable "${modelId}" by hand at /admin/char-models, or fix what the catalog rejected`,
    });
    return "trip-failed";
  }
  // Its OWN scope, so the N1 throttle can never let a flood of
  // realized-margin-loss posts suppress the one message that says a model just
  // went dark (the dedup key is per (scope, model)).
  alertPaymentAnomaly("margin-breaker-tripped", {
    model: modelId,
    group: risk.group,
    action: `AUTO-DISABLED — "${modelId}" is no longer offered. Re-enable at /admin/char-models AFTER repricing or repinning it (that button also clears this trip record).`,
    why: trip.why,
    ratio: trip.ratio,
    floor: MARGIN_FLOOR,
    lossMicroPerDay: Math.round(stat.lossMicroPerDay),
    lossFloorMicroPerDay: BREAKER_LOSS_FLOOR_MICRO_PER_DAY,
    revenueMicro: stat.revenueMicro,
    costMicro: stat.costMicro,
    debits: stat.debits,
    remedy: risk.remedy,
  });
  console.error(`[realized-margin] BREAKER TRIPPED — disabled "${modelId}": ${trip.why}`);
  return "tripped";
}

/** Infinity (a zero-cost group) is not a number a payload should carry — null
 * says "not applicable" where `Infinity` JSON-serialises to `null` anyway. */
function round2(n: number): number | null {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}
