import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { costPlusChargeMicro } from "@/lib/billing/cost-plus";
import { MARGIN_TARGET } from "@/lib/billing/margin-policy";

// Drift guard for cast-page audit B13 (2026-09-17). A dealt suggestion card used
// to be charged a flat 2,100 µUSD literal calibrated on a 546-token prompt. The
// prompt grew to ~2,375 tokens, host routing spread the per-card cost 4.8×, and
// a card served by the dearest host (2,650 µUSD) lost money. Cards are charged
// cost-plus now; these checks fail if a flat per-card price comes back.

const SRC = join(__dirname, "..", "..");
const read = (rel: string) => readFileSync(join(SRC, rel), "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name) && !name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

describe("a dealt suggestion is charged cost-plus, never a flat price", () => {
  it("no module declares a per-suggestion price constant", () => {
    const offenders = walk(SRC).filter((f) =>
      /\bSUGGESTION_(PRICE|COST)S?_MICRO\b|flatPerCardMicro/.test(readFileSync(f, "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it("the dealer settles every card through managedChargeMicro", () => {
    const deal = read("lib/characters/creator-deal.ts");
    expect(deal).toContain("managedChargeMicro(");
    expect(deal).not.toContain("quoteFromTokensPriceMicro");
    const settled = [...deal.matchAll(/actualCostMicro:\s*([^,\n]+)/g)].map((m) => m[1]);
    // recordSettleInputs + settleTurn, both from the cost-plus charge.
    expect(settled).toEqual(["charge.costMicro", "charge.costMicro"]);
  });

  it("the dealer's holds and the buttons' estimate share one quote", () => {
    expect(read("lib/characters/creator-deal.ts")).toContain("maxCostMicro: quote.holdMicro");
    expect(read("lib/characters/creator-store.ts")).toContain("quote.estimateMicro");
  });

  it("the audit's losing card now clears the house margin", () => {
    // Deal 6bc8993a, card 2qpekbs9rspa: glm-5.2 on Alibaba, 2385 + 114 tokens,
    // $0.00265 provider-reported, charged 2,100 under the flat price.
    const charge = costPlusChargeMicro({
      providerCostUsd: 0.00265,
      price: { inputPerMillion: 3.6, outputPerMillion: 12 },
      promptTokens: 2385,
      completionTokens: 114,
    });
    expect(charge.basis).toBe("provider_cost");
    expect(charge.costMicro).toBeGreaterThanOrEqual(2650 * MARGIN_TARGET);
  });
});
