import { describe, expect, it } from "vitest";
import {
  COST_PLUS_DRIFT_HIGH,
  COST_PLUS_DRIFT_LOW,
  MARGIN_FLOOR,
  MARGIN_TARGET,
  MARGIN_WARN,
  MIN_ALERT_VOLUME_MICRO,
} from "@/lib/billing/margin-policy";
import {
  billingHeartbeatMessage,
  COST_PLUS_DRIFT_MIN_SHARE,
  DRIFT_REMEDY,
  findRealizedMarginRisks,
  MARGIN_REMEDY,
  MARGIN_WINDOW_DAYS,
  marginGroupKey,
  type MarginGroupRow,
} from "@/lib/billing/realized-margin-watch";

// The pure core of the daily sweep: every threshold case is a unit test with no
// DB. The SQL half (grouping keys, priced-debit subset) is exercised for real by
// scripts/billing-realized-margin-tests.ts (fragility rule 15).

function row(over: Partial<MarginGroupRow>): MarginGroupRow {
  return {
    product: "chat",
    model: "char-rp",
    revenueMicro: 10_000_000,
    costMicro: 4_000_000,
    debits: 100,
    costPlusDebits: 0,
    ...over,
  };
}

describe("findRealizedMarginRisks", () => {
  it("stays quiet on a healthy group (at/above the warn band)", () => {
    expect(findRealizedMarginRisks([row({})])).toEqual([]);
    // Exactly AT the warn band is healthy — the band is `< MARGIN_WARN`.
    expect(
      findRealizedMarginRisks([
        row({ revenueMicro: MARGIN_WARN * 4_000_000, costMicro: 4_000_000 }),
      ])
    ).toEqual([]);
  });

  it("flags thin below MARGIN_WARN and loss below MARGIN_FLOOR", () => {
    const thin = findRealizedMarginRisks([row({ revenueMicro: 6_000_000, costMicro: 4_000_000 })]);
    expect(thin).toHaveLength(1);
    expect(thin[0]?.severity).toBe("thin");
    expect(thin[0]?.ratio).toBeCloseTo(1.5);
    expect(thin[0]?.ratio).toBeLessThan(MARGIN_WARN);
    expect(thin[0]?.ratio).toBeGreaterThanOrEqual(MARGIN_FLOOR);

    const loss = findRealizedMarginRisks([row({ revenueMicro: 3_000_000, costMicro: 4_000_000 })]);
    expect(loss).toHaveLength(1);
    expect(loss[0]?.severity).toBe("loss");
    expect(loss[0]?.lossMicroPerDay).toBeCloseTo(1_000_000 / MARGIN_WINDOW_DAYS);
  });

  it("applies the volume floor to max(revenue, cost), never revenue alone", () => {
    // A product selling below cost accrues revenue slowly and LOSS quickly: a
    // revenue-only floor would hide exactly the worst mispricings the longest.
    const tinyBoth = row({ revenueMicro: 200_000, costMicro: 400_000 });
    expect(findRealizedMarginRisks([tinyBoth])).toEqual([]);

    const tinyRevenueBigLoss = row({
      revenueMicro: 200_000,
      costMicro: MIN_ALERT_VOLUME_MICRO,
    });
    const risks = findRealizedMarginRisks([tinyRevenueBigLoss]);
    expect(risks).toHaveLength(1);
    expect(risks[0]?.severity).toBe("loss");
  });

  it("skips a zero-cost group — a free backend is not a margin signal", () => {
    expect(
      findRealizedMarginRisks([row({ revenueMicro: 5_000_000, costMicro: 0 })])
    ).toEqual([]);
  });

  it("sorts worst first: losses before thins, then by ratio ascending", () => {
    const risks = findRealizedMarginRisks([
      row({ product: "chat", model: "a", revenueMicro: 7_000_000, costMicro: 4_000_000 }), // thin 1.75
      row({ product: "chat", model: "b", revenueMicro: 2_000_000, costMicro: 4_000_000 }), // loss 0.5
      row({ product: "chat", model: "c", revenueMicro: 3_000_000, costMicro: 4_000_000 }), // loss 0.75
    ]);
    expect(risks.map((r) => r.model)).toEqual(["b", "c", "a"]);
  });

  it("keys groups as product|model, with '-' for the model-less flat products", () => {
    const risks = findRealizedMarginRisks([
      row({ product: "creator_suggestion", model: null, revenueMicro: 1_000_000, costMicro: 2_000_000 }),
    ]);
    expect(risks[0]?.group).toBe("creator_suggestion|-");
    expect(marginGroupKey("chat", "char-rp")).toBe("chat|char-rp");
  });
});

describe("MARGIN_REMEDY", () => {
  it("points at the reprice runbook — the numbers are computed at act time", () => {
    expect(MARGIN_REMEDY).toContain("catalog:reprice");
    expect(MARGIN_REMEDY).toContain("price-drift.md");
  });
});

describe("billingHeartbeatMessage", () => {
  it("renders the routine Monday line from the tick's own results", () => {
    const msg = billingHeartbeatMessage({ ok: true, groups: 4, risks: [] }, 1_230_000);
    expect(msg).toContain("billing watch heartbeat");
    expect(msg).toContain("4 group(s) swept");
    expect(msg).toContain("0 below policy");
    expect(msg).toContain("$1.23");
  });

  it("says FAILED / unavailable rather than rendering an outage as zeros (rule 7)", () => {
    const msg = billingHeartbeatMessage({ ok: false, groups: 0, risks: [] }, null);
    expect(msg).toContain("sweep FAILED");
    expect(msg).toContain("unavailable");
    expect(msg).not.toContain("$0.00");
  });
});

describe("the cost-plus drift band (2026-09-06)", () => {
  // A group priced cost-plus off real provider costs must sit ON the target.
  // 100 debits, all cost-plus, cost $4 → revenue should be ≈ $12.
  const costPlus = (revenueMicro: number, share = 1) =>
    row({ revenueMicro, costMicro: 4_000_000, debits: 100, costPlusDebits: Math.round(100 * share) });

  it("stays quiet inside the band", () => {
    expect(findRealizedMarginRisks([costPlus(4_000_000 * MARGIN_TARGET)])).toEqual([]);
    expect(findRealizedMarginRisks([costPlus(4_000_000 * (MARGIN_TARGET - COST_PLUS_DRIFT_LOW))])).toEqual([]);
    expect(findRealizedMarginRisks([costPlus(4_000_000 * (MARGIN_TARGET + COST_PLUS_DRIFT_HIGH))])).toEqual([]);
  });

  it("flags drift below and above the band, with the drift remedy", () => {
    const low = findRealizedMarginRisks([costPlus(4_000_000 * (MARGIN_TARGET - COST_PLUS_DRIFT_LOW) - 1)]);
    expect(low).toHaveLength(1);
    expect(low[0]?.severity).toBe("drift");
    const high = findRealizedMarginRisks([costPlus(4_000_000 * (MARGIN_TARGET + COST_PLUS_DRIFT_HIGH) + 1)]);
    expect(high[0]?.severity).toBe("drift");
    expect(DRIFT_REMEDY).toContain("provider:survey");
  });

  it("never judges a FIXED-price group by the band — a 3.7× fixed model is healthy", () => {
    expect(findRealizedMarginRisks([row({ revenueMicro: 14_800_000, costMicro: 4_000_000, costPlusDebits: 0 })])).toEqual([]);
  });

  it("needs (nearly) all of the group to be cost-plus before applying the band", () => {
    const halfway = 4_000_000 * (MARGIN_TARGET + 1); // 4× — off the band
    expect(findRealizedMarginRisks([costPlus(halfway, COST_PLUS_DRIFT_MIN_SHARE - 0.05)])).toEqual([]);
    expect(findRealizedMarginRisks([costPlus(halfway, COST_PLUS_DRIFT_MIN_SHARE)])[0]?.severity).toBe("drift");
  });

  it("thin/loss win over drift — one fact, one alert", () => {
    const thin = findRealizedMarginRisks([costPlus(4_000_000 * (MARGIN_WARN - 0.1))]);
    expect(thin).toHaveLength(1);
    expect(thin[0]?.severity).toBe("thin");
    expect(MARGIN_TARGET - COST_PLUS_DRIFT_LOW).toBeGreaterThan(MARGIN_WARN);
    expect(MARGIN_FLOOR).toBeLessThan(MARGIN_WARN);
    expect(MIN_ALERT_VOLUME_MICRO).toBeGreaterThan(0);
  });

  it("sorts loss > thin > drift", () => {
    const risks = findRealizedMarginRisks([
      costPlus(4_000_000 * (MARGIN_TARGET + 1)),
      row({ product: "b", revenueMicro: 2_000_000, costMicro: 4_000_000 }),
      row({ product: "c", revenueMicro: 6_000_000, costMicro: 4_000_000 }),
    ]);
    expect(risks.map((r) => r.severity)).toEqual(["loss", "thin", "drift"]);
    expect(MARGIN_REMEDY).toContain("catalog:reprice");
  });
});
