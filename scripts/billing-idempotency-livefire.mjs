// LIVE-FIRE Stripe idempotency verification (audit S1) — the double-charge test.
//
//   npm run test:billing:idempotency
//
// Drives the app's OWN createTopupPaymentIntent against the REAL Stripe test
// API, because this bug cannot be caught by a mock: it lives in what Stripe does
// with a replayed key, and the two facts that make it dangerous are both server
// behaviours nobody would think to stub —
//
//   1. an idempotent create-replay returns the CACHED create response, so
//      `pi.status` still reads `requires_confirmation` long after the intent
//      succeeded; and
//   2. confirming it then throws `payment_intent_unexpected_state`, which looks
//      exactly like a permanent card error and used to be reported as a decline
//      to a user whose card HAD been charged.
//
// Measured with this script before the fix: a double-tap on a saved card
// produced 2 charges. After: 1.
//
// Requires the Stripe CLI's usual companions — a *test-mode* STRIPE_SECRET_KEY
// in .env.local and the dev Postgres. SKIPS LOUDLY (exit 0) when either is
// missing, and REFUSES a live key outright. Not in CI (external dependency):
// run before any prod deploy that touches the top-up path. The static half
// (`npm run test:stripe-idempotency`) does run in CI and pins the key shapes.
//
// Card entry uses the named test payment method `pm_card_visa` — never a raw
// card number, even a test one (docs/architecture/billing-reserve-and-reasoning.md §7).

import { readFileSync } from "node:fs";
import pg from "pg";
import Stripe from "stripe";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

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

let pass = 0;
let fail = 0;
function check(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}
function bail(why) {
  console.log(`  \x1b[33m⊘ SKIP\x1b[0m ${why}`);
  process.exit(0);
}

console.log("\nLive-fire Stripe idempotency (real test-mode charges)");
const KEY = process.env.STRIPE_SECRET_KEY ?? "";
if (KEY.startsWith("sk_live_") || KEY.startsWith("rk_live_")) {
  console.error("\n  REFUSING: STRIPE_SECRET_KEY is a LIVE key. This script makes real charges.\n");
  process.exit(2);
}
if (!KEY.startsWith("sk_test_") && !KEY.startsWith("rk_test_")) bail("no test-mode STRIPE_SECRET_KEY in .env.local");
if (!process.env.DATABASE_URL) bail("DATABASE_URL is not set");

// Imported AFTER env load — the db client reads DATABASE_URL at module init.
const { createTopupPaymentIntent } = await import("@/lib/billing/stripe");
const stripe = new Stripe(KEY, { apiVersion: "2026-05-27.dahlia" });
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });

const RUN = Date.now();
const USER = `s1lf-${RUN}`;
const EMAIL = `s1lf-${RUN}@local.dev`;
const uuid = () => crypto.randomUUID();
const intentId = (r) => r.clientSecret?.split("_secret_")[0] ?? null;

const rows = async () =>
  (await pool.query(`SELECT provider_ref, status FROM payment_topup WHERE user_id = $1`, [USER])).rows;

let code = 0;
try {
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1,$2,$3,true,now(),now())`,
    [USER, "S1 live-fire", EMAIL],
  );

  console.log("\n1. Double-tap with ONE attempt key (new-card path)");
  {
    const k = uuid();
    const [a, b] = await Promise.all([
      createTopupPaymentIntent({ userId: USER, email: EMAIL, amountMicro: 5_000_000, attemptKey: k }),
      createTopupPaymentIntent({ userId: USER, email: EMAIL, amountMicro: 5_000_000, attemptKey: k }),
    ]);
    check("both taps return the SAME PaymentIntent", intentId(a) === intentId(b), `${intentId(a)} vs ${intentId(b)}`);
    check("…and exactly one payment_topup row exists", (await rows()).length === 1, JSON.stringify(await rows()));
    // The other half of S1: the read-then-create customer race.
    const custs = await stripe.customers.list({ email: EMAIL });
    check("🔒 …and exactly ONE Stripe customer, no orphan", custs.data.length === 1, `${custs.data.length}`);
  }

  console.log("\n2. A different attempt is never swallowed");
  {
    const before = (await rows()).length;
    await createTopupPaymentIntent({ userId: USER, email: EMAIL, amountMicro: 5_000_000, attemptKey: uuid() });
    check("a new attempt key mints a NEW intent", (await rows()).length === before + 1);
  }

  console.log("\n3. Same key, edited amount (the StripeIdempotencyError trap)");
  {
    // Stripe 400s when a key is replayed with different parameters, so the key
    // carries the amount — otherwise editing the amount and resubmitting would
    // hard-fail on a money path instead of buying the new amount.
    const k = uuid();
    await createTopupPaymentIntent({ userId: USER, email: EMAIL, amountMicro: 5_000_000, attemptKey: k });
    let err = null;
    let second = null;
    try {
      second = await createTopupPaymentIntent({ userId: USER, email: EMAIL, amountMicro: 12_000_000, attemptKey: k });
    } catch (e) {
      err = e;
    }
    check("editing the amount does NOT 400", err === null, String(err).slice(0, 140));
    check("…it mints a distinct intent for the new amount", second !== null && intentId(second) !== null);
  }

  console.log("\n4. Saved card, retried AFTER the charge already went through");
  {
    const customer = (
      await pool.query(`SELECT customer_ref FROM payment_customer WHERE user_id = $1`, [USER])
    ).rows[0]?.customer_ref;
    const pm = await stripe.paymentMethods.attach("pm_card_visa", { customer });
    const k = uuid();
    const args = {
      userId: USER, email: EMAIL, amountMicro: 5_000_000, savedPaymentMethodId: pm.id, attemptKey: k,
    };
    const first = await createTopupPaymentIntent(args);
    check("first tap charges the card", first.status === "succeeded", first.status);

    let thrown = null;
    let retry = null;
    try {
      retry = await createTopupPaymentIntent(args);
    } catch (e) {
      thrown = e;
    }
    check("the retry does not throw a decline at a CHARGED user", thrown === null, thrown?.constructor?.name);
    check("…it reports the LIVE status, not the cached one", retry?.status === "succeeded", JSON.stringify(retry));

    const charges = await stripe.charges.list({ customer, limit: 20 });
    check("🔒 the card was charged EXACTLY ONCE", charges.data.length === 1, `${charges.data.length} charges`);
    const row = (await rows()).find((r) => r.provider_ref === charges.data[0]?.payment_intent);
    check("🔒 …and a succeeded top-up was not marked failed", row?.status !== "failed", JSON.stringify(row));
  }

  console.log(`\n${pass} passed, ${fail} failed\n`);
  code = fail > 0 ? 1 : 0;
} catch (err) {
  console.error("\nsuite crashed:", err);
  code = 1;
} finally {
  // Stripe first (the DB rows are what name the objects), then the shared sweep.
  try {
    for (const { provider_ref } of await rows()) {
      await stripe.paymentIntents.cancel(provider_ref).catch(() => {});
    }
    for (const c of (await stripe.customers.list({ email: EMAIL })).data) {
      await stripe.customers.del(c.id).catch(() => {});
    }
  } catch {
    /* best effort — test-mode objects only */
  }
  await wipeTestFootprint(pool, { emailLike: "s1lf-%@local.dev", ids: [USER] }).catch(() => {});
  await pool.end().catch(() => {});
}
process.exit(code);
