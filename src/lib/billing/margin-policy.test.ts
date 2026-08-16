import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BREAKER_LOSS_FLOOR_MICRO_PER_DAY,
  MARGIN_FLOOR,
  MARGIN_TARGET,
  MARGIN_WARN,
  MIN_ALERT_VOLUME_MICRO,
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
    expect(MARGIN_TARGET).toBe(2.0);
    expect(MARGIN_WARN).toBe(1.5);
    expect(MARGIN_FLOOR).toBe(1.0);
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

  it("pins the volume floor and the breaker's absolute-loss floor", () => {
    expect(MIN_ALERT_VOLUME_MICRO).toBe(1_000_000); // $1 per window
    expect(BREAKER_LOSS_FLOOR_MICRO_PER_DAY).toBe(5_000_000); // $5/day (§6.7)
  });
});

describe("suggestedPriceMicro (price-drift.md §5a)", () => {
  it("reproduces the worked example: $1.19/M cost → $2.40/M price", () => {
    expect(suggestedPriceMicro(1.19)).toBe(2_400_000);
  });

  it("does NOT bump a price that already lands on a dime", () => {
    // Guards the float trap: 2 × 1.20 × 1e6 is 2400000.0000000005 in binary
    // floating point, and a naive ceil() would sell this at $2.50.
    expect(suggestedPriceMicro(1.2)).toBe(2_400_000);
    expect(suggestedPriceMicro(0.55)).toBe(1_100_000);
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
    // The exact regression this module exists to prevent: a hand-typed 1.5 or
    // 2.0 at a consumer, which then silently disagrees with the policy the day
    // someone tunes it.
    expect(code).not.toMatch(/\b(1\.5|2\.0|1\.0)\b/);
  });
});
