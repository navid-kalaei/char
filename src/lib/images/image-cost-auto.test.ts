import { describe, expect, it } from "vitest";
import type { ImageCatalogConfig, ImageModel } from "@/lib/images/image-catalog";
import { MARGIN_TARGET } from "@/lib/billing/margin-policy";
import { applyImageAutoCosts, imagePriceFor, parseVenicePrices, type ImageAutoCostRow } from "@/lib/images/image-cost-auto";

const params = { width: 832, height: 1216, steps: 30, guidance: 7, sampler: "dpmpp_2m" };
function model(id: string, backend: ImageModel["backend"]): ImageModel {
  return {
    id,
    name: id,
    hintTag: "t",
    tier: "ultra",
    enabled: true,
    priceMicroPerImage: 30_000,
    costMicroPerImage: 10_000,
    promptFormat: "booru",
    explicitCapable: true,
    capabilities: [],
    backend,
  };
}
const venice = (id: string, checkpoint: string) =>
  model(id, { provider: "venice", credential: "venice", checkpoint, params });
const runpod = (id: string, checkpoint: string) =>
  model(id, { provider: "runpod", credential: "rp", checkpoint, params } as unknown as ImageModel["backend"]);
const row = (checkpoint: string, costMicro: number): ImageAutoCostRow => ({
  checkpoint,
  costMicro,
  observedMicro: costMicro,
  pendingLowerSince: null,
  appliedAt: "2026-11-02T00:00:00.000Z",
  updatedAt: "2026-11-02T00:00:00.000Z",
});

describe("parseVenicePrices", () => {
  it("reads generation.usd as µUSD per image, keyed by Venice model id", () => {
    const feed = parseVenicePrices({
      data: [
        { id: "lustify-v8", model_spec: { pricing: { generation: { usd: 0.01, diem: 0.01 } } } },
        { id: "wai-Illustrious", model_spec: { pricing: { generation: { usd: 0.012 } } } },
        // tier-priced (no flat generation price) → absent, never guessed
        { id: "gpt-image-2", model_spec: { pricing: { resolutions: { "1K": { usd: 0.27 } } } } },
        { id: "bare" },
      ],
    });
    expect(feed.ok).toBe(true);
    if (!feed.ok) return;
    expect(feed.prices.get("lustify-v8")).toBe(10_000);
    expect(feed.prices.get("wai-Illustrious")).toBe(12_000);
    expect(feed.prices.has("gpt-image-2")).toBe(false);
    expect(feed.prices.has("bare")).toBe(false);
  });

  it("rejects a drifted shape instead of reading it as 'no prices'", () => {
    expect(parseVenicePrices({ models: [] }).ok).toBe(false);
    expect(parseVenicePrices({ data: [{ id: "x", model_spec: { pricing: { generation: { usd: "0.01" } } } }] }).ok).toBe(false);
    expect(parseVenicePrices(null).ok).toBe(false);
  });
});

describe("applyImageAutoCosts", () => {
  const cfg: ImageCatalogConfig = {
    credentials: {},
    catalog: [venice("lustify", "lustify-v8"), venice("wai", "wai-Illustrious"), runpod("rp", "lustify-v8")],
  };

  it("replaces cost AND price on a matching Venice row; price = ceil(cost × MARGIN_TARGET)", () => {
    const out = applyImageAutoCosts(cfg, { lustify: row("lustify-v8", 12_345) });
    const m = out.catalog.find((x) => x.id === "lustify");
    expect(m?.costMicroPerImage).toBe(12_345);
    expect(m?.priceMicroPerImage).toBe(Math.ceil(12_345 * MARGIN_TARGET));
    // untouched rows keep their YAML numbers
    expect(out.catalog.find((x) => x.id === "wai")?.priceMicroPerImage).toBe(30_000);
  });

  it("ignores a row observed for a different checkpoint (the model was repointed)", () => {
    const out = applyImageAutoCosts(cfg, { lustify: row("lustify-v7", 50_000) });
    expect(out.catalog.find((x) => x.id === "lustify")?.priceMicroPerImage).toBe(30_000);
  });

  it("never touches a non-Venice row, even with a matching id + checkpoint", () => {
    const out = applyImageAutoCosts(cfg, { rp: row("lustify-v8", 50_000) });
    expect(out.catalog.find((x) => x.id === "rp")?.priceMicroPerImage).toBe(30_000);
  });

  it("the price never sells under MARGIN_TARGET of the applied cost", () => {
    for (const c of [1, 3, 7, 4_600, 10_000, 33_333]) expect(imagePriceFor(c) / c).toBeGreaterThanOrEqual(MARGIN_TARGET);
  });
});
