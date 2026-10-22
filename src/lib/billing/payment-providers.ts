// Payment-provider registry — THE one list of funding rails (fragility rule 5:
// closed set as a derived union, never parallel string lists). The record below,
// the zod schema, the server dispatch map (payment-providers-server.ts), and the
// analytics top-up source tuple (margin-sql.ts topupsMicroSql) all derive from
// PAYMENT_PROVIDER_IDS. Adding a rail starts here — then follow the runbook in
// docs/architecture/billing-reserve-and-reasoning.md §9.
//
// PURE and CLIENT-SAFE (no SDKs, no db, no env): the billing form imports it,
// so it may only import zod + usage-pricing — same seam as lib/validators.ts.

import { z } from "zod";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

export const PAYMENT_PROVIDER_IDS = ["stripe", "nowpayments"] as const;
export type PaymentProviderId = (typeof PAYMENT_PROVIDER_IDS)[number];
export const PaymentProviderIdSchema = z.enum(PAYMENT_PROVIDER_IDS);

/** Parse CHAR_PAYMENT_RAILS — the operator's list of rails that may START a
 * top-up on this instance (comma-separated ids, or `none`). `null` = unset /
 * blank: every rail with keys is active, the pre-switch behaviour (check:env +
 * compose make the var mandatory in deploy env files, so only dev/CI land
 * here). An unknown token is dropped — fail closed for that token; check:env
 * refuses it before a deploy. Pure (takes the raw string) so it's testable and
 * check-env.mjs can mirror it. */
export function parsePaymentRails(raw: string | undefined): PaymentProviderId[] | null {
  const tokens = (raw ?? "")
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) return null;
  if (tokens.length === 1 && tokens[0] === "none") return [];
  return PAYMENT_PROVIDER_IDS.filter((id) => tokens.includes(id));
}

export interface PaymentProviderInfo {
  /** User-facing name of the rail. */
  label: string;
  /** Minimum top-up (µUSD). Enforced SERVER-SIDE (client check is UX only). */
  minTopupMicro: number;
  /** Maximum top-up per checkout (µUSD). Per-rail fraud exposure, not a
   * business limit — choose deliberately for each provider. */
  maxTopupMicro: number;
}

/** Browser return URL for a hosted checkout: an optional caller page (e.g. the
 *  Studio's top-up sheet returns to the studio; sanitized upstream by
 *  safeNextPath in the topup route) with the ?topup= outcome appended
 *  query-safely. Shared by every rail — pure string work, so it lives here. */
export function withTopupOutcome(
  base: string,
  returnPath: string | undefined,
  outcome: "success" | "cancelled",
): string {
  const path = returnPath ?? "/settings/billing";
  return `${base}${path}${path.includes("?") ? "&" : "?"}topup=${outcome}`;
}

/** Validate a top-up amount (µUSD) against a rail's registry limits. Returns a
 * user-facing error message, or null when the amount is chargeable. The ONE
 * min/max check both the hosted-checkout and PaymentIntent routes run — pure,
 * so the client may reuse it for pre-flight UX. */
export function topupAmountError(
  provider: PaymentProviderId,
  amountMicro: number,
): string | null {
  const limits = PAYMENT_PROVIDERS[provider];
  if (!Number.isFinite(amountMicro) || amountMicro <= 0) {
    return "That top-up amount isn't valid.";
  }
  if (amountMicro < limits.minTopupMicro) {
    return `Minimum top-up is $${(limits.minTopupMicro / MICRO_PER_USD).toFixed(2)}.`;
  }
  if (amountMicro > limits.maxTopupMicro) {
    return `Maximum top-up is $${(limits.maxTopupMicro / MICRO_PER_USD).toFixed(2)} — split larger amounts across multiple top-ups.`;
  }
  return null;
}

export const PAYMENT_PROVIDERS = {
  stripe: {
    label: "Stripe",
    /** Minimum top-up: $2.00 — lowered from $10 for the Studio's small dollar
     * packs (owner decision 2026-08-10). Stripe's own floor is $0.50; the cap
     * below, the hourly creation cap, and card-testing watch bound abuse. */
    minTopupMicro: 2 * MICRO_PER_USD,
    /** Maximum top-up: $500.00 per Checkout (audit F5). Bounds what one
     * stolen-card run can push through before the chargeback lands —
     * card-testing/fraud exposure, not a business limit; raise deliberately if
     * a real user needs more (multiple top-ups still work). */
    maxTopupMicro: 500 * MICRO_PER_USD,
  },
  nowpayments: {
    label: "Crypto",
    /** Minimum top-up: $15.00. Crypto rails carry fixed network/processor fees
     * per payment; a higher floor than the card rail keeps tiny top-ups from
     * being mostly fee. */
    minTopupMicro: 15 * MICRO_PER_USD,
    /** Maximum top-up: $500.00 per invoice. Crypto has NO chargebacks, so this
     * is cross-rail consistency (one ceiling everywhere), not fraud exposure —
     * raise deliberately if a real user needs more. */
    maxTopupMicro: 500 * MICRO_PER_USD,
  },
} as const satisfies Record<PaymentProviderId, PaymentProviderInfo>;
