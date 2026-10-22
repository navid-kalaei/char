// CHAR_PAYMENT_RAILS over the real HTTP stack — the operator's payment-method
// switch. Boots its OWN `next dev` with Stripe KEYED but switched OFF
// (CHAR_PAYMENT_RAILS=nowpayments) and proves:
//   • /api/billing/balance advertises only the active rail
//   • a switched-off rail can't start a payment by ANY door — hosted checkout
//     (explicit provider AND the body's stripe default) and the in-sheet intent
//   • the active rail still starts one
//   • NO STRANDED MONEY: a signed Stripe webhook for a payment already in
//     flight still credits the wallet while the rail is off
//
//   npm run test:payment-rails
//
// Hermetic: dummy Stripe secrets (webhook signing is offline), NOWPayments via
// the CHAR_FAKE_NOWPAYMENTS provider-HTTP seam. Needs DATABASE_URL (+ the
// mandatory moderation config) from .env.local or the CI job env. Always
// self-boots — its whole point is server env a shared server doesn't carry.

import Stripe from "stripe";
import pg from "pg";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

try {
  for (const line of readFileSync(".env.local", "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
} catch {
  /* CI: env comes from the job */
}

const PORT = Number(process.env.PAYMENT_RAILS_PORT ?? 3196);
const CHAR = `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `rails-test-${RUN}@local.dev`;
const PASSWORD = "password12345";
const HOOK_SECRET = "whsec_railstestdummy";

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

async function signIn() {
  const post = (path, body) =>
    fetch(`${CHAR}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: CHAR },
      body: JSON.stringify(body),
    });
  await post("/api/auth/sign-up/email", { email: EMAIL, password: PASSWORD, name: "rails-test" });
  const res = await post("/api/auth/sign-in/email", { email: EMAIL, password: PASSWORD });
  if (!res.ok) throw new Error(`sign-in failed: ${res.status} ${await res.text()}`);
  let cookie = cookiesFrom(res);
  return async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: cookie };
    if (opts.method && opts.method !== "GET") headers.Origin = CHAR;
    const r = await fetch(`${CHAR}${path}`, { ...opts, headers });
    cookie = cookiesFrom(r, cookie);
    return r;
  };
}
const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-payment-rails)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-payment-rails",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      // THE switch under test: Stripe is fully keyed, but not listed.
      CHAR_PAYMENT_RAILS: "nowpayments",
      STRIPE_SECRET_KEY: "sk_test_railsdummy",
      STRIPE_WEBHOOK_SECRET: HOOK_SECRET,
      NOWPAYMENTS_API_KEY: "test-api-key",
      NOWPAYMENTS_IPN_SECRET: "test-ipn-secret",
      CHAR_FAKE_NOWPAYMENTS: "1",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

async function waitForServer(timeoutMs = 180_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(`${CHAR}/api/health`);
      if (r.ok) return true;
    } catch {
      /* not up yet */
    }
    await sleep(1000);
  }
  return false;
}

async function run() {
  console.log(`\nPayment rails tests → ${CHAR} (CHAR_PAYMENT_RAILS=nowpayments, Stripe keyed)`);

  const anon = await fetch(`${CHAR}/api/billing/topups`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: CHAR },
    body: JSON.stringify({ amountUsd: 20, provider: "nowpayments" }),
  });
  check("anonymous top-up → 401", anon.status === 401, `got ${anon.status}`);

  const f = await signIn();
  const bal0 = await (await f("/api/billing/balance")).json();
  check(
    "balance advertises ONLY the active rail",
    JSON.stringify(bal0.activeProviders) === JSON.stringify(["nowpayments"]),
    JSON.stringify(bal0.activeProviders),
  );
  check("topupEnabled stays true (one rail is on)", bal0.topupEnabled === true);

  // The topups route's 2s per-user cooldown runs before the rail check.
  const stripeExplicit = await f("/api/billing/topups", json({ amountUsd: 20, provider: "stripe" }));
  const se = await stripeExplicit.json().catch(() => ({}));
  check("switched-off stripe: hosted checkout → 503 config", stripeExplicit.status === 503 && se.code === "config", `${stripeExplicit.status} ${JSON.stringify(se)}`);
  await sleep(2100);

  const stripeDefault = await f("/api/billing/topups", json({ amountUsd: 20 }));
  check("no provider in body (defaults to stripe) → 503, not a bypass", stripeDefault.status === 503, `got ${stripeDefault.status}`);

  const intent = await f("/api/billing/topups/intent", json({ amountUsd: 20, idempotencyKey: `rails-${RUN}` }));
  const ie = await intent.json().catch(() => ({}));
  check("switched-off stripe: in-sheet PaymentIntent → 503 config", intent.status === 503 && ie.code === "config", `${intent.status} ${JSON.stringify(ie)}`);
  await sleep(2100);

  const np = await f("/api/billing/topups", json({ amountUsd: 20, provider: "nowpayments" }));
  const npBody = await np.json().catch(() => ({}));
  check("active rail (nowpayments) still starts a checkout → 200 + url", np.status === 200 && typeof npBody.url === "string", `${np.status} ${JSON.stringify(npBody)}`);

  // In-flight settlement: a Stripe payment begun before the switch-off must
  // still credit. Signed offline with the server's (dummy) webhook secret.
  const userId = (await (await f("/api/auth/get-session")).json())?.user?.id;
  const stripe = new Stripe("sk_test_railsdummy");
  const evt = {
    id: `evt_rails_${RUN}`,
    type: "checkout.session.completed",
    data: { object: { id: `cs_rails_${RUN}`, object: "checkout.session", payment_status: "paid", amount_total: 1000, metadata: { userId } } },
  };
  const payload = JSON.stringify(evt);
  const hook = await fetch(`${CHAR}/api/billing/webhook/stripe`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "stripe-signature": stripe.webhooks.generateTestHeaderString({ payload, secret: HOOK_SECRET }),
    },
    body: payload,
  });
  check("switched-off stripe: signed webhook still accepted → 200", hook.status === 200, `got ${hook.status}`);
  await sleep(300);
  const bal1 = await (await f("/api/billing/balance")).json();
  check(
    "…and the in-flight payment credits the wallet (+$10, nothing stranded)",
    Math.round(((bal1.balanceUsd ?? 0) - (bal0.balanceUsd ?? 0)) * 100) === 1000,
    `Δ=${((bal1.balanceUsd ?? 0) - (bal0.balanceUsd ?? 0)).toFixed(2)}`,
  );
}

async function cleanup() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    await wipeTestFootprint(pool, { emailLike: `rails-test-${RUN}@local.dev` });
  } finally {
    await pool.end().catch(() => {});
  }
}

const child = bootServer();
let code = 1;
try {
  if (!(await waitForServer())) throw new Error("server did not come up");
  await run();
  code = fail === 0 ? 0 : 1;
} catch (err) {
  console.error(`\n✗ ${err instanceof Error ? err.message : String(err)}`);
} finally {
  await cleanup().catch((e) => console.error("cleanup failed:", e));
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    /* already gone */
  }
  console.log(`\n${pass} passed · ${fail} failed`);
  process.exit(code);
}
