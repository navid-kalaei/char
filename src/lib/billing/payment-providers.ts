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

export interface PaymentProviderInfo {
  /** User-facing name of the rail. */
  label: string;
  /** Minimum top-up (µUSD). Enforced SERVER-SIDE (client check is UX only). */
  minTopupMicro: number;
  /** Maximum top-up per checkout (µUSD). Per-rail fraud exposure, not a
   * business limit — choose deliberately for each provider. */
  maxTopupMicro: number;
}

export const PAYMENT_PROVIDERS = {
  stripe: {
    label: "Stripe",
    /** Minimum top-up: $10.00. */
    minTopupMicro: 10 * MICRO_PER_USD,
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
