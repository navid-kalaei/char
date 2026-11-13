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
import { db, paymentCustomer, paymentTopup, providerSnapshot } from "@/db/index";
import { credit, clawbackForCharge, clawbackPromoGrant } from "@/lib/billing/wallet";
import { applyTopupBonus, bonusRedemptionsForProviderTx } from "@/lib/billing/promo/promo";
import { kickQueuedStudioTurns } from "@/lib/studio/queue";
import { endPassIfOverdrawn, renewPassIfInGrace } from "@/lib/privacy/pass";
import { reverseUnlocksIfOverdrawn } from "@/lib/community/character-unlocks";
import {
  PAYMENT_PROVIDERS,
  withTopupOutcome,
  type PaymentProviderId,
} from "@/lib/billing/payment-providers";
import { CardDeclinedError, InvalidAmountError, logPaymentError } from "@/lib/billing/payment-error";
// The saved-card wire shape has ONE declaration (rule 11) — the client tiles
// parse with the same schema this return type derives from.
import type { SavedCard } from "@/lib/validators";
import { noteBlockedReplay } from "@/lib/billing/payment-watch";
import { sendReceipt } from "@/lib/billing/notify";
import { resolveAppUrl } from "@/lib/billing/app-url";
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
/** Stripe's "this object has already moved past that transition" refusal — the
 * one 4xx that must NOT be read as a decline, because it can mean the payment
 * already SUCCEEDED. `payment_intent_unexpected_state` is a documented code, not
 * a message match. */
function isUnexpectedStateError(err: unknown): boolean {
  return (err as { code?: string })?.code === "payment_intent_unexpected_state";
}

function stripeErrCode(err: unknown): string {
  const e = err as { code?: string; type?: string; statusCode?: number };
  return e?.code ?? e?.type ?? String(e?.statusCode ?? "unknown");
}
// Typed against the registry union: every ledger `source` this module writes is
// provably a registered rail id (analytics + clawback scoping depend on that).
const PROVIDER: PaymentProviderId = "stripe";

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

// --- customer mapping -------------------------------------------------------

export async function storedCustomer(userId: string): Promise<string | null> {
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
  // Read-then-create with no lock: two concurrent top-up taps both see no stored
  // customer and both create one, orphaning the loser in Stripe FOREVER (audit
  // S1 — reproduced against the real test API: 2 customers, 1 orphan). The DB
  // side was already defended (onConflictDoNothing + re-read); this defends
  // Stripe's. Derived from userId, so it is genuinely once-per-user rather than
  // once-per-request — a fresh per-request uuid would collapse nothing.
  //
  // Two documented consequences of a 24 h key (both verified live):
  //  • Replaying with DIFFERENT params throws StripeIdempotencyError (400). To
  //    reach that, this user's payment_customer row must vanish AND their email
  //    change inside 24 h. It fails closed — no charge, no orphan.
  //  • A replay returns the CACHED response even if the customer was deleted at
  //    Stripe meanwhile, so we would store a dead id. Same precondition; the
  //    next charge fails cleanly rather than hitting a stranger's customer.
  const customer = await getStripe().customers.create(
    { email: email ?? undefined, metadata: { userId } },
    { idempotencyKey: `cust-${userId}` },
  );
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
  returnPath?: string;
}): Promise<{ url: string }> {
  const cents = Math.round(args.amountMicro / MICRO_PER_CENT);
  const creditMicro = cents * MICRO_PER_CENT;
  const { minTopupMicro, maxTopupMicro } = PAYMENT_PROVIDERS.stripe;
  if (!Number.isFinite(cents) || creditMicro < minTopupMicro || creditMicro > maxTopupMicro) {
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
    // Offer to save the card on the hosted fallback too, so both the in-sheet
    // Payment Element and Checkout accumulate the same saved-card list.
    saved_payment_method_options: { payment_method_save: "enabled" },
    success_url: withTopupOutcome(base, args.returnPath, "success"),
    cancel_url: withTopupOutcome(base, args.returnPath, "cancelled"),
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

// --- in-sheet PaymentIntents (slice 2 of the studio program) -----------------

/** The session user's saved cards, via THEIR payment_customer row — the caller
 * never names a customer id. Advisory read: a Stripe outage returns [] (logged)
 * rather than blocking the sheet, whose new-card path works regardless. */
export async function listSavedCards(userId: string): Promise<SavedCard[]> {
  if (!isStripeConfigured()) return [];
  const customer = await storedCustomer(userId);
  if (!customer) return [];
  try {
    const methods = await getStripe().customers.listPaymentMethods(customer, {
      type: "card",
      limit: 10,
    });
    return methods.data.flatMap((m) =>
      m.card
        ? [{
            id: m.id,
            brand: m.card.brand,
            last4: m.card.last4,
            expMonth: m.card.exp_month,
            expYear: m.card.exp_year,
          }]
        : []
    );
  } catch (err) {
    logPaymentError("list-saved-cards", "provider", err);
    return [];
  }
}

/**
 * Create a PaymentIntent for an in-sheet top-up. Amount is SERVER-AUTHORITATIVE
 * (validated against the registry limits, snapped to whole cents); metadata.userId
 * comes from the verified session. `setup_future_usage` saves the entered card
 * to the customer for later one-tap use. No `payment_method_types` — dynamic
 * payment methods stay Dashboard-configured.
 *
 * With `savedPaymentMethodId`, the intent is confirmed server-side with that
 * card (the one-tap path). Stripe rejects a payment method that isn't attached
 * to THIS user's customer, so a foreign/unknown pm id fails before any charge —
 * surfaced as CardDeclinedError. A confirm may come back `requires_action`
 * (3DS): the client finishes it with the returned clientSecret.
 *
 * BOTH paths insert the payment_topup row (keyed by the pi id) at create time:
 * the hourly card-testing cap counts those rows, and the webhook uses the row
 * to recognise intent-route PIs.
 */
export async function createTopupPaymentIntent(args: {
  userId: string;
  email: string | null;
  amountMicro: number;
  savedPaymentMethodId?: string;
  /**
   * Client-minted id for ONE top-up attempt, resent on every retry of that
   * attempt. It has to come from the client: a retry is a fresh HTTP request, so
   * a key generated server-side per call is a NEW key and collapses nothing
   * (measured against the live API — two fresh keys produced two intents).
   * Absent = today's behaviour, so a stale browser bundle degrades, never 400s.
   */
  attemptKey?: string;
}): Promise<{ clientSecret: string | null; status: string }> {
  const cents = Math.round(args.amountMicro / MICRO_PER_CENT);
  const creditMicro = cents * MICRO_PER_CENT;
  const { minTopupMicro, maxTopupMicro } = PAYMENT_PROVIDERS.stripe;
  if (!Number.isFinite(cents) || creditMicro < minTopupMicro || creditMicro > maxTopupMicro) {
    throw new InvalidAmountError();
  }
  const stripe = getStripe();
  const customer = await getOrCreateStripeCustomer(args.userId, args.email);

  // Namespaced by userId, so one account can never replay another's key. It also
  // carries the two request params that vary, because Stripe 400s
  // (StripeIdempotencyError) when a key is replayed with DIFFERENT parameters —
  // verified live. A user who edits the amount, or switches card, must get a new
  // intent rather than a hard error on a money path.
  const idem = args.attemptKey
    ? {
        idempotencyKey:
          `topup-${args.userId}-${args.attemptKey}-${cents}-${args.savedPaymentMethodId ?? "new"}`,
      }
    : undefined;

  let pi: Stripe.PaymentIntent;
  try {
    pi = await stripe.paymentIntents.create(
      args.savedPaymentMethodId
        ? {
            amount: cents,
            currency: "usd",
            customer,
            payment_method: args.savedPaymentMethodId,
            // A saved card never needs a redirect; this keeps confirm from
            // demanding a return_url.
            automatic_payment_methods: { enabled: true, allow_redirects: "never" },
            metadata: { userId: args.userId },
          }
        : {
            amount: cents,
            currency: "usd",
            customer,
            setup_future_usage: "off_session",
            metadata: { userId: args.userId },
          },
      idem
    );
  } catch (err) {
    // A foreign/unknown payment_method id fails HERE (Stripe refuses to attach
    // it to this user's customer) — before any row or charge exists.
    if (args.savedPaymentMethodId && isPermanentStripeError(err)) {
      logPaymentError("topup-intent-create", "card_declined", err);
      throw new CardDeclinedError();
    }
    throw err;
  }

  await db
    .insert(paymentTopup)
    .values({
      id: randomUUID(),
      userId: args.userId,
      provider: PROVIDER,
      providerRef: pi.id,
      amountMicro: creditMicro,
      status: "created",
    })
    .onConflictDoNothing();

  if (!args.savedPaymentMethodId) {
    return { clientSecret: pi.client_secret, status: pi.status };
  }

  // One-tap path: confirm server-side with the saved card.
  //
  // DELIBERATELY NOT idempotency-keyed, unlike the create above. A keyed confirm
  // would replay its CACHED response — e.g. a stale `requires_action` for an
  // intent that has since succeeded — and the client would run handleNextAction
  // against a finished payment. Unkeyed, a second confirm instead throws
  // `payment_intent_unexpected_state`, which is a fact we can act on.
  try {
    const confirmed = await stripe.paymentIntents.confirm(pi.id);
    return { clientSecret: confirmed.client_secret, status: confirmed.status };
  } catch (err) {
    // An idempotent create-replay hands back the CACHED create response, so
    // `pi.status` can still read `requires_confirmation` while the real intent
    // already succeeded (verified live: replay says requires_confirmation,
    // retrieve says succeeded). Confirming then fails with
    // `payment_intent_unexpected_state` — "you cannot confirm this PaymentIntent
    // because it has already succeeded". That is NOT a decline: the money has
    // moved. Treating it as one told a CHARGED user their card was refused and
    // flipped their row to "failed". Read the live intent and report ITS state.
    if (isUnexpectedStateError(err)) {
      const live = await stripe.paymentIntents.retrieve(pi.id);
      return { clientSecret: live.client_secret, status: live.status };
    }
    await markTopupStatus(pi.id, "failed");
    if (isPermanentStripeError(err)) {
      logPaymentError("topup-intent-confirm", "card_declined", err);
      throw new CardDeclinedError();
    }
    throw err;
  }
}

// --- webhook ----------------------------------------------------------------

/** Verify a webhook payload's signature and parse it. Throws on bad signature. */
export function verifyStripeEvent(rawBody: string, signature: string): Stripe.Event {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not set");
  return getStripe().webhooks.constructEvent(rawBody, signature, secret);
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
  // The webhook ROUTE owns the webhook_event archive row (it holds the raw
  // body); this handler only dispatches.
  return dispatchStripeEvent(event);
}

/** Best-effort: fetch the settled charge's hosted receipt link and store it on
 * the topup row (payments-history "Receipt" link). Never throws and never
 * blocks the credit — a receipt link is UX, not money. Idempotent (plain
 * column write), so webhook redeliveries just re-store the same URL. */
async function captureReceiptUrl(
  providerRef: string,
  paymentIntent: string | null | undefined
): Promise<void> {
  if (!paymentIntent) return;
  try {
    const pi = await getStripe().paymentIntents.retrieve(paymentIntent, {
      expand: ["latest_charge"],
    });
    const charge = typeof pi.latest_charge === "string" ? null : pi.latest_charge;
    const url = charge?.receipt_url;
    if (!url) return;
    await db
      .update(paymentTopup)
      .set({ receiptUrl: url, updatedAt: sql`now()` })
      .where(and(eq(paymentTopup.provider, PROVIDER), eq(paymentTopup.providerRef, providerRef)));
  } catch {
    // Best-effort by contract; the emailed receipt still exists.
  }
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
  // applied:false = the (source, ref_id) key rejected a duplicate settled
  // credit — routine for a Stripe redelivery, a replay attack in bursts
  // (payment-watch thresholds it; the targeted user + event ride along).
  if (!res.applied) noteBlockedReplay(PROVIDER, { userId, refId: event.id });
  await db
    .update(paymentTopup)
    .set({ status: "succeeded", updatedAt: sql`now()` })
    .where(and(eq(paymentTopup.provider, PROVIDER), eq(paymentTopup.providerRef, session.id)))
    .catch(() => {});
  // Best-effort receipt.
  if (res.applied) {
    void sendReceipt(userId, amountMicro, res.balanceMicro, session.id);
  }
  // Top-up bonus campaigns: runs on EVERY settled delivery (replays included) —
  // idempotent per session via its dedupe key, and never throws, so a promo bug
  // can't 500 this money webhook and a redelivery heals a lost bonus. The
  // payment_intent rides along so a refund/dispute can find the bonus to claw.
  const paymentIntent =
    typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  void captureReceiptUrl(session.id, paymentIntent);
  await applyTopupBonus({
    userId,
    provider: PROVIDER,
    topupKey: session.id,
    topupMicro: amountMicro,
    providerTxRef: paymentIntent ?? null,
  });
  // Studio zero-balance queue: credit just landed → wake this user's queued
  // turns NOW (same discipline as the bonus above: never throws, idempotent,
  // replay-safe — the runner re-checks the balance before spending anything).
  await kickQueuedStudioTurns(userId);
  // Privacy Pass: a pass IN GRACE renews on this credit (never a lapsed one).
  // Never throws, idempotent per period (ledger key) — replay-safe.
  await renewPassIfInGrace(userId);
  return { handled: true, applied: res.applied };
}

/**
 * Withdraw the top-up bonus funded by a refunded/disputed charge (design
 * red-team CRITICAL: without this, "top up with bonus, spend, dispute" walks
 * away with the bonus as free credit). Full reversal by policy — the bonus was
 * conditional on the purchase standing — idempotent on `clawback:<redemption>`,
 * so refund + dispute on one charge claws once. Best-effort by design: a bonus
 * that can't be found (pre-promo charge, missing payment_intent) is a no-op.
 */
async function clawBonusForProviderTx(
  paymentIntent: string | null | undefined,
  reason: "refund" | "dispute",
  detail: { eventId: string; chargeId: string }
): Promise<void> {
  if (!paymentIntent) return;
  // Stacked campaigns → one top-up can carry several bonuses; claw them ALL
  // (each clawback is idempotent on its own `clawback:<id>` ledger refId).
  const bonuses = await bonusRedemptionsForProviderTx(PROVIDER, paymentIntent);
  for (const bonus of bonuses) {
    await clawbackPromoGrant({
      userId: bonus.userId,
      redemptionId: bonus.redemptionId,
      reason,
      meta: { chargeId: detail.chargeId, eventId: detail.eventId },
    });
  }
}

/** Set a topup row's status from a lifecycle event (failed/expired). The ref is
 * whatever keyed the row: a Checkout session id or a PaymentIntent id.
 * Best-effort bookkeeping — the wallet is untouched (nothing was credited). */
async function markTopupStatus(providerRef: string, status: "failed" | "expired"): Promise<void> {
  await db
    .update(paymentTopup)
    .set({ status, updatedAt: sql`now()` })
    .where(and(eq(paymentTopup.provider, PROVIDER), eq(paymentTopup.providerRef, providerRef)))
    .catch(() => {});
}

/** The payment_topup row keyed by this provider ref, if any. For a PaymentIntent
 * id this is the "did OUR intent route create this PI?" predicate — hosted
 * Checkout keys its row by the SESSION id, so its PI has no row. */
async function topupRowByRef(providerRef: string): Promise<{ userId: string } | null> {
  const rows = await db
    .select({ userId: paymentTopup.userId })
    .from(paymentTopup)
    .where(and(eq(paymentTopup.provider, PROVIDER), eq(paymentTopup.providerRef, providerRef)));
  return rows[0] ?? null;
}

/**
 * Credit a settled in-sheet PaymentIntent — the intent-route twin of
 * creditCheckoutSession, with the same trust discipline: Stripe's settled
 * figures (amount_received / currency), never our stored/metadata amount; USD
 * only; idempotent per event.id via the ledger's (source, ref_id) key.
 *
 * The payment_topup-row gate is the DOUBLE-CREDIT guard: a hosted-Checkout
 * payment also emits payment_intent.succeeded, but its row is keyed by the
 * session id, so its PI has no row here and is left to
 * checkout.session.completed (a different event id — the ledger could NOT
 * dedupe across the pair).
 */
async function creditPaymentIntent(
  event: Stripe.Event,
  pi: Stripe.PaymentIntent
): Promise<{ handled: boolean; applied: boolean }> {
  const row = await topupRowByRef(pi.id);
  if (!row) return { handled: false, applied: false };
  if (pi.currency && pi.currency !== "usd") {
    alertPaymentAnomaly("stripe-intent-currency", { eventId: event.id, currency: pi.currency, paymentIntentId: pi.id });
    return { handled: true, applied: false };
  }
  // metadata.userId is ours (set from the verified session at create); the row
  // is the belt-and-braces fallback.
  const userId = pi.metadata?.userId ?? row.userId;
  // Trust Stripe's SETTLED figure, not our stored/metadata value.
  const cents = pi.amount_received ?? 0;
  const amountMicro = cents * MICRO_PER_CENT;
  if (amountMicro <= 0) return { handled: true, applied: false };
  const res = await credit({
    userId,
    amountMicro,
    source: PROVIDER,
    refId: event.id, // idempotent: one credit per event
    meta: { paymentIntentId: pi.id, kind: "topup" },
  });
  if (!res.applied) noteBlockedReplay(PROVIDER, { userId, refId: event.id });
  await db
    .update(paymentTopup)
    .set({ status: "succeeded", updatedAt: sql`now()` })
    .where(and(eq(paymentTopup.provider, PROVIDER), eq(paymentTopup.providerRef, pi.id)))
    .catch(() => {});
  if (res.applied) {
    void sendReceipt(userId, amountMicro, res.balanceMicro, pi.id);
  }
  void captureReceiptUrl(pi.id, pi.id);
  // Same follow-ups as the Checkout credit, same discipline (idempotent, never
  // throw): the top-up bonus, then wake this user's queued studio turns.
  await applyTopupBonus({
    userId,
    provider: PROVIDER,
    topupKey: pi.id,
    topupMicro: amountMicro,
    providerTxRef: pi.id,
  });
  await kickQueuedStudioTurns(userId);
  // Privacy Pass: a pass IN GRACE renews on this credit (never a lapsed one).
  // Never throws, idempotent per period (ledger key) — replay-safe.
  await renewPassIfInGrace(userId);
  return { handled: true, applied: res.applied };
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

    // In-sheet PaymentIntent settled (the intent route's ONE settled event).
    // The row gate inside skips Checkout-originated PIs — those credit via
    // their checkout.session.* events.
    case "payment_intent.succeeded":
      return creditPaymentIntent(event, event.data.object);

    case "payment_intent.payment_failed": {
      // Nothing was credited; just keep the intent route's payment_topup row
      // from reading forever-"created". Checkout-originated PIs have no row →
      // the update matches nothing.
      await markTopupStatus(event.data.object.id, "failed");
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
      await clawBonusForProviderTx(
        typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id,
        "refund",
        { eventId: event.id, chargeId: charge.id }
      );
      // A clawback that left PAID money negative undoes what that money bought:
      // the newest character unlocks are reversed first (each returns its
      // price), then the Privacy Pass ends at once (no grace) if it is still
      // overdrawn. Both best-effort, never throw.
      await reverseUnlocksIfOverdrawn(userId, "refund");
      await endPassIfOverdrawn(userId);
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
      await clawBonusForProviderTx(
        typeof dispute.payment_intent === "string" ? dispute.payment_intent : dispute.payment_intent?.id,
        "dispute",
        { eventId: event.id, chargeId }
      );
      await reverseUnlocksIfOverdrawn(userId, "chargeback");
      await endPassIfOverdrawn(userId);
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

// --- provider snapshots (provider-loss resilience) ---------------------------

/** One upsert into provider_snapshot. userId is best-effort (metadata.userId
 * where our checkout stamped it) so account erasure can scrub the payload. */
async function upsertSnapshot(
  kind: string,
  externalId: string,
  payload: Record<string, unknown>,
  userId: string | null
): Promise<void> {
  await db
    .insert(providerSnapshot)
    .values({ provider: PROVIDER, kind, externalId, payload, userId })
    .onConflictDoUpdate({
      target: [providerSnapshot.provider, providerSnapshot.kind, providerSnapshot.externalId],
      set: { payload, userId, fetchedAt: sql`now()` },
    });
}

function metadataUserId(obj: { metadata?: Record<string, string> | null }): string | null {
  const id = obj.metadata?.userId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/**
 * Windowed re-pull of Stripe's own records into provider_snapshot — the daily
 * data-survival export (stripe-survival-plan.md): if the account is terminated
 * (dashboard + API gone), these rows are our copy of every charge, session,
 * refund, dispute, and payout. No cursor state: each run re-lists everything
 * created inside the window and upserts, so a wedged run self-heals next tick.
 * Deliberately NO customer objects — payment_customer already maps user ↔
 * customer id, and customer records are pure PII.
 */
export async function exportStripeSnapshots(opts: {
  windowDays: number;
}): Promise<{ kind: string; upserted: number }[]> {
  const stripe = getStripe();
  const created = { gte: Math.floor(Date.now() / 1000) - opts.windowDays * 86_400 };
  const results: { kind: string; upserted: number }[] = [];

  const runs: Array<{
    kind: string;
    iterate: () => AsyncIterable<{ id: string }>;
  }> = [
    { kind: "charge", iterate: () => stripe.charges.list({ created, limit: 100 }) },
    {
      kind: "checkout_session",
      iterate: () => stripe.checkout.sessions.list({ created, limit: 100 }),
    },
    { kind: "refund", iterate: () => stripe.refunds.list({ created, limit: 100 }) },
    { kind: "dispute", iterate: () => stripe.disputes.list({ created, limit: 100 }) },
    { kind: "payout", iterate: () => stripe.payouts.list({ created, limit: 100 }) },
  ];
  for (const run of runs) {
    let upserted = 0;
    // The SDK's async iterator auto-paginates.
    for await (const obj of run.iterate()) {
      const payload = JSON.parse(JSON.stringify(obj)) as Record<string, unknown>;
      await upsertSnapshot(
        run.kind,
        obj.id,
        payload,
        metadataUserId(obj as { metadata?: Record<string, string> | null })
      );
      upserted += 1;
    }
    results.push({ kind: run.kind, upserted });
  }
  return results;
}
