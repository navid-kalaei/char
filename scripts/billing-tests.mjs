// Billing / prepaid-wallet integration tests for char.
//
// Drives the wallet end-to-end over the public HTTP API the same way the browser
// and Stripe do: auth gating, balance/ledger shape, top-up amount validation,
// and — when Stripe test env is present — signature-verified webhook crediting,
// idempotency, concurrent-credit safety (no lost updates / ledger==balance), and
// refund clawback. Pure pricing math is covered separately by
// scripts/billing-pricing-tests.ts (the pricing-exactness ship gate).
//
// Self-contained: boots its OWN isolated `next dev` (captcha bypassed) on
// BILLING_PORT (default 3197) with NEXT_DIST_DIR=.next-billing, so the user's dev
// server + .next are untouched. Just run it:
//   node scripts/billing-tests.mjs
// To run against a server you already have up instead, set CHAR_BASE=<url>.
//
// Webhook tests are GATED on STRIPE_SECRET_KEY + STRIPE_WEBHOOK_SECRET being set
// in THIS process AND matching the running server's values (they must share the
// same .env). When unset, those tests are SKIPPED LOUDLY (logged, never silently
// passed). Admin comp-credit tests run only when CHAR_ADMIN_EMAIL/PASSWORD point
// at an admin account.

import Stripe from "stripe";
import pg from "pg";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { userRefOf } from "./lib/test-ids.mjs";
import { totp } from "./totp.mjs";

// Pull .env.local into process.env (DATABASE_URL etc. for the child server, and
// any STRIPE_* keys that ungate the webhook tests) without overriding real env.
// Runs BEFORE the STRIPE_* consts below so those pick up .env.local values.
function loadEnvLocal() {
  let raw = "";
  try {
    raw = readFileSync(".env.local", "utf8");
  } catch {
    return;
  }
  for (const line of raw.split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}
loadEnvLocal();

// Self-booting like e2e-smoke.mjs: with no CHAR_BASE we boot our OWN `next dev`
// on an isolated port + NEXT_DIST_DIR (.next-billing), so the user's dev server
// and its .next dir are never touched. Set CHAR_BASE=<url> to run against a
// server you already have running instead (e.g. your :3000 dev).
const EXTERNAL = process.env.CHAR_BASE ?? null;
const PORT = Number(process.env.BILLING_PORT ?? 3197);
const CHAR = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now(); // unique suffix so event ids don't collide across runs
// A FRESH user per run (unless pinned via BILLING_TEST_EMAIL): the chat
// rate-limit test (TEST 8) is keyed on the user, so a reused email would inherit
// the previous run's exhausted window and false-fail on a rapid re-run.
const EMAIL = process.env.BILLING_TEST_EMAIL ?? `billing-test-${RUN}@local.dev`;
const PASSWORD = process.env.BILLING_TEST_PASSWORD ?? "password12345";
const STRIPE_SECRET = process.env.STRIPE_SECRET_KEY ?? "";
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? "";
// NOWPayments (crypto rail, TEST 9). The self-booted server gets DUMMY keys +
// the CHAR_FAKE_NOWPAYMENTS provider-HTTP seam (see bootServer), so the section
// is hermetic and always runs. Against CHAR_BASE we can't inject env: it runs
// only when that server was booted with the seam and shares this .env.local's
// IPN secret — otherwise it skips loudly.
const NP_EMAIL = `billing-test-np-${RUN}@local.dev`;
const NP_IPN_SECRET = EXTERNAL ? (process.env.NOWPAYMENTS_IPN_SECRET ?? "") : "test-ipn-secret";
const NP_READY = !EXTERNAL || (!!process.env.CHAR_FAKE_NOWPAYMENTS && !!NP_IPN_SECRET);
// Promo + webhook-archive section (TEST 10). Hermetic on the self-booted
// server: when .env.local has no Stripe secrets, bootServer injects DUMMIES and
// the section signs with the same dummy (generateTestHeaderString is offline —
// no Stripe API involved). Needs the DB to seed campaigns; against CHAR_BASE it
// runs only when the real webhook secret is shared.
const PROMO_EMAIL = `billing-test-promo-${RUN}@local.dev`;
const DUMMY_WEBHOOK_SECRET = "whsec_billing_test_dummy";
const PROMO_HOOK_SECRET = EXTERNAL ? WEBHOOK_SECRET : WEBHOOK_SECRET || DUMMY_WEBHOOK_SECRET;
const PROMO_READY = !!process.env.DATABASE_URL && !!PROMO_HOOK_SECRET;

let pass = 0;
let fail = 0;
let skipped = 0;
function check(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}
function skip(name, why) {
  skipped++;
  console.log(`  \x1b[33m⊘ SKIP\x1b[0m ${name} — ${why}`);
}

function cookiesFrom(res, prev = "") {
  const set = res.headers.getSetCookie?.() ?? [];
  if (!set.length) return prev;
  const jar = new Map(prev ? prev.split("; ").map((c) => [c.split("=")[0], c]) : []);
  for (const c of set) {
    const first = c.split(";")[0];
    jar.set(first.split("=")[0], first);
  }
  return [...jar.values()].join("; ");
}

async function signIn(email, password, name) {
  await fetch(`${CHAR}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: CHAR },
    body: JSON.stringify({ email, password, name }),
  }).catch(() => {});
  const signin = await fetch(`${CHAR}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: CHAR },
    body: JSON.stringify({ email, password }),
  });
  if (!signin.ok) throw new Error(`sign-in failed: ${signin.status} ${await signin.text()}`);
  let cookie = cookiesFrom(signin);
  const f = async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: cookie };
    if (opts.method && opts.method !== "GET") headers.Origin = CHAR;
    const res = await fetch(`${CHAR}${path}`, { ...opts, headers });
    cookie = cookiesFrom(res, cookie);
    return res;
  };
  // The nightly-seeded admin is 2FA-enrolled (withAdmin demands it), so its
  // sign-in lands in a challenge; the comp-credit tests need it satisfied.
  // Regular test users are never enrolled — skip.
  const totpSecret = process.env.CHAR_ADMIN_TOTP_SECRET || "";
  if (totpSecret && email === process.env.CHAR_ADMIN_EMAIL) {
    const chal = await f("/api/auth/two-factor/verify-totp", json({ code: totp(totpSecret) }));
    if (!chal.ok) throw new Error(`admin TOTP challenge failed: ${chal.status}`);
  }
  return f;
}

async function getUserId(f) {
  const res = await f("/api/auth/get-session");
  const data = await res.json().catch(() => ({}));
  return data?.user?.id ?? null;
}

async function getBalance(f) {
  const res = await f("/api/billing/balance");
  return res.ok ? await res.json() : null;
}

async function ledgerSum(f) {
  const res = await f("/api/billing/ledger?limit=200");
  if (!res.ok) return null;
  const { entries } = await res.json();
  const cents = entries.reduce((acc, e) => acc + Math.round(e.amountUsd * 100), 0);
  return cents / 100;
}

const json = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
// /api/settings is PUT-only (POST → 405); json() above stays for POST routes.
const put = (body) => ({
  method: "PUT",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

// Build + sign a synthetic Stripe event and POST it to the webhook.
function makeStripe() {
  return new Stripe(STRIPE_SECRET || "sk_test_dummy", { apiVersion: "2026-05-27.dahlia" });
}
async function postWebhook(stripe, event, { badSig = false, secret = WEBHOOK_SECRET } = {}) {
  const payload = JSON.stringify(event);
  const header = badSig
    ? "t=1,v1=deadbeef"
    : stripe.webhooks.generateTestHeaderString({ payload, secret });
  return fetch(`${CHAR}/api/billing/webhook/stripe`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": header },
    body: payload,
  });
}
function checkoutEvent(id, userId, cents, { type = "checkout.session.completed", paymentStatus = "paid", sessionId = null } = {}) {
  return {
    id,
    type,
    data: {
      object: {
        id: sessionId ?? `cs_${id}`,
        object: "checkout.session",
        payment_status: paymentStatus,
        amount_total: cents,
        metadata: { userId },
      },
    },
  };
}
function refundEvent(id, userId, cents) {
  return {
    id,
    type: "charge.refunded",
    data: {
      object: {
        id: `ch_${id}`,
        object: "charge",
        amount_refunded: cents,
        metadata: { userId },
        customer: null,
      },
    },
  };
}
// Create a REAL test-mode charge carrying metadata.userId — the dispute and EFW
// handlers both hit live Stripe for the charge. Prefer the legacy
// charges.create(tok_visa); if the account/apiVersion rejects it, fall back to a
// confirmed PaymentIntent and tag its charge with metadata.userId (PI metadata
// doesn't propagate to the charge). Throws when neither path works.
async function createTestCharge(stripe, userId, description) {
  try {
    const charge = await stripe.charges.create({
      amount: 1500, currency: "usd", source: "tok_visa",
      metadata: { userId }, description,
    });
    return charge.id;
  } catch {
    const pi = await stripe.paymentIntents.create({
      amount: 1500, currency: "usd", payment_method: "pm_card_visa",
      confirm: true, metadata: { userId },
      automatic_payment_methods: { enabled: true, allow_redirects: "never" },
    });
    const cid = typeof pi.latest_charge === "string" ? pi.latest_charge : pi.latest_charge?.id;
    if (!cid) throw new Error("PaymentIntent produced no charge");
    await stripe.charges.update(cid, { metadata: { userId } });
    return cid;
  }
}

// The EFW handler's auto-refund uses reason "fraudulent" (CORRECT product
// behavior), which makes Stripe Radar auto-add the card FINGERPRINT to the
// sandbox block list. Every named test card (tok_visa/pm_card_visa) shares ONE
// 4242 fingerprint, so a single EFW poisons every later 4242 charge — in this
// run AND the next ("generic_decline" that is really block_if_in_blocklist;
// burned 2026-08-16..23). Scrub it before the charge fixtures and again after
// the EFW test. Test-mode Radar hygiene only: prod keeps its blocklist.
async function scrubFingerprintBlocklist(stripe) {
  const lists = await stripe.radar.valueLists.list({ limit: 100 }).catch(() => null);
  const fpList = lists?.data.find((l) => l.alias === "card_fingerprint_blocklist");
  if (!fpList) return;
  const items = await stripe.radar.valueListItems.list({ value_list: fpList.id, limit: 100 }).catch(() => null);
  for (const it of items?.data ?? []) await stripe.radar.valueListItems.del(it.id).catch(() => {});
  if (items?.data.length) console.log(`  (scrubbed ${items.data.length} EFW-induced card-fingerprint blocklist entr${items.data.length === 1 ? "y" : "ies"})`);
}

// A dispute references a REAL charge id — the handler retrieves the charge from
// Stripe to resolve the user, so `chargeId` must be a charge created with
// metadata.userId on the same test account.
function disputeEvent(id, chargeId, cents) {
  return {
    id,
    type: "charge.dispute.created",
    data: {
      object: {
        id: `dp_${id}`,
        object: "dispute",
        charge: chargeId,
        amount: cents,
        currency: "usd",
      },
    },
  };
}
// An EFW references a REAL charge id — the handler issues refunds.create against
// live (test-mode) Stripe, so `chargeId` must exist on the same test account.
function efwEvent(id, chargeId) {
  return {
    id,
    type: "radar.early_fraud_warning.created",
    data: {
      object: {
        id: `issfr_${id}`,
        object: "radar.early_fraud_warning",
        charge: chargeId,
        actionable: true,
        fraud_type: "made_with_stolen_card",
      },
    },
  };
}

// ── Server lifecycle (mirrors e2e-smoke.mjs) ─────────────────────────────────
// Build + sign a synthetic NOWPayments IPN and POST it to the webhook. Signing
// mirrors their documented algorithm exactly (deep key sort → JSON.stringify →
// HMAC-SHA512 hex in x-nowpayments-sig) — the analog of postWebhook above.
function npSortDeep(v) {
  if (Array.isArray(v)) return v.map(npSortDeep);
  if (v && typeof v === "object") {
    return Object.keys(v)
      .sort()
      .reduce((acc, k) => ((acc[k] = npSortDeep(v[k])), acc), {});
  }
  return v;
}
async function postNowpaymentsIpn(payload, { badSig = false } = {}) {
  const sig = badSig
    ? "deadbeef".repeat(16) // right length, wrong value
    : createHmac("sha512", NP_IPN_SECRET)
        .update(JSON.stringify(npSortDeep(payload)))
        .digest("hex");
  return fetch(`${CHAR}/api/billing/webhook/nowpayments`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-nowpayments-sig": sig },
    body: JSON.stringify(payload),
  });
}
// A realistic IPN body. paymentId doubles as the fake-API control channel:
// "fake:<status>:<usd>[:<ccy>]" is what the server's fake GET /payment returns.
function npIpn(paymentId, status, orderId, { priceUsd = 16, currency = "usd" } = {}) {
  return {
    payment_id: paymentId,
    payment_status: status,
    price_amount: priceUsd,
    price_currency: currency,
    pay_currency: "ltc",
    actually_paid: status === "partially_paid" ? priceUsd * 0.6 : priceUsd,
    order_id: orderId,
    invoice_id: 111222333,
    purchase_id: "555",
  };
}

async function waitForServer(timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${CHAR}/api/auth/get-session`);
      if (r.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-billing)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-billing",
      PORT: String(PORT),
      // Disable captcha so the harness's headless sign-up succeeds.
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      // Don't rate-limit auth (sign-up) — the chat rate-limit test (TEST 8) is a
      // SEPARATE limiter (CHAT_RATE_PER_MIN) and is unaffected by this.
      AUTH_DISABLE_RATELIMIT: "1",
      // Low top-up cap so TEST 2 can exercise the 429 wall with 3 real
      // Checkout creates instead of the production default of 10.
      CHAR_TOPUP_MAX_PER_HOUR: "3",
      // Cap /api/chat at ONE in-flight turn so TEST 7b can prove the busy-503
      // path with three parallel requests. Every other chat turn in this suite
      // is sequential, so a cap of 1 is invisible to them.
      CHAR_CHAT_MAX_CONCURRENT: "1",
      // Pin the chat rate limit LOW so TEST 8's burst is small and fast. It used
      // to ride the production default of 30/min, which was survivable while the
      // burst addressed a bogus character and every request failed instantly.
      // Since §10 A3 put the chat in the path, the route resolves it BEFORE the
      // limiter, so the burst has to be real turns — and 33 sequential turns
      // against a concurrency cap of 1 take longer than the limiter's own
      // one-minute window, so the count reset and the 429 never came. A low
      // limit makes the test independent of how long a turn takes.
      CHAT_RATE_PER_MIN: "5",
      // Crypto rail (TEST 9): dummy keys + the fake provider-HTTP seam make the
      // section hermetic — IPN verification, crediting, idempotency and alerts
      // all run REAL; only NOWPayments' invoice/payment HTTP is faked.
      NOWPAYMENTS_API_KEY: "test-api-key",
      NOWPAYMENTS_IPN_SECRET: NP_IPN_SECRET,
      CHAR_FAKE_NOWPAYMENTS: "1",
      // Promo section (TEST 10): dummy Stripe secrets when .env.local has none
      // — signature verification + the archive run hermetically (constructEvent
      // is offline); TEST 3+'s gating on the REAL keys is unchanged. A low
      // redeem rate cap lets the 429 wall be exercised with 3 requests.
      STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY || "sk_test_dummy",
      STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET || DUMMY_WEBHOOK_SECRET,
      CHAR_PROMO_RATE_PER_MIN: "4",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

// Teardown of the throwaway per-run users via the ONE shared sweep
// (scripts/lib/test-cleanup.mjs) — covers the side-effect tables the old
// hand-rolled list missed (chat_rate_hit, character_card/lineage, chat_active,
// analytics_event). Skipped without DATABASE_URL.
async function cleanupUser() {
  if (!process.env.DATABASE_URL || process.env.BILLING_TEST_EMAIL) return; // don't nuke a pinned user
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    // Matches both per-run users — `billing-test-${RUN}@…` and TEST 9's
    // `billing-test-np-${RUN}@…` — and nothing else (RUN is a unique timestamp).
    await wipeTestFootprint(pool, { emailLike: `billing-test-%${RUN}@local.dev` });
  } finally {
    await pool.end().catch(() => {});
  }
}

/** One short-lived pool for the handful of DB lookups the HTTP suite needs. */
async function withPool(fn) {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    return await fn(pool);
  } finally {
    await pool.end().catch(() => {});
  }
}

async function runTests() {
  console.log(`\nBilling tests → ${CHAR}`);

  // TEST 0 — auth gating: every billing route rejects an anonymous caller.
  console.log("\nTEST 0 — unauthenticated requests are rejected");
  {
    const b = await fetch(`${CHAR}/api/billing/balance`);
    check("GET /api/billing/balance without session → 401", b.status === 401);
    const l = await fetch(`${CHAR}/api/billing/ledger`);
    check("GET /api/billing/ledger without session → 401", l.status === 401);
    const t = await fetch(`${CHAR}/api/billing/topups`, json({ amountUsd: 25 }));
    check("POST /api/billing/topups without session → 401", t.status === 401);
    const i = await fetch(`${CHAR}/api/billing/topups/intent`, json({ amountUsd: 25 }));
    check("POST /api/billing/topups/intent without session → 401", i.status === 401);
    const pm = await fetch(`${CHAR}/api/billing/payment-methods`);
    check("GET /api/billing/payment-methods without session → 401", pm.status === 401);
    const sp = await fetch(`${CHAR}/api/billing/spend`);
    check("GET /api/billing/spend without session → 401", sp.status === 401);
    const se = await fetch(`${CHAR}/api/billing/spend/events?day=2026-01-01&category=chat`);
    check("GET /api/billing/spend/events without session → 401", se.status === 401);
    const ph = await fetch(`${CHAR}/api/billing/payments`);
    check("GET /api/billing/payments without session → 401", ph.status === 401);
    const a = await fetch(`${CHAR}/api/admin/users/zzzzzzzzzzzz/billing`);
    check("GET /api/admin/users/[id]/billing without session → 401", a.status === 401);
  }

  const f = await signIn(EMAIL, PASSWORD, "billing-test");

  // TEST 0b — param hardening: garbage query params are a 400, never a NaN
  // page or an unclamped read (the ledger route used to Number() blindly).
  console.log("\nTEST 0b — query-param validation");
  {
    const bad = await f("/api/billing/ledger?limit=abc");
    check("ledger ?limit=abc → 400", bad.status === 400);
    const led = await f("/api/billing/ledger?limit=5");
    const ledBody = await led.json();
    check("ledger returns entries + total", Array.isArray(ledBody.entries) && typeof ledBody.total === "number");
    const badDays = await f("/api/billing/spend?days=7");
    check("spend ?days=7 (not 30|90) → 400", badDays.status === 400);
    const spend = await f("/api/billing/spend");
    const spendBody = await spend.json();
    check(
      "spend returns daily + categories + cells",
      Array.isArray(spendBody.daily) && Array.isArray(spendBody.categories) && Array.isArray(spendBody.cells)
    );
    const badCat = await f("/api/billing/spend/events?day=2026-01-01&category=nope");
    check("spend/events bad category → 400", badCat.status === 400);
    const badDay = await f("/api/billing/spend/events?day=Jan-1&category=chat");
    check("spend/events bad day → 400", badDay.status === 400);
    const pay = await f("/api/billing/payments");
    const payBody = await pay.json();
    check(
      "payments returns entries + total + attempts",
      Array.isArray(payBody.entries) && typeof payBody.total === "number" && Array.isArray(payBody.attempts)
    );
  }
  const userId = await getUserId(f);
  check("resolved a session userId", typeof userId === "string" && userId.length > 0);
  // §10 A2: admin routes address an account by `user.short_id`, not the uuid.
  const userRef = await withPool((pool) => userRefOf(pool, userId));

  // TEST 1 — balance shape.
  console.log("\nTEST 1 — balance endpoint shape");
  {
    const bal = await getBalance(f);
    check("balance returns JSON", !!bal);
    check("has numeric balanceUsd", typeof bal?.balanceUsd === "number");
    check("has availableUsd", typeof bal?.availableUsd === "number");
    check("reports managedEnabled flag", typeof bal?.managedEnabled === "boolean");
    check("reports topupEnabled flag", typeof bal?.topupEnabled === "boolean");
  }

  // TEST 2 — top-up amount validation is server-side.
  console.log("\nTEST 2 — top-up amount validation (server-authoritative)");
  {
    // Min lowered $10 → $2 for the Studio's dollar packs (owner, 2026-08-10).
    const tooSmall = await f("/api/billing/topups", json({ amountUsd: 1 }));
    check("below $2 minimum → 400", tooSmall.status === 400);
    // Cool down the per-user throttle before the next create.
    await new Promise((r) => setTimeout(r, 2100));
    // Audit F5: a card-testing-sized amount must be refused server-side.
    const tooBig = await f("/api/billing/topups", json({ amountUsd: 10_000 }));
    check("above $500 maximum → 400", tooBig.status === 400);
    await new Promise((r) => setTimeout(r, 2100));
    const ten = await f("/api/billing/topups", json({ amountUsd: 10 }));
    if (STRIPE_SECRET) {
      const data = await ten.json().catch(() => ({}));
      check("$10 with Stripe configured → 200 + Checkout url", ten.status === 200 && typeof data.url === "string");
    } else {
      check("$10 with Stripe unconfigured → 503 (config)", ten.status === 503);
    }
    // Provider registry dispatch: an explicit known provider behaves like the
    // default (wire-compat), an unknown one fails zod validation.
    await new Promise((r) => setTimeout(r, 2100));
    const explicit = await f("/api/billing/topups", json({ amountUsd: 10, provider: "stripe" }));
    check(
      "explicit provider:'stripe' → same branch as default",
      STRIPE_SECRET ? explicit.status === 200 : explicit.status === 503
    );
    await new Promise((r) => setTimeout(r, 2100));
    const bogus = await f("/api/billing/topups", json({ amountUsd: 25, provider: "bogus" }));
    check("unknown provider → 400 (invalid_amount body parse)", bogus.status === 400);
    // Hourly hard cap (card-testing wall). Only meaningful on the self-booted
    // server (CHAR_TOPUP_MAX_PER_HOUR=3) with Stripe keys (each 200 create
    // writes the payment_topup row the cap counts). Rows so far: 2 (ten + explicit).
    if (STRIPE_SECRET && !EXTERNAL) {
      await new Promise((r) => setTimeout(r, 2100));
      const third = await f("/api/billing/topups", json({ amountUsd: 10 }));
      check("3rd create in the hour still passes (count 2 < cap 3)", third.status === 200);
      await new Promise((r) => setTimeout(r, 2100));
      const fourth = await f("/api/billing/topups", json({ amountUsd: 10 }));
      const fb = await fourth.json().catch(() => ({}));
      check("4th create → 429 rate_limited (hourly cap)", fourth.status === 429 && fb?.code === "rate_limited", `${fourth.status} ${JSON.stringify(fb)}`);
    } else {
      skip("hourly top-up cap 429", EXTERNAL ? "external server (cap env unknown)" : "STRIPE_SECRET_KEY not set (no rows to count)");
    }
  }

  // TEST 3+ — webhook crediting. Requires Stripe test env shared with the server.
  if (!STRIPE_SECRET || !WEBHOOK_SECRET) {
    skip("webhook credit / idempotency / concurrency / refund", "STRIPE_SECRET_KEY + STRIPE_WEBHOOK_SECRET not set");
  } else {
    const stripe = makeStripe();

    console.log("\nTEST 3 — webhook signature + credit + idempotency");
    {
      const bad = await postWebhook(stripe, checkoutEvent(`evt_bad_${RUN}`, userId, 1500), { badSig: true });
      check("invalid signature → 400", bad.status === 400);

      const before = (await getBalance(f)).balanceUsd;
      const evtId = `evt_topup_${RUN}`;
      const ok = await postWebhook(stripe, checkoutEvent(evtId, userId, 1500));
      check("valid checkout.session.completed → 200", ok.status === 200);
      // Webhook credit is synchronous in the handler, but allow a beat.
      await new Promise((r) => setTimeout(r, 300));
      const after = (await getBalance(f)).balanceUsd;
      check("balance credited by $15.00", Math.round((after - before) * 100) === 1500, `Δ=${(after - before).toFixed(2)}`);

      // Replay the SAME event id → no second credit.
      const replay = await postWebhook(stripe, checkoutEvent(evtId, userId, 1500));
      check("replay returns 200", replay.status === 200);
      await new Promise((r) => setTimeout(r, 300));
      const afterReplay = (await getBalance(f)).balanceUsd;
      check("replay does NOT double-credit (idempotent)", Math.round((afterReplay - after) * 100) === 0, `Δ=${(afterReplay - after).toFixed(2)}`);
    }

    console.log("\nTEST 3b — async payment flow (audit F1): unpaid completed → async_payment_succeeded");
    {
      // A delayed-notification method (ACH etc.): `completed` arrives UNPAID and
      // must credit nothing; the later `async_payment_succeeded` is the one
      // settled event and credits exactly once.
      const before = (await getBalance(f)).balanceUsd;
      const sessionId = `cs_async_${RUN}`;
      const unpaid = await postWebhook(
        stripe,
        checkoutEvent(`evt_async_unpaid_${RUN}`, userId, 2000, { paymentStatus: "unpaid", sessionId })
      );
      check("completed with payment_status=unpaid → 200", unpaid.status === 200);
      await new Promise((r) => setTimeout(r, 300));
      const afterUnpaid = (await getBalance(f)).balanceUsd;
      check("unpaid completed credits NOTHING", Math.round((afterUnpaid - before) * 100) === 0, `Δ=${(afterUnpaid - before).toFixed(2)}`);

      const succEvt = `evt_async_succ_${RUN}`;
      const succ = await postWebhook(
        stripe,
        checkoutEvent(succEvt, userId, 2000, { type: "checkout.session.async_payment_succeeded", sessionId })
      );
      check("async_payment_succeeded → 200", succ.status === 200);
      await new Promise((r) => setTimeout(r, 300));
      const afterSucc = (await getBalance(f)).balanceUsd;
      check("async settle credits the $20.00", Math.round((afterSucc - before) * 100) === 2000, `Δ=${(afterSucc - before).toFixed(2)}`);

      // Replay the async event → idempotent, no double credit.
      await postWebhook(stripe, checkoutEvent(succEvt, userId, 2000, { type: "checkout.session.async_payment_succeeded", sessionId }));
      await new Promise((r) => setTimeout(r, 300));
      const afterReplay = (await getBalance(f)).balanceUsd;
      check("async replay does NOT double-credit", Math.round((afterReplay - afterSucc) * 100) === 0, `Δ=${(afterReplay - afterSucc).toFixed(2)}`);

      // async_payment_failed: no wallet write, 200 (alert + bookkeeping only).
      const fail = await postWebhook(
        stripe,
        checkoutEvent(`evt_async_fail_${RUN}`, userId, 2000, { type: "checkout.session.async_payment_failed", paymentStatus: "unpaid", sessionId: `cs_asyncfail_${RUN}` })
      );
      check("async_payment_failed → 200, applied:false", fail.status === 200 && (await fail.json().catch(() => ({}))).applied === false);
      await new Promise((r) => setTimeout(r, 300));
      const afterFail = (await getBalance(f)).balanceUsd;
      check("async failure does not move the balance", Math.round((afterFail - afterReplay) * 100) === 0, `Δ=${(afterFail - afterReplay).toFixed(2)}`);

      // expired: routine bookkeeping, 200, no wallet write.
      const exp = await postWebhook(
        stripe,
        checkoutEvent(`evt_expired_${RUN}`, userId, 2000, { type: "checkout.session.expired", paymentStatus: "unpaid", sessionId: `cs_expired_${RUN}` })
      );
      check("checkout.session.expired → 200", exp.status === 200);
    }

    console.log("\nTEST 4 — concurrent credits: no lost updates, ledger == balance");
    {
      const before = (await getBalance(f)).balanceUsd;
      // 5 distinct $4 credits fired together — the wallet row lock must serialise
      // them so none is lost (final balance == before + $20).
      await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          postWebhook(stripe, checkoutEvent(`evt_conc_${RUN}_${i}`, userId, 400))
        )
      );
      await new Promise((r) => setTimeout(r, 500));
      const after = (await getBalance(f)).balanceUsd;
      check("5×$4 concurrent credits all applied (no lost update)", Math.round((after - before) * 100) === 2000, `Δ=${(after - before).toFixed(2)}`);
      const sum = await ledgerSum(f);
      const bal = (await getBalance(f)).balanceUsd;
      check("ledger sum == cached balance (invariant)", Math.round(sum * 100) === Math.round(bal * 100), `sum=${sum} bal=${bal}`);
    }

    console.log("\nTEST 5 — refund clawback");
    {
      const before = (await getBalance(f)).balanceUsd;
      const r = await postWebhook(stripe, refundEvent(`evt_refund_${RUN}`, userId, 500));
      check("charge.refunded → 200", r.status === 200);
      await new Promise((res) => setTimeout(res, 300));
      const after = (await getBalance(f)).balanceUsd;
      check("balance reduced by $5.00 (clawback)", Math.round((before - after) * 100) === 500, `Δ=${(before - after).toFixed(2)}`);
      const sum = await ledgerSum(f);
      check("ledger sum still == balance after refund", Math.round(sum * 100) === Math.round(after * 100), `sum=${sum} bal=${after}`);
    }

    // Self-heal a sandbox poisoned by a prior run's EFW test (see helper).
    await scrubFingerprintBlocklist(stripe);

    console.log("\nTEST 5b — chargeback (charge.dispute.created): clawback + needsReview");
    {
      // A real test-mode charge carrying metadata.userId — the dispute handler
      // RETRIEVES the charge to resolve the user (unlike refund, which reads the
      // event inline).
      let chargeId = null;
      try {
        chargeId = await createTestCharge(stripe, userId, "char billing-tests dispute fixture");
      } catch (e2) {
        skip("chargeback end-to-end", `could not create a Stripe test charge (${e2?.message ?? e2})`);
      }
      if (chargeId) {
        const before = (await getBalance(f)).balanceUsd;
        const evtId = `evt_dispute_${RUN}`;
        const r = await postWebhook(stripe, disputeEvent(evtId, chargeId, 500));
        check("charge.dispute.created → 200", r.status === 200, `status ${r.status}`);
        await new Promise((res) => setTimeout(res, 400));
        const after = (await getBalance(f)).balanceUsd;
        check("balance clawed back by $5.00 (chargeback)", Math.round((before - after) * 100) === 500, `Δ=${(before - after).toFixed(2)}`);
        // The chargeback ledger row is flagged for manual review (needsReview).
        const { entries } = await (await f("/api/billing/ledger?limit=200")).json();
        const cb = entries.find((e) => e.kind === "chargeback" && e.meta?.disputeId === `dp_${evtId}`);
        check("chargeback ledger entry exists with needsReview=true", !!cb && cb.meta?.needsReview === true, JSON.stringify(cb?.meta));
        // Replay the SAME dispute event → no double clawback (idempotent on event id).
        const replay = await postWebhook(stripe, disputeEvent(evtId, chargeId, 500));
        check("dispute replay returns 200", replay.status === 200);
        await new Promise((res) => setTimeout(res, 300));
        const afterReplay = (await getBalance(f)).balanceUsd;
        check("dispute replay does NOT double-claw (idempotent)", Math.round((after - afterReplay) * 100) === 0, `Δ=${(after - afterReplay).toFixed(2)}`);
        const sum = await ledgerSum(f);
        check("ledger sum == balance after chargeback", Math.round(sum * 100) === Math.round(afterReplay * 100), `sum=${sum} bal=${afterReplay}`);
      }
    }

    console.log("\nTEST 5c — dispute on a MISSING charge is not silently dropped");
    {
      const before = (await getBalance(f)).balanceUsd;
      // A dispute referencing a charge that doesn't exist on this account →
      // charges.retrieve 404s (permanent) → handler alerts + returns applied:false
      // (200, no 3-day retry storm). Key guarantee: it neither claws nor crashes,
      // and surfaces an alert rather than vanishing.
      const res = await postWebhook(stripe, disputeEvent(`evt_missing_${RUN}`, `ch_does_not_exist_${RUN}`, 500));
      const body = await res.json().catch(() => ({}));
      check("missing-charge dispute → 200 applied:false (permanent: alerted, not retried)", res.status === 200 && body.applied === false, `status ${res.status} ${JSON.stringify(body)}`);
      await new Promise((r) => setTimeout(r, 300));
      const after = (await getBalance(f)).balanceUsd;
      check("missing-charge dispute did not move the balance", Math.round((before - after) * 100) === 0, `Δ=${(before - after).toFixed(2)}`);
    }

    console.log("\nTEST 5d — non-USD event is NOT credited (currency guard)");
    {
      const before = (await getBalance(f)).balanceUsd;
      const eurCheckout = {
        id: `evt_eur_${RUN}`,
        type: "checkout.session.completed",
        data: {
          object: {
            id: `cs_eur_${RUN}`,
            object: "checkout.session",
            payment_status: "paid",
            amount_total: 5000,
            currency: "eur",
            metadata: { userId },
          },
        },
      };
      const res = await postWebhook(stripe, eurCheckout);
      const body = await res.json().catch(() => ({}));
      check("EUR checkout → 200 applied:false (not credited)", res.status === 200 && body.applied === false, `status ${res.status} ${JSON.stringify(body)}`);
      await new Promise((r) => setTimeout(r, 300));
      const after = (await getBalance(f)).balanceUsd;
      check("EUR checkout did not credit the wallet", Math.round((after - before) * 100) === 0, `Δ=${(after - before).toFixed(2)}`);
    }

    console.log("\nTEST 5e — early fraud warning auto-refunds the charge");
    {
      // radar.early_fraud_warning.created → the handler issues a REAL (test-mode)
      // full refund. The wallet must NOT move on the EFW itself — the clawback
      // arrives via the refund's own charge.refunded webhook (simulated below,
      // since Stripe can't deliver to this local server).
      let chargeId = null;
      try {
        chargeId = await createTestCharge(stripe, userId, "char billing-tests EFW fixture");
      } catch (e2) {
        skip("EFW auto-refund end-to-end", `could not create a Stripe test charge (${e2?.message ?? e2})`);
      }
      if (chargeId) {
        const before = (await getBalance(f)).balanceUsd;
        const r = await postWebhook(stripe, efwEvent(`evt_efw_${RUN}`, chargeId));
        const rBody = await r.json().catch(() => ({}));
        check("EFW → 200 applied:true (refund issued)", r.status === 200 && rBody.applied === true, `status ${r.status} ${JSON.stringify(rBody)}`);
        const refreshed = await stripe.charges.retrieve(chargeId);
        check("charge is fully refunded on Stripe", refreshed.refunded === true, `refunded=${refreshed.refunded}`);
        const mid = (await getBalance(f)).balanceUsd;
        check("EFW itself did not move the balance (clawback rides charge.refunded)", Math.round((before - mid) * 100) === 0, `Δ=${(before - mid).toFixed(2)}`);

        // Simulate the charge.refunded webhook the refund triggers → clawback once.
        const refunded = {
          id: `evt_efw_refund_${RUN}`,
          type: "charge.refunded",
          data: {
            object: {
              id: chargeId,
              object: "charge",
              amount_refunded: refreshed.amount_refunded,
              metadata: { userId },
              customer: null,
            },
          },
        };
        const cr = await postWebhook(stripe, refunded);
        check("follow-up charge.refunded → 200", cr.status === 200);
        await new Promise((res) => setTimeout(res, 300));
        const after = (await getBalance(f)).balanceUsd;
        check("balance clawed back by the refunded $15.00", Math.round((mid - after) * 100) === 1500, `Δ=${(mid - after).toFixed(2)}`);

        // A SECOND EFW for the now-refunded charge (new event id → new idempotency
        // key) hits Stripe's charge_already_refunded → permanent → alert + no-op.
        const again = await postWebhook(stripe, efwEvent(`evt_efw_again_${RUN}`, chargeId));
        const againBody = await again.json().catch(() => ({}));
        check("EFW on already-refunded charge → 200 applied:false (permanent, no retry storm)", again.status === 200 && againBody.applied === false, `status ${again.status} ${JSON.stringify(againBody)}`);
        const sum = await ledgerSum(f);
        check("ledger sum == balance after EFW flow", Math.round(sum * 100) === Math.round(after * 100), `sum=${sum} bal=${after}`);
      }
    }

    // Scrub the fingerprint the EFW auto-refund just blocklisted (see helper).
    await scrubFingerprintBlocklist(stripe);

    console.log("\nTEST 5f — EFW on a MISSING charge is not silently dropped");
    {
      const before = (await getBalance(f)).balanceUsd;
      // refunds.create on a nonexistent charge → 4xx (permanent) → handler alerts
      // + returns applied:false (200 — a 3-day retry storm won't help).
      const res = await postWebhook(stripe, efwEvent(`evt_efw_missing_${RUN}`, `ch_does_not_exist_${RUN}`));
      const body = await res.json().catch(() => ({}));
      check("missing-charge EFW → 200 applied:false (permanent: alerted, not retried)", res.status === 200 && body.applied === false, `status ${res.status} ${JSON.stringify(body)}`);
      const after = (await getBalance(f)).balanceUsd;
      check("missing-charge EFW did not move the balance", Math.round((before - after) * 100) === 0, `Δ=${(before - after).toFixed(2)}`);
    }

    // TEST 5g — the in-sheet PaymentIntent rail (slice 2): intent route +
    // saved-cards list + cross-user isolation + webhook credit idempotency.
    // Fresh users on purpose: the main user is AT the hourly cap from TEST 2,
    // and intent creates count toward the same payment_topup-row cap.
    console.log("\nTEST 5g — in-sheet PaymentIntent rail (intent route + saved cards)");
    if (!process.env.DATABASE_URL) {
      skip("PaymentIntent rail", "DATABASE_URL not set (needs payment_topup/payment_customer reads)");
    } else {
      const piF = await signIn(`billing-test-pi-${RUN}@local.dev`, PASSWORD, "billing-pi");
      const piUserId = await getUserId(piF);
      const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
      try {
        // A fresh user's saved-cards list is EMPTY (the day-one normal), not an error.
        const fresh = await piF("/api/billing/payment-methods");
        const freshBody = await fresh.json().catch(() => ({}));
        check("fresh user → 200 { cards: [] }", fresh.status === 200 && Array.isArray(freshBody.cards) && freshBody.cards.length === 0, JSON.stringify(freshBody));

        // Amount validation is the same registry gate as topup/create.
        const tooSmall = await piF("/api/billing/topups/intent", json({ amountUsd: 1 }));
        check("intent below $2 minimum → 400", tooSmall.status === 400);
        await new Promise((r) => setTimeout(r, 2100));

        // Happy path: create returns a client secret and writes the
        // payment_topup row (the hourly card-testing cap COUNTS these rows).
        const ok = await piF("/api/billing/topups/intent", json({ amountUsd: 5 }));
        const okBody = await ok.json().catch(() => ({}));
        const clientSecret = typeof okBody.clientSecret === "string" ? okBody.clientSecret : "";
        check("intent $5 → 200 + client secret", ok.status === 200 && /^pi_.+_secret_/.test(clientSecret), `${ok.status} ${JSON.stringify(okBody)}`);
        const piId = clientSecret.split("_secret")[0];
        const row = await pool.query(
          `SELECT user_id, amount_micro, status FROM payment_topup WHERE provider = 'stripe' AND provider_ref = $1`,
          [piId]
        );
        check(
          "intent create wrote the payment_topup row (cap visibility)",
          row.rows.length === 1 && row.rows[0].user_id === piUserId && Number(row.rows[0].amount_micro) === 5_000_000 && row.rows[0].status === "created",
          JSON.stringify(row.rows)
        );

        // Double-click cooldown is shared with topup/create.
        const rapid = await piF("/api/billing/topups/intent", json({ amountUsd: 5 }));
        check("immediate second intent → 429 (shared cooldown)", rapid.status === 429);

        // Webhook credit: trust Stripe's settled figures, once per event id.
        const before = (await getBalance(piF)).balanceUsd;
        const piEvt = (id, over = {}) => ({
          id,
          type: "payment_intent.succeeded",
          data: {
            object: {
              id: piId,
              object: "payment_intent",
              status: "succeeded",
              currency: "usd",
              amount_received: 500,
              metadata: { userId: piUserId },
              ...over,
            },
          },
        });
        const evtId = `evt_pi_${RUN}`;
        const credited = await postWebhook(stripe, piEvt(evtId));
        check("payment_intent.succeeded → 200", credited.status === 200);
        await new Promise((r) => setTimeout(r, 300));
        const after = (await getBalance(piF)).balanceUsd;
        check("balance credited by $5.00", Math.round((after - before) * 100) === 500, `Δ=${(after - before).toFixed(2)}`);
        const rowAfter = await pool.query(
          `SELECT status FROM payment_topup WHERE provider = 'stripe' AND provider_ref = $1`,
          [piId]
        );
        check("topup row marked succeeded", rowAfter.rows[0]?.status === "succeeded");

        const replay = await postWebhook(stripe, piEvt(evtId));
        check("PI event replay → 200", replay.status === 200);
        await new Promise((r) => setTimeout(r, 300));
        const afterReplay = (await getBalance(piF)).balanceUsd;
        check("PI replay does NOT double-credit", Math.round((afterReplay - after) * 100) === 0, `Δ=${(afterReplay - after).toFixed(2)}`);

        // A PI with no payment_topup row (i.e. Checkout-originated) is IGNORED —
        // the double-credit guard between the two settled events.
        const stray = await postWebhook(stripe, {
          ...piEvt(`evt_pi_stray_${RUN}`),
          data: { object: { id: `pi_stray_${RUN}`, object: "payment_intent", status: "succeeded", currency: "usd", amount_received: 700, metadata: { userId: piUserId } } },
        });
        const strayBody = await stray.json().catch(() => ({}));
        check("PI with NO topup row → 200 applied:false (Checkout guard)", stray.status === 200 && strayBody.applied === false, JSON.stringify(strayBody));
        await new Promise((r) => setTimeout(r, 300));
        const afterStray = (await getBalance(piF)).balanceUsd;
        check("stray PI did not move the balance", Math.round((afterStray - afterReplay) * 100) === 0, `Δ=${(afterStray - afterReplay).toFixed(2)}`);

        // payment_intent.payment_failed: credits nothing, marks OUR row failed.
        await new Promise((r) => setTimeout(r, 2100));
        const second = await piF("/api/billing/topups/intent", json({ amountUsd: 5 }));
        const secondBody = await second.json().catch(() => ({}));
        const secondPi = typeof secondBody.clientSecret === "string" ? secondBody.clientSecret.split("_secret")[0] : "";
        const failed = await postWebhook(stripe, {
          id: `evt_pi_failed_${RUN}`,
          type: "payment_intent.payment_failed",
          data: { object: { id: secondPi, object: "payment_intent", status: "requires_payment_method", currency: "usd", amount: 500, metadata: { userId: piUserId } } },
        });
        check("payment_intent.payment_failed → 200", failed.status === 200);
        await new Promise((r) => setTimeout(r, 300));
        const afterFailed = (await getBalance(piF)).balanceUsd;
        check("failed payment credits NOTHING", Math.round((afterFailed - afterStray) * 100) === 0, `Δ=${(afterFailed - afterStray).toFixed(2)}`);
        const failedRow = await pool.query(
          `SELECT status FROM payment_topup WHERE provider = 'stripe' AND provider_ref = $1`,
          [secondPi]
        );
        check("failed intent's topup row marked failed", failedRow.rows[0]?.status === "failed");

        // ── saved-card isolation ──────────────────────────────────────────────
        // Attach a real test card (named token, never a PAN) to the pi-user's
        // customer, then prove another user can neither LIST nor CHARGE it.
        const custRow = await pool.query(
          `SELECT customer_ref FROM payment_customer WHERE provider = 'stripe' AND user_id = $1`,
          [piUserId]
        );
        const customerRef = custRow.rows[0]?.customer_ref ?? "";
        check("intent create provisioned the Stripe customer", customerRef.startsWith("cus_"));
        const pm = await stripe.paymentMethods.create({ type: "card", card: { token: "tok_visa" } });
        await stripe.paymentMethods.attach(pm.id, { customer: customerRef });

        const mine = await piF("/api/billing/payment-methods");
        const mineBody = await mine.json().catch(() => ({}));
        const mineCard = (mineBody.cards ?? []).find((c) => c.id === pm.id);
        check("owner lists the saved card", !!mineCard, JSON.stringify(mineBody));
        check(
          "…as brand/last4/exp ONLY (no full payment-method object)",
          !!mineCard && Object.keys(mineCard).sort().join(",") === "brand,expMonth,expYear,id,last4",
          mineCard ? Object.keys(mineCard).join(",") : "no card"
        );

        const isoF = await signIn(`billing-test-iso-${RUN}@local.dev`, PASSWORD, "billing-iso");
        const theirs = await isoF("/api/billing/payment-methods");
        const theirsBody = await theirs.json().catch(() => ({}));
        check(
          "🔒 another user's list NEVER contains the card",
          theirs.status === 200 && Array.isArray(theirsBody.cards) && !theirsBody.cards.some((c) => c.id === pm.id),
          JSON.stringify(theirsBody)
        );
        const foreign = await isoF("/api/billing/topups/intent", json({ amountUsd: 5, paymentMethodId: pm.id }));
        const foreignBody = await foreign.json().catch(() => ({}));
        check("🔒 one-tap with ANOTHER user's pm id → 402 card_declined", foreign.status === 402 && foreignBody.code === "card_declined", `${foreign.status} ${JSON.stringify(foreignBody)}`);
        await new Promise((r) => setTimeout(r, 2100));
        const unknown = await isoF("/api/billing/topups/intent", json({ amountUsd: 5, paymentMethodId: "pm_does_not_exist_123" }));
        const unknownBody = await unknown.json().catch(() => ({}));
        check("one-tap with an UNKNOWN pm id → 402 card_declined", unknown.status === 402 && unknownBody.code === "card_declined", `${unknown.status} ${JSON.stringify(unknownBody)}`);
        const isoBal = (await getBalance(isoF)).balanceUsd;
        check("neither foreign attempt credited anything", Math.round(isoBal * 100) === 0, `bal=${isoBal}`);

        // The one-tap happy path (server-side confirm with the owner's card).
        await new Promise((r) => setTimeout(r, 2100));
        const oneTapBefore = (await getBalance(piF)).balanceUsd;
        const oneTap = await piF("/api/billing/topups/intent", json({ amountUsd: 5, paymentMethodId: pm.id }));
        const oneTapBody = await oneTap.json().catch(() => ({}));
        check("one-tap with the OWNER's saved card → 200 succeeded", oneTap.status === 200 && oneTapBody.status === "succeeded", `${oneTap.status} ${JSON.stringify(oneTapBody)}`);
        await new Promise((r) => setTimeout(r, 300));
        const oneTapAfter = (await getBalance(piF)).balanceUsd;
        check(
          "one-tap credit arrives ONLY via the webhook (no client/server-confirm credit)",
          Math.round((oneTapAfter - oneTapBefore) * 100) === 0,
          `Δ=${(oneTapAfter - oneTapBefore).toFixed(2)} (a real deploy credits when Stripe delivers payment_intent.succeeded)`
        );
      } finally {
        await pool.end().catch(() => {});
      }
    }
  }

  // TEST 6 — admin comp-credit. Requires an admin account.
  console.log("\nTEST 6 — admin comp-credit");
  if (!process.env.CHAR_ADMIN_EMAIL || !process.env.CHAR_ADMIN_PASSWORD) {
    skip("admin comp-credit", "CHAR_ADMIN_EMAIL / CHAR_ADMIN_PASSWORD not set");
  } else {
    try {
      const admin = await signIn(process.env.CHAR_ADMIN_EMAIL, process.env.CHAR_ADMIN_PASSWORD, "admin");
      const before = (await getBalance(f)).balanceUsd;
      const res = await admin(`/api/admin/users/${userRef}/billing`, json({ amountUsd: 7, note: "test grant" }));
      const data = await res.json().catch(() => ({}));
      check("admin credit → ok", res.status === 200 && data.ok === true, JSON.stringify(data));
      await new Promise((r) => setTimeout(r, 200));
      const after = (await getBalance(f)).balanceUsd;
      check("target balance credited by $7.00", Math.round((after - before) * 100) === 700, `Δ=${(after - before).toFixed(2)}`);
    } catch (e) {
      check("admin sign-in succeeded", false, String(e));
    }
  }

  // TEST 7 — metered-inference debit via the fake-inference seam (no real spend).
  // Drives a real chat turn through /api/chat with synthetic usage and asserts
  // the wallet dropped by exactly the computed amount. Requires the SERVER to run
  // with CHAR_FAKE_INFERENCE set, managed inference enabled, and a character id.
  console.log("\nTEST 7 — metered inference debit (fake-inference seam)");
  {
    const bal0 = await getBalance(f);
    const costUsd = 0.05;
    // Self-provision the metered path so it doesn't depend on external fixtures:
    // managedInferenceEnabled is an ADMIN (instance-wide) setting; the connection
    // (source/model) is per-user; and getCharacterById is per-user, so this user must
    // OWN the character it chats. /api/settings is PUT-only.
    const admin =
      process.env.CHAR_ADMIN_EMAIL && process.env.CHAR_ADMIN_PASSWORD
        ? await signIn(process.env.CHAR_ADMIN_EMAIL, process.env.CHAR_ADMIN_PASSWORD, "admin").catch(() => null)
        : null;
    const MODEL = process.env.CHAR_TEST_MODEL ?? "char-prime";
    if (admin) await admin("/api/settings", put({ managedInferenceEnabled: true }));
    await f("/api/settings", put({ connection: { source: "char", model: MODEL, maxTokens: 512 } }));
    let characterId = process.env.CHAR_TEST_CHARACTER_ID ?? null;
    let chatRef = null;
    try {
      const form = new FormData();
      form.append("payload", JSON.stringify({ name: "Billing Test Char", firstMessage: "Hello from billing tests." }));
      const cc = await f("/api/characters", { method: "POST", body: form });
      const cb = await cc.json().catch(() => ({}));
      // The create response is { ref, cardId, avatarFile } (URL-redesign wire shape).
      if (cc.ok && typeof cb.cardId === "string") {
        characterId = cb.cardId;
        // §10 A3: a turn is a message posted into ONE chat, so open the chat here
        // — `/api/chat` no longer get-or-creates the character's active one.
        const opened = await (await f(`/api/characters/${encodeURIComponent(cb.ref)}/chats`, json({}))).json();
        chatRef = opened?.chat?.id ?? null;
      }
    } catch { /* fall back to CHAR_TEST_CHARACTER_ID */ }

    if (!process.env.CHAR_FAKE_INFERENCE) {
      skip("metered inference debit", "server not running with CHAR_FAKE_INFERENCE");
    } else if (!bal0?.managedEnabled) {
      skip("metered inference debit", "managed inference disabled (need OPENROUTER_MANAGED_KEY + admin Metered billing ON)");
    } else if (!characterId) {
      skip("metered inference debit", "character create failed and CHAR_TEST_CHARACTER_ID unset");
    } else {
      // Ensure enough balance for a turn (top up via admin if we can).
      if (admin) await admin(`/api/admin/users/${userRef}/billing`, json({ amountUsd: 5, note: "fake-inference test float" }));
      await new Promise((r) => setTimeout(r, 200));

      const before = (await getBalance(f)).balanceUsd;
      const turn = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json({
        message: "Test turn for billing.",
        fakeInference: { costUsd, promptTokens: 1500, completionTokens: 400 },
      }));
      check("chat turn → 200", turn.status === 200, `status ${turn.status}`);
      await turn.text().catch(() => ""); // drain the streamed reply fully
      // settleTurn runs async in the route's finally — allow a beat.
      await new Promise((r) => setTimeout(r, 600));
      const after = (await getBalance(f)).balanceUsd;

      // The managed charge is the BRANDED catalog price × tokens (Decision B), not
      // the provider cost — so assert the robust relationship rather than a figure
      // coupled to the catalog price (the audit's §A2 covers exact branded margin).
      const dropMicro = Math.round((before - after) * 1_000_000);
      check("managed turn debited a positive branded amount", dropMicro > 0, `dropΔ=${dropMicro}µ`);
      const { entries } = await (await f("/api/billing/ledger?limit=50")).json();
      const debitRow = entries.find((e) => e.kind === "debit" && e.source === "inference");
      check(
        "inference debit ledger row carries baseCostMicro (COGS) meta",
        !!debitRow && typeof debitRow.meta?.baseCostMicro === "number",
        JSON.stringify(debitRow?.meta)
      );

      // TEST 7b — the per-process concurrency cap (chat-concurrency.ts). The
      // server runs with CHAR_CHAT_MAX_CONCURRENT=1, so three turns fired at
      // once must seat exactly ONE and refuse the rest with a clean 503 `busy`
      // + Retry-After. `delayMs` holds the fake stream open for 2s so the
      // overlap is real rather than a race against an instant fake.
      console.log("\nTEST 7b — /api/chat concurrency cap (busy 503)");
      if (!admin) {
        skip("/api/chat concurrency cap", "CHAR_ADMIN_EMAIL / CHAR_ADMIN_PASSWORD not set (can't fund the wave)");
      } else {
        await admin(`/api/admin/users/${userRef}/billing`, json({ amountUsd: 5, note: "concurrency test float" }));
        const slow = { costUsd, promptTokens: 1500, completionTokens: 400, delayMs: 2000 };
        const fire = async (n) => {
          const t0 = Date.now();
          const res = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json({ message: `concurrent ${n}`, fakeInference: slow }));
          const body = res.status === 200 ? await res.text() : await res.json().catch(() => ({}));
          return { status: res.status, body, retryAfter: res.headers.get("Retry-After"), ms: Date.now() - t0 };
        };
        const wave = await Promise.all([fire(1), fire(2), fire(3)]);
        const seated = wave.filter((r) => r.status === 200);
        const busy = wave.filter((r) => r.status === 503);
        check(
          "3 parallel turns at cap 1 → exactly one seated",
          seated.length === 1,
          `statuses=${wave.map((r) => r.status).join(",")}`
        );
        check(
          "the other two are 503 busy with Retry-After",
          busy.length === 2 && busy.every((r) => r.body?.code === "busy" && Number(r.retryAfter) > 0),
          JSON.stringify(busy.map((r) => ({ code: r.body?.code, ra: r.retryAfter })))
        );
        // Refused BEFORE the reserve and before any provider call: a busy answer
        // must come back immediately, not after the 2s stream it never started.
        check(
          "busy turns are refused before the model call (no hold, no charge)",
          busy.every((r) => r.ms < 1500) && seated.every((r) => r.ms >= 2000),
          `busy=${busy.map((r) => r.ms).join(",")}ms seated=${seated.map((r) => r.ms).join(",")}ms`
        );
        // The slot must come BACK — a leaked release turns the cap into a
        // permanent capacity loss for the life of the process.
        await new Promise((r) => setTimeout(r, 300));
        const after = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json({ message: "after the wave", fakeInference: { costUsd } }));
        await after.text().catch(() => "");
        check("the slot is released — a later turn is seated again", after.status === 200, `status ${after.status}`);
      }

      // 402 path: drive balance to ~0, a turn must be refused at the reserve gate
      // BEFORE any provider call — so it bills nothing (no debit, no ledger row).
      if (admin) {
        const cur = (await getBalance(f)).balanceUsd;
        if (cur > 0) await admin(`/api/admin/users/${userRef}/billing`, json({ amountUsd: -cur, note: "fake-inference test drain" }));
        await new Promise((r) => setTimeout(r, 200));
        const ledgerBefore = await ledgerSum(f);
        const blocked = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json({
          message: "Should be blocked.",
          fakeInference: { costUsd },
        }));
        const body = await blocked.json().catch(() => ({}));
        check("zero balance → 402 insufficient_credit", blocked.status === 402 && body.code === "insufficient_credit", `status ${blocked.status}`);
        check("402 body reports requiredUsd + availableUsd", typeof body.requiredUsd === "number" && typeof body.availableUsd === "number", JSON.stringify(body));
        // No provider call happened before the gate → the ledger is untouched.
        await new Promise((r) => setTimeout(r, 400));
        const ledgerAfter = await ledgerSum(f);
        check(
          "blocked turn wrote NO ledger entry (refused before any provider call)",
          Math.round((ledgerAfter ?? 0) * 100) === Math.round((ledgerBefore ?? 0) * 100),
          `before=${ledgerBefore} after=${ledgerAfter}`
        );
      } else {
        skip("402 insufficient-credit path", "CHAR_ADMIN_EMAIL / CHAR_ADMIN_PASSWORD not set");
      }
    }
  }

  // TEST 8 — per-user rate limit on /api/chat. The signed-in user here is NON-admin
  // (admins are exempt), so a rapid burst must trip 429 rate_limited once the
  // per-minute window is exhausted. The limiter runs before character validation,
  // so a dummy characterId is fine. Tune the burst to exceed CHAT_RATE_PER_MIN
  // (default 30; set it low on the server for a faster/cheaper run).
  console.log("\nTEST 8 — chat-turn per-user rate limit (non-admin)");
  {
    // The limiter now sits BEHIND the route's chat resolution (§10 A3 put the
    // chat in the path), so this needs a real conversation to burst against —
    // an unknown ref would 404 before the limiter ever ran, and the test would
    // pass while proving nothing.
    const rlForm = new FormData();
    rlForm.append("payload", JSON.stringify({ name: "Rate Limit Char", firstMessage: "hi" }));
    const rlCreated = await (await f("/api/characters", { method: "POST", body: rlForm })).json().catch(() => ({}));
    const rlChatRef = rlCreated.ref
      ? (await (await f(`/api/characters/${encodeURIComponent(rlCreated.ref)}/chats`, json({}))).json())?.chat?.id
      : null;
    check("rate-limit fixture chat opened", typeof rlChatRef === "string", String(rlChatRef));
    // Must match the server boot env above (EXTERNAL runs can override both).
    const perMin = Number(process.env.CHAT_RATE_PER_MIN ?? 5);
    const burst = Math.max(perMin + 3, 5);
    const results = [];
    for (let i = 0; i < burst; i++) {
      const r = await f(`/api/chats/${encodeURIComponent(rlChatRef)}/messages`, json({ message: "x" }));
      let code;
      if (r.status === 429) code = (await r.json().catch(() => ({}))).code;
      // DRAIN a streamed 200 before the next iteration. These are real turns now
      // (the burst addresses a real chat since the chat moved into the path), and
      // TEST 7b left the per-process concurrency cap at 1 — an undrained stream
      // still owns the slot, so the next request would come back 503 and the
      // burst would never reach the rate limiter at all.
      else if (r.status === 200) await r.text().catch(() => {});
      results.push({ status: r.status, code });
    }
    const limited = results.filter((r) => r.status === 429 && r.code === "rate_limited");
    check(
      `burst of ${burst} trips 429 rate_limited (limit ${perMin}/min)`,
      limited.length >= 1,
      `statuses=${[...new Set(results.map((r) => r.status))].join(",")}`
    );
    // The first request must NOT be rate-limited (limit > 0).
    check("first request was not rate-limited", results[0]?.status !== 429, `first=${results[0]?.status}`);
  }

  // TEST 9 — NOWPayments crypto rail: per-rail limits, HMAC-gated IPN
  // crediting, replay idempotency, forged/missing signatures, partial payments,
  // the unattributable-money alert, the currency guard, and the GET cross-check
  // that stops a leaked IPN secret alone from forging a credit. Hermetic on the
  // self-booted server (dummy keys + CHAR_FAKE_NOWPAYMENTS fake the provider
  // HTTP; everything behind the boundary — verify/credit/ledger — is REAL).
  console.log("\nTEST 9 — NOWPayments crypto rail (fake provider HTTP, real billing)");
  if (!NP_READY) {
    skip("NOWPayments rail", "external server without CHAR_FAKE_NOWPAYMENTS + NOWPAYMENTS_IPN_SECRET");
  } else {
    // Second user: the hourly top-up cap counts payment_topup rows PER USER
    // across providers — on the shared user these creates would 429 (TEST 2
    // already spent cap=3) and shift that test's exact 3rd/4th-row choreography.
    const f2 = await signIn(NP_EMAIL, PASSWORD, "billing-test-np");
    const npUserId = await getUserId(f2);
    check("crypto-rail user has a session", typeof npUserId === "string" && npUserId.length > 0);

    const npBal = await getBalance(f2);
    check(
      "balance lists nowpayments in configuredProviders",
      Array.isArray(npBal?.configuredProviders) && npBal.configuredProviders.includes("nowpayments")
    );

    // Per-rail limits: $10 is valid on the card rail (TEST 2) but below crypto's floor.
    const small = await f2("/api/billing/topups", json({ amountUsd: 10, provider: "nowpayments" }));
    check("$10 on the crypto rail → 400 (min is $15)", small.status === 400);
    await new Promise((r) => setTimeout(r, 2100));
    const createA = await f2("/api/billing/topups", json({ amountUsd: 16, provider: "nowpayments" }));
    const createABody = await createA.json().catch(() => ({}));
    check(
      "$16 crypto create → 200 + hosted invoice url",
      createA.status === 200 && typeof createABody.url === "string",
      `${createA.status} ${JSON.stringify(createABody)}`
    );
    await new Promise((r) => setTimeout(r, 2100));
    const createB = await f2("/api/billing/topups", json({ amountUsd: 16, provider: "nowpayments" }));
    check("second crypto create (mismatch/partial fixture) → 200", createB.status === 200);

    // order_id = the payment_topup row id; the DB is the only place the
    // harness can learn the two per-run ids.
    let rowA = null;
    let rowB = null;
    if (process.env.DATABASE_URL) {
      const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
      try {
        const { rows } = await pool.query(
          `SELECT id FROM payment_topup WHERE user_id = $1 AND provider = 'nowpayments' ORDER BY created_at ASC`,
          [npUserId]
        );
        rowA = rows[0]?.id ?? null;
        rowB = rows[1]?.id ?? null;
      } finally {
        await pool.end().catch(() => {});
      }
    }
    check("both crypto topup rows exist", !!rowA && !!rowB);

    if (rowA && rowB) {
      const payA = "fake:finished:16"; // fake GET /payment agrees: finished, $16, usd
      const before = (await getBalance(f2)).balanceUsd;

      // Signature gate first: nothing may move on a forged or unsigned post.
      const bad = await postNowpaymentsIpn(npIpn(payA, "finished", rowA), { badSig: true });
      check("forged IPN signature → 400", bad.status === 400);
      const noSig = await fetch(`${CHAR}/api/billing/webhook/nowpayments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(npIpn(payA, "finished", rowA)),
      });
      check("missing signature header → 400", noSig.status === 400);
      let bal = (await getBalance(f2)).balanceUsd;
      check("rejected IPNs credited nothing", Math.round((bal - before) * 100) === 0, `Δ=${bal - before}`);

      // Intermediate status persists, credits nothing.
      const waiting = await postNowpaymentsIpn(npIpn(payA, "waiting", rowA));
      check("waiting IPN → 200", waiting.status === 200);

      // finished + fake API agreement → credits the invoice price, exactly once.
      const fin = await postNowpaymentsIpn(npIpn(payA, "finished", rowA));
      const finBody = await fin.json().catch(() => ({}));
      check("finished IPN → 200 applied:true", fin.status === 200 && finBody.applied === true, JSON.stringify(finBody));
      await new Promise((r) => setTimeout(r, 300));
      bal = (await getBalance(f2)).balanceUsd;
      check("finished credited exactly +$16.00", Math.round((bal - before) * 100) === 1600, `Δ=${(bal - before).toFixed(2)}`);

      // Same-event replay: the ledger's (source, ref_id) key rejects it.
      const replay = await postNowpaymentsIpn(npIpn(payA, "finished", rowA));
      const replayBody = await replay.json().catch(() => ({}));
      check(
        "replayed finished IPN → 200 applied:false",
        replay.status === 200 && replayBody.applied === false,
        JSON.stringify(replayBody)
      );
      await new Promise((r) => setTimeout(r, 300));
      const balAfterReplay = (await getBalance(f2)).balanceUsd;
      check("replay credited nothing (no double credit)", Math.round((balAfterReplay - bal) * 100) === 0);

      // GET cross-check: IPN CLAIMS finished but the API says waiting — a
      // leaked IPN secret alone must not be able to forge a credit.
      const payMismatch = "fake:waiting:16";
      const forged = await postNowpaymentsIpn(npIpn(payMismatch, "finished", rowB));
      const forgedBody = await forged.json().catch(() => ({}));
      check(
        "finished claim the API disputes → 200 applied:false (alert, no credit)",
        forged.status === 200 && forgedBody.applied === false,
        JSON.stringify(forgedBody)
      );

      // Currency guard: a non-USD price must never credit the µUSD wallet.
      const eur = await postNowpaymentsIpn(npIpn("fake:finished:16:eur", "finished", rowB, { currency: "eur" }));
      check("non-USD finished IPN → 200, no credit", eur.status === 200);

      // Underpayment: partially_paid NEVER credits — alert + row marked. (This
      // fires a REAL [dev] payment-anomaly alert: console + Discord if
      // DISCORD_BILLING_WEBHOOK_URL is set in .env.local.)
      const partial = await postNowpaymentsIpn(npIpn("fake:partially_paid:16", "partially_paid", rowB));
      check("partially_paid IPN → 200, no credit", partial.status === 200);

      // Unattributable settled money: unknown order_id + refs → alert, not silence.
      const orphan = await postNowpaymentsIpn(
        npIpn("fake:finished:12", "finished", "00000000-0000-4000-8000-000000000000", { priceUsd: 12 })
      );
      const orphanBody = await orphan.json().catch(() => ({}));
      check(
        "unattributable finished IPN → 200 handled:false (alerted, no credit)",
        orphan.status === 200 && orphanBody.handled === false,
        JSON.stringify(orphanBody)
      );

      await new Promise((r) => setTimeout(r, 300));
      const balEnd = (await getBalance(f2)).balanceUsd;
      check(
        "mismatch/currency/partial/orphan credited nothing in total",
        Math.round((balEnd - balAfterReplay) * 100) === 0,
        `Δ=${(balEnd - balAfterReplay).toFixed(2)}`
      );
      check("ledger equals balance after the crypto section", (await ledgerSum(f2)) === balEnd);

      // Row bookkeeping: A finished (credited), B partially_paid (marked, uncredited).
      if (process.env.DATABASE_URL) {
        const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
        try {
          const { rows } = await pool.query(
            `SELECT id, status, provider_ref FROM payment_topup WHERE id = ANY($1::uuid[])`,
            [[rowA, rowB]]
          );
          const a = rows.find((r) => r.id === rowA);
          const b = rows.find((r) => r.id === rowB);
          check("row A is finished with a pay: ref", a?.status === "finished" && a?.provider_ref === `pay:${payA}`, JSON.stringify(a));
          check("row B is marked partially_paid", b?.status === "partially_paid", JSON.stringify(b));
        } finally {
          await pool.end().catch(() => {});
        }
      }
    }
  }

  // TEST 10 — promo codes over HTTP (auth gate, verified-email gate, uniform
  // errors, rate-limit 429) + the webhook payload ARCHIVE + the top-up bonus
  // riding a real signed webhook delivery. Campaigns are seeded by direct DB
  // insert — the admin API needs a 2FA-enrolled admin, and promo-admin's own
  // logic is covered by scripts/billing-promo-tests.ts.
  console.log("\nTEST 10 — promo redemption + webhook archive (hermetic Stripe signing)");
  if (!PROMO_READY) {
    skip("promo + archive", EXTERNAL ? "external server without a shared STRIPE_WEBHOOK_SECRET" : "DATABASE_URL not set");
  } else {
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
    const campCode = `ptestcode${RUN}`;
    const campBonus = `ptestbonus${RUN}`;
    const evtId = `evt_promo_${RUN}`;
    try {
      const anon = await fetch(`${CHAR}/api/promo/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: CHAR },
        body: JSON.stringify({ code: "ANYCODE99" }),
      });
      check("unauthenticated redeem → 401", anon.status === 401);

      const f3 = await signIn(PROMO_EMAIL, PASSWORD, "billing-test-promo");
      const promoUserId = await getUserId(f3);
      check("promo user has a session", typeof promoUserId === "string" && promoUserId.length > 0);

      // Seed a $2 code campaign + a 20% first-topup-only bonus campaign.
      await pool.query(
        `INSERT INTO promo_campaign (id, name, kind, status, config, created_by)
         VALUES ($1, 'http code test', 'redemption_code', 'active', '{"amountMicro":2000000}'::jsonb, $2),
                ($3, 'http bonus test', 'topup_bonus', 'active', '{"minTopupMicro":0,"bonusPercent":20,"everyTopup":false}'::jsonb, $2)`,
        [campCode, promoUserId, campBonus]
      );
      const codeValue = `PTEST${RUN}X`;
      await pool.query(
        `INSERT INTO promo_code (id, campaign_id, code) VALUES ($1, $2, $3)`,
        [`ptc${RUN}`, campCode, codeValue]
      );

      // The redeem route demands a verified email (free-credit farming gate).
      const unverified = await f3("/api/promo/redeem", json({ code: codeValue }));
      check("unverified email → 403 email_unverified", unverified.status === 403);
      // Better Auth CACHES user claims on the session cookie — flip the flag in
      // the DB, then sign in AGAIN for a session that carries it (the same trap
      // the handle-claim flow documents).
      await pool.query(`UPDATE "user" SET "emailVerified" = true WHERE id = $1`, [promoUserId]);
      const f3v = await signIn(PROMO_EMAIL, PASSWORD, "billing-test-promo");

      const r1 = await f3v("/api/promo/redeem", json({ code: ` ${codeValue.toLowerCase()} ` }));
      const r1Body = await r1.json().catch(() => ({}));
      check("redeem → 200 with the grant amount", r1.status === 200 && r1Body.amountUsd === 2, JSON.stringify(r1Body));
      check("balance credited +$2.00", (await getBalance(f3v)).balanceUsd === 2);

      const r2 = await f3v("/api/promo/redeem", json({ code: codeValue }));
      check("second redeem → 409 already_redeemed", r2.status === 409);

      const r3 = await f3v("/api/promo/redeem", json({ code: "NOSUCHCODE99" }));
      const r3Body = await r3.json().catch(() => ({}));
      check(
        "unknown code → uniform 400 invalid_code",
        r3.status === 400 && r3Body.code === "invalid_code",
        JSON.stringify(r3Body)
      );

      if (EXTERNAL) {
        skip("redeem rate-limit 429", "external server (promo rate env unknown)");
      } else {
        // 4th attempt this minute (unverified + redeem + 409 + invalid all
        // recorded) exceeds CHAR_PROMO_RATE_PER_MIN=3.
        const r4 = await f3v("/api/promo/redeem", json({ code: "NOSUCHCODE98" }));
        check("4th attempt in the minute → 429", r4.status === 429);
        check("429 carries Retry-After", !!r4.headers.get("retry-after"));
      }

      // Webhook archive + bonus through the REAL route with a signed event.
      // payment_intent is the charge-linking ref the bonus records so a later
      // refund/dispute can find it to claw back.
      const stripe = makeStripe();
      const evt = checkoutEvent(evtId, promoUserId, 1000); // $10 top-up
      evt.data.object.payment_intent = `pi_promo_${RUN}`;
      const hookRes = await postWebhook(stripe, evt, { secret: PROMO_HOOK_SECRET });
      check("signed synthetic checkout event → 200", hookRes.status === 200);
      await new Promise((r) => setTimeout(r, 300));
      const balAfterHook = (await getBalance(f3v)).balanceUsd;
      check(
        "credit + 20% bonus landed (+$10 + $2)",
        Math.round((balAfterHook - 2) * 100) === 1200,
        `Δ=${(balAfterHook - 2).toFixed(2)}`
      );

      const archived = await pool.query(
        `SELECT raw_body, payload->>'id' AS payload_id, user_id, outcome, processed_at
           FROM webhook_event WHERE provider = 'stripe' AND event_id = $1`,
        [evtId]
      );
      const row = archived.rows[0];
      check("archive row exists for the event", !!row);
      check("raw body archived byte-equal", row?.raw_body === JSON.stringify(evt));
      check("payload parsed + user attributed", row?.payload_id === evtId && row?.user_id === promoUserId);
      check("outcome stamped ok after dispatch", row?.outcome === "ok" && row?.processed_at !== null);

      // Replay: same signed delivery → archive unchanged, no double credit,
      // exactly one bonus redemption row for the session.
      await postWebhook(stripe, evt, { secret: PROMO_HOOK_SECRET });
      await new Promise((r) => setTimeout(r, 300));
      check("replay credited nothing", (await getBalance(f3v)).balanceUsd === balAfterHook);
      const archCount = await pool.query(
        `SELECT COUNT(*) AS n FROM webhook_event WHERE provider='stripe' AND event_id = $1`,
        [evtId]
      );
      check("one archive row after replay", archCount.rows[0]?.n === "1");
      const bonusRows = await pool.query(
        `SELECT COUNT(*) AS n FROM promo_redemption WHERE campaign_id = $1`,
        [campBonus]
      );
      check("one bonus redemption after replay", bonusRows.rows[0]?.n === "1");
      check("ledger equals balance after the promo section", (await ledgerSum(f3v)) === balAfterHook);

      // The funding charge is refunded → the base credit is clawed back AND the
      // FULL bonus is withdrawn with it, through the real dispatcher (red-team
      // critical: "top up with bonus, spend, dispute" must not keep the bonus).
      const refundEvt = refundEvent(`evt_promo_rf_${RUN}`, promoUserId, 1000);
      refundEvt.data.object.payment_intent = `pi_promo_${RUN}`;
      const rfRes = await postWebhook(stripe, refundEvt, { secret: PROMO_HOOK_SECRET });
      check("signed refund event → 200", rfRes.status === 200);
      await new Promise((r) => setTimeout(r, 300));
      const balAfterRefund = (await getBalance(f3v)).balanceUsd;
      check(
        "refund claws base credit AND the full bonus (−$10 − $2)",
        Math.round((balAfterHook - balAfterRefund) * 100) === 1200,
        `Δ=${(balAfterHook - balAfterRefund).toFixed(2)}`
      );
      const bonusRemaining = await pool.query(
        `SELECT remaining_micro FROM promo_redemption WHERE campaign_id = $1`,
        [campBonus]
      );
      check("bonus grant remaining zeroed by the clawback", bonusRemaining.rows[0]?.remaining_micro === "0");
      // Replay of the refund event: both clawbacks are idempotent.
      await postWebhook(stripe, refundEvt, { secret: PROMO_HOOK_SECRET });
      await new Promise((r) => setTimeout(r, 300));
      check("refund replay claws nothing more", (await getBalance(f3v)).balanceUsd === balAfterRefund);
      check("ledger equals balance after the clawbacks", (await ledgerSum(f3v)) === balAfterRefund);

      // TEST 11 — the promo read endpoints backing the UI (/api/promo/grants,
      // /api/promo/offers, admin redemptions list). Reuses TEST 10's state:
      // the $2 code grant is still live (the refund clawed the top-up + bonus,
      // never the code grant), the bonus campaign is still active.
      console.log("\nTEST 11 — promo read endpoints (mine / offers / admin redemptions)");
      for (const path of ["/api/promo/grants", "/api/promo/offers", `/api/admin/promo/campaigns/${campCode}/redemptions`]) {
        const res = await fetch(`${CHAR}${path}`);
        check(`unauthenticated ${path} → 401`, res.status === 401, `${res.status}`);
      }

      const mine = await f3v("/api/promo/grants");
      const mineBody = await mine.json().catch(() => ({}));
      const grant = mineBody.grants?.[0];
      check(
        "mine → the live $2 code grant (bonus grant zeroed by the clawback, excluded)",
        mine.status === 200 && mineBody.grants?.length === 1 && grant?.kind === "promo_code" &&
          grant?.remainingUsd === 2 && grant?.expiresAt === null && mineBody.totalRemainingUsd === 2,
        JSON.stringify(mineBody)
      );

      const offers = await f3v("/api/promo/offers");
      const offersBody = await offers.json().catch(() => ({}));
      const offer = offersBody.offers?.find((o) => o.name === "http bonus test");
      check(
        "offers → the live bonus campaign with display fields",
        offers.status === 200 && offer?.bonusPercent === 20 && offer?.minTopupUsd === 0 && offer?.everyTopup === false,
        JSON.stringify(offersBody)
      );
      check(
        "offers never leak campaign internals (id/budget/granted)",
        !!offer && !("id" in offer) && !("budgetMicro" in offer) && !("budgetUsd" in offer) && !("grantedMicro" in offer),
        JSON.stringify(offer)
      );
      await pool.query(`UPDATE promo_campaign SET status = 'paused' WHERE id = $1`, [campBonus]);
      const offersPaused = await f3v("/api/promo/offers");
      const offersPausedBody = await offersPaused.json().catch(() => ({}));
      check(
        "paused bonus campaign vanishes from offers",
        offersPausedBody.offers?.every((o) => o.name !== "http bonus test") === true,
        JSON.stringify(offersPausedBody)
      );

      const asUser = await f3v(`/api/admin/promo/campaigns/${campCode}/redemptions`);
      check("admin redemptions list as non-admin → 403", asUser.status === 403, `${asUser.status}`);

      // Cross-user isolation over HTTP: a second account sees NO grants.
      const f4 = await signIn(`billing-test-promo2-${RUN}@local.dev`, PASSWORD, "billing-test-promo2");
      const mine2 = await f4("/api/promo/grants");
      const mine2Body = await mine2.json().catch(() => ({}));
      check(
        "mine is scoped by session — second account sees zero grants",
        mine2.status === 200 && mine2Body.grants?.length === 0 && mine2Body.totalRemainingUsd === 0,
        JSON.stringify(mine2Body)
      );
    } finally {
      // Campaign/code/audit rows aren't user-keyed — clean them here; the
      // user-keyed rows (promo_redemption, wallet_*) ride cleanupUser's sweep.
      await pool.query(`DELETE FROM promo_redemption WHERE campaign_id = ANY($1)`, [[campCode, campBonus]]).catch(() => {});
      await pool.query(`DELETE FROM promo_code WHERE campaign_id = ANY($1)`, [[campCode, campBonus]]).catch(() => {});
      await pool.query(`DELETE FROM promo_audit WHERE campaign_id = ANY($1)`, [[campCode, campBonus]]).catch(() => {});
      await pool.query(`DELETE FROM promo_campaign WHERE id = ANY($1)`, [[campCode, campBonus]]).catch(() => {});
      await pool.query(`DELETE FROM webhook_event WHERE provider='stripe' AND event_id = $1`, [evtId]).catch(() => {});
      await pool.end().catch(() => {});
    }
  }

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed, ${skipped} skipped ===\x1b[0m`);
}

async function main() {
  let server = null;
  try {
    if (!EXTERNAL) {
      server = bootServer();
      if (!(await waitForServer())) {
        console.log("  \x1b[31m✗ server did not become ready in time\x1b[0m");
        process.exitCode = 2;
        return;
      }
    } else if (!(await waitForServer(5000))) {
      console.log(`  \x1b[33m⊘ SKIP\x1b[0m no server reachable at ${CHAR}`);
      return;
    }
    await runTests();
    process.exitCode = fail === 0 ? 0 : 1;
  } catch (e) {
    console.error("harness error:", e);
    process.exitCode = 2;
  } finally {
    await cleanupUser().catch((e) => console.error("cleanup failed:", e));
    // Kill the whole process group (detached) so no orphan next dev survives.
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        server.kill("SIGTERM");
      }
    }
  }
}

main();
