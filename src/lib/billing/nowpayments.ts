// NOWPayments funding source for the prepaid wallet — the CRYPTO rail (rail #2,
// runbook: docs/architecture/billing-reserve-and-reasoning.md §9). Hosted
// invoice checkout (POST /v1/invoice): the user picks the coin on NOWPayments'
// page, char never renders coin choices — mirroring the Stripe hosted-Checkout
// posture. The wallet is credited ONLY on a `finished` payment, and only after
// BOTH proofs agree: the HMAC-verified IPN *and* a server-side
// GET /v1/payment/{id} with the API key — a leaked IPN secret alone must not
// be able to forge a credit.
//
// Per-rail decisions (§9 item 8):
// - refId recipe: IPN events are per-status and payment_id alone is NOT unique
//   per event → every ledger write uses refId = `${payment_id}:${payment_status}`
//   with source = "nowpayments". The credit is `${payment_id}:finished` from
//   both the IPN path and the reconcile sweep — the (source, ref_id) unique key
//   makes it land at most once, ever.
// - provider_ref recipe: a topup row is created as `inv:<invoice_id>` (unique
//   per checkout); the first IPN repoints it to `pay:<payment_id>` so the sweep
//   has a pollable ref (payment_topup has no meta column — no migration).
//   IPN→row correlation is by order_id = the row's UUID, set at invoice
//   creation. One invoice can spawn multiple payment attempts (first expires,
//   user pays again): a redelivery for the SAME `pay:` ref never regresses a
//   terminal status, but a DIFFERENT payment_id takes the row over (repoint +
//   fresh status). Residual accepted gap: if EVERY IPN for a re-attempt is
//   lost the row stays terminal and unpollable — the payments-list endpoint
//   needs account-JWT auth we deliberately don't custody — so their finite IPN
//   retries + support reconciliation cover that corner.
// - Credited amount: the USD invoice price the user purchased (gross), read
//   from the GET cross-check response and required to equal both the IPN's
//   claim and the stored row amount. The wallet is µUSD-as-USD: a non-USD
//   price_currency alerts and never credits.
// - NO refunds/chargebacks: crypto — the clawback path stripe.ts has for
//   disputes/EFW simply doesn't exist on this rail. A `refunded` IPN (rare
//   manual support action on their side) persists + alerts for manual
//   reconciliation; nothing automated claws the wallet.
// - Settlement finality: `finished` is NOWPayments' fully-confirmed state; we
//   add the GET cross-check on top. `partially_paid` (underpayment) NEVER
//   credits — alert + row marked, manual reconciliation.
// - No payment_customer rows: NOWPayments has no customer object; attribution
//   flows order_id → row → userId.
// - Their sandbox is broken (dead signup captcha): tests run against the
//   CHAR_FAKE_NOWPAYMENTS seam below; structural calls with the real key are
//   safe (unpaid invoices expire, no money moves).
//
// ── CHAR_FAKE_NOWPAYMENTS (dev/test seam) ───────────────────────────────────
// Fakes ONLY NOWPayments' HTTP (createInvoice + fetchPayment): zero network,
// zero real invoices, while signature verification, correlation, crediting,
// idempotency, alerts, and the ledger all run as REAL production code.
// Triple-contained exactly like CHAR_FAKE_INFERENCE / CHAR_FAKE_IMAGE:
//   1. isFakeNowpaymentsEnabled() requires NODE_ENV !== "production" AND the flag.
//   2. Default off — absent flag means the real provider.
//   3. scripts/check-env.mjs ERRORS if CHAR_FAKE_NOWPAYMENTS appears in a prod env.
// Scenario control rides the test-chosen payment_id: "fake:<status>:<usd>[:<ccy>]"
// makes the fake GET return exactly that status/price/currency (default usd), so
// billing-tests can drive credit, mismatch, and currency cases with zero knobs.

import { randomUUID } from "crypto";
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
// Relative + explicit /index (not "@/db"): also loaded by the strip-only script
// loader (scripts/ts-register.mjs), which honours neither alias nor dir import.
import { db, paymentTopup, providerSnapshot } from "@/db/index";
import { credit } from "@/lib/billing/wallet";
import { applyTopupBonus } from "@/lib/billing/promo/promo";
import { kickQueuedStudioTurns } from "@/lib/studio/queue";
import { renewPassIfInGrace } from "@/lib/privacy/pass";
import {
  PAYMENT_PROVIDERS,
  withTopupOutcome,
  type PaymentProviderId,
} from "@/lib/billing/payment-providers";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { InvalidAmountError } from "@/lib/billing/payment-error";
import {
  noteBlockedReplay,
  STUCK_TOPUP_HOURS_DEFAULT,
} from "@/lib/billing/payment-watch";
import { sendReceipt } from "@/lib/billing/notify";
import { resolveAppUrl } from "@/lib/billing/app-url";
import {
  IpnSchema,
  TERMINAL_STATUSES,
  NOWPAYMENTS_STATUSES,
  type NowpaymentsIpn,
  type NowpaymentsStatus,
} from "@/lib/billing/nowpayments-ipn";
import { alertPaymentAnomaly } from "@/lib/report-error";
import { truthyEnv, numEnv } from "@/lib/env-flags";
import { assertNever } from "@/lib/utils";

// Typed against the registry union: every ledger `source` this module writes is
// provably a registered rail id (analytics + clawback scoping depend on that).
const PROVIDER: PaymentProviderId = "nowpayments";

const API_BASE = "https://api.nowpayments.io/v1";
const MICRO_PER_CENT = 10_000;

export function isNowpaymentsConfigured(): boolean {
  // BOTH secrets, unlike Stripe's key-only check: without the IPN secret no
  // event verifies, without the API key no credit passes the GET cross-check —
  // either way the rail can't actually fund a wallet.
  return !!process.env.NOWPAYMENTS_API_KEY && !!process.env.NOWPAYMENTS_IPN_SECRET;
}

function isFakeNowpaymentsEnabled(): boolean {
  return process.env.NODE_ENV !== "production" && truthyEnv(process.env.CHAR_FAKE_NOWPAYMENTS);
}

/** A NOWPayments HTTP error that won't succeed on retry: 4xx other than 429
 * (e.g. the live 404 shape `{"code":"NOT_FOUND","message":"Payment not found"}`).
 * Network errors, 5xx and 429 are transient; unknown shapes default to
 * transient so a money event is never silently dropped. */
class NowpaymentsHttpError extends Error {
  // Explicit field, not a constructor parameter property — this module is also
  // loaded by the strip-only script loader (scripts/ts-register.mjs), which
  // rejects TS-only syntax that needs transformation.
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = "NowpaymentsHttpError";
    this.statusCode = statusCode;
  }
}
function isPermanentNowpaymentsError(err: unknown): boolean {
  const s = (err as { statusCode?: number })?.statusCode;
  return typeof s === "number" && s >= 400 && s < 500 && s !== 429;
}
function nowpaymentsErrCode(err: unknown): string {
  const e = err as { statusCode?: number; message?: string };
  return e?.statusCode != null ? String(e.statusCode) : (e?.message ?? "unknown");
}

async function nowpaymentsFetch(path: string, init?: RequestInit): Promise<unknown> {
  const key = process.env.NOWPAYMENTS_API_KEY;
  if (!key) throw new Error("NOWPAYMENTS_API_KEY is not set");
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "x-api-key": key,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    // Body is logged server-side by callers via logUpstreamError; keep it short.
    throw new NowpaymentsHttpError(res.status, `NOWPayments ${path} → ${res.status}: ${text.slice(0, 300)}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new NowpaymentsHttpError(502, `NOWPayments ${path} returned non-JSON`);
  }
}

// --- provider HTTP (the ONLY two fns the fake seam replaces) ----------------

// Live invoice responses string their numbers ("id":"5142781661") while their
// older SDK types id as number — accept both (probe-verified 2026-08-09).
const InvoiceResponseSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  invoice_url: z.string(),
});

async function createInvoice(body: {
  price_amount: number;
  price_currency: string;
  order_id: string;
  order_description: string;
  ipn_callback_url: string;
  success_url: string;
  cancel_url: string;
}): Promise<{ id: string; invoice_url: string }> {
  if (isFakeNowpaymentsEnabled()) {
    console.warn("⚠ FAKE NOWPAYMENTS ACTIVE — no real invoice; synthetic id/url.");
    return {
      id: `fakeinv-${randomUUID()}`,
      invoice_url: `${resolveAppUrl()}/settings/billing?fake_invoice=1`,
    };
  }
  const raw = await nowpaymentsFetch("/invoice", { method: "POST", body: JSON.stringify(body) });
  const parsed = InvoiceResponseSchema.safeParse(raw);
  if (!parsed.success) throw new Error("NOWPayments invoice response had an unexpected shape");
  return parsed.data;
}

/** GET /v1/payment/{id} — the server-side truth a credit must agree with.
 * Parsed with the same schema as the IPN body (documented same shape). */
async function fetchPayment(paymentId: string): Promise<NowpaymentsIpn> {
  if (isFakeNowpaymentsEnabled()) {
    // Recipe: payment_id "fake:<status>:<usd>[:<ccy>]" → that exact snapshot.
    const [tag, status, usd, ccy] = paymentId.split(":");
    if (tag === "fake" && (NOWPAYMENTS_STATUSES as readonly string[]).includes(status ?? "")) {
      return IpnSchema.parse({
        payment_id: paymentId,
        payment_status: status,
        price_amount: Number(usd ?? "0"),
        price_currency: ccy ?? "usd",
      });
    }
    throw new NowpaymentsHttpError(404, "fake payment not found");
  }
  const raw = await nowpaymentsFetch(`/payment/${encodeURIComponent(paymentId)}`);
  const parsed = IpnSchema.safeParse(raw);
  if (!parsed.success) throw new NowpaymentsHttpError(502, "NOWPayments payment response had an unexpected shape");
  return parsed.data;
}

// --- top-up checkout --------------------------------------------------------

/**
 * Create a hosted invoice for a one-time top-up. The amount is
 * SERVER-AUTHORITATIVE: snapped to whole cents and validated against the
 * registry limits here; the client never dictates what is charged. order_id is
 * the topup row's UUID, set by us — the IPN's order_id is therefore trusted
 * for correlation (not for money: amounts are re-proven at credit time).
 */
export async function createNowpaymentsTopupCheckout(args: {
  userId: string;
  email: string | null;
  amountMicro: number;
  origin?: string;
  returnPath?: string;
}): Promise<{ url: string }> {
  const cents = Math.round(args.amountMicro / MICRO_PER_CENT);
  const creditMicro = cents * MICRO_PER_CENT;
  const { minTopupMicro, maxTopupMicro } = PAYMENT_PROVIDERS.nowpayments;
  if (!Number.isFinite(cents) || creditMicro < minTopupMicro || creditMicro > maxTopupMicro) {
    throw new InvalidAmountError();
  }
  const topupId = randomUUID();
  const base = args.origin ? args.origin.replace(/\/$/, "") : resolveAppUrl();
  const invoice = await createInvoice({
    price_amount: creditMicro / MICRO_PER_USD,
    price_currency: "usd",
    order_id: topupId,
    order_description: "Char credit top-up",
    // The IPN target is the CANONICAL app URL, never the request Origin — a
    // client-controlled header must not be able to redirect payment webhooks.
    // (Browser return URLs below may use the origin, exactly like stripe.ts.)
    ipn_callback_url: `${resolveAppUrl()}/api/billing/webhook/nowpayments`,
    success_url: withTopupOutcome(base, args.returnPath, "success"),
    cancel_url: withTopupOutcome(base, args.returnPath, "cancelled"),
  });
  await db
    .insert(paymentTopup)
    .values({
      id: topupId,
      userId: args.userId,
      provider: PROVIDER,
      providerRef: invoiceRef(invoice.id),
      amountMicro: creditMicro,
      status: "created",
    })
    .onConflictDoNothing();
  return { url: invoice.invoice_url };
}

// --- IPN handling -----------------------------------------------------------

const invoiceRef = (invoiceId: string) => `inv:${invoiceId}`;
const paymentRef = (paymentId: string) => `pay:${paymentId}`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface TopupRow {
  id: string;
  userId: string;
  providerRef: string;
  amountMicro: number;
  status: string;
}

const topupColumns = {
  id: paymentTopup.id,
  userId: paymentTopup.userId,
  providerRef: paymentTopup.providerRef,
  amountMicro: paymentTopup.amountMicro,
  status: paymentTopup.status,
};

/** Resolve the topup row an IPN refers to. order_id (our UUID) is
 * authoritative; the ref fallbacks cover events whose order_id we never saw
 * (e.g. a row hand-repointed during manual reconciliation). */
async function topupRowForIpn(ipn: NowpaymentsIpn): Promise<TopupRow | null> {
  if (ipn.order_id && UUID_RE.test(ipn.order_id)) {
    const rows = await db
      .select(topupColumns)
      .from(paymentTopup)
      .where(and(eq(paymentTopup.provider, PROVIDER), eq(paymentTopup.id, ipn.order_id)));
    const hit = rows[0];
    if (hit) return hit;
  }
  const refs = [paymentRef(ipn.payment_id)];
  if (ipn.invoice_id) refs.push(invoiceRef(ipn.invoice_id));
  const rows = await db
    .select(topupColumns)
    .from(paymentTopup)
    .where(and(eq(paymentTopup.provider, PROVIDER), inArray(paymentTopup.providerRef, refs)));
  return rows[0] ?? null;
}

/** Persist a payment's latest status onto its row and repoint the pollable ref.
 * Guard: a NON-terminal status only lands if the row isn't already terminal
 * for the SAME payment (out-of-order redelivery must not regress `finished`);
 * a DIFFERENT payment_id takes the row over (a fresh attempt on the same
 * invoice). A terminal status may always land (e.g. finished → refunded). */
async function persistPaymentStatus(
  rowId: string,
  paymentId: string,
  status: NowpaymentsStatus
): Promise<void> {
  const ref = paymentRef(paymentId);
  const noRegress = TERMINAL_STATUSES.has(status)
    ? undefined
    : or(
        ne(paymentTopup.providerRef, ref),
        inArray(paymentTopup.status, NON_TERMINAL_ROW_STATUSES)
      );
  await db
    .update(paymentTopup)
    .set({ providerRef: ref, status, updatedAt: sql`now()` })
    .where(
      and(
        eq(paymentTopup.provider, PROVIDER),
        eq(paymentTopup.id, rowId),
        ...(noRegress ? [noRegress] : [])
      )
    )
    .catch(() => {});
}

/**
 * Process a verified IPN idempotently. Credits the wallet ONLY here and in the
 * reconcile sweep, ONLY for `finished` payments that pass the GET cross-check.
 * Safe to call repeatedly: the ledger's (source, ref_id) unique key applies
 * each `${payment_id}:finished` at most once across retries/replays/sweeps.
 */
export async function handleNowpaymentsIpn(
  ipn: NowpaymentsIpn
): Promise<{ handled: boolean; applied: boolean }> {
  // The webhook ROUTE owns the webhook_event archive row (it holds the raw
  // body); this handler only dispatches. The reconcile sweep never wrote one.
  return dispatchIpn(ipn);
}

/** The archive id for an IPN — payment+status, matching the credit refId shape. */
export function nowpaymentsEventId(ipn: NowpaymentsIpn): string {
  return `${ipn.payment_id}:${ipn.payment_status}`;
}

async function dispatchIpn(ipn: NowpaymentsIpn): Promise<{ handled: boolean; applied: boolean }> {
  const row = await topupRowForIpn(ipn);
  if (!row) {
    if (ipn.payment_status === "finished" || ipn.payment_status === "partially_paid") {
      // Settled (or settling) money we can't attribute → the user paid and
      // won't be credited. Never silent; support reconciles by hand.
      alertPaymentAnomaly("nowpayments-unresolved-order", {
        paymentId: ipn.payment_id,
        orderId: ipn.order_id ?? null,
        invoiceId: ipn.invoice_id ?? null,
        status: ipn.payment_status,
        amountUsd: ipn.price_amount,
      });
    }
    return { handled: false, applied: false };
  }

  switch (ipn.payment_status) {
    case "finished": {
      // Repoint the ref only — the row goes `finished` after the credit lands,
      // never before (a mismatch must not leave a finished-looking uncredited row).
      await persistPaymentStatus(row.id, ipn.payment_id, rowStatusForPending(row.status));
      if (ipn.price_currency !== "usd") {
        alertPaymentAnomaly("nowpayments-currency", {
          paymentId: ipn.payment_id,
          userId: row.userId,
          currency: ipn.price_currency,
        });
        return { handled: true, applied: false };
      }
      let api: NowpaymentsIpn;
      try {
        api = await fetchPayment(ipn.payment_id);
      } catch (err) {
        if (isPermanentNowpaymentsError(err)) {
          // The IPN says finished but the API can't confirm it and never will
          // (404 etc.) — with only a leaked IPN secret this is exactly what a
          // forgery looks like. Alert + no credit; 200 (a retry won't help).
          alertPaymentAnomaly("nowpayments-verify-failed", {
            paymentId: ipn.payment_id,
            userId: row.userId,
            error: nowpaymentsErrCode(err),
          });
          return { handled: true, applied: false };
        }
        throw err; // transient → route 500s → their retry, plus our sweep
      }
      return settleFinishedPayment(row, api, ipn);
    }

    case "partially_paid": {
      await persistPaymentStatus(row.id, ipn.payment_id, ipn.payment_status);
      alertPartialPayment(row, ipn);
      return { handled: true, applied: false };
    }

    case "refunded": {
      // Crypto rail: no clawback path (see module header). Persist + alert so
      // support reconciles the wallet by hand if the payment had credited.
      await persistPaymentStatus(row.id, ipn.payment_id, ipn.payment_status);
      alertPaymentAnomaly("nowpayments-refunded", {
        paymentId: ipn.payment_id,
        userId: row.userId,
        topupId: row.id,
        amountUsd: ipn.price_amount,
      });
      return { handled: true, applied: false };
    }

    case "waiting":
    case "confirming":
    case "confirmed":
    case "sending":
    case "failed":
    case "expired": {
      await persistPaymentStatus(row.id, ipn.payment_id, ipn.payment_status);
      return { handled: true, applied: false };
    }

    default:
      return assertNever(ipn.payment_status);
  }
}

/** While a `finished` claim is being proven, the row keeps a non-terminal
 * status (its current one, or `confirming` if it somehow was still `created`)
 * so a mismatch leaves it visible to the sweep + stuck detector. */
function rowStatusForPending(current: string): NowpaymentsStatus {
  const s = current as NowpaymentsStatus;
  return (NOWPAYMENTS_STATUSES as readonly string[]).includes(current) && !TERMINAL_STATUSES.has(s)
    ? s
    : "confirming";
}

function alertPartialPayment(row: TopupRow, snapshot: NowpaymentsIpn): void {
  alertPaymentAnomaly("nowpayments-partial-payment", {
    paymentId: snapshot.payment_id,
    userId: row.userId,
    topupId: row.id,
    priceUsd: snapshot.price_amount,
    actuallyPaid: snapshot.actually_paid ?? null,
    payCurrency: snapshot.pay_currency ?? null,
  });
}

/**
 * Credit a finished payment. `api` is the GET /v1/payment truth; `ipnClaim`
 * (present on the IPN path, null on the sweep path where `api` IS the source)
 * must agree with it. All three amounts — API, claim, stored row — must match
 * exactly, in USD, or nothing credits.
 */
async function settleFinishedPayment(
  row: TopupRow,
  api: NowpaymentsIpn,
  ipnClaim: NowpaymentsIpn | null
): Promise<{ handled: boolean; applied: boolean }> {
  const apiMicro = Math.round(api.price_amount * MICRO_PER_USD);
  const claimMicro = ipnClaim ? Math.round(ipnClaim.price_amount * MICRO_PER_USD) : apiMicro;
  if (
    api.payment_status !== "finished" ||
    api.price_currency !== "usd" ||
    apiMicro !== row.amountMicro ||
    claimMicro !== apiMicro
  ) {
    if (!alertedOnce(`${row.id}:mismatch`)) {
      alertPaymentAnomaly("nowpayments-finished-mismatch", {
        paymentId: api.payment_id,
        userId: row.userId,
        topupId: row.id,
        apiStatus: api.payment_status,
        apiUsd: api.price_amount,
        apiCurrency: api.price_currency,
        claimUsd: ipnClaim?.price_amount ?? null,
        rowAmountMicro: row.amountMicro,
      });
    }
    return { handled: true, applied: false };
  }
  const refId = `${api.payment_id}:finished`;
  const res = await credit({
    userId: row.userId,
    amountMicro: row.amountMicro,
    source: PROVIDER,
    refId,
    meta: { paymentId: api.payment_id, topupId: row.id, kind: "topup" },
  });
  // applied:false = the (source, ref_id) key rejected a duplicate settled
  // credit — routine for an IPN redelivery or an IPN/sweep race, a replay
  // attack in bursts (payment-watch thresholds it).
  if (!res.applied) noteBlockedReplay(PROVIDER, { userId: row.userId, refId });
  await db
    .update(paymentTopup)
    .set({ providerRef: paymentRef(api.payment_id), status: "finished", updatedAt: sql`now()` })
    .where(and(eq(paymentTopup.provider, PROVIDER), eq(paymentTopup.id, row.id)))
    .catch(() => {});
  if (res.applied) {
    void sendReceipt(row.userId, row.amountMicro, res.balanceMicro, api.payment_id);
  }
  // Top-up bonus campaigns: runs on EVERY settle pass (IPN + sweep, replays
  // included) — idempotent per payment via its dedupe key, and never throws, so
  // it can heal a bonus a crashed earlier delivery lost. Crypto has no
  // chargebacks, so nowpayments bonuses need no clawback ref.
  await applyTopupBonus({
    userId: row.userId,
    provider: PROVIDER,
    topupKey: api.payment_id,
    topupMicro: row.amountMicro,
  });
  // Studio zero-balance queue: same wake-up as the Stripe rail (never throws,
  // idempotent — the runner re-checks the balance before spending).
  await kickQueuedStudioTurns(row.userId);
  // Privacy Pass: a pass IN GRACE renews on this credit (crypto confirmations
  // can take hours). Never throws; idempotent per period.
  await renewPassIfInGrace(row.userId);
  return { handled: true, applied: res.applied };
}

// --- reconcile sweep --------------------------------------------------------

/** Row statuses still worth polling: ours at creation + every non-terminal
 * NOWPayments status (incl. partially_paid — a late completion still credits). */
const NON_TERMINAL_ROW_STATUSES = [
  "created",
  ...NOWPAYMENTS_STATUSES.filter((s) => !TERMINAL_STATUSES.has(s)),
];

/** Give the IPN a fair chance before polling; stop polling once the invoice is
 * long dead (their invoices/payments don't settle after a week). */
const RECONCILE_MIN_AGE_MINUTES = 10;
const RECONCILE_MAX_AGE_DAYS = 7;

// One alert per process per (row, reason) — the sweep re-runs every few
// minutes and a still-broken row must not re-alert each tick (same posture as
// payment-watch's alertedStuck; a redeploy re-alerting is a feature).
const alertedReconcile = new Set<string>();
function alertedOnce(key: string): boolean {
  if (alertedReconcile.has(key)) return true;
  if (alertedReconcile.size > 1000) alertedReconcile.clear();
  alertedReconcile.add(key);
  return false;
}

/**
 * Poll NOWPayments for rows the IPN flow hasn't settled — their IPN retries
 * are finite and store-configured, so a lost `finished` would otherwise be the
 * "user paid, credit never landed" silent failure. Cooperation with the
 * payment-watch stuck detector (which scans only `created`/`waiting`): this
 * sweep POLLS + SETTLES every pollable row, and only ALERTS for old rows in
 * the statuses that detector cannot see (`confirming`/`confirmed`/`sending`).
 * Rows still `inv:` (no IPN ever arrived) are unpollable — the payments-list
 * endpoint is account-JWT-gated — and stay the stuck detector's to flag.
 */
export async function runNowpaymentsReconcileSweep(): Promise<{
  checked: number;
  settled: number;
}> {
  const rows = await db
    .select({
      ...topupColumns,
      ageHours: sql<string>`EXTRACT(EPOCH FROM (now() - ${paymentTopup.createdAt})) / 3600`,
    })
    .from(paymentTopup)
    .where(
      and(
        eq(paymentTopup.provider, PROVIDER),
        inArray(paymentTopup.status, NON_TERMINAL_ROW_STATUSES),
        sql`${paymentTopup.createdAt} < now() - make_interval(mins => ${RECONCILE_MIN_AGE_MINUTES})`,
        sql`${paymentTopup.createdAt} > now() - make_interval(days => ${RECONCILE_MAX_AGE_DAYS})`
      )
    );
  const stuckHours = numEnv(process.env.CHAR_PAYWATCH_STUCK_HOURS, STUCK_TOPUP_HOURS_DEFAULT);
  let checked = 0;
  let settled = 0;
  for (const row of rows) {
    if (!row.providerRef.startsWith("pay:")) continue;
    const paymentId = row.providerRef.slice("pay:".length);
    checked += 1;
    try {
      const api = await fetchPayment(paymentId);
      if (api.payment_status === "finished") {
        const res = await settleFinishedPayment(row, api, null);
        if (res.applied) settled += 1;
        continue;
      }
      // Fresh underpayment discovered by poll (its IPN was lost) → same alert
      // the IPN path fires, once.
      if (api.payment_status === "partially_paid" && row.status !== "partially_paid") {
        alertPartialPayment(row, api);
      }
      await persistPaymentStatus(row.id, paymentId, api.payment_status);
      // The complement of the stuck detector: non-terminal past the stuck age
      // in a status it never scans.
      if (
        Number(row.ageHours) >= stuckHours &&
        ["confirming", "confirmed", "sending"].includes(api.payment_status) &&
        !alertedOnce(`${row.id}:stuck`)
      ) {
        alertPaymentAnomaly("nowpayments-reconcile-stuck", {
          topupId: row.id,
          paymentId,
          userId: row.userId,
          status: api.payment_status,
          ageHours: Math.round(Number(row.ageHours)),
          amountUsd: row.amountMicro / MICRO_PER_USD,
        });
      }
    } catch (err) {
      if (isPermanentNowpaymentsError(err)) {
        // Poll says this payment doesn't exist / can't be read and never will.
        if (!alertedOnce(`${row.id}:lookup`)) {
          alertPaymentAnomaly("nowpayments-reconcile-lookup-failed", {
            topupId: row.id,
            paymentId,
            userId: row.userId,
            error: nowpaymentsErrCode(err),
          });
        }
        continue;
      }
      // Transient (network/5xx/429): next tick retries; don't fail the sweep.
      console.warn("[nowpayments-reconcile] transient poll failure:", nowpaymentsErrCode(err));
    }
  }
  return { checked, settled };
}

// --- provider snapshots (provider-loss resilience) ---------------------------

/**
 * Mirror NOWPayments' record of each payment we know about into
 * provider_snapshot — the crypto rail's half of the daily data-survival export.
 *
 * Per-payment GET, NOT the payments-LIST endpoint: the list requires account-JWT
 * auth we deliberately don't custody (see the module header's provider_ref
 * notes) — the API key only serves GET /payment/{id}. That's sufficient here:
 * every crypto payment exists through OUR invoice (order_id = our topup row),
 * so payment_topup's `pay:` refs within the window ARE the discovery set.
 * A payment the GET 404s (permanent) is skipped; transient errors propagate so
 * the sweep retries next tick. No userId attribution: payment objects carry no
 * cardholder PII, and order→user already lives in payment_topup.
 * Under CHAR_FAKE_NOWPAYMENTS this is a no-op (no provider HTTP to mirror).
 */
export async function exportNowpaymentsSnapshots(opts: {
  windowDays: number;
}): Promise<{ kind: string; upserted: number }[]> {
  if (isFakeNowpaymentsEnabled()) return [{ kind: "payment", upserted: 0 }];
  const { rows } = await db.execute<{ provider_ref: string }>(
    sql`SELECT provider_ref FROM payment_topup
         WHERE provider = ${PROVIDER}
           AND provider_ref LIKE 'pay:%'
           AND created_at > now() - make_interval(days => ${opts.windowDays})`
  );
  let upserted = 0;
  for (const row of rows) {
    const paymentId = row.provider_ref.slice("pay:".length);
    let payment: NowpaymentsIpn;
    try {
      payment = await fetchPayment(paymentId);
    } catch (err) {
      if (isPermanentNowpaymentsError(err)) continue; // gone at the provider — nothing to mirror
      throw err;
    }
    await db
      .insert(providerSnapshot)
      .values({
        provider: PROVIDER,
        kind: "payment",
        externalId: payment.payment_id,
        payload: { ...payment },
        userId: null,
      })
      .onConflictDoUpdate({
        target: [providerSnapshot.provider, providerSnapshot.kind, providerSnapshot.externalId],
        set: { payload: { ...payment }, fetchedAt: sql`now()` },
      });
    upserted += 1;
  }
  return [{ kind: "payment", upserted }];
}
