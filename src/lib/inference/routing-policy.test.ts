import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MARGIN_TARGET, PRICE_CEILING_FACTOR } from "@/lib/billing/margin-policy";
import {
  REQUEST_PARAMS_BY_SHAPE,
  bareSlug,
  deadPins,
  deriveRouting,
  eligibleHosts,
  maxPriceFor,
  requestParamsFor,
  type HostEndpoint,
} from "@/lib/inference/routing-policy";

const estimate = { inputPerMillion: 4, outputPerMillion: 11.9 };

describe("deriveRouting — the flag", () => {
  it("off + nothing declared → undefined (caller keeps the legacy global pin)", () => {
    expect(deriveRouting({ enabled: false })).toBeUndefined();
  });

  it("off + declared → declared, byte for byte (today's behaviour)", () => {
    const declared = { order: ["baseten/fp4"], ignore: ["together"] };
    expect(deriveRouting({ enabled: false, declared, estimate })).toEqual(declared);
  });

  it("on + nothing declared → the policy alone", () => {
    expect(deriveRouting({ enabled: true })).toEqual({
      sort: "latency",
      requireParameters: true,
      dataCollection: "deny",
    });
  });
});

describe("deriveRouting — policy application", () => {
  it("a pinned order sends NO sort (order beats sort, measured 2026-09-06)", () => {
    const r = deriveRouting({ enabled: true, declared: { order: ["baseten/fp4", "sail-research/fp4"] } });
    expect(r?.order).toEqual(["baseten/fp4", "sail-research/fp4"]);
    expect(r?.sort).toBeUndefined();
  });

  it("declared overrides win over the policy defaults", () => {
    const r = deriveRouting({ enabled: true, declared: { sort: "throughput", requireParameters: false, dataCollection: "allow" } });
    expect(r).toMatchObject({ sort: "throughput", requireParameters: false, dataCollection: "allow" });
  });

  it("derives max_price from the ESTIMATE so MARGIN_TARGET × max_price == estimate × ceiling", () => {
    const r = deriveRouting({ enabled: true, estimate });
    expect(r?.maxPrice).toBeDefined();
    expect(MARGIN_TARGET * (r?.maxPrice?.prompt ?? 0)).toBeCloseTo(estimate.inputPerMillion * PRICE_CEILING_FACTOR, 5);
    expect(MARGIN_TARGET * (r?.maxPrice?.completion ?? 0)).toBeCloseTo(estimate.outputPerMillion * PRICE_CEILING_FACTOR, 5);
  });

  it("sends no ceiling for a free or unknown estimate", () => {
    expect(maxPriceFor(undefined)).toBeUndefined();
    expect(maxPriceFor({ inputPerMillion: 0, outputPerMillion: 1 })).toBeUndefined();
    expect(deriveRouting({ enabled: true, estimate: { inputPerMillion: 0, outputPerMillion: 0 } })?.maxPrice).toBeUndefined();
  });

  it("never lets a YAML-authored maxPrice through — it is derived only", () => {
    // OpenRouterProviderPrefs has no maxPrice; a stray one on a loosely-typed
    // object is replaced by the derivation (or dropped when there is no estimate).
    const declared = { maxPrice: { prompt: 999, completion: 999 } } as never;
    expect(deriveRouting({ enabled: true, declared })?.maxPrice).toBeUndefined();
    expect(deriveRouting({ enabled: true, declared, estimate })?.maxPrice?.prompt).toBeLessThan(999);
  });
});

describe("deriveRouting — quarantines", () => {
  it("merges quarantined hosts into ignore as bare slugs, deduped", () => {
    const r = deriveRouting({ enabled: true, declared: { ignore: ["together"] }, quarantined: ["gmicloud/bf16", "together/fp8", "gmicloud"] });
    expect(r?.ignore).toEqual(["together", "gmicloud"]);
  });

  it("never quarantines a host the operator PINNED", () => {
    const r = deriveRouting({ enabled: true, declared: { order: ["baseten/fp4"], only: ["parasail"] }, quarantined: ["baseten", "parasail/fp8", "novita"] });
    expect(r?.ignore).toEqual(["novita"]);
  });

  it("omits ignore entirely when nothing is denied", () => {
    expect(deriveRouting({ enabled: true, declared: { order: ["x"] }, quarantined: [] })).not.toHaveProperty("ignore");
  });
});

const host = (tag: string, over: Partial<HostEndpoint> = {}): HostEndpoint => ({
  tag,
  slug: bareSlug(tag),
  providerName: tag,
  quantization: null,
  contextLength: 1_048_576,
  maxCompletionTokens: 262_144,
  supportedParameters: ["temperature", "top_p", "max_tokens", "stop", "reasoning", "structured_outputs"],
  price: { prompt: 1.32, completion: 3.96 },
  listWorst: { prompt: 1.32, completion: 3.96 },
  discount: 0,
  timeVarying: false,
  uptime30m: 100,
  uptime1d: 100,
  latencyP50Ms: 500,
  latencyP90Ms: 1000,
  throughputP50: 50,
  ...over,
});

describe("eligibleHosts", () => {
  const model = { reasoning: true, contextWindow: 1_000_000 };
  const roster = [
    host("baseten/fp4"),
    host("digitalocean", { supportedParameters: ["temperature", "top_p", "max_tokens", "reasoning"] }), // no stop
    host("deepinfra/fp8", { maxCompletionTokens: 16_384 }),
    host("phala", { price: { prompt: 1.45, completion: 4.36 } }),
    host("together", { contextLength: 512_000 }),
  ];

  it("with no routing at all, only the model's own context window narrows the set", () => {
    const { eligible, reasons } = eligibleHosts(roster, undefined, { shape: "chat", model });
    // require_parameters defaults ON in the policy but is only sent when routing
    // says so — with `undefined` routing nothing is required.
    expect(eligible.map((h) => h.tag)).toEqual(["baseten/fp4", "digitalocean", "deepinfra/fp8", "phala"]);
    expect(reasons.get("together")).toEqual(["context_too_small"]);
  });

  it("require_parameters holds a host to the shape's parameter list", () => {
    const routing = deriveRouting({ enabled: true, estimate: { inputPerMillion: 4, outputPerMillion: 12 } });
    const { eligible, reasons } = eligibleHosts(roster, routing, { shape: "chat", model });
    expect(eligible.map((h) => h.tag)).toEqual(["baseten/fp4", "deepinfra/fp8", "phala"]);
    expect(reasons.get("digitalocean")).toEqual(["missing_parameter"]);
  });

  it("a non-reasoning model is never held to `reasoning`", () => {
    const routing = deriveRouting({ enabled: true });
    const noReasoning = [host("a", { supportedParameters: ["temperature", "top_p", "max_tokens", "stop"] })];
    expect(eligibleHosts(noReasoning, routing, { shape: "chat", model: { reasoning: false } }).eligible).toHaveLength(1);
    expect(eligibleHosts(noReasoning, routing, { shape: "chat", model: { reasoning: true } }).eligible).toHaveLength(0);
  });

  it("max_price excludes a host whose WORST-slot price is over the ceiling", () => {
    // estimate 4/11.9 → cost basis 1.333/3.967 → ceiling 2.0/5.95: phala (1.45/4.36) fits…
    let routing = deriveRouting({ enabled: true, estimate });
    expect(eligibleHosts(roster, routing, { shape: "chat", model }).eligible.some((h) => h.tag === "phala")).toBe(true);
    // …until the estimate drops to 2.5/7.5 → ceiling 1.25/3.75: everything at 1.32 falls out.
    routing = deriveRouting({ enabled: true, estimate: { inputPerMillion: 2.5, outputPerMillion: 7.5 } });
    const { eligible, reasons } = eligibleHosts(roster, routing, { shape: "chat", model });
    expect(eligible).toHaveLength(0);
    expect(reasons.get("baseten/fp4")).toContain("over_max_price");
  });

  it("a closed order (allowFallbacks:false) narrows to the named hosts, tag OR slug", () => {
    const routing = deriveRouting({ enabled: true, declared: { order: ["baseten/fp4", "deepinfra"], allowFallbacks: false } });
    const { eligible, reasons } = eligibleHosts(roster, routing, { shape: "text_task", model });
    expect(eligible.map((h) => h.tag)).toEqual(["baseten/fp4", "deepinfra/fp8"]);
    expect(reasons.get("phala")).toEqual(["not_in_order"]);
  });

  it("an open order (fallbacks on) does not narrow — order is a preference", () => {
    const routing = deriveRouting({ enabled: true, declared: { order: ["baseten/fp4"] } });
    expect(eligibleHosts(roster, routing, { shape: "text_task", model }).eligible).toHaveLength(4);
  });

  it("`only` is an allowlist and `ignore` a denylist, both by slug", () => {
    const routing = deriveRouting({ enabled: true, declared: { only: ["baseten", "phala"], ignore: ["phala/fp8"] } });
    expect(eligibleHosts(roster, routing, { shape: "text_task", model }).eligible.map((h) => h.tag)).toEqual(["baseten/fp4"]);
  });

  it("structured shape needs structured_outputs", () => {
    const routing = deriveRouting({ enabled: true });
    const r = [host("a"), host("b", { supportedParameters: ["temperature", "max_tokens", "reasoning"] })];
    expect(eligibleHosts(r, routing, { shape: "structured", model }).eligible.map((h) => h.tag)).toEqual(["a"]);
  });
});

describe("deadPins", () => {
  it("names order/only entries that are not endpoints, tolerating tag-vs-slug", () => {
    const roster = [host("deepinfra/fp4"), host("ambient/fp8")];
    expect(deadPins(roster, { order: ["sail-research", "deepinfra", "ambient/fp8"], only: ["nope"] })).toEqual(["sail-research", "nope"]);
    expect(deadPins(roster, undefined)).toEqual([]);
  });
});

describe("REQUEST_PARAMS_BY_SHAPE drift guard", () => {
  // The list mirrors what provider.ts sends through the AI SDK. If a wire
  // parameter is added or dropped there, this fails until the mirror moves.
  const src = readFileSync(resolve(__dirname, "provider.ts"), "utf8");
  const sdkName: Record<string, string> = {
    temperature: "temperature:",
    top_p: "topP:",
    max_tokens: "maxOutputTokens:",
    stop: "stopSequences:",
    reasoning: "reasoning:",
    structured_outputs: "generateObject(",
  };

  it("every listed parameter is something provider.ts actually sends", () => {
    const listed = new Set([...Object.values(REQUEST_PARAMS_BY_SHAPE).flat(), "reasoning"]);
    for (const p of listed) {
      expect(sdkName[p], `no SDK mapping for "${p}"`).toBeDefined();
      expect(src.includes(sdkName[p] ?? "\0"), `provider.ts no longer sends ${p}`).toBe(true);
    }
  });

  it("penalties are omitted at zero, so they are not a required parameter", () => {
    expect(REQUEST_PARAMS_BY_SHAPE.chat).not.toContain("frequency_penalty");
    expect(src).toMatch(/frequency_penalty\s*\?/);
  });

  it("reasoning is appended only for a reasoning model", () => {
    expect(requestParamsFor("chat", { reasoning: true })).toContain("reasoning");
    expect(requestParamsFor("chat", { reasoning: false })).not.toContain("reasoning");
  });
});
