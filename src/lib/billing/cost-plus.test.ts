import { beforeEach, describe, expect, it, vi } from "vitest";
import { COST_PLUS_COMMISSION_PERCENT, MARGIN_TARGET, PRICE_CEILING_FACTOR } from "@/lib/billing/margin-policy";
import { maxPriceFor } from "@/lib/inference/routing-policy";
import {
  costPlusCappedMicro,
  costPlusChargeMicro,
  managedCappedChargeMicro,
  managedChargeMicro,
  managedReserveMicro,
  reserveCeilingMicro,
} from "@/lib/billing/cost-plus";
import { MICRO_PER_USD, quoteFromTokensPriceMicro, quoteMaxFromPriceMicro, reserveMicro } from "@/lib/billing/usage-pricing";

// Mocked so the anomaly path is observable without Sentry/Discord — the seam
// under test is the arithmetic and WHICH alert fires, not the transport.
const alert = vi.fn();
vi.mock("@/lib/report-error", () => ({ alertPaymentAnomaly: (...args: unknown[]) => alert(...args) }));

const price = { inputPerMillion: 4, outputPerMillion: 11.9 }; // char-deep-0813's estimate
const tokens = { promptTokens: 8_000, completionTokens: 400 };

describe("costPlusChargeMicro (pure)", () => {
  it("charges the provider's cost × MARGIN_TARGET when under the ceiling", () => {
    // A $0.01 turn → $0.03 → 30_000 µUSD; the estimate for these tokens is
    // 8000×4/1e6 + 400×11.9/1e6 = $0.03676 → ceiling $0.05514, so no clamp.
    const c = costPlusChargeMicro({ providerCostUsd: 0.01, price, ...tokens });
    expect(c).toEqual({ costMicro: Math.round(0.01 * MARGIN_TARGET * MICRO_PER_USD), basis: "provider_cost" });
    expect(1 + COST_PLUS_COMMISSION_PERCENT / 100).toBeCloseTo(MARGIN_TARGET, 12);
  });

  it("clamps at PRICE_CEILING_FACTOR × the estimate, rounded UP", () => {
    const estimateCeil = quoteMaxFromPriceMicro(price, tokens.promptTokens, tokens.completionTokens).costMicro;
    const ceiling = Math.ceil(estimateCeil * PRICE_CEILING_FACTOR);
    const c = costPlusChargeMicro({ providerCostUsd: 0.05, price, ...tokens }); // $0.15 uncapped
    expect(c).toEqual({ costMicro: ceiling, basis: "ceiling" });
    expect(ceiling).toBeGreaterThanOrEqual(estimateCeil * PRICE_CEILING_FACTOR);
  });

  it("a host that passed max_price can never be clamped (the ceiling identity)", () => {
    // max_price is per token; a host AT the ceiling price bills exactly
    // tokens × max_price, and × MARGIN_TARGET lands on the estimate × factor.
    const mp = maxPriceFor(price);
    if (!mp) throw new Error("no max_price");
    const atCeilingUsd = (tokens.promptTokens * mp.prompt + tokens.completionTokens * mp.completion) / 1e6;
    const c = costPlusChargeMicro({ providerCostUsd: atCeilingUsd, price, ...tokens });
    expect(c.basis).toBe("provider_cost");
    // …and one µUSD over it is clamped.
    const over = costPlusChargeMicro({ providerCostUsd: atCeilingUsd * 1.001, price, ...tokens });
    expect(over.basis).toBe("ceiling");
  });

  it("null OR zero provider cost → the estimate (a $0 on a paid model is a glitch, not a free turn)", () => {
    const estimate = quoteFromTokensPriceMicro(price, tokens.promptTokens, tokens.completionTokens).costMicro;
    expect(costPlusChargeMicro({ providerCostUsd: null, price, ...tokens })).toEqual({ costMicro: estimate, basis: "estimate" });
    expect(costPlusChargeMicro({ providerCostUsd: 0, price, ...tokens })).toEqual({ costMicro: estimate, basis: "estimate" });
  });
});

describe("reserveCeilingMicro (pure)", () => {
  it("is the padded branded reserve × the ceiling factor, rounded up", () => {
    const base = reserveMicro(price, 8_000, 1_200);
    expect(reserveCeilingMicro(price, 8_000, 1_200)).toBe(Math.ceil(base * PRICE_CEILING_FACTOR));
  });

  it("covers the clamped charge whenever the real tokens stay within the pad", () => {
    // Hold sized on an estimate of 8000/1200; the provider bills 10% more
    // tokens at the ceiling price → still under the hold.
    const hold = reserveCeilingMicro(price, 8_000, 1_200);
    const mp = maxPriceFor(price);
    if (!mp) throw new Error("no max_price");
    const billedUsd = (8_800 * mp.prompt + 1_320 * mp.completion) / 1e6;
    const charge = costPlusChargeMicro({ providerCostUsd: billedUsd, price, promptTokens: 8_800, completionTokens: 1_320 });
    expect(charge.costMicro).toBeLessThanOrEqual(hold);
  });
});

describe("managedChargeMicro / managedReserveMicro", () => {
  beforeEach(() => alert.mockClear());

  it("provider cost × target, hold widened to the ceiling, no alert on the normal path", () => {
    const c = managedChargeMicro({ providerCostUsd: 0.01, price, ...tokens, model: "m", scope: "chat" });
    expect(c.basis).toBe("provider_cost");
    expect(alert).not.toHaveBeenCalled();
    expect(managedReserveMicro(price, 8_000, 1_200)).toBe(reserveCeilingMicro(price, 8_000, 1_200));
    expect(managedReserveMicro(price, 8_000, 1_200)).toBeGreaterThan(reserveMicro(price, 8_000, 1_200));
  });

  it("a missing provider cost charges the estimate and raises the per-model anomaly", () => {
    const c = managedChargeMicro({ providerCostUsd: null, price, ...tokens, model: "char-x", scope: "task:studio_turn" });
    expect(c.basis).toBe("estimate");
    expect(alert).toHaveBeenCalledWith("cost-plus-margin-no-provider-cost", expect.objectContaining({ model: "char-x", scope: "task:studio_turn" }));
  });

  it("the clamp is informational — charged at the ceiling, alerted with the uncapped figure", () => {
    const c = managedChargeMicro({ providerCostUsd: 1, price, ...tokens, model: "char-x", scope: "chat" });
    expect(c.basis).toBe("ceiling");
    expect(alert).toHaveBeenCalledWith(
      "cost-plus-margin-clamped",
      expect.objectContaining({ model: "char-x", chargedMicro: c.costMicro, uncappedMicro: Math.round(1 * MARGIN_TARGET * MICRO_PER_USD) })
    );
  });
});

describe("costPlusCappedMicro / managedCappedChargeMicro (the flat-hold job: character build)", () => {
  beforeEach(() => alert.mockClear());
  const job = { model: "creator:build", scope: "creator.build" };

  it("summed provider cost × target when under the cap — the same multiplier as the per-token seam, no alert", () => {
    const c = managedCappedChargeMicro({ providerCostMicro: 26_000, known: true, capMicro: 120_000, ...job });
    expect(c).toEqual({ costMicro: Math.round(26_000 * MARGIN_TARGET), basis: "provider_cost" });
    expect(c.costMicro).toBe(costPlusChargeMicro({ providerCostUsd: 26_000 / MICRO_PER_USD, price, promptTokens: 1e6, completionTokens: 1e6 }).costMicro);
    expect(alert).not.toHaveBeenCalled();
  });

  it("never exceeds the cap — settleTurn does not clamp, so the seam must — and the settle twin alerts", () => {
    const pure = costPlusCappedMicro({ providerCostMicro: 50_000, known: true, capMicro: 120_000 });
    expect(pure).toEqual({ costMicro: 120_000, basis: "ceiling" });
    expect(alert).not.toHaveBeenCalled(); // the per-section anchor path is silent
    const c = managedCappedChargeMicro({ providerCostMicro: 50_000, known: true, capMicro: 120_000, ...job });
    expect(c).toEqual(pure);
    expect(alert).toHaveBeenCalledWith(
      "cost-plus-margin-clamped",
      expect.objectContaining({ ...job, chargedMicro: 120_000, uncappedMicro: Math.round(50_000 * MARGIN_TARGET) })
    );
  });

  it("a price-table fallback in the sum is charged but recorded as an estimate", () => {
    const c = managedCappedChargeMicro({ providerCostMicro: 10_000, known: false, capMicro: 120_000, ...job });
    expect(c).toEqual({ costMicro: Math.round(10_000 * MARGIN_TARGET), basis: "estimate" });
    expect(alert).toHaveBeenCalledWith("cost-plus-margin-no-provider-cost", expect.objectContaining(job));
  });

  it("nothing landed → nothing charged", () => {
    expect(costPlusCappedMicro({ providerCostMicro: 0, known: true, capMicro: 120_000 }).costMicro).toBe(0);
  });
});
