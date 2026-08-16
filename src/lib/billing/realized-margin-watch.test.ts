import { describe, expect, it } from "vitest";
import {
  breakerDecision,
  breakerWhy,
  findRealizedMarginRisks,
  marginGroupKey,
  remedyFor,
  type MarginGroupRow,
  type MarginWindow,
  type RealizedMarginRisk,
} from "@/lib/billing/realized-margin-watch";
import {
  BREAKER_LOSS_FLOOR_MICRO_PER_DAY,
  MARGIN_FLOOR,
  MARGIN_WARN,
  MIN_ALERT_VOLUME_MICRO,
} from "@/lib/billing/margin-policy";
import type { CharConfig, CharModel } from "@/lib/billing/char-catalog";

// Threshold logic only — the aggregation SQL is EXECUTED against real Postgres
// in scripts/billing-realized-margin-tests.ts (fragility rule 15: tsc cannot
// validate a raw SQL fragment; only running it can).

const $ = (dollars: number): number => Math.round(dollars * 1_000_000);

/** A group row at an exact revenue/cost ratio, comfortably over the volume floor. */
function row(over: Partial<MarginGroupRow> & { window: MarginWindow; ratio?: number }): MarginGroupRow {
  const costMicro = over.costMicro ?? $(10);
  const { ratio, ...rest } = over;
  return {
    product: "chat",
    model: "char-glm",
    revenueMicro: ratio == null ? (over.revenueMicro ?? $(20)) : Math.round(costMicro * ratio),
    costMicro,
    promoFundedMicro: 0,
    debits: 100,
    estimatedDebits: 0,
    ...rest,
  };
}

/** The single risk a fixture is expected to produce. Throws rather than
 *  returning null, so a case that silently stops flagging fails loudly here
 *  instead of passing an `undefined` through every assertion. */
const only = (rows: MarginGroupRow[]): RealizedMarginRisk => {
  const risk = findRealizedMarginRisks(rows)[0];
  if (!risk) throw new Error("fixture produced no risk");
  return risk;
};

describe("severity", () => {
  it("flags an underwater group as a loss", () => {
    const risk = only([row({ window: "7d", ratio: 0.8 }), row({ window: "1d", ratio: 0.8 })]);
    expect(risk?.severity).toBe("loss");
    expect(risk?.driver.ratio).toBeCloseTo(0.8);
    expect(risk?.group).toBe(marginGroupKey("chat", "char-glm"));
  });

  it("flags an eroding-but-profitable group as thin", () => {
    const risk = only([row({ window: "7d", ratio: 1.3 }), row({ window: "1d", ratio: 1.3 })]);
    expect(risk?.severity).toBe("thin");
  });

  it("says nothing about a healthy group", () => {
    expect(findRealizedMarginRisks([row({ window: "7d", ratio: 2.2 }), row({ window: "1d", ratio: 2.2 })])).toEqual([]);
  });

  it("says nothing about a group with no recorded cost (nothing to lose)", () => {
    // Infinity is not a margin signal — a free backend must not read as healthy
    // OR as a loss.
    expect(findRealizedMarginRisks([row({ window: "7d", costMicro: 0, revenueMicro: $(5) })])).toEqual([]);
  });

  it("reports at most ONE risk per group (N5: once per scope+group per run)", () => {
    // 7d thin AND 1d loss must not produce two Discord messages for one model.
    const risks = findRealizedMarginRisks([
      row({ window: "7d", ratio: 1.3 }),
      row({ window: "1d", ratio: 0.7, costMicro: $(3) }),
    ]);
    expect(risks).toHaveLength(1);
    expect(risks[0]?.severity).toBe("loss");
  });
});

describe("volume floor (R8)", () => {
  it("ignores a badly-underwater group that is below the floor on BOTH legs", () => {
    // Principle 4: an alert that pages on three cheap turns un-fixes G1.
    const tiny = { costMicro: $(0.4), debits: 3 };
    expect(
      findRealizedMarginRisks([
        row({ window: "7d", ratio: 0.5, ...tiny }),
        row({ window: "1d", ratio: 0.5, ...tiny }),
      ])
    ).toEqual([]);
  });

  it("floors on max(revenue, cost), not on revenue alone", () => {
    // The R8 case: selling at 20% of cost accrues revenue slowly and LOSS
    // quickly, so a revenue-denominated floor hides the worst mispricing the
    // longest. Revenue here is under the floor; cost is well over it.
    const risk = only([
      row({ window: "7d", costMicro: $(9), revenueMicro: Math.round(MIN_ALERT_VOLUME_MICRO * 0.8) }),
    ]);
    expect(risk?.severity).toBe("loss");
    expect(risk?.driver.revenueMicro).toBeLessThan(MIN_ALERT_VOLUME_MICRO);
  });

  it("applies the floor per window, so a quiet day can't fire on the week's volume", () => {
    // R3 amendment: the 1-day leg gets the SAME floor over ITS OWN window.
    const risks = findRealizedMarginRisks([
      row({ window: "7d", ratio: 2.2 }),
      row({ window: "1d", ratio: 0.4, costMicro: $(0.3), debits: 2 }),
    ]);
    expect(risks).toEqual([]);
  });
});

describe("two windows (R3 — time to detect)", () => {
  it("catches a step change on the 1-day leg while the 7-day is still healthy", () => {
    // A provider reprice needs ~3 days of bad data to drag a 7-day blended
    // ratio under the warn band. The 1-day leg sees it in ~24h.
    const risk = only([
      row({ window: "7d", ratio: 1.7 }),
      row({ window: "1d", ratio: 0.84, costMicro: $(2) }),
    ]);
    expect(risk?.severity).toBe("loss");
    expect(risk?.driver.window).toBe("1d");
    // Both windows ride along in the payload so a human can see the shape.
    expect(risk?.windows.map((w) => w.window)).toEqual(["7d", "1d"]);
    expect(risk?.windows[0]?.ratio).toBeCloseTo(1.7);
  });

  it("prefers the stable 7-day leg when both breach at the same severity", () => {
    const risk = only([row({ window: "7d", ratio: 1.2 }), row({ window: "1d", ratio: 1.4, costMicro: $(2) })]);
    expect(risk?.driver.window).toBe("7d");
  });

  it("still judges a group that only has one window of data", () => {
    const risk = only([row({ window: "7d", ratio: 0.9 })]);
    expect(risk?.severity).toBe("loss");
    expect(risk?.windows).toHaveLength(1);
  });
});

describe("promo funding (R1 / N3)", () => {
  it("drives severity off the BLENDED ratio, not the cash one", () => {
    // A fully promo-funded week nets $0 cash, but the wallet was still debited
    // at the branded price — so blended is what detects a provider reprice
    // mid-campaign. Enforcing on cash would trip on every campaign.
    const risks = findRealizedMarginRisks([
      row({ window: "7d", ratio: 2.2, promoFundedMicro: $(22) }),
      row({ window: "1d", ratio: 2.2, promoFundedMicro: $(22) }),
    ]);
    expect(risks).toEqual([]);
  });

  it("REPORTS the cash ratio and the promo fraction beside the blended one", () => {
    const risk = only([row({ window: "7d", ratio: 0.9, promoFundedMicro: $(4.5) })]);
    expect(risk?.driver.ratio).toBeCloseTo(0.9);
    expect(risk?.driver.cashRatio).toBeCloseTo(0.45);
    expect(risk?.driver.promoFraction).toBeCloseTo(0.5);
  });
});

describe("payload context", () => {
  it("reports the estimated-COGS fraction so an alert built on guesses is discountable", () => {
    const risk = only([row({ window: "7d", ratio: 0.8, debits: 40, estimatedDebits: 40 })]);
    expect(risk?.driver.estimatedFraction).toBe(1);
    // It still alerts: an estimated loss is a loss until someone checks.
    expect(risk?.severity).toBe("loss");
  });

  it("reports loss per DAY over the window it was measured on", () => {
    // The input R2's breaker compares against BREAKER_LOSS_FLOOR_MICRO_PER_DAY —
    // a 7-day total must not be read as a daily rate.
    const risk = only([row({ window: "7d", costMicro: $(14), revenueMicro: $(7) })]);
    expect(risk?.driver.lossMicroPerDay).toBeCloseTo($(1));
  });

  it("carries no remedy until the sweep attaches one", () => {
    expect(only([row({ window: "7d", ratio: 0.8 })]).remedy).toBeNull();
  });
});

describe("grouping (N8)", () => {
  it("groups a creator product by kind alone — those rows carry no model key", () => {
    const risk = only([
      row({ window: "7d", product: "creator_suggestion", model: null, ratio: 0.8 }),
    ]);
    expect(risk?.model).toBeNull();
    expect(risk?.product).toBe("creator_suggestion");
    expect(risk?.group).toBe("creator_suggestion|-");
  });

  it("keeps the same model under two products apart", () => {
    const risks = findRealizedMarginRisks([
      row({ window: "7d", product: "chat", model: "char-glm", ratio: 0.8 }),
      row({ window: "7d", product: "extraction", model: "char-glm", ratio: 0.9 }),
    ]);
    expect(risks).toHaveLength(2);
    expect(new Set(risks.map((r) => r.group))).toEqual(new Set(["chat|char-glm", "extraction|char-glm"]));
  });

  it("orders worst first (loss before thin, deepest ratio first)", () => {
    const risks = findRealizedMarginRisks([
      row({ window: "7d", model: "a", ratio: 1.4 }),
      row({ window: "7d", model: "b", ratio: 0.9 }),
      row({ window: "7d", model: "c", ratio: 0.3 }),
    ]);
    expect(risks.map((r) => r.model)).toEqual(["c", "b", "a"]);
  });
});

describe("the alert carries its own remedy (price-drift.md §5a)", () => {
  const cfg: CharConfig = {
    credentials: { or: { name: "or", provider: "openrouter", apiKey: "k" } },
    catalog: [],
  };
  const model = (backends: CharModel["backends"]): CharModel => ({
    id: "char-glm",
    name: "GLM",
    description: "",
    enabled: true,
    showToUsers: true,
    price: { inputPerMillion: 1, outputPerMillion: 6.3 },
    backends,
  });
  const risk = only([row({ window: "7d", ratio: 0.8 })]);

  it("computes the suggested per-leg price from the PINNED backend's list rate", () => {
    const models = [model([{ credential: "or", model: "z-ai/glm-5.2", priority: 1 }])];
    const pricing = new Map([["z-ai/glm-5.2", { inputPerMillion: 1.19, outputPerMillion: 3.74 }]]);
    const remedy = remedyFor(risk, cfg, models, pricing);
    // The §5a worked example at the 3× house rule (raised from 2× 2026-08-16):
    // 3 × 1.19 = 3.57 → $3.60; 3 × 3.74 = 11.22 → $11.30. Both round UP to a dime.
    expect(remedy).toContain("in $3.60/M");
    expect(remedy).toContain("out $11.30/M");
    // …and the catalog price it is replacing, so the size of the move is visible.
    expect(remedy).toContain("catalog is in $1/M");
  });

  it("names the cheapest alternative backend — repin is rung ONE of the ladder", () => {
    const models = [
      model([
        { credential: "or", model: "z-ai/glm-5.2", priority: 1 },
        { credential: "or", model: "novita/glm-5.2", priority: 2 },
      ]),
    ];
    const pricing = new Map([
      ["z-ai/glm-5.2", { inputPerMillion: 1.19, outputPerMillion: 3.74 }],
      ["novita/glm-5.2", { inputPerMillion: 0.55, outputPerMillion: 1.1 }],
    ]);
    expect(remedyFor(risk, cfg, models, pricing)).toContain("or repin: novita/glm-5.2");
  });

  it("does not suggest repinning to a MORE expensive backend", () => {
    const models = [
      model([
        { credential: "or", model: "cheap/one", priority: 1 },
        { credential: "or", model: "dear/one", priority: 2 },
      ]),
    ];
    const pricing = new Map([
      ["cheap/one", { inputPerMillion: 0.5, outputPerMillion: 0.5 }],
      ["dear/one", { inputPerMillion: 5, outputPerMillion: 5 }],
    ]);
    expect(remedyFor(risk, cfg, models, pricing)).not.toContain("repin");
  });

  it("falls back to the re-measure runbook for a flat-price product", () => {
    // Creator/image debits carry no catalog model, so no payload can shortcut a
    // measurement — say so instead of inventing a price.
    const flat = only([row({ window: "7d", product: "creator_build", model: null, ratio: 0.8 })]);
    expect(remedyFor(flat, cfg, [], new Map())).toContain("re-measure");
  });

  it("degrades to the runbook when the catalog can't be read at all", () => {
    // The remedy is a convenience; losing it must never cost us the alert.
    expect(remedyFor(risk, null, [], new Map())).toContain("re-measure");
  });

  it("says so plainly when the pinned backend has no readable cost", () => {
    const models = [model([{ credential: "or", model: "vendor/unlisted", priority: 1 }])];
    expect(remedyFor(risk, cfg, models, new Map())).toContain("no readable cost");
  });

  it("prefers an operator-DECLARED cost over live pricing (same resolution as the catalog watch)", () => {
    const models = [
      model([
        {
          credential: "or",
          model: "z-ai/glm-5.2",
          priority: 1,
          cost: { inputPerMillion: 0.5, outputPerMillion: 1 },
        },
      ]),
    ];
    const pricing = new Map([["z-ai/glm-5.2", { inputPerMillion: 1.19, outputPerMillion: 3.74 }]]);
    const remedy = remedyFor(risk, cfg, models, pricing);
    // 3 × the DECLARED $0.50 = $1.50, not 3 × the live $1.19 — the whole point
    // of the precedence. (Was $1.00 at the old 2× target.)
    expect(remedy).toContain("in $1.50/M");
    expect(remedy).toContain("declared cost");
  });
});

describe("threshold boundaries", () => {
  it("treats exactly-at-floor as thin and exactly-at-warn as healthy", () => {
    // Strict `<` on both, so a group sitting precisely on a threshold is not
    // double-counted as the worse state.
    expect(only([row({ window: "7d", ratio: MARGIN_FLOOR })]).severity).toBe("thin");
    expect(findRealizedMarginRisks([row({ window: "7d", ratio: MARGIN_WARN })])).toEqual([]);
  });
});

// The N2 guardrails are the breaker's blast-radius bound — without them the
// breaker IS the outage. Every one of them is a required condition, so each case
// below is "everything holds EXCEPT one thing" and must come back a hold.
describe("the R2 breaker's guardrails (N2)", () => {
  const model = (over: Partial<CharModel> = {}): CharModel => ({
    id: "char-glm",
    name: "GLM",
    description: "",
    enabled: true,
    showToUsers: true,
    price: { inputPerMillion: 1, outputPerMillion: 6.3 },
    backends: [{ credential: "or", model: "z-ai/glm-5.2", priority: 1 }],
    ...over,
  });
  const config = (over: Partial<CharConfig> = {}): CharConfig => ({
    credentials: { or: { name: "or", provider: "openrouter", apiKey: "k" } },
    catalog: [model()],
    ...over,
  });
  /** A 7-day loss deep and large enough to clear BOTH floors: $100 of COGS
   *  returning $50 over a week = $7.14/day of bleed, over the $5/day floor. */
  const underwater = (over: Partial<MarginGroupRow> = {}): MarginGroupRow[] => [
    row({ window: "7d", costMicro: $(100), revenueMicro: $(50), ...over }),
  ];
  const decide = (rows: MarginGroupRow[], cfg: CharConfig | null) =>
    breakerDecision(only(rows), cfg);

  it("trips a proven-underwater, user-facing, non-pinned catalog model", () => {
    expect(decide(underwater(), config())).toMatchObject({ action: "trip", modelId: "char-glm" });
  });

  it("holds when the model is the DEFAULT — validateConfig would reject the disable", () => {
    expect(decide(underwater(), config({ defaultModelId: "char-glm" }))).toEqual({
      action: "hold",
      reason: "is-the-default-model",
    });
  });

  it("holds when the model is the EXTRACTION pin", () => {
    expect(decide(underwater(), config({ extractionModelId: "char-glm" }))).toEqual({
      action: "hold",
      reason: "is-the-extraction-model",
    });
  });

  it("holds on an INTERNAL model and points at the repin path instead", () => {
    // Killing an internal pin takes a whole platform-wide surface down
    // (publish_screen is fail-closed by design) to save fractions of a cent.
    const decision = decide(underwater(), config({ catalog: [model({ showToUsers: false })] }));
    expect(decision).toEqual({ action: "hold", reason: "internal-model-repin-at-/admin/prompts" });
  });

  it("holds when ANY of the COGS is estimated — a trip may not rest on a guess", () => {
    expect(decide(underwater({ estimatedDebits: 1 }), config())).toEqual({
      action: "hold",
      reason: "cogs-partly-estimated",
    });
  });

  it("holds under the $5/day absolute-loss floor, however bad the ratio", () => {
    // 0.5× — as underwater as the tripping case — but only $4/day of bleed.
    const rows = underwater({ costMicro: $(56), revenueMicro: $(28) });
    expect(only(rows).driver.lossMicroPerDay).toBeLessThan(BREAKER_LOSS_FLOOR_MICRO_PER_DAY);
    expect(decide(rows, config())).toEqual({ action: "hold", reason: "below-the-$5/day-loss-floor" });
    // …and the floor is the policy constant, not a literal that drifted.
    expect(BREAKER_LOSS_FLOOR_MICRO_PER_DAY).toBe($(5));
  });

  it("holds on a flat-price product — creator/build debits carry no model key (N8)", () => {
    expect(decide(underwater({ model: null, product: "creator_build" }), config())).toEqual({
      action: "hold",
      reason: "flat-price-product-no-model-key",
    });
  });

  it("holds when the catalog can't be read — no catalog, no evidence, no action", () => {
    expect(decide(underwater(), null)).toEqual({ action: "hold", reason: "no-readable-catalog" });
  });

  it("holds on a group that maps to nothing in the catalog", () => {
    expect(decide(underwater({ model: "char-gone" }), config())).toEqual({
      action: "hold",
      reason: "not-a-catalog-model",
    });
  });

  it("does not re-trip a model it already disabled — the 7d window stays red for a week", () => {
    expect(decide(underwater(), config({ catalog: [model({ enabled: false })] }))).toEqual({
      action: "hold",
      reason: "already-disabled",
    });
  });

  it("never trips off the 1-DAY leg alone — one bad day is a message, not an outage", () => {
    const rows = [
      row({ window: "7d", costMicro: $(100), revenueMicro: $(300) }), // healthy week
      row({ window: "1d", costMicro: $(100), revenueMicro: $(50) }), // terrible day
    ];
    expect(only(rows).severity).toBe("loss"); // it still ALERTS…
    expect(decide(rows, config())).toEqual({ action: "hold", reason: "not-a-proven-7d-loss" }); // …but never trips
  });

  it("never trips a merely-thin group", () => {
    expect(decide([row({ window: "7d", ratio: 1.2 })], config())).toEqual({
      action: "hold",
      reason: "not-a-proven-7d-loss",
    });
  });

  it("never trips below the volume floor, however negative the ratio", () => {
    const rows = [row({ window: "7d", costMicro: MIN_ALERT_VOLUME_MICRO - 1, revenueMicro: 0 })];
    expect(findRealizedMarginRisks(rows)).toEqual([]);
  });

  it("records who/when/why/ratio, so a week later an admin can read the case", () => {
    const risk = only(underwater());
    const stat = risk.windows[0];
    if (!stat) throw new Error("fixture has no 7d window");
    const why = breakerWhy(risk, stat);
    expect(why).toContain("0.50×");
    expect(why).toContain("$50.00"); // revenue
    expect(why).toContain("$100.00"); // COGS
    expect(why).toContain("/day");
  });
});
