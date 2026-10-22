// Server half of the payment-provider registry: the dispatch map the shared
// billing routes (topup/create, balance) call through. Adding rail #2 = a new
// provider module + one entry here (+ its own webhook route) — zero edits to
// shared route logic. Runbook: docs/architecture/billing-reserve-and-reasoning.md §9.
//
// Import direction (never backwards, or it cycles):
//   payment-providers-server → <provider module> → payment-providers (pure)
// Provider modules must not import this file; shared helpers they need live in
// their own modules (webhook-audit.ts, notify.ts, payment-error.ts).

import type { PaymentProviderId } from "@/lib/billing/payment-providers";
import { PAYMENT_PROVIDER_IDS, parsePaymentRails } from "@/lib/billing/payment-providers";
import {
  createTopupCheckout,
  exportStripeSnapshots,
  isStripeConfigured,
} from "@/lib/billing/stripe";
import {
  createNowpaymentsTopupCheckout,
  exportNowpaymentsSnapshots,
  isNowpaymentsConfigured,
} from "@/lib/billing/nowpayments";

export interface PaymentProviderBackend {
  /** Are this rail's server-side secrets present? Gates the topup route (503). */
  configured(): boolean;
  /** Create a hosted checkout for a one-time top-up and return its URL. The
   * amount is server-authoritative and already validated against the rail's
   * registry limits; implementations re-check (belt and braces) and throw
   * InvalidAmountError (payment-error.ts) on a miss. */
  createTopupCheckout(args: {
    userId: string;
    email: string | null;
    amountMicro: number;
    origin?: string;
    /** Root-relative path the browser returns to after checkout (already
     * sanitized by the route via safeNextPath). Default: /settings/billing. */
    returnPath?: string;
  }): Promise<{ url: string }>;
  /** Windowed re-pull of the provider's own records into provider_snapshot —
   * the daily data-survival export (provider-snapshots.ts drives it). Optional:
   * a rail without one simply isn't mirrored. */
  exportSnapshots?(opts: { windowDays: number }): Promise<{ kind: string; upserted: number }[]>;
}

/** Keyed by the exact PaymentProviderId union: a registry id without a backend
 * entry (or vice versa) is a compile error, not a runtime 500. */
export const PAYMENT_PROVIDER_BACKENDS: Record<PaymentProviderId, PaymentProviderBackend> = {
  stripe: {
    configured: isStripeConfigured,
    createTopupCheckout,
    exportSnapshots: exportStripeSnapshots,
  },
  nowpayments: {
    configured: isNowpaymentsConfigured,
    createTopupCheckout: createNowpaymentsTopupCheckout,
    exportSnapshots: exportNowpaymentsSnapshots,
  },
};

/** The rails that may START a top-up right now, registry-ordered: listed in
 * CHAR_PAYMENT_RAILS (unset = all) AND keyed. Gates checkout creation (topups +
 * intent routes) and feeds `activeProviders` on /api/billing/balance, which is
 * what the billing form and the studio sheet render buttons from.
 *
 * Deliberately NOT gated by this: webhooks, the NOWPayments reconcile loop,
 * snapshots and refunds key off `configured()` alone — switching a rail off
 * stops NEW payments, it must never strand one already in flight. */
export function activeProviderIds(): PaymentProviderId[] {
  const listed = parsePaymentRails(process.env.CHAR_PAYMENT_RAILS);
  return PAYMENT_PROVIDER_IDS.filter(
    (id) => (listed === null || listed.includes(id)) && PAYMENT_PROVIDER_BACKENDS[id].configured(),
  );
}

export function isProviderActive(id: PaymentProviderId): boolean {
  return activeProviderIds().includes(id);
}
