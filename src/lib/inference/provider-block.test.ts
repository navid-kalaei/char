import { afterEach, describe, expect, it } from "vitest";
import { MANAGED_PROVIDER_ORDER, managedProviderBlock, toOpenRouterProviderBlock } from "@/lib/inference/provider";

// The catalog's routing → the wire `provider` block. Before this test the
// mapping lived inline in buildModel and nothing asserted that a catalog
// `ignore` really became a wire `ignore` (2026-09-06 review).

describe("toOpenRouterProviderBlock", () => {
  it("maps every routing field to its OpenRouter name and nothing else", () => {
    expect(
      toOpenRouterProviderBlock({
        order: ["baseten/fp4", "sail-research/fp4"],
        only: ["baseten"],
        ignore: ["together"],
        quantizations: ["fp8"],
        sort: "latency",
        requireParameters: true,
        dataCollection: "deny",
        zdr: true,
        maxPrice: { prompt: 2, completion: 5.95 },
        allowFallbacks: false,
      })
    ).toEqual({
      order: ["baseten/fp4", "sail-research/fp4"],
      only: ["baseten"],
      ignore: ["together"],
      quantizations: ["fp8"],
      sort: "latency",
      require_parameters: true,
      data_collection: "deny",
      zdr: true,
      max_price: { prompt: 2, completion: 5.95 },
      allow_fallbacks: false,
    });
  });

  it("omits absent and EMPTY lists, and defaults allow_fallbacks to true", () => {
    expect(toOpenRouterProviderBlock({ order: [], ignore: undefined })).toEqual({ allow_fallbacks: true });
    expect(toOpenRouterProviderBlock({ requireParameters: false })).toEqual({ require_parameters: false, allow_fallbacks: true });
  });

  it("copies max_price rather than aliasing the routing object", () => {
    const routing = { maxPrice: { prompt: 1, completion: 2 } };
    const block = toOpenRouterProviderBlock(routing);
    if (!block.max_price) throw new Error("max_price missing");
    block.max_price.prompt = 99;
    expect(routing.maxPrice.prompt).toBe(1);
  });
});

describe("managedProviderBlock", () => {
  const original = process.env.CHAR_ROUTING_POLICY;
  afterEach(() => {
    if (original === undefined) delete process.env.CHAR_ROUTING_POLICY;
    else process.env.CHAR_ROUTING_POLICY = original;
  });

  it("uses the backend's routing when the caller has one", () => {
    expect(managedProviderBlock({ order: ["x"], allowFallbacks: false })).toEqual({ order: ["x"], allow_fallbacks: false });
  });

  it("policy OFF + no routing → the legacy global host pin, fallbacks on", () => {
    delete process.env.CHAR_ROUTING_POLICY;
    expect(managedProviderBlock(undefined)).toEqual({ order: [...MANAGED_PROVIDER_ORDER], allow_fallbacks: true });
  });

  it("policy ON + no routing → the policy alone (no pin, no ceiling)", () => {
    process.env.CHAR_ROUTING_POLICY = "1";
    expect(managedProviderBlock(undefined)).toEqual({
      sort: "latency",
      require_parameters: true,
      data_collection: "deny",
      allow_fallbacks: true,
    });
  });
});
