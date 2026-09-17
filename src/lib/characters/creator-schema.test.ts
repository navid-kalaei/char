import { describe, expect, it } from "vitest";
import { MARGIN_TARGET, MARGIN_WARN } from "@/lib/billing/margin-policy";
import {
  CREATOR_BUILD_COST_MICRO,
  CREATOR_BUILD_PRICE_MICRO,
  SUGGESTION_COST_MICRO,
  SUGGESTION_PRICE_MICRO,
  SUGGESTION_PRICES_MICRO,
  buildHasWorkPending,
  buildSectionsSchema,
  creatorDealEstimate,
  creatorGreetingsResultSchema,
  creatorIdentityResultSchema,
} from "@/lib/characters/creator-schema";

// The drift guard fragility rule 3 prescribes, for the two flat per-action
// prices that `catalog:reprice` CANNOT see.
//
// The regression it exists to catch actually happened: the house margin was
// raised 2× → 3× on 2026-08-16 and every catalog was repriced, but these two
// constants are hand-measured code, not catalog rows, so the tool walked past
// them. They shipped a full pass at the old multiple while their own doc
// comments claimed to follow the house rule. Nothing was red.
//
// So the relationship is asserted, not the number: raise MARGIN_TARGET again
// and this fails until the prices follow.

describe("flat per-action prices honour the house margin", () => {
  it("prices a dealt suggestion at ≥ MARGIN_TARGET × its measured cost", () => {
    expect(SUGGESTION_PRICE_MICRO).toBeGreaterThanOrEqual(SUGGESTION_COST_MICRO * MARGIN_TARGET);
  });

  it("prices a build at ≥ MARGIN_TARGET × its WORST-CASE measured cost", () => {
    // Worst case, not the common one: the portrait tier is a per-user setting a
    // flat price cannot see, and pricing off the standard tier is precisely what
    // left ultra-tier users at 1.67× under the old rule (owner decision
    // 2026-08-16 — price off the ultra measurement).
    expect(CREATOR_BUILD_PRICE_MICRO).toBeGreaterThanOrEqual(
      CREATOR_BUILD_COST_MICRO * MARGIN_TARGET,
    );
  });

  it("does not overshoot the target far enough to be an accident", () => {
    // The other direction: a fat-fingered extra digit is a user-facing
    // overcharge, and nothing else in the codebase would notice. One warn band
    // of headroom above target is generous and still catches a 10× typo.
    const ceiling = MARGIN_TARGET + MARGIN_WARN;
    expect(SUGGESTION_PRICE_MICRO).toBeLessThanOrEqual(SUGGESTION_COST_MICRO * ceiling);
    expect(CREATOR_BUILD_PRICE_MICRO).toBeLessThanOrEqual(CREATOR_BUILD_COST_MICRO * ceiling);
  });

  it("prices EVERY per-model suggestion entry within the margin band", () => {
    // The map is the nominee picker's price list — each entry is a quote users
    // see and a flat price they are billed, so every entry must clear the house
    // multiple AND stay under the accident ceiling, same as the single constants.
    const ceiling = MARGIN_TARGET + MARGIN_WARN;
    for (const [modelId, p] of Object.entries(SUGGESTION_PRICES_MICRO)) {
      expect(p.priceMicro, `${modelId} under target`).toBeGreaterThanOrEqual(
        p.costMicro * MARGIN_TARGET,
      );
      expect(p.priceMicro, `${modelId} over accident ceiling`).toBeLessThanOrEqual(
        p.costMicro * ceiling,
      );
    }
  });

  it("keeps the default model's map entry identical to the legacy constant", () => {
    // Pre-map rows (creator_deal.price_micro NULL) settle at the CONSTANT; new
    // rows freeze the MAP entry. If the two diverge for char-concept, identical
    // deals bill differently depending on enqueue date.
    expect(SUGGESTION_PRICES_MICRO["char-concept"]).toEqual({
      priceMicro: SUGGESTION_PRICE_MICRO,
      costMicro: SUGGESTION_COST_MICRO,
    });
  });

  it("quotes the same prices it charges", () => {
    // `maxMicro` is what the Spark button renders as "est. ✦ X" and the ONLY
    // thing standing between the quote and the debit is this multiplication.
    const est = creatorDealEstimate(6);
    expect(est.priceMicro).toBe(SUGGESTION_PRICE_MICRO);
    expect(est.maxMicro).toBe(SUGGESTION_PRICE_MICRO * 6);
    expect(est.buildPriceMicro).toBe(CREATOR_BUILD_PRICE_MICRO);
  });
});

describe("finishedProse — the truncation guard", () => {
  // Our OWN dialogue convention closes on an `*action*` block, so a finished
  // greeting's last character is the italic marker. The guard read that as a
  // cut-off paragraph and burned a fallback call on a perfect greeting (live
  // 2026-09-07, creator_build_greetings 07:19:49).
  const greeting = (tail: string) =>
    creatorGreetingsResultSchema.safeParse({
      alternateGreetings: [`${"She waits by the door, saying nothing at all. ".repeat(2)}${tail}`, `${"She waits by the door, saying nothing at all. ".repeat(2)}${tail}`],
    }).success;

  it("accepts prose that closes an italic action block", () => {
    expect(greeting("I can't keep my hands steady when you do anymore.*")).toBe(true);
  });
  it("still accepts the ordinary endings", () => {
    for (const t of ["and she means it.", "you're back?", "stop!", "she trails off…", 'go to bed."']) {
      expect(greeting(t)).toBe(true);
    }
  });
  it("still rejects prose cut off mid-sentence", () => {
    expect(greeting("she reaches for the door and then")).toBe(false);
  });
});

// Audit C-L1: the identity stage's free-text age carries the card's 18+ floor,
// so a steered blueprint fails the stage instead of landing a minor-aged card.
describe("creatorIdentityResultSchema age floor", () => {
  const base = { name: "Maren Voss", pronouns: "she/her", hook: "she owes you", tags: ["coastal"] };
  it("keeps adult free-text ages", () => {
    for (const age of ["34", "late 20s", "ageless"]) {
      expect(creatorIdentityResultSchema.safeParse({ ...base, age }).success, age).toBe(true);
    }
  });
  it("refuses a minor", () => {
    for (const age of ["16", "seventeen"]) {
      expect(creatorIdentityResultSchema.safeParse({ ...base, age }).success, age).toBe(false);
    }
  });
});

describe("buildSectionsSchema — per-section readback (audit B7)", () => {
  const ok = { state: "done", at: 1 };

  it("drops ONE malformed section, keeps the rest, and marks the map unreadable", () => {
    const parsed = buildSectionsSchema.parse({ identity: ok, story: { state: "pending" }, voice: ok });
    expect(parsed).toEqual({ identity: ok, voice: ok, unreadable: true });
  });

  it("reads a clean map as-is, and ignores keys it doesn't know", () => {
    expect(buildSectionsSchema.parse({ identity: ok, someFutureSection: { x: 1 } })).toEqual({ identity: ok });
    expect(buildSectionsSchema.parse({})).toEqual({});
  });

  it("marks a non-object map unreadable rather than an empty build", () => {
    expect(buildSectionsSchema.parse("garbage")).toEqual({ unreadable: true });
    expect(buildSectionsSchema.parse(null)).toEqual({ unreadable: true });
  });

  it("keeps the marker across the server → wire → client re-parse", () => {
    const server = buildSectionsSchema.parse({ identity: ok, story: { state: "bogus", at: 1 } });
    const client = buildSectionsSchema.parse(JSON.parse(JSON.stringify(server)));
    expect(client).toEqual({ identity: ok, unreadable: true });
  });

  it("keeps a watcher watching an unreadable build", () => {
    expect(buildHasWorkPending({ unreadable: true }, "settled")).toBe(true);
  });
});
