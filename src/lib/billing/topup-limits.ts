// Top-up amount limits — ONE declaration, imported by the server gate
// (billing/stripe.ts createTopupCheckout), the API route, AND the client form
// (settings/billing/billing-form.tsx). Pure module (no Stripe SDK, no db) so it
// is client-safe — the form used to hand-copy the $10 minimum (fragility rule
// 11: two copies of one limit always drift).

import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

/** Minimum top-up: $10.00. Enforced SERVER-SIDE (client check is UX only). */
export const MIN_TOPUP_MICRO = 10 * MICRO_PER_USD;

/** Maximum top-up: $500.00 per Checkout (audit F5). Bounds what one stolen-card
 * run can push through before the chargeback lands — card-testing/fraud
 * exposure, not a business limit; raise deliberately if a real user needs more
 * (multiple top-ups still work). Enforced SERVER-SIDE. */
export const MAX_TOPUP_MICRO = 500 * MICRO_PER_USD;
