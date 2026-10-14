import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  REFUND_FLOOR_MICRO,
  REFUND_WINDOW_DAYS,
  RefundSplitSchema,
  splitRefund,
  type RefundSplitInput,
} from "@/lib/billing/refund-policy";

const USD = 1_000_000;
const base: RefundSplitInput = {
  availableMicro: 0,
  promoRemainingMicro: 0,
  stripeInWindowMicro: 0,
  stripeEverMicro: 0,
  stripeClawedMicro: 0,
  bonusConsumedMicro: 0,
  cryptoMicro: 0,
  stripeCustomerRef: "cus_x",
};
const split = (over: Partial<RefundSplitInput>) => splitRefund({ ...base, ...over });

describe("splitRefund", () => {
  it("purchased only → refundable in full", () => {
    const s = split({ availableMicro: 4.2 * USD, stripeInWindowMicro: 5 * USD, stripeEverMicro: 5 * USD });
    expect(s).toMatchObject({ reason: "refundable", refundableMicro: 4.2 * USD, promoMicro: 0, purchasedMicro: 4.2 * USD });
    expect(RefundSplitSchema.safeParse(s).success).toBe(true);
  });
  it("zero balance → zero, even with top-ups on record", () => {
    expect(split({ availableMicro: 0, stripeInWindowMicro: 5 * USD, stripeEverMicro: 5 * USD }).reason).toBe("zero");
    expect(split({ availableMicro: -2 * USD }).reason).toBe("zero");
  });
  it("bonus only → forfeits", () => {
    const s = split({ availableMicro: 3 * USD, promoRemainingMicro: 3 * USD });
    expect(s).toMatchObject({ reason: "bonus_only", refundableMicro: 0, promoMicro: 3 * USD, purchasedMicro: 0 });
  });
  it("promo remaining above the balance (post-clawback) is clamped, never negative purchased", () => {
    const s = split({ availableMicro: 1 * USD, promoRemainingMicro: 5 * USD, stripeInWindowMicro: 5 * USD, stripeEverMicro: 5 * USD });
    expect(s).toMatchObject({ reason: "bonus_only", promoMicro: 1 * USD, purchasedMicro: 0, refundableMicro: 0 });
  });
  it("promo is consumed first, so the purchased remainder is what's refundable", () => {
    const s = split({ availableMicro: 6 * USD, promoRemainingMicro: 2 * USD, stripeInWindowMicro: 10 * USD, stripeEverMicro: 10 * USD });
    expect(s).toMatchObject({ reason: "refundable", refundableMicro: 4 * USD, promoMicro: 2 * USD, purchasedMicro: 4 * USD });
  });
  it("below the floor → below_floor", () => {
    const s = split({ availableMicro: REFUND_FLOOR_MICRO - 1, stripeInWindowMicro: 5 * USD, stripeEverMicro: 5 * USD });
    expect(s).toMatchObject({ reason: "below_floor", refundableMicro: 0 });
    expect(split({ availableMicro: REFUND_FLOOR_MICRO, stripeInWindowMicro: 5 * USD, stripeEverMicro: 5 * USD }).reason).toBe("refundable");
  });
  it("top-ups older than the window → outside_window", () => {
    const s = split({ availableMicro: 5 * USD, stripeEverMicro: 5 * USD });
    expect(s).toMatchObject({ reason: "outside_window", refundableMicro: 0, purchasedMicro: 5 * USD });
  });
  it("crypto only → crypto_only (manual)", () => {
    expect(split({ availableMicro: 5 * USD, cryptoMicro: 5 * USD })).toMatchObject({ reason: "crypto_only", refundableMicro: 0 });
  });
  it("crypto + stripe → only the stripe share is auto-refundable", () => {
    const s = split({ availableMicro: 8 * USD, cryptoMicro: 5 * USD, stripeInWindowMicro: 3 * USD, stripeEverMicro: 3 * USD });
    expect(s).toMatchObject({ reason: "refundable", refundableMicro: 3 * USD });
  });
  it("admin comps never raise the cap: refund ≤ Stripe money in", () => {
    // $5 paid + $2 comp, nothing spent → $5 back, not $7.
    const s = split({ availableMicro: 7 * USD, stripeInWindowMicro: 5 * USD, stripeEverMicro: 5 * USD });
    expect(s).toMatchObject({ reason: "refundable", refundableMicro: 5 * USD, purchasedMicro: 5 * USD });
    // $15 comp spent down, then $10 paid: the purchase IS refundable (comps spend first).
    const t = split({ availableMicro: 18.5 * USD, stripeInWindowMicro: 10 * USD, stripeEverMicro: 10 * USD });
    expect(t).toMatchObject({ reason: "refundable", refundableMicro: 10 * USD });
    // comp only, never paid → bonus_only.
    expect(split({ availableMicro: 2 * USD }).reason).toBe("bonus_only");
  });
  it("all Stripe money already sent back → bonus_only, not outside_window", () => {
    expect(split({ availableMicro: 5 * USD, stripeInWindowMicro: 5 * USD, stripeEverMicro: 5 * USD, stripeClawedMicro: 5 * USD }).reason).toBe("bonus_only");
  });
  it("earlier refunds/chargebacks net out of the stripe cap", () => {
    const s = split({ availableMicro: 5 * USD, stripeInWindowMicro: 5 * USD, stripeEverMicro: 5 * USD, stripeClawedMicro: 3 * USD });
    expect(s).toMatchObject({ reason: "refundable", refundableMicro: 2 * USD });
  });
  it("never refunds more than the purchased balance", () => {
    const s = split({ availableMicro: 1.5 * USD, stripeInWindowMicro: 50 * USD, stripeEverMicro: 50 * USD });
    expect(s.refundableMicro).toBe(1.5 * USD);
  });
});

// Audit F7. A refund cancels the Stripe top-up bonus it funded (the
// charge.refunded claw-back withdraws it in full), and promo is spent first,
// so a bonus already spent has to come off the refund or the wallet ends that
// far below zero. Each case: $20 paid, $4 bonus on that charge.
describe("splitRefund — spent Stripe bonus nets out (F7)", () => {
  const paid = { stripeInWindowMicro: 20 * USD, stripeEverMicro: 20 * USD };
  it("the worked example: $4 bonus spent → $16 back, not $20", () => {
    // balance 24 − 4 spent = 20, promo remaining 0, bonus consumed 4.
    const s = split({ ...paid, availableMicro: 20 * USD, bonusConsumedMicro: 4 * USD });
    expect(s).toMatchObject({ reason: "refundable", refundableMicro: 16 * USD, purchasedMicro: 20 * USD, bonusUsedMicro: 4 * USD });
    // the claw-back then takes the refund + the full bonus: 20 − 16 − 4 = 0.
    expect(s.availableMicro - s.refundableMicro - 4 * USD).toBe(0);
  });
  it("bonus unspent → it forfeits, the purchase refunds in full", () => {
    const s = split({ ...paid, availableMicro: 24 * USD, promoRemainingMicro: 4 * USD });
    expect(s).toMatchObject({ reason: "refundable", refundableMicro: 20 * USD, promoMicro: 4 * USD, bonusUsedMicro: 0 });
  });
  it("bonus partly spent ($2 of $4) → $18", () => {
    const s = split({ ...paid, availableMicro: 22 * USD, promoRemainingMicro: 2 * USD, bonusConsumedMicro: 2 * USD });
    expect(s).toMatchObject({ reason: "refundable", refundableMicro: 18 * USD, bonusUsedMicro: 2 * USD });
    expect(s.availableMicro - s.refundableMicro - 4 * USD).toBe(0);
  });
  it("spend past the bonus ($10) → off the refund, not just the cap: $10", () => {
    const s = split({ ...paid, availableMicro: 14 * USD, bonusConsumedMicro: 4 * USD });
    expect(s).toMatchObject({ reason: "refundable", refundableMicro: 10 * USD, purchasedMicro: 14 * USD });
    expect(s.availableMicro - s.refundableMicro - 4 * USD).toBe(0);
  });
  it("spent bonus covers what's left → bonus_used, nothing back", () => {
    const s = split({ ...paid, availableMicro: 3 * USD, bonusConsumedMicro: 4 * USD });
    expect(s).toMatchObject({ reason: "bonus_used", refundableMicro: 0, purchasedMicro: 3 * USD, bonusUsedMicro: 3 * USD });
  });
  it("netting can push a refund under the floor", () => {
    const s = split({ ...paid, availableMicro: 4.5 * USD, bonusConsumedMicro: 4 * USD });
    expect(s).toMatchObject({ reason: "below_floor", refundableMicro: 0 });
  });
  it("no bonus at all → unchanged", () => {
    expect(split({ ...paid, availableMicro: 20 * USD })).toMatchObject({ reason: "refundable", refundableMicro: 20 * USD, bonusUsedMicro: 0 });
  });
  it("crypto and comps still forfeit, window still caps, with a spent bonus", () => {
    // $20 card + $4 bonus spent + $5 crypto + $3 comp → balance 28; cap = card money.
    const s = split({ ...paid, availableMicro: 28 * USD, cryptoMicro: 5 * USD, bonusConsumedMicro: 4 * USD });
    expect(s).toMatchObject({ reason: "refundable", purchasedMicro: 20 * USD, refundableMicro: 16 * USD });
    // card top-up outside the window → still outside_window.
    expect(split({ availableMicro: 20 * USD, stripeEverMicro: 20 * USD, bonusConsumedMicro: 4 * USD }).reason).toBe("outside_window");
    // never paid by card → bonus_only, the netting never applies.
    expect(split({ availableMicro: 5 * USD, bonusConsumedMicro: 4 * USD }).reason).toBe("bonus_only");
  });
  it("a split stored before F7 (no bonusUsedMicro) still parses, as 0", () => {
    const old = { availableMicro: 1, promoMicro: 0, purchasedMicro: 1, refundableMicro: 1, reason: "refundable", stripeCustomerRef: null };
    const parsed = RefundSplitSchema.safeParse(old);
    expect(parsed.success && parsed.data.bonusUsedMicro).toBe(0);
  });
});

describe("drift guard — the floor and window are single-sourced", () => {
  it("live values", () => {
    expect(REFUND_FLOOR_MICRO).toBe(1_000_000);
    expect(REFUND_WINDOW_DAYS).toBe(180);
  });
  it("no other module re-types the window", () => {
    for (const rel of ["src/app/terms/page.tsx", "src/lib/billing/refund-on-delete.ts", "src/app/(app)/settings/account/account-form.tsx"]) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(src, rel).not.toMatch(/\b180\b/);
      expect(src, rel).toContain("refund-policy");
    }
  });
});
