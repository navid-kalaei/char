import { NextResponse } from "next/server";
import { verifyStripeEvent, handleStripeEvent } from "@/lib/billing/stripe";
import { logPaymentError, publicPaymentMessage } from "@/lib/billing/payment-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Stripe webhook — the SOURCE OF TRUTH for wallet credit. Unauthenticated (Stripe
 * has no session) but gated by signature verification: an unsigned/forged body
 * is rejected before any wallet mutation. Idempotent downstream (event-id dedupe
 * + ledger (source, ref_id) uniqueness), so retries/replays credit at most once.
 *
 * The raw request body is required for signature verification — read it with
 * req.text() BEFORE any parsing.
 */
export async function POST(req: Request) {
  const signature = req.headers.get("stripe-signature");
  if (!signature) {
    return NextResponse.json(
      { error: publicPaymentMessage("signature") },
      { status: 400 }
    );
  }

  const rawBody = await req.text();

  let event;
  try {
    event = verifyStripeEvent(rawBody, signature);
  } catch (err) {
    const code = logPaymentError("stripe-webhook-verify", "signature", err);
    return NextResponse.json({ error: publicPaymentMessage(code) }, { status: 400 });
  }

  try {
    const result = await handleStripeEvent(event);
    // Always 200 on a verified event so Stripe stops retrying — even for events
    // we don't act on (handled:false) or duplicates (applied:false).
    return NextResponse.json({ received: true, ...result });
  } catch (err) {
    // A processing failure (DB down mid-credit): log, return 500 so Stripe
    // RETRIES later. The event id wasn't durably claimed if the tx rolled back,
    // and crediting is idempotent, so a retry is safe.
    const code = logPaymentError("stripe-webhook-handle", "unknown", err);
    return NextResponse.json({ error: publicPaymentMessage(code) }, { status: 500 });
  }
}
