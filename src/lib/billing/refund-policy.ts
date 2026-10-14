// Refund-on-account-deletion POLICY — PURE and CLIENT-SAFE (no db, no env, no
// SDK): the delete dialog imports the header name and the limits, the Terms
// page imports the limits, and the tombstone stores the split through the
// schema. Same seam as payment-providers.ts. The db half (reading a user's
// ledger into `splitRefund`'s input) is refund-on-delete.ts.
//
// Policy (docs/operations/billing-open-gaps.md §B4, decided 2026-09-22):
// purchased credit refunds to the ORIGINAL instrument only; promo/bonus credit,
// admin comps and crypto top-ups do not auto-refund (crypto = manual), and a
// Stripe top-up bonus already spent comes off the refund (audit F7). Stripe's
// refund window and the fee floor bound what can be sent back at all. Refunds
// stay MANUAL in this slice — the dialog records the request, the tombstone
// keeps the figures, the operator refunds in the Stripe dashboard.

import { z } from "zod";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

/** Below this, Stripe's retained fee exceeds what the user gets back. */
export const REFUND_FLOOR_MICRO = 1 * MICRO_PER_USD;
/** Stripe refuses refunds on charges older than this (≈180 days). */
export const REFUND_WINDOW_DAYS = 180;
/** How long a person takes to action a request — stated to the user. */
export const REFUND_HANDLING_DAYS = "5–10 business days";
/** Request header the delete dialog sets when the user ticks "refund me".
 *  Better Auth's delete-user body schema drops unknown keys, so the choice
 *  rides as a header, which the `afterDelete` hook receives on `request`. */
export const REFUND_REQUESTED_HEADER = "x-char-refund-requested";

export const REFUND_REASONS = [
  "refundable",
  "zero",
  "bonus_only",
  "below_floor",
  "outside_window",
  "crypto_only",
  "bonus_used",
] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

export const RefundSplitSchema = z.object({
  availableMicro: z.number(),
  promoMicro: z.number(),
  purchasedMicro: z.number(),
  /** Stripe top-up bonus already spent, netted out of the refund (audit F7).
   *  Defaulted so tombstones written before F7 still parse. */
  bonusUsedMicro: z.number().default(0),
  refundableMicro: z.number(),
  reason: z.enum(REFUND_REASONS),
  stripeCustomerRef: z.string().nullable(),
});
export type RefundSplit = z.infer<typeof RefundSplitSchema>;

export interface RefundSplitInput {
  /** Balance minus held reserves (wallet.getBalance().availableMicro). */
  availableMicro: number;
  /** Σ remaining_micro of live promo grants (promo consumed FIRST on spend). */
  promoRemainingMicro: number;
  /** Σ Stripe credits inside the refund window. */
  stripeInWindowMicro: number;
  /** Σ Stripe credits ever. */
  stripeEverMicro: number;
  /** Σ Stripe refund + chargeback rows ever (µUSD, positive). */
  stripeClawedMicro: number;
  /** What a `charge.refunded` claw-back would take from the user's Stripe
   *  top-up bonuses beyond what is still in the wallet — i.e. the bonus already
   *  spent (wallet.stripeBonusClawExposureMicro). The claw-back withdraws the
   *  WHOLE bonus once the funding charge is refunded, so refunding the spent
   *  part too would leave the wallet that far negative (audit F7). */
  bonusConsumedMicro: number;
  /** Σ crypto (NOWPayments) credits ever. */
  cryptoMicro: number;
  stripeCustomerRef: string | null;
}

export function splitRefund(i: RefundSplitInput): RefundSplit {
  const available = Math.max(0, i.availableMicro);
  // Promo remaining can EXCEED the balance: a clawback debits the wallet but
  // never promo_redemption (refunds reverse purchased money, never promo).
  const promo = Math.min(available, Math.max(0, i.promoRemainingMicro));
  const nonPromo = available - promo;
  // "Purchased" = non-promo balance, capped by Stripe money in minus money
  // already sent back. Admin comps and crypto never raise that cap, so they
  // forfeit — and a refund can never exceed what the card actually paid.
  // ponytail: comps are assumed spent FIRST (spend order isn't tracked);
  // the cap keeps that user-favourable reading bounded by paid-in money.
  const stripeNet = Math.max(0, i.stripeEverMicro - i.stripeClawedMicro);
  const purchased = Math.min(nonPromo, stripeNet);
  // A refund cancels the bonus it funded, so a bonus the user already spent is
  // paid back out of the refund — off the refund itself, not just the Stripe
  // cap ($20 + $4 bonus, $10 spent → $14 left → $10 back, wallet ends at $0).
  // ponytail: nets EVERY unclawed Stripe bonus, even one on a charge the
  // operator doesn't refund — errs toward the platform by at most that bonus.
  const bonusUsed = Math.min(purchased, Math.max(0, i.bonusConsumedMicro));
  // ponytail: clawbacks are netted across all time against windowed top-ups —
  // conservative in the one edge (clawed charge outside the window).
  const windowCap = Math.max(0, i.stripeInWindowMicro - i.stripeClawedMicro);
  const raw = Math.min(purchased - bonusUsed, windowCap);
  const base = {
    availableMicro: available,
    promoMicro: promo,
    purchasedMicro: purchased,
    bonusUsedMicro: bonusUsed,
    stripeCustomerRef: i.stripeCustomerRef,
  };
  const out = (reason: RefundReason, refundableMicro = 0): RefundSplit => ({
    ...base,
    refundableMicro,
    reason,
  });
  if (available <= 0) return out("zero");
  if (i.stripeEverMicro <= 0) return out(i.cryptoMicro > 0 ? "crypto_only" : "bonus_only");
  if (purchased <= 0) return out("bonus_only");
  if (purchased - bonusUsed <= 0) return out("bonus_used");
  if (raw <= 0) return out("outside_window");
  if (raw < REFUND_FLOOR_MICRO) return out("below_floor");
  return out("refundable", raw);
}
