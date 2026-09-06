// The market-tracking cost basis — the estimate that follows the market (plan
// 2026-09-06 Phase 4; provider-selection.md §5). Under cost-plus the catalog
// `price` is an ESTIMATE: it sizes holds and bounds what a user can be charged
// (max_price = estimate / MARGIN_TARGET × PRICE_CEILING_FACTOR). A stale-LOW
// estimate is therefore an AVAILABILITY risk — the ceiling starves the model —
// not a margin one, and nobody is watching twenty models by hand. So nightly,
// per managed OpenRouter backend:
//
//   observed = the k-th cheapest ELIGIBLE host's undiscounted worst-slot rate
//              (k = AUTO_COST_K, so ≥ k hosts sit under the ceiling at every hour)
//   RAISE    immediately when observed is > AUTO_COST_RAISE_PCT above the applied cost
//   LOWER    only after AUTO_COST_LOWER_AFTER_DAYS consecutive days of an observation
//            > AUTO_COST_LOWER_PCT below it, and by ≤ AUTO_COST_MAX_STEP_DOWN per step
//   otherwise HOLD (and the lower clock resets)
//
// Asymmetric by owner decision: a rise protects availability now; a fall is a
// price cut users see, so it waits for a stable market. The applied cost lives
// in `catalog_cost_auto` (its own table — a `catalog:seed --force` cannot
// clobber it); the catalog loader prices the estimate from it
// (`suggestedPriceMicro`, MARGIN_TARGET × cost rounded UP to a dime) and the
// ceiling follows. The YAML price stays the fallback, and YAML price ÷
// MARGIN_TARGET is the baseline the first observation is judged against (the
// PRICE sets the ceiling, so the estimate-implied cost is the one that matters,
// not the declared COGS). Every move is a `cost-auto-margin-*` anomaly
// (throttled per model) → log + billing Discord.
//
// A terminal `price-ceiling-margin-exhausted` (the ceiling refused every host)
// also triggers `refreshModelCost` for that model on demand, throttled, so a
// spike heals within minutes instead of at the next nightly tick.

import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db/index";
import { catalogCostAuto } from "@/db/schema/catalog-cost-auto";
import { getCredentialFrom, loadCharConfig, type AppliedAutoCost, type CharConfig, type CharModel, type CharBackend } from "@/lib/billing/char-catalog";
import { MARGIN_TARGET, estimatePriceFor } from "@/lib/billing/margin-policy";
import type { CatalogPrice } from "@/lib/billing/usage-pricing";
import { disabledEnv } from "@/lib/env-flags";
import { fetchEndpoints, type EndpointsResult } from "@/lib/inference/openrouter-endpoints";
import { listActiveQuarantines, quarantinedByBackend, quarantineKey } from "@/lib/inference/host-quarantine";
import { costBasisFromRoster, deriveRouting, routingPolicyEnabled, type RequestShape } from "@/lib/inference/routing-policy";
import { alertPaymentAnomaly } from "@/lib/report-error";

/** The estimate must keep at least this many hosts under its ceiling. */
export const AUTO_COST_K = 3;
/** A rise of more than this (either leg) applies immediately. */
export const AUTO_COST_RAISE_PCT = 0.1;
/** A fall of more than this (a leg, none rising) starts the lower clock. */
export const AUTO_COST_LOWER_PCT = 0.1;
/** Consecutive days a lower observation must hold before it applies. */
export const AUTO_COST_LOWER_AFTER_DAYS = 7;
/** A lower step is capped at this fraction of the applied cost. */
export const AUTO_COST_MAX_STEP_DOWN = 0.3;
/** On-demand refreshes (a ceiling miss) at most this often per model. */
export const AUTO_COST_ONDEMAND_THROTTLE_MS = 10 * 60_000;

/** `CHAR_COST_AUTO=off` turns the refresh off (the applied rows keep pricing
 *  until released — see `npm run cost:auto -- --reset`). Default ON. */
export function autoCostEnabled(): boolean {
  return !disabledEnv(process.env.CHAR_COST_AUTO);
}

export type AutoCostAction = "init" | "raise" | "hold" | "pending_lower" | "lower";

export interface AutoCostDecision {
  next: CatalogPrice;
  pendingSince: Date | null;
  action: AutoCostAction;
}

const rel = (observed: number, current: number): number => (current > 0 ? observed / current - 1 : observed > 0 ? Number.POSITIVE_INFINITY : 0);

/**
 * The pure decision. `current` is the applied cost (or the YAML-declared cost
 * the first observation is judged against; null when neither exists).
 */
export function decideAutoCost(current: CatalogPrice | null, observed: CatalogPrice, pendingSince: Date | null, now: Date): AutoCostDecision {
  if (!current) return { next: observed, pendingSince: null, action: "init" };
  const rIn = rel(observed.inputPerMillion, current.inputPerMillion);
  const rOut = rel(observed.outputPerMillion, current.outputPerMillion);
  if (rIn > AUTO_COST_RAISE_PCT || rOut > AUTO_COST_RAISE_PCT) {
    return {
      next: {
        inputPerMillion: Math.max(observed.inputPerMillion, current.inputPerMillion),
        outputPerMillion: Math.max(observed.outputPerMillion, current.outputPerMillion),
      },
      pendingSince: null,
      action: "raise",
    };
  }
  if (rIn < -AUTO_COST_LOWER_PCT || rOut < -AUTO_COST_LOWER_PCT) {
    if (!pendingSince) return { next: current, pendingSince: now, action: "pending_lower" };
    const days = (now.getTime() - pendingSince.getTime()) / 86_400_000;
    if (days < AUTO_COST_LOWER_AFTER_DAYS) return { next: current, pendingSince, action: "pending_lower" };
    const floorIn = current.inputPerMillion * (1 - AUTO_COST_MAX_STEP_DOWN);
    const floorOut = current.outputPerMillion * (1 - AUTO_COST_MAX_STEP_DOWN);
    const next = {
      inputPerMillion: Math.max(observed.inputPerMillion, floorIn),
      outputPerMillion: Math.max(observed.outputPerMillion, floorOut),
    };
    // Still above the observation after a capped step → the clock keeps running
    // for the next step; landed on it → done.
    const stillAbove = next.inputPerMillion > observed.inputPerMillion || next.outputPerMillion > observed.outputPerMillion;
    return { next, pendingSince: stillAbove ? now : null, action: "lower" };
  }
  return { next: current, pendingSince: null, action: "hold" };
}

export interface AutoCostRow {
  modelId: string;
  backendModel: string;
  cost: CatalogPrice;
  observed: CatalogPrice;
  basis: Record<string, unknown>;
  appliedAt: string;
  pendingLowerSince: string | null;
  updatedAt: string;
}

const num = (v: string | number): number => Number(v);

/** Every applied auto cost. */
export async function readAutoCosts(): Promise<AutoCostRow[]> {
  const rows = await db.select().from(catalogCostAuto);
  return rows.map((r) => ({
    modelId: r.modelId,
    backendModel: r.backendModel,
    cost: { inputPerMillion: num(r.costIn), outputPerMillion: num(r.costOut) },
    observed: { inputPerMillion: num(r.observedIn), outputPerMillion: num(r.observedOut) },
    basis: r.basis,
    appliedAt: r.appliedAt,
    pendingLowerSince: r.pendingLowerSince,
    updatedAt: r.updatedAt,
  }));
}

/** Applied cost per backend key (the same key host quarantines use). */
export function autoCostByBackend(rows: readonly AutoCostRow[]): Map<string, AppliedAutoCost> {
  const by = new Map<string, AppliedAutoCost>();
  for (const r of rows) by.set(quarantineKey(r.modelId, r.backendModel), { cost: r.cost, appliedAt: r.appliedAt });
  return by;
}

/**
 * The cost a YAML price implies (price ÷ MARGIN_TARGET) — what the first
 * observation is judged against, and what a pending-lower row stores. Floored
 * to the table's 6 dp on purpose: 0.2/3 stored as 0.066667 re-prices to
 * 0.200001 → ceil-to-a-dime → $0.30, a 50 % bump from a rounding artifact;
 * 0.066666 re-prices to exactly $0.20. (A hand-typed non-dime YAML price is
 * bumped to the next dime by the same formula `catalog:reprice` uses — prices
 * are never hand-typed, price-drift.md §5a.)
 */
export function baselineCost(price: CatalogPrice): CatalogPrice {
  const floor6 = (n: number) => Math.floor(n * 1e6) / 1e6;
  return { inputPerMillion: floor6(price.inputPerMillion / MARGIN_TARGET), outputPerMillion: floor6(price.outputPerMillion / MARGIN_TARGET) };
}

/** Drop the applied row(s) — the estimate falls back to the YAML price. */
export async function resetAutoCost(modelId?: string): Promise<number> {
  const rows = modelId
    ? await db.delete(catalogCostAuto).where(eq(catalogCostAuto.modelId, modelId)).returning({ id: catalogCostAuto.id })
    : await db.delete(catalogCostAuto).returning({ id: catalogCostAuto.id });
  return rows.length;
}

/** The request shape the estimate is judged in — what most turns on this model send. */
function shapeFor(model: CharModel): RequestShape {
  if (model.structuredOutput) return "structured";
  return model.showToUsers ? "chat" : "text_task";
}

export interface AutoCostRefreshDeps {
  config?: CharConfig | null;
  endpoints?: (backendModel: string, apiKey: string | null) => Promise<EndpointsResult>;
  now?: Date;
  /** Refresh one model only (the on-demand path). */
  only?: string;
}

export interface AutoCostRefreshResult {
  ok: boolean;
  backends: number;
  changes: { model: string; backendModel: string; action: AutoCostAction; from: CatalogPrice | null; to: CatalogPrice }[];
  skipped: { model: string; backendModel: string; reason: "roster_unreadable" | "no_eligible" | "not_openrouter" }[];
}

/**
 * One refresh over every managed OpenRouter backend (or one model). Never throws.
 */
export async function refreshAutoCosts(deps: AutoCostRefreshDeps = {}): Promise<AutoCostRefreshResult> {
  const result: AutoCostRefreshResult = { ok: true, backends: 0, changes: [], skipped: [] };
  try {
    const cfg = deps.config === undefined ? await loadCharConfig() : deps.config;
    if (!cfg) return result;
    const now = deps.now ?? new Date();
    const fetchRoster = deps.endpoints ?? ((m, key) => fetchEndpoints(m, { apiKey: key }));
    const policyOn = routingPolicyEnabled();
    const quarantines = quarantinedByBackend(await listActiveQuarantines());
    const existing = new Map((await readAutoCosts()).map((r) => [quarantineKey(r.modelId, r.backendModel), r]));
    const rosterCache = new Map<string, EndpointsResult>();

    for (const model of cfg.catalog) {
      if (deps.only && model.id !== deps.only) continue;
      for (const backend of model.backends) {
        const cred = ((): { provider: string; apiKey: string | null } | null => {
          try {
            const c = getCredentialFrom(cfg, backend.credential);
            return { provider: c.provider, apiKey: c.apiKey };
          } catch {
            return null;
          }
        })();
        if (cred?.provider !== "openrouter") {
          result.skipped.push({ model: model.id, backendModel: backend.model, reason: "not_openrouter" });
          continue;
        }
        result.backends++;
        let roster = rosterCache.get(backend.model);
        if (!roster) {
          roster = await fetchRoster(backend.model, cred.apiKey);
          rosterCache.set(backend.model, roster);
        }
        if (!roster.ok) {
          alertPaymentAnomaly("cost-auto-margin-roster", { model: model.id, backend: backend.model, error: roster.error });
          result.skipped.push({ model: model.id, backendModel: backend.model, reason: "roster_unreadable" });
          continue;
        }
        const key = quarantineKey(model.id, backend.model);
        const routing = deriveRouting({ declared: backend.providerPrefs, quarantined: quarantines.get(key) ?? [], enabled: policyOn });
        const basis = costBasisFromRoster(roster.endpoints, routing, { shape: shapeFor(model), model }, AUTO_COST_K);
        if (!basis) {
          alertPaymentAnomaly("cost-auto-margin-no-eligible", { model: model.id, backend: backend.model, shape: shapeFor(model) });
          result.skipped.push({ model: model.id, backendModel: backend.model, reason: "no_eligible" });
          continue;
        }
        const row = existing.get(key);
        const current = row?.cost ?? baselineCost(model.declaredPrice ?? model.price);
        const decision = decideAutoCost(current, basis.cost, row?.pendingLowerSince ? new Date(row.pendingLowerSince) : null, now);
        // A hold with no row yet is the YAML price agreeing with the market —
        // nothing to record, no clock to run; the automation stays silent.
        if (!row && decision.action === "hold") continue;
        await upsert({ model, backend, row, decision, basis: { k: basis.k, host: basis.host.tag, eligible: basis.eligible.map((h) => h.tag), observedAt: now.toISOString() }, observed: basis.cost, now });
        if (decision.action === "init" || decision.action === "raise" || decision.action === "lower") {
          result.changes.push({ model: model.id, backendModel: backend.model, action: decision.action, from: current, to: decision.next });
          const fromEstimate = current ? estimatePriceFor(current) : null;
          const toEstimate = estimatePriceFor(decision.next);
          alertPaymentAnomaly(`cost-auto-margin-${decision.action}`, {
            model: model.id,
            backend: backend.model,
            costFrom: current,
            costTo: decision.next,
            estimateFrom: fromEstimate,
            estimateTo: toEstimate,
            basisHost: basis.host.tag,
            k: basis.k,
            eligible: basis.eligible.length,
            remedy: `the estimate now prices at ${MARGIN_TARGET}× this basis; max_price follows. Revert: npm run cost:auto -- --reset ${model.id}`,
          });
        }
      }
    }
    return result;
  } catch (err) {
    console.error("[cost-auto] refresh failed (will retry next tick):", err);
    return { ...result, ok: false };
  }
}

async function upsert(args: {
  model: CharModel;
  backend: CharBackend;
  row: AutoCostRow | undefined;
  decision: AutoCostDecision;
  basis: Record<string, unknown>;
  observed: CatalogPrice;
  now: Date;
}): Promise<void> {
  const { model, backend, row, decision, basis, observed, now } = args;
  const changed = decision.action === "init" || decision.action === "raise" || decision.action === "lower";
  const values = {
    costIn: String(decision.next.inputPerMillion),
    costOut: String(decision.next.outputPerMillion),
    observedIn: String(observed.inputPerMillion),
    observedOut: String(observed.outputPerMillion),
    basis,
    pendingLowerSince: decision.pendingSince ? decision.pendingSince.toISOString() : null,
    updatedAt: now.toISOString(),
    ...(changed || !row ? { appliedAt: now.toISOString() } : {}),
  };
  if (row) {
    await db
      .update(catalogCostAuto)
      .set(values)
      .where(sql`${catalogCostAuto.modelId} = ${model.id} AND ${catalogCostAuto.backendModel} = ${backend.model}`);
  } else {
    await db.insert(catalogCostAuto).values({ id: randomUUID(), modelId: model.id, backendModel: backend.model, appliedAt: now.toISOString(), ...values });
  }
}

const lastOnDemand = new Map<string, number>();

/**
 * The on-demand path: a terminal ceiling miss for `modelId` → re-observe that
 * model now (throttled per model). Fire-and-forget; never throws.
 */
export async function refreshModelCost(modelId: string): Promise<void> {
  if (!autoCostEnabled()) return;
  const last = lastOnDemand.get(modelId) ?? 0;
  if (Date.now() - last < AUTO_COST_ONDEMAND_THROTTLE_MS) return;
  lastOnDemand.set(modelId, Date.now());
  const res = await refreshAutoCosts({ only: modelId });
  if (res.changes.length) console.log(`[cost-auto] on-demand refresh for ${modelId}: ${res.changes.map((c) => c.action).join(",")}`);
}
