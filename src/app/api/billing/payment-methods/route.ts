import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { listSavedCards } from "@/lib/billing/stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The session user's saved cards for the top-up sheet's one-tap tiles —
 * brand/last4/exp ONLY, never the full payment-method object. The Stripe
 * customer is resolved from the SESSION user's payment_customer row inside
 * listSavedCards; no request input names a customer or user. A fresh user (or a
 * Stripe outage — advisory read, logged server-side) gets `[]`, which the sheet
 * renders as the plain new-card path.
 */
export const GET = withUser(async (_req, _ctx, userId) => {
  return NextResponse.json({ cards: await listSavedCards(userId) });
});
