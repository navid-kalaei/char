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
import { PAYMENT_PROVIDER_IDS } from "@/lib/billing/payment-providers";
import { createTopupCheckout, isStripeConfigured } from "@/lib/billing/stripe";
import {
  createNowpaymentsTopupCheckout,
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
  }): Promise<{ url: string }>;
}

/** Keyed by the exact PaymentProviderId union: a registry id without a backend
 * entry (or vice versa) is a compile error, not a runtime 500. */
export const PAYMENT_PROVIDER_BACKENDS: Record<PaymentProviderId, PaymentProviderBackend> = {
  stripe: { configured: isStripeConfigured, createTopupCheckout },
  nowpayments: {
    configured: isNowpaymentsConfigured,
    createTopupCheckout: createNowpaymentsTopupCheckout,
  },
};

/** True if at least one rail can take money — feeds `topupEnabled` on /api/billing/balance. */
export function anyProviderConfigured(): boolean {
  return PAYMENT_PROVIDER_IDS.some((id) => PAYMENT_PROVIDER_BACKENDS[id].configured());
}

/** The rails that can take money right now, registry-ordered — feeds
 * `configuredProviders` on /api/billing/balance so the billing form only shows
 * buttons for rails this instance actually has keys for. */
export function configuredProviderIds(): PaymentProviderId[] {
  return PAYMENT_PROVIDER_IDS.filter((id) => PAYMENT_PROVIDER_BACKENDS[id].configured());
}
