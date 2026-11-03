// The image half of the market-tracking cost basis (the chat half is
// `inference/cost-auto.ts`; price-drift.md G3). An image row's price was a
// hand-typed constant: if Venice repriced, users kept paying the old price and
// the margin sweep kept reading 3× off the equally hand-typed COGS. Venice
// publishes its per-image price on a PUBLIC endpoint, so nightly, per enabled
// Venice row:
//
//   observed = model_spec.pricing.generation.usd for the row's checkpoint
//   RAISE / LOWER / HOLD by the chat rules (decideAutoCost: a rise > 10 %
//            applies at once; a fall waits 7 days and steps ≤ 30 %)
//
// The applied cost lives in its own row of the image_catalog doc table
// (id = "cost_auto"), so the deploy's `image-catalog:seed --force` (which
// rewrites id = "global") cannot clobber it. The catalog loader overlays it
// (`applyImageAutoCosts`): costMicroPerImage = the applied cost, and
// priceMicroPerImage = ceil(cost × MARGIN_TARGET) — so the hold, the settle,
// the buttons AND the COGS the margin sweep reads all move together. A row
// whose checkpoint was repointed since is ignored (the price was for another
// model). Every move → `image-cost-auto-*` anomaly → log + billing Discord.
//
// ponytail: Venice only — it is the only live provider and the only one with a
// price feed. A second provider adds one fetch function to `observePrices`.

import { z } from "zod";
import type { ImageCatalogConfig } from "@/lib/images/image-catalog";
import { MARGIN_TARGET } from "@/lib/billing/margin-policy";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { decideAutoCost, type AutoCostAction } from "@/lib/inference/cost-auto";
import { alertPaymentAnomaly, reportError } from "@/lib/report-error";

/** Venice's public model list (no key needed). The render path lives in
 *  providers/venice.ts; this is a free read, not a render, so it stays out of
 *  the provider seam (spend-guard-tests). */
const VENICE_IMAGE_MODELS_URL = "https://api.venice.ai/api/v1/models?type=image";
const FETCH_TIMEOUT_MS = 15_000;

/** The doc-table row the applied costs live in (beside the catalog's "global"). */
const AUTO_TABLE = "image_catalog";
const AUTO_KEY = "cost_auto";
/** Same TTL class as the catalog loaders — replicas converge within seconds. */
const READ_TTL_MS = 5_000;

const autoRowSchema = z.object({
  /** The checkpoint the cost was observed for — a repointed row ignores it. */
  checkpoint: z.string().min(1),
  costMicro: z.number().int().nonnegative(),
  observedMicro: z.number().int().nonnegative(),
  pendingLowerSince: z.string().nullable(),
  appliedAt: z.string(),
  updatedAt: z.string(),
});
const autoDocSchema = z.object({ rows: z.record(z.string(), autoRowSchema) });
export type ImageAutoCostRow = z.infer<typeof autoRowSchema>;
export type ImageAutoCosts = Record<string, ImageAutoCostRow>;

/** The user price an applied cost implies — the house rule, never hand-typed. */
export const imagePriceFor = (costMicro: number): number => Math.ceil(costMicro * MARGIN_TARGET);

/** Overlay the applied costs onto a loaded catalog. Pure. */
export function applyImageAutoCosts(cfg: ImageCatalogConfig, rows: ImageAutoCosts): ImageCatalogConfig {
  if (!Object.keys(rows).length) return cfg;
  return {
    ...cfg,
    catalog: cfg.catalog.map((m) => {
      const r = rows[m.id];
      if (!r || m.backend.provider !== "venice" || m.backend.checkpoint !== r.checkpoint) return m;
      return { ...m, costMicroPerImage: r.costMicro, priceMicroPerImage: imagePriceFor(r.costMicro) };
    }),
  };
}

let memo: { rows: ImageAutoCosts; at: number } | null = null;

/** The applied rows (memoized `READ_TTL_MS`; `fresh` bypasses). A missing or
 *  malformed doc reads as none — the YAML price stands, and a malformed one is
 *  reported (readDoc warns), never thrown into a render. */
export async function readImageAutoCosts(opts: { fresh?: boolean } = {}): Promise<ImageAutoCosts> {
  if (!opts.fresh && memo && Date.now() - memo.at < READ_TTL_MS) return memo.rows;
  const { readDoc } = await import("@/lib/db/doc-store");
  const doc = await readDoc(AUTO_TABLE, AUTO_KEY, autoDocSchema);
  const rows = doc?.rows ?? {};
  memo = { rows, at: Date.now() };
  return rows;
}

async function writeRows(mutate: (rows: ImageAutoCosts) => ImageAutoCosts): Promise<void> {
  const { mutateDoc } = await import("@/lib/db/doc-store");
  await mutateDoc(
    AUTO_TABLE,
    AUTO_KEY,
    (cur: unknown) => {
      const parsed = autoDocSchema.safeParse(cur);
      return { rows: mutate(parsed.success ? parsed.data.rows : {}) };
    },
    autoDocSchema,
  );
  memo = null;
}

/** Drop the applied row(s) — the YAML price stands again. Returns how many. */
export async function resetImageAutoCost(modelId?: string): Promise<number> {
  let n = 0;
  await writeRows((rows) => {
    if (!modelId) {
      n = Object.keys(rows).length;
      return {};
    }
    if (!(modelId in rows)) return rows;
    n = 1;
    const { [modelId]: _drop, ...rest } = rows;
    void _drop;
    return rest;
  });
  return n;
}

// --- the observation -----------------------------------------------------------

// External boundary (fragility rule 4). Only `generation.usd` is read: our rows
// are flat per-image models; a model priced by resolution/quality tier has no
// `generation` and is reported as unpriced rather than guessed at.
const veniceModelsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      model_spec: z
        .object({ pricing: z.object({ generation: z.object({ usd: z.number().nonnegative() }).optional() }).optional() })
        .optional(),
    }),
  ),
});

export type PriceFeed = { ok: true; prices: Map<string, number> } | { ok: false; error: string };

/** Parse Venice's `/models?type=image` body → µUSD per image by model id. Pure. */
export function parseVenicePrices(body: unknown): PriceFeed {
  const r = veniceModelsSchema.safeParse(body);
  if (!r.success) return { ok: false, error: `unexpected /models shape: ${r.error.issues[0]?.message ?? "?"}` };
  const prices = new Map<string, number>();
  for (const m of r.data.data) {
    const usd = m.model_spec?.pricing?.generation?.usd;
    if (usd != null) prices.set(m.id, Math.round(usd * MICRO_PER_USD));
  }
  return { ok: true, prices };
}

async function fetchVenicePrices(): Promise<PriceFeed> {
  try {
    const res = await fetch(VENICE_IMAGE_MODELS_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return parseVenicePrices(await res.json());
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// --- the refresh ---------------------------------------------------------------

export interface ImageAutoCostResult {
  ok: boolean;
  models: number;
  changes: { model: string; action: AutoCostAction; fromMicro: number | null; toMicro: number }[];
  missing: string[];
}

/**
 * One refresh over every ENABLED Venice row. Never throws. `config` / `prices`
 * / `now` are test seams; `config` defaults to the loaded catalog (whose cost
 * is the applied one where a row exists, the declared one otherwise).
 */
export async function refreshImageAutoCosts(
  deps: { config?: ImageCatalogConfig | null; prices?: () => Promise<PriceFeed>; now?: Date } = {},
): Promise<ImageAutoCostResult> {
  const result: ImageAutoCostResult = { ok: true, models: 0, changes: [], missing: [] };
  try {
    const cfg =
      deps.config === undefined ? await (await import("@/lib/images/image-catalog")).loadImageCatalog() : deps.config;
    const live = cfg?.catalog.filter((m) => m.enabled && m.backend.provider === "venice") ?? [];
    if (!live.length) return result;

    const feed = await (deps.prices ?? fetchVenicePrices)();
    if (!feed.ok) {
      alertPaymentAnomaly("image-cost-auto-unreadable", { error: feed.error, remedy: "prices unchanged; retried next tick" });
      return { ...result, ok: false };
    }
    const now = deps.now ?? new Date();
    const existing = await readImageAutoCosts({ fresh: true });
    const updates: ImageAutoCosts = {};

    for (const m of live) {
      if (m.backend.provider !== "venice") continue; // narrows the union
      const checkpoint = m.backend.checkpoint;
      result.models++;
      const observed = feed.prices.get(checkpoint);
      if (observed == null) {
        // Gone from the list, or priced by tier instead of flat: we can't tell
        // what a render costs, so nothing moves and a human looks.
        result.missing.push(m.id);
        alertPaymentAnomaly("image-cost-auto-missing", {
          model: m.id,
          checkpoint,
          remedy: "Venice lists no flat per-image price for this checkpoint — check the model still exists and re-measure (image-model-pricing.md)",
        });
        continue;
      }
      const prior = existing[m.id];
      const row = prior?.checkpoint === checkpoint ? prior : undefined;
      const currentMicro = row?.costMicro ?? m.costMicroPerImage ?? null;
      // ponytail: reuse the chat decision with the per-image cost on the input
      // leg and 0 on the output leg (rel(0, 0) = 0) — one set of rules.
      const d = decideAutoCost(
        currentMicro == null ? null : { inputPerMillion: currentMicro, outputPerMillion: 0 },
        { inputPerMillion: observed, outputPerMillion: 0 },
        row?.pendingLowerSince ? new Date(row.pendingLowerSince) : null,
        now,
      );
      // The YAML agreeing with the market: nothing to record, no clock to run.
      if (!row && d.action === "hold") continue;
      const next = Math.ceil(d.next.inputPerMillion); // a capped step down can land fractional — round toward margin
      const changed = d.action === "init" || d.action === "raise" || d.action === "lower";
      updates[m.id] = {
        checkpoint,
        costMicro: next,
        observedMicro: observed,
        pendingLowerSince: d.pendingSince ? d.pendingSince.toISOString() : null,
        appliedAt: changed || !row ? now.toISOString() : row.appliedAt,
        updatedAt: now.toISOString(),
      };
      if (changed) {
        result.changes.push({ model: m.id, action: d.action, fromMicro: currentMicro, toMicro: next });
        alertPaymentAnomaly(`image-cost-auto-${d.action}`, {
          model: m.id,
          checkpoint,
          costFromMicro: currentMicro,
          costToMicro: next,
          // Render price only — the loader adds the screen's share on top of both.
          renderPriceFromMicro: currentMicro == null ? null : imagePriceFor(currentMicro),
          renderPriceToMicro: imagePriceFor(next),
          remedy: `users now pay ${MARGIN_TARGET}× this cost. Revert: npm run cost:auto -- --reset ${m.id}`,
        });
      }
    }
    if (Object.keys(updates).length) await writeRows((rows) => ({ ...rows, ...updates }));
    return result;
  } catch (err) {
    reportError("images.cost-auto/refresh", err);
    return { ...result, ok: false };
  }
}
