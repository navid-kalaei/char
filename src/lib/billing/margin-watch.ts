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

import { loadCharConfig, getCredentialFrom, type CharModel, type CharConfig } from "@/lib/billing/char-catalog";
import { alertPaymentAnomaly } from "@/lib/report-error";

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

/**
 * Pure comparison: every (model, backend) pair whose branded price sits below
 * the backend's cost on either leg. Cost source per backend: operator-declared
 * `cost` first (deterministic), else the live pricing map for an openrouter
 * backend; neither → skipped (unverifiable).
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
      let costIn: number | null = null;
      let costOut: number | null = null;
      let source = "declared cost";
      if (b.cost) {
        costIn = b.cost.inputPerMillion;
        costOut = b.cost.outputPerMillion;
      } else {
        let provider: string | null = null;
        try {
          provider = getCredentialFrom(cfg, b.credential).provider;
        } catch {
          provider = null;
        }
        const live = provider === "openrouter" ? pricing.get(b.model) : undefined;
        if (live) {
          costIn = live.inputPerMillion;
          costOut = live.outputPerMillion;
          source = "openrouter pricing";
        }
      }
      if (costIn == null || costOut == null) continue;
      if (priceIn < costIn || priceOut < costOut) {
        risks.push({
          modelId: m.id,
          backendModel: b.model,
          source,
          priceIn,
          priceOut,
          costIn,
          costOut,
        });
      }
    }
  }
  return risks;
}

export interface MarginSweepResult {
  checked: number;
  risks: MarginRisk[];
  /** True when the live pricing fetch failed (only declared costs compared). */
  pricingUnavailable: boolean;
}

/** One margin sweep over the LIVE catalog. Alerts one `catalog-margin-risk`
 * anomaly per losing (model, backend) pair — the payload IS the repricing
 * evidence. Read-only; never throws. */
export async function runCatalogMarginSweep(): Promise<MarginSweepResult> {
  try {
    const cfg = await loadCharConfig();
    if (!cfg || cfg.catalog.length === 0) return { checked: 0, risks: [], pricingUnavailable: false };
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
    const risks = findMarginRisks(cfg, cfg.catalog, pricing);
    for (const r of risks) {
      alertPaymentAnomaly("catalog-margin-risk", { ...r });
    }
    if (risks.length > 0) {
      console.error(`[margin-watch] ${risks.length} model/backend pair(s) priced BELOW cost — see catalog-margin-risk anomalies`);
    }
    return { checked: cfg.catalog.length, risks, pricingUnavailable: anyOpenRouter && pricing.size === 0 };
  } catch (err) {
    console.error("[margin-watch] sweep failed (will retry next tick):", err);
    return { checked: 0, risks: [], pricingUnavailable: true };
  }
}
