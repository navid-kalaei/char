// Stripe funding source for the prepaid wallet. We use the raw `stripe` SDK
// (NOT @better-auth/stripe — that's subscription-shaped; our model is one-time
// top-ups). Card entry is on Stripe's hosted Checkout, so char never touches a
// raw PAN. The wallet is credited ONLY by the signature-verified webhook on a
// settled event — never on Checkout creation or client redirect.
//
// Money: the wallet is µUSD (1e-6 USD); Stripe is integer cents. 1 cent =
// 10_000 µUSD. We credit exactly what Stripe charged (amount_total in cents).

import Stripe from "stripe";
import { randomUUID } from "crypto";
import { and, eq, sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): also loaded by the strip-only script
// loader (scripts/ts-register.mjs), which honours neither alias nor dir import.
import { db, paymentCustomer, paymentTopup, webhookEvent } from "@/db/index";
// `user` is Better-Auth-owned (excluded from the schema barrel) but still has a
// typed handle here for the query builder.
import { user } from "@/db/schema/auth";
import { credit, clawbackForCharge } from "@/lib/billing/wallet";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { MIN_TOPUP_MICRO, MAX_TOPUP_MICRO } from "@/lib/billing/topup-limits";
import { resolveAppUrl } from "@/lib/billing/app-url";
import { sendEmail } from "@/lib/email/send";
import { topupReceiptEmail } from "@/lib/email/templates";
import { alertPaymentAnomaly } from "@/lib/report-error";

const MICRO_PER_CENT = 10_000;

/** A Stripe error that won't succeed on retry: a 4xx other than 429 (e.g. the
 * charge genuinely doesn't exist → `StripeInvalidRequestError`/`resource_missing`).
 * Network errors, 5xx, and 429 rate-limits are transient (retry-worthy). Unknown
 * shapes default to transient so we never silently drop a money event. */
function isPermanentStripeError(err: unknown): boolean {
  const e = err as { type?: string; statusCode?: number };
  if (e?.type === "StripeInvalidRequestError") return true;
  if (typeof e?.statusCode === "number") {
    return e.statusCode >= 400 && e.statusCode < 500 && e.statusCode !== 429;
  }
  return false;
}
function stripeErrCode(err: unknown): string {
  const e = err as { code?: string; type?: string; statusCode?: number };
  return e?.code ?? e?.type ?? String(e?.statusCode ?? "unknown");
}
// Limits live in the pure, client-safe module (the billing form imports them
// too); re-exported here so existing server importers keep working.
export { MIN_TOPUP_MICRO, MAX_TOPUP_MICRO };
const PROVIDER = "stripe";

let stripeSingleton: Stripe | null = null;

export function isStripeConfigured(): boolean {
  return !!process.env.STRIPE_SECRET_KEY;
}

function getStripe(): Stripe {
  if (!stripeSingleton) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
    stripeSingleton = new Stripe(key, { apiVersion: "2026-05-27.dahlia" });
  }
  return stripeSingleton;
}

function appBaseUrl(origin?: string): string {
  return origin ? origin.replace(/\/$/, "") : resolveAppUrl();
}

/** The verified user's email, for receipts. Read from the Better Auth user table
 * (the webhook has no session). Returns null if unknown. */
export async function emailForUser(userId: string): Promise<string | null> {
  try {
    const rows = await db.select({ email: user.email }).from(user).where(eq(user.id, userId));
    return rows[0]?.email ?? null;
  } catch {
    return null;
  }
}

// --- customer mapping -------------------------------------------------------

async function storedCustomer(userId: string): Promise<string | null> {
  const rows = await db
    .select({ customerRef: paymentCustomer.customerRef })
    .from(paymentCustomer)
    .where(and(eq(paymentCustomer.userId, userId), eq(paymentCustomer.provider, PROVIDER)));
  return rows[0]?.customerRef ?? null;
}

async function userIdForCustomer(customerRef: string): Promise<string | null> {
  const rows = await db
    .select({ userId: paymentCustomer.userId })
    .from(paymentCustomer)
    .where(and(eq(paymentCustomer.provider, PROVIDER), eq(paymentCustomer.customerRef, customerRef)));
  return rows[0]?.userId ?? null;
}

async function getOrCreateStripeCustomer(
  userId: string,
  email: string | null
): Promise<string> {
  const existing = await storedCustomer(userId);
  if (existing) return existing;
  const customer = await getStripe().customers.create({
    email: email ?? undefined,
    metadata: { userId },
  });
  await db
    .insert(paymentCustomer)
    .values({ userId, provider: PROVIDER, customerRef: customer.id })
    .onConflictDoNothing();
  // Re-read in case of a concurrent insert race.
  return (await storedCustomer(userId)) ?? customer.id;
}

// --- top-up checkout --------------------------------------------------------

/**
 * Create a hosted Checkout Session for a one-time top-up. The amount is
 * SERVER-AUTHORITATIVE: validated against the minimum and snapped to whole
 * cents here; the client never dictates what is charged. metadata.userId is set
 * from the verified session, so the webhook can trust it.
 */
export async function createTopupCheckout(args: {
  userId: string;
  email: string | null;
  amountMicro: number;
  origin?: string;
}): Promise<{ url: string }> {
  const cents = Math.round(args.amountMicro / MICRO_PER_CENT);
  const creditMicro = cents * MICRO_PER_CENT;
  if (!Number.isFinite(cents) || creditMicro < MIN_TOPUP_MICRO || creditMicro > MAX_TOPUP_MICRO) {
    throw new InvalidAmountError();
  }
  const stripe = getStripe();
  const customer = await getOrCreateStripeCustomer(args.userId, args.email);
  const base = appBaseUrl(args.origin);
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    customer,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: cents,
          product_data: { name: "Char credit top-up" },
        },
      },
    ],
    // metadata.userId is trusted: WE set it from the verified session.
    metadata: { userId: args.userId, amount_micro: String(creditMicro) },
    payment_intent_data: { metadata: { userId: args.userId } },
    success_url: `${base}/settings/billing?topup=success`,
    cancel_url: `${base}/settings/billing?topup=cancelled`,
  });
  await db
    .insert(paymentTopup)
    .values({
      id: randomUUID(),
      userId: args.userId,
      provider: PROVIDER,
      providerRef: session.id,
      amountMicro: creditMicro,
      status: "created",
    })
    .onConflictDoNothing();
  if (!session.url) throw new Error("Stripe did not return a Checkout URL");
  return { url: session.url };
}

export class InvalidAmountError extends Error {
  constructor() {
    super("invalid_amount");
    this.name = "InvalidAmountError";
  }
}

// --- webhook ----------------------------------------------------------------

/** Verify a webhook payload's signature and parse it. Throws on bad signature. */
export function verifyStripeEvent(rawBody: string, signature: string): Stripe.Event {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not set");
  return getStripe().webhooks.constructEvent(rawBody, signature, secret);
}

/** Record the event for audit (cheap dedup of no-op deliveries). NOT the
 * idempotency guard — that's the ledger's (source, ref_id) uniqueness keyed on
 * event.id. Recorded AFTER processing so a mid-failure + Stripe retry still
 * re-runs the (idempotent) credit rather than being blocked as "already seen". */
async function recordEventForAudit(event: Stripe.Event): Promise<void> {
  await db
    .insert(webhookEvent)
    .values({ provider: PROVIDER, eventId: event.id, type: event.type })
    .onConflictDoNothing()
    .catch(() => {});
}

/**
 * Process a verified Stripe event idempotently. Credits/claws back the wallet
 * ONLY here, ONLY on settled states. Safe to call more than once: every wallet
 * mutation uses event.id as its ledger ref_id, so the (source, ref_id) unique
 * index applies each event's effect at most once even across retries/replays.
 */
export async function handleStripeEvent(
  event: Stripe.Event
): Promise<{ handled: boolean; applied: boolean }> {
  const result = await dispatchStripeEvent(event);
  await recordEventForAudit(event);
  return result;
}

/**
 * Credit a Checkout Session's settled funds — shared by `checkout.session.completed`
 * (sync payment methods: cards) and `checkout.session.async_payment_succeeded`
 * (delayed-notification methods: bank debits etc., audit F1). NO double-credit
 * across the pair: `completed` carries `payment_status: "paid"` only for sync
 * payments; for a delayed method it arrives `"unpaid"` (credited nothing) and
 * the later `async_payment_succeeded` is the one settled event. Belt-and-braces,
 * the paid gate below runs for BOTH events, and each credit is idempotent on its
 * own event.id via the ledger's (source, ref_id) unique key.
 */
async function creditCheckoutSession(
  event: Stripe.Event,
  session: Stripe.Checkout.Session
): Promise<{ handled: boolean; applied: boolean }> {
  // Credit ONLY settled funds.
  if (session.payment_status !== "paid") return { handled: true, applied: false };
  // Wallet is µUSD-as-USD: a non-USD amount would be mis-credited (e.g. ¥1000
  // → "$10"). Our Checkout is USD-only, so any other currency is anomalous.
  if (session.currency && session.currency !== "usd") {
    alertPaymentAnomaly("stripe-checkout-currency", { eventId: event.id, currency: session.currency, sessionId: session.id });
    return { handled: true, applied: false };
  }
  const userId = session.metadata?.userId;
  if (!userId) {
    // A settled payment we can't attribute → the user paid but won't be
    // credited. Never silent; alert for manual reconciliation.
    alertPaymentAnomaly("stripe-checkout-unresolved-user", { eventId: event.id, sessionId: session.id });
    return { handled: true, applied: false };
  }
  // Trust Stripe's charged amount, NOT our stored/metadata value.
  const cents = session.amount_total ?? 0;
  const amountMicro = cents * MICRO_PER_CENT;
  if (amountMicro <= 0) return { handled: true, applied: false };
  const res = await credit({
    userId,
    amountMicro,
    source: PROVIDER,
    refId: event.id, // idempotent: one credit per event
    meta: { sessionId: session.id, kind: "topup" },
  });
  await db
    .update(paymentTopup)
    .set({ status: "succeeded", updatedAt: sql`now()` })
    .where(and(eq(paymentTopup.provider, PROVIDER), eq(paymentTopup.providerRef, session.id)))
    .catch(() => {});
  // Best-effort receipt.
  if (res.applied) {
    void sendReceipt(userId, amountMicro, res.balanceMicro, session.id);
  }
  return { handled: true, applied: res.applied };
}

/** Set a topup row's status from a session lifecycle event (failed/expired).
 * Best-effort bookkeeping — the wallet is untouched (nothing was credited). */
async function markTopupStatus(sessionId: string, status: "failed" | "expired"): Promise<void> {
  await db
    .update(paymentTopup)
    .set({ status, updatedAt: sql`now()` })
    .where(and(eq(paymentTopup.provider, PROVIDER), eq(paymentTopup.providerRef, sessionId)))
    .catch(() => {});
}

async function dispatchStripeEvent(
  event: Stripe.Event
): Promise<{ handled: boolean; applied: boolean }> {
  switch (event.type) {
    // Sync payment (card): payment_status is "paid" here. For a delayed method
    // this arrives "unpaid" — a normal intermediate state, NOT an anomaly —
    // and the credit lands on async_payment_succeeded below.
    case "checkout.session.completed":
      return creditCheckoutSession(event, event.data.object);

    // Delayed-notification method settled (audit F1) — the ONE settled event
    // for that flow; its `completed` arrived unpaid and credited nothing.
    case "checkout.session.async_payment_succeeded":
      return creditCheckoutSession(event, event.data.object);

    case "checkout.session.async_payment_failed": {
      // The user attempted to pay and the funds never settled — nothing was
      // credited (completed was unpaid), so no wallet write. Alert: the user
      // experienced a failed top-up after redirect, support should see it.
      const session = event.data.object;
      alertPaymentAnomaly("stripe-async-payment-failed", {
        eventId: event.id,
        sessionId: session.id,
        userId: session.metadata?.userId ?? null,
      });
      await markTopupStatus(session.id, "failed");
      return { handled: true, applied: false };
    }

    case "checkout.session.expired": {
      // Abandoned checkout (tab closed, never paid) — routine; just stop the
      // payment_topup row reading as forever-"created".
      await markTopupStatus(event.data.object.id, "expired");
      return { handled: true, applied: false };
    }

    case "charge.refunded": {
      const charge = event.data.object;
      if (charge.currency && charge.currency !== "usd") {
        alertPaymentAnomaly("stripe-refund-currency", { eventId: event.id, currency: charge.currency, chargeId: charge.id });
        return { handled: true, applied: false };
      }
      const customerRef =
        typeof charge.customer === "string" ? charge.customer : charge.customer?.id;
      const userId =
        charge.metadata?.userId ??
        (customerRef ? await userIdForCustomer(customerRef) : null);
      if (!userId) {
        // A refund we can't attribute → the clawback would be silently lost.
        alertPaymentAnomaly("stripe-refund-unresolved-user", { eventId: event.id, chargeId: charge.id });
        return { handled: true, applied: false };
      }
      // amount_refunded is CUMULATIVE per charge across partial-refund events;
      // claw only the delta we haven't clawed yet for this charge (else two
      // partial refunds double-count). Idempotent on (source, event.id).
      const cumulativeMicro = (charge.amount_refunded ?? 0) * MICRO_PER_CENT;
      if (cumulativeMicro <= 0) return { handled: true, applied: false };
      const res = await clawbackForCharge({
        userId,
        chargeId: charge.id,
        cumulativeClawMicro: cumulativeMicro,
        kind: "refund",
        source: PROVIDER,
        refId: event.id,
        meta: { kind: "refund" },
      });
      return { handled: true, applied: res.applied };
    }

    case "charge.dispute.created": {
      const dispute = event.data.object;
      if (dispute.currency && dispute.currency !== "usd") {
        alertPaymentAnomaly("stripe-dispute-currency", { eventId: event.id, currency: dispute.currency, disputeId: dispute.id });
        return { handled: true, applied: false };
      }
      const charge = dispute.charge;
      const chargeId = typeof charge === "string" ? charge : charge?.id;
      // Resolve the user via the charge's customer.
      let userId: string | null = null;
      if (chargeId) {
        try {
          const ch = await getStripe().charges.retrieve(chargeId);
          const customerRef = typeof ch.customer === "string" ? ch.customer : ch.customer?.id;
          userId =
            (ch.metadata?.userId) ??
            (customerRef ? await userIdForCustomer(customerRef) : null);
        } catch (err) {
          // A chargeback is money already gone from our Stripe balance — we MUST
          // NOT drop it silently. Transient lookup failure (network/5xx/429) →
          // rethrow so the webhook 500s and Stripe RETRIES. Permanent (4xx, charge
          // truly missing) → retrying for 3 days is futile, so alert + no-op 200.
          if (isPermanentStripeError(err)) {
            alertPaymentAnomaly("stripe-dispute-charge-missing", { eventId: event.id, chargeId, error: stripeErrCode(err) });
            return { handled: true, applied: false };
          }
          throw err;
        }
      }
      if (!chargeId || !userId) {
        // Charge resolved but no user attributable → a real chargeback we can't
        // auto-claw. Alert for manual reconciliation (200: a retry won't help).
        alertPaymentAnomaly("stripe-dispute-unresolved-user", { eventId: event.id, chargeId: chargeId ?? null });
        return { handled: true, applied: false };
      }
      // Route through the per-charge delta too, keyed on chargeId, so a refund
      // AND a dispute on the same charge can't claw back more than the charge.
      const disputeMicro = (dispute.amount ?? 0) * MICRO_PER_CENT;
      if (disputeMicro <= 0) return { handled: true, applied: false };
      const res = await clawbackForCharge({
        userId,
        chargeId,
        cumulativeClawMicro: disputeMicro,
        kind: "chargeback",
        source: PROVIDER,
        refId: event.id,
        meta: { disputeId: dispute.id, kind: "chargeback", needsReview: true },
      });
      return { handled: true, applied: res.applied };
    }

    case "radar.early_fraud_warning.created": {
      // An EFW is Stripe saying "this charge is likely to become a dispute".
      // Refunding BEFORE the dispute files keeps it off the chargeback ratio
      // (stripe-survival-plan.md item 3). Refund ONLY here — the wallet
      // clawback happens when the refund's own `charge.refunded` webhook
      // arrives (clawing here too would double-count).
      const warning = event.data.object;
      const chargeId =
        typeof warning.charge === "string" ? warning.charge : warning.charge?.id;
      // Every EFW is seen by a human, regardless of what the code does next.
      alertPaymentAnomaly("stripe-early-fraud-warning", {
        eventId: event.id,
        chargeId: chargeId ?? null,
        fraudType: warning.fraud_type,
        actionable: warning.actionable,
      });
      // actionable:false = the charge is already refunded/disputed — nothing to do.
      if (!chargeId || !warning.actionable) return { handled: true, applied: false };
      try {
        await getStripe().refunds.create(
          { charge: chargeId, reason: "fraudulent" },
          // A webhook retry re-sends the same event.id → same key → no double refund.
          { idempotencyKey: `efw-${event.id}` }
        );
      } catch (err) {
        // Same discipline as the dispute case: transient (network/5xx/429) →
        // rethrow so the webhook 500s and Stripe RETRIES. Permanent (charge
        // missing, already refunded, already disputed) → alert + no-op 200.
        if (isPermanentStripeError(err)) {
          alertPaymentAnomaly("stripe-efw-refund-failed", {
            eventId: event.id,
            chargeId,
            error: stripeErrCode(err),
          });
          return { handled: true, applied: false };
        }
        throw err;
      }
      return { handled: true, applied: true };
    }

    default:
      return { handled: false, applied: false };
  }
}

async function sendReceipt(
  userId: string,
  amountMicro: number,
  balanceMicro: number,
  ref: string
): Promise<void> {
  try {
    const email = await emailForUser(userId);
    if (!email) return;
    await sendEmail(
      topupReceiptEmail(
        email,
        amountMicro / MICRO_PER_USD,
        balanceMicro / MICRO_PER_USD,
        ref
      )
    );
  } catch (err) {
    console.warn("[billing] receipt email failed (swallowed):", err);
  }
}
