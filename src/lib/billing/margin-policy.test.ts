import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MARGIN_FLOOR,
  MARGIN_TARGET,
  MARGIN_WARN,
  MIN_ALERT_VOLUME_MICRO,
  PLATFORM_COGS_DAILY_CAP_MICRO,
  PRICE_CEILING_FACTOR,
  COST_PLUS_COMMISSION_PERCENT,
  COST_PLUS_DRIFT_HIGH,
  COST_PLUS_DRIFT_LOW,
  suggestedPriceMicro,
} from "@/lib/billing/margin-policy";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

// The drift guard fragility rule 3 prescribes for a policy number (the
// SAFETY_MARGIN / billing/timing.ts pattern): the "2× house rule" lived only in
// prose across three documents while the guards hard-coded break-even, so policy
// and enforcement could not be checked against each other. These tests pin the
// numbers AND their relationship, and fail if a bare 1.5 / 2.0 reappears at a
// consumer instead of being imported.

describe("policy constants", () => {
  it("pins the house rule and its two thresholds", () => {
    // Raised from 2.0 / 1.5 by owner decision 2026-08-16. Changing the house
    // margin is meant to trip THIS test — it is the record that the change was
    // deliberate, and the prompt to re-run `npm run catalog:reprice` for every
    // env catalog so the shipped prices actually match the new policy.
    expect(MARGIN_TARGET).toBe(3.0);
    expect(MARGIN_WARN).toBe(2.0);
    expect(MARGIN_FLOOR).toBe(1.0);
  });

  it("keeps the warn band proportional to the target, not stranded at an old absolute", () => {
    // The failure this catches: raising MARGIN_TARGET alone, leaving MARGIN_WARN
    // where it was, and so only hearing about drift once a third of the intended
    // margin is already gone. Warn should sit around two thirds of target.
    expect(MARGIN_WARN / MARGIN_TARGET).toBeGreaterThan(0.55);
    expect(MARGIN_WARN / MARGIN_TARGET).toBeLessThan(0.8);
  });

  it("orders floor < warn < target", () => {
    // If this trips, the sweep's severity ladder inverts: a "thin" group would
    // be healthier than a "loss" one.
    expect(MARGIN_FLOOR).toBeLessThan(MARGIN_WARN);
    expect(MARGIN_WARN).toBeLessThan(MARGIN_TARGET);
  });

  it("keeps MARGIN_WARN clear of break-even (plan R5 — the payment-fee bite)", () => {
    // ~2.9% + 30¢ is ≈4.4% of the $2 minimum top-up, so 1.0× is NOT safe and the
    // warn band must sit meaningfully above it, not at it.
    expect(MARGIN_WARN).toBeGreaterThan(MARGIN_FLOOR * 1.1);
  });

  it("pins the price ceiling between break-even and the target", () => {
    // Owner decision 2026-09-06: a turn is served up to 1.5× the estimate, then
    // fails. Below 1 it would refuse hosts AT the estimate; at or above the
    // target it would let a user pay 3× what they were shown.
    expect(PRICE_CEILING_FACTOR).toBe(1.5);
    expect(PRICE_CEILING_FACTOR).toBeGreaterThan(MARGIN_FLOOR);
    expect(PRICE_CEILING_FACTOR).toBeLessThan(MARGIN_TARGET);
  });

  it("keeps the ceiling identity: MARGIN_TARGET × max_price == estimate × ceiling factor", () => {
    // deriveRouting sends max_price = estimate / MARGIN_TARGET × factor; the
    // cost-plus charge is provider cost × MARGIN_TARGET clamped at
    // estimate × factor. If the two ever disagree, a host that passes max_price
    // can be clamped at settle — the clamp alarm would then page on non-bugs.
    const estimate = 4.0; // $/M, any positive number
    const maxPrice = (estimate / MARGIN_TARGET) * PRICE_CEILING_FACTOR;
    expect(MARGIN_TARGET * maxPrice).toBeCloseTo(estimate * PRICE_CEILING_FACTOR, 12);
  });

  it("derives the cost-plus commission from the target and keeps the drift band inside the warn band", () => {
    // charge = cost × (1 + pct/100) must equal cost × MARGIN_TARGET — one knob.
    expect(1 + COST_PLUS_COMMISSION_PERCENT / 100).toBeCloseTo(MARGIN_TARGET, 12);
    // The drift band must sit ABOVE the warn band, or "drift" and "thin" overlap
    // and one group gets two alerts for one fact.
    expect(MARGIN_TARGET - COST_PLUS_DRIFT_LOW).toBeGreaterThan(MARGIN_WARN);
    expect(COST_PLUS_DRIFT_LOW).toBeGreaterThan(0);
    expect(COST_PLUS_DRIFT_HIGH).toBeGreaterThan(0);
  });

  it("pins the volume floor and the platform-COGS daily cap", () => {
    expect(MIN_ALERT_VOLUME_MICRO).toBe(1_000_000); // $1 per window
    expect(PLATFORM_COGS_DAILY_CAP_MICRO).toBe(10_000_000); // $10/day
  });
});

describe("suggestedPriceMicro (price-drift.md §5a)", () => {
  it("reproduces the worked example: $1.19/M cost → $3.60/M price", () => {
    // The 2026-08-14 glm-5.2 input rate, the incident that started price-drift.md.
    expect(suggestedPriceMicro(1.19)).toBe(3_600_000);
  });

  it("does NOT bump a price that already lands on a dime", () => {
    // The float trap, on a REAL catalog cost: aion-2.0's input leg is $0.80/M and
    // 3 × 0.8 × 1e6 is 2400000.0000000005 in binary floating point, so a naive
    // ceil() would sell an exact $2.40 at $2.50 — a 4% overcharge produced purely
    // by arithmetic. The Math.round-to-whole-µUSD step before the ceil is what
    // stops it. (2 × 1.2 × 1e6 was the same trap at the old 2× target.)
    expect(suggestedPriceMicro(0.8)).toBe(2_400_000);
    expect(suggestedPriceMicro(1.2)).toBe(3_600_000);
    expect(suggestedPriceMicro(0.5)).toBe(1_500_000); // exact, no rounding at all
  });

  it("always rounds UP — the rounding error is our margin, not the user's", () => {
    for (const cost of [0.01, 0.13, 0.55, 1.19, 3.74, 12.345]) {
      const price = suggestedPriceMicro(cost);
      expect(price).toBeGreaterThanOrEqual(MARGIN_TARGET * cost * MICRO_PER_USD);
      expect(price % 100_000).toBe(0); // tidy step: a dime
    }
  });

  it("returns 0 (no suggestion) for a free, unknown or nonsense rate", () => {
    // A confident $0.00 suggestion is worse than none — never price off a
    // missing number.
    expect(suggestedPriceMicro(0)).toBe(0);
    expect(suggestedPriceMicro(-1)).toBe(0);
    expect(suggestedPriceMicro(Number.NaN)).toBe(0);
    expect(suggestedPriceMicro(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe("single-source drift guard", () => {
  // Read from the repo root (vitest's cwd) — under jsdom import.meta.url is an
  // http: URL and cannot anchor an fs read.
  const code = readFileSync(
    resolve(process.cwd(), "src/lib/billing/realized-margin-watch.ts"),
    "utf8"
  )
    .split("\n")
    // Prose may say "2×" or "from 2.0× to 1.01×"; only CODE is under the ban.
    .filter((line) => {
      const t = line.trimStart();
      return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
    })
    .join("\n");

  it("makes the sweep import the policy rather than re-type it", () => {
    expect(code).toContain('from "@/lib/billing/margin-policy"');
  });

  it("leaves no bare threshold literal in the sweep", () => {
    // The exact regression this module exists to prevent: a hand-typed threshold
    // at a consumer, which then silently disagrees with the policy the day
    // someone tunes it.
    //
    // The ban list is DERIVED from the live constants, not hand-listed. It used
    // to read /\b(1\.5|2\.0|1\.0)\b/ — and when the house rule moved to 3× on
    // 2026-08-16 that list still policed the OLD numbers while a bare `3.0`
    // would have sailed straight through. A drift guard that itself drifts is
    // worse than none: it reads as coverage.
    // DECIMAL spelling only (`3.0`, not `3`). A bare integer is ordinary code —
    // an array index, a retry count, a slice bound — so banning it produces
    // false positives that get the guard deleted. A `X.0` float literal, by
    // contrast, is only ever written when someone means a ratio.
    for (const v of [MARGIN_TARGET, MARGIN_WARN, MARGIN_FLOOR]) {
      const s = v.toFixed(1);
      const bare = new RegExp(`(?<![\\w.])${s.replace(".", "\\.")}(?![\\w.])`);
      expect(code, `bare ${s} in realized-margin-watch.ts — import it instead`).not.toMatch(bare);
    }
  });
});
