import { describe, expect, it } from "vitest";
import { MARGIN_TARGET, PRICE_CEILING_FACTOR, estimatePriceFor } from "@/lib/billing/margin-policy";
import {
  AUTO_COST_K,
  AUTO_COST_LOWER_AFTER_DAYS,
  AUTO_COST_LOWER_PCT,
  AUTO_COST_MAX_STEP_DOWN,
  AUTO_COST_RAISE_PCT,
  baselineCost,
  decideAutoCost,
} from "@/lib/inference/cost-auto";
import { bareSlug, costBasisFromRoster, deriveRouting, maxPriceFor, type HostEndpoint } from "@/lib/inference/routing-policy";

const DAY = 86_400_000;
const cur = { inputPerMillion: 1, outputPerMillion: 3 };
const now = new Date("2026-09-06T00:00:00Z");

describe("decideAutoCost — the asymmetric hysteresis", () => {
  it("no current cost → the first observation applies as-is", () => {
    expect(decideAutoCost(null, cur, null, now)).toEqual({ next: cur, pendingSince: null, action: "init" });
  });

  it("a rise beyond AUTO_COST_RAISE_PCT on EITHER leg applies immediately (never lowering the other leg)", () => {
    const d = decideAutoCost(cur, { inputPerMillion: 1, outputPerMillion: 3 * (1 + AUTO_COST_RAISE_PCT) + 0.01 }, null, now);
    expect(d.action).toBe("raise");
    expect(d.next).toEqual({ inputPerMillion: 1, outputPerMillion: expect.closeTo(3.31, 5) as number });
    expect(d.pendingSince).toBeNull();
    // A rise on one leg with a FALL on the other keeps the other leg where it was.
    const mixed = decideAutoCost(cur, { inputPerMillion: 0.5, outputPerMillion: 4 }, null, now);
    expect(mixed).toMatchObject({ action: "raise", next: { inputPerMillion: 1, outputPerMillion: 4 } });
  });

  it("within ±the band → hold, and a running lower clock resets", () => {
    const d = decideAutoCost(cur, { inputPerMillion: 1.05, outputPerMillion: 2.8 }, new Date(now.getTime() - 3 * DAY), now);
    expect(d).toEqual({ next: cur, pendingSince: null, action: "hold" });
  });

  it("a fall beyond AUTO_COST_LOWER_PCT starts the clock and applies nothing", () => {
    const low = { inputPerMillion: 0.5, outputPerMillion: 1.5 };
    expect(decideAutoCost(cur, low, null, now)).toEqual({ next: cur, pendingSince: now, action: "pending_lower" });
    const started = new Date(now.getTime() - (AUTO_COST_LOWER_AFTER_DAYS - 1) * DAY);
    expect(decideAutoCost(cur, low, started, now)).toEqual({ next: cur, pendingSince: started, action: "pending_lower" });
  });

  it("after AUTO_COST_LOWER_AFTER_DAYS it lowers, capped at AUTO_COST_MAX_STEP_DOWN per step, keeping the clock while still above", () => {
    const low = { inputPerMillion: 0.5, outputPerMillion: 1.5 };
    const started = new Date(now.getTime() - AUTO_COST_LOWER_AFTER_DAYS * DAY);
    const d = decideAutoCost(cur, low, started, now);
    expect(d.action).toBe("lower");
    expect(d.next.inputPerMillion).toBeCloseTo(1 - AUTO_COST_MAX_STEP_DOWN, 9);
    expect(d.next.outputPerMillion).toBeCloseTo(3 * (1 - AUTO_COST_MAX_STEP_DOWN), 9);
    expect(d.pendingSince).toEqual(now); // another step is due in 7 days
    // A small fall lands on the observation in one step and stops the clock.
    const near = { inputPerMillion: 0.85, outputPerMillion: 2.55 };
    expect(decideAutoCost(cur, near, started, now)).toEqual({ next: near, pendingSince: null, action: "lower" });
  });

  it("the thresholds are sane: lower-band ≥ raise-band, step cap below 1", () => {
    expect(AUTO_COST_LOWER_PCT).toBeGreaterThanOrEqual(AUTO_COST_RAISE_PCT);
    expect(AUTO_COST_MAX_STEP_DOWN).toBeGreaterThan(0);
    expect(AUTO_COST_MAX_STEP_DOWN).toBeLessThan(1);
    expect(AUTO_COST_K).toBeGreaterThanOrEqual(2);
  });
});

describe("baselineCost — the YAML price round-trips through the estimate formula", () => {
  it("every dime-multiple price re-prices to ITSELF from its stored 6-dp baseline (no rounding bump)", () => {
    for (const p of [0.2, 0.4, 0.5, 0.9, 1.2, 1.3, 2.3, 2.4, 4.8, 9, 18]) {
      const stored = baselineCost({ inputPerMillion: p, outputPerMillion: p });
      // numeric(12,6) keeps exactly what floor6 produced
      expect(Number(stored.inputPerMillion.toFixed(6))).toBe(stored.inputPerMillion);
      expect(estimatePriceFor(stored)).toEqual({ inputPerMillion: p, outputPerMillion: p });
    }
  });

  it("sits within 1e-6 of price ÷ MARGIN_TARGET, so the 10 % bands are unaffected", () => {
    const b = baselineCost({ inputPerMillion: 0.2, outputPerMillion: 0.6 });
    expect(0.2 / MARGIN_TARGET - b.inputPerMillion).toBeLessThan(1e-6);
    expect(b.inputPerMillion).toBeLessThanOrEqual(0.2 / MARGIN_TARGET);
  });
});

const host = (tag: string, prompt: number, completion: number, over: Partial<HostEndpoint> = {}): HostEndpoint => ({
  tag,
  slug: bareSlug(tag),
  providerName: tag,
  quantization: null,
  contextLength: 200_000,
  maxCompletionTokens: 32_000,
  supportedParameters: ["temperature", "top_p", "max_tokens", "stop"],
  price: { prompt: prompt * 0.5, completion: completion * 0.5 }, // a discount the basis must ignore
  listWorst: { prompt, completion },
  discount: 50,
  timeVarying: true,
  uptime30m: 100,
  uptime1d: 100,
  latencyP50Ms: 500,
  latencyP90Ms: 900,
  throughputP50: 40,
  ...over,
});

describe("costBasisFromRoster — the per-leg max of the k cheapest ELIGIBLE providers' undiscounted worst-slot rates", () => {
  const roster = [
    host("a", 0.8, 2.4),
    host("b", 1.0, 3.0),
    host("c", 1.5, 4.5),
    host("d", 2.0, 6.0),
    host("e", 0.1, 0.3, { supportedParameters: ["temperature", "max_tokens"] }), // cheapest, but no `stop`
  ];
  const model = { reasoning: false, contextWindow: 100_000 };

  it("skips ineligible hosts and reads the LIST price, not the discounted one", () => {
    const routing = deriveRouting({});
    const basis = costBasisFromRoster(roster, routing, { shape: "chat", model }, 3);
    expect(basis?.host.tag).toBe("c");
    expect(basis?.cost).toEqual({ inputPerMillion: 1.5, outputPerMillion: 4.5 });
    expect(basis?.k).toBe(3);
    expect(basis?.eligible.map((h) => h.tag)).not.toContain("e");
  });

  it("judges the roster WITHOUT the old ceiling — a stale-low estimate must not hide the market", () => {
    // An estimate of 1.5/4.5 puts the ceiling at 0.75/2.25: only `e` (ineligible) is under it.
    const routing = deriveRouting({ estimate: { inputPerMillion: 1.5, outputPerMillion: 4.5 } });
    expect(costBasisFromRoster(roster, routing, { shape: "chat", model }, 3)?.host.tag).toBe("c");
  });

  it("clamps k to the eligible count and returns null with none", () => {
    expect(costBasisFromRoster(roster.slice(0, 2), undefined, { shape: "chat", model }, 3)?.host.tag).toBe("b");
    expect(costBasisFromRoster([roster[4] as HostEndpoint], deriveRouting({}), { shape: "chat", model }, 3)).toBeNull();
  });

  it("the estimate it prices puts ≥ k hosts under the derived ceiling, by construction", () => {
    const basis = costBasisFromRoster(roster, deriveRouting({}), { shape: "chat", model }, AUTO_COST_K);
    const estimate = estimatePriceFor(basis?.cost ?? cur);
    const ceiling = maxPriceFor(estimate);
    expect(ceiling).toBeDefined();
    const under = roster.filter((h) => h.listWorst && h.listWorst.prompt <= (ceiling?.prompt ?? 0) && h.listWorst.completion <= (ceiling?.completion ?? 0));
    expect(under.length).toBeGreaterThanOrEqual(AUTO_COST_K);
    // and the identity the whole scheme rests on
    expect((ceiling?.prompt ?? 0) * MARGIN_TARGET).toBeCloseTo(estimate.inputPerMillion * PRICE_CEILING_FACTOR, 9);
  });

  it("≥ k distinct PROVIDERS clear BOTH legs — the char-deep-0813 roster that left Sail with no fallback (2026-10-25)", () => {
    // Ranked by input alone with per-endpoint counting, the basis was sail/fp4: the
    // "3 under the ceiling" were wafer (whose $5 output is over it) and two tags of
    // ONE provider, so a Sail 429 had nothing to fall back to.
    const real = [
      host("wafer/mxfp4", 0.25, 5),
      host("sail-research/us", 0.45, 0.8),
      host("sail-research/fp4", 0.45, 0.8),
      host("deepinfra/fp8", 1.3, 2.6),
      host("coreweave/fp8", 1.31, 3.96),
      host("parasail/fp8", 1.32, 3.96),
    ];
    const basis = costBasisFromRoster(real, deriveRouting({}), { shape: "chat", model }, AUTO_COST_K);
    const ceiling = maxPriceFor(estimatePriceFor(basis?.cost ?? cur));
    const under = new Set(
      real
        .filter((h) => h.listWorst && h.listWorst.prompt <= (ceiling?.prompt ?? 0) && h.listWorst.completion <= (ceiling?.completion ?? 0))
        .map((h) => h.slug)
    );
    expect(under.size).toBeGreaterThanOrEqual(AUTO_COST_K);
  });
});
