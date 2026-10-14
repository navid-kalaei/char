// The db half of refund-policy.ts: read ONE user's wallet into the inputs the
// pure `splitRefund` needs. Scoped by userId on every read (CLAUDE.md hygiene
// rule 6). Called twice per deletion — by the settings page (what the dialog
// shows) and by the afterDelete hook (what the tombstone records) — and the
// wallet survives deletion, so the second read by the old id is a normal one.

import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { reqNum } from "@/db/coerce";
import type { PaymentProviderId } from "@/lib/billing/payment-providers";
import { activePromoGrants } from "@/lib/billing/promo/promo";
import { REFUND_WINDOW_DAYS, splitRefund, type RefundSplit } from "@/lib/billing/refund-policy";
import { storedCustomer } from "@/lib/billing/stripe";
import { bonusClawExposureMicro, getBalance } from "@/lib/billing/wallet";

// Ledger sources are pinned elsewhere: 'stripe'/'nowpayments' are
// PAYMENT_PROVIDER_IDS entries (payment-providers.ts). Admin comps ('admin')
// and promo rows are deliberately NOT read: neither raises the refund cap.
const STRIPE = "stripe" satisfies PaymentProviderId;
const CRYPTO = "nowpayments";

export async function getRefundableSplit(userId: string): Promise<RefundSplit> {
  const [balance, grants, customer, bonusConsumedMicro, { rows }] = await Promise.all([
    getBalance(userId),
    activePromoGrants(userId),
    storedCustomer(userId),
    bonusClawExposureMicro(userId, STRIPE),
    db.execute<{
      stripe_in_window: string;
      stripe_ever: string;
      stripe_clawed: string;
      crypto: string;
    }>(sql`
      SELECT
        COALESCE(SUM(amount_micro) FILTER (WHERE kind = 'credit' AND source = ${STRIPE}
          AND created_at >= now() - make_interval(days => ${REFUND_WINDOW_DAYS})), 0) AS stripe_in_window,
        COALESCE(SUM(amount_micro) FILTER (WHERE kind = 'credit' AND source = ${STRIPE}), 0) AS stripe_ever,
        COALESCE(-SUM(amount_micro) FILTER (WHERE kind IN ('refund', 'chargeback') AND source = ${STRIPE}), 0) AS stripe_clawed,
        COALESCE(SUM(amount_micro) FILTER (WHERE kind = 'credit' AND source = ${CRYPTO}), 0) AS crypto
      FROM wallet_ledger
      WHERE user_id = ${userId}
    `),
  ]);
  const agg = rows[0];
  return splitRefund({
    availableMicro: balance.availableMicro,
    promoRemainingMicro: grants.reduce((sum, g) => sum + g.remainingMicro, 0),
    stripeInWindowMicro: reqNum(agg?.stripe_in_window ?? 0, "stripe_in_window"),
    stripeEverMicro: reqNum(agg?.stripe_ever ?? 0, "stripe_ever"),
    stripeClawedMicro: reqNum(agg?.stripe_clawed ?? 0, "stripe_clawed"),
    bonusConsumedMicro,
    cryptoMicro: reqNum(agg?.crypto ?? 0, "crypto"),
    stripeCustomerRef: customer,
  });
}
