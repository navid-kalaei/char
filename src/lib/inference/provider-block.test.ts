import { describe, expect, it } from "vitest";
import {
  managedProviderBlock,
  PrivateRoutingError,
  providerBlockFor,
  toOpenRouterProviderBlock,
} from "@/lib/inference/provider";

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
  it("uses the backend's routing when the caller has one", () => {
    expect(managedProviderBlock({ order: ["x"], allowFallbacks: false })).toEqual({ order: ["x"], allow_fallbacks: false });
  });

  it("no routing → the policy alone (no pin, no ceiling)", () => {
    expect(managedProviderBlock(undefined)).toEqual({
      sort: "latency",
      require_parameters: true,
      data_collection: "deny",
      allow_fallbacks: true,
    });
  });
});

// Private chats (private-encrypted-chats.md §5.3 "Model provider"): the ONE
// block computation buildModel sends and the fake-mode observer reports. A
// private block names ONLY strict zero-retention hosts, so the request itself
// cannot be served by a Safety-Retention host whatever the account setting.
describe("providerBlockFor — private turns", () => {
  const routing = { order: ["baseten/fp4"], ignore: ["together"], requireParameters: true, dataCollection: "deny" as const };

  it("adds zdr:true AND narrows `only` to the strict hosts (slugs)", () => {
    expect(providerBlockFor({ managed: true, routing, zdrOnly: ["baseten", "parasail/fp8"] })).toEqual({
      ...managedProviderBlock(routing),
      only: ["baseten", "parasail"],
      zdr: true,
    });
  });

  it("intersects with the routing's own `only` and drops its `ignore`", () => {
    const pinned = { only: ["baseten", "deepinfra"], ignore: ["parasail"] };
    expect(providerBlockFor({ managed: true, routing: pinned, zdrOnly: ["baseten", "parasail", "novita"] })?.only).toEqual(["baseten"]);
  });

  it("THROWS rather than send a private block that would admit any host", () => {
    // An empty `only` is omitted on the wire = every host.
    expect(() => providerBlockFor({ managed: true, routing, zdrOnly: [] })).toThrow(PrivateRoutingError);
    expect(() => providerBlockFor({ managed: true, routing: { only: ["deepinfra"] }, zdrOnly: ["baseten"] })).toThrow(PrivateRoutingError);
    expect(() => providerBlockFor({ managed: true, routing, zdrOnly: ["together"] })).toThrow(PrivateRoutingError);
  });

  it("a managed normal turn is unchanged (no zdr, no narrowing)", () => {
    const block = providerBlockFor({ managed: true, routing });
    expect(block).toEqual(managedProviderBlock(routing));
    expect(block && "zdr" in block).toBe(false);
    expect(block && "only" in block).toBe(false);
  });

  it("BYOK sends no block, private or not — never pin a user's own key", () => {
    expect(providerBlockFor({ zdrOnly: ["baseten"] })).toBeNull();
    expect(providerBlockFor(undefined)).toBeNull();
  });
});
