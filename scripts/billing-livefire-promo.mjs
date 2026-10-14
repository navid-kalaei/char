#!/usr/bin/env node
// LIVE-FIRE promo/billing verification — the closest runnable thing to
// production reality without a browser: REAL Stripe test-mode objects created
// by `stripe trigger` fixtures, REAL webhook deliveries signed and forwarded by
// `stripe listen` (Stripe's own delivery infra, not self-signed synthetics),
// against a real isolated dev server, then a REAL refund via the API driving
// the base-credit clawback AND the top-up-bonus clawback end-to-end.
//
//   npm run test:billing:livefire
//
// Requires: the Stripe CLI, a *test-mode* STRIPE_SECRET_KEY in .env.local, and
// the dev Postgres. Skips LOUDLY (exit 0) when any is missing. REFUSES to run
// against a live key. Test-mode only — no real money, no raw card numbers
// (fixtures use Stripe's own named test payment methods).
//
// What this proves beyond scripts/billing-tests.mjs TEST 10 (which self-signs):
// the whole chain with Stripe's real event shapes and delivery — fixture
// session (metadata overrides) → listen-forwarded `checkout.session.completed`
// → credit + bonus + payload archive → API refund → listen-forwarded
// `charge.refunded` → cumulative clawback + full bonus withdrawal.
//
// Scenario 2 (audit F7): a second real top-up earns the bonus, the bonus is
// SPENT (real wallet.debit, promo consumed first), the account is deleted
// through the real Better Auth route with the refund box ticked, the operator
// refunds exactly the tombstone's refundable amount, and the forwarded
// `charge.refunded` claws the refund + the whole bonus. The wallet must end at
// $0 — before F7 it refunded the bonus-funded spend too and ended negative.

import Stripe from "stripe";
import pg from "pg";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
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

const KEY = process.env.STRIPE_SECRET_KEY ?? "";
const PORT = Number(process.env.LIVEFIRE_PORT ?? 3199);
const CHAR = `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `billing-test-lf-${RUN}@local.dev`;
const EMAIL2 = `billing-test-lf-del-${RUN}@local.dev`;
const PASSWORD = "password12345";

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

// ── Preflight ────────────────────────────────────────────────────────────────
console.log("\nLive-fire promo/billing tests (real Stripe test-mode delivery)");
if (!process.env.DATABASE_URL) bail("DATABASE_URL not set / .env.local not found");
if (!KEY) bail("STRIPE_SECRET_KEY not set");
if (!KEY.startsWith("sk_test_")) {
  // Hard refusal, not a skip: live-fire against a LIVE key would move real money.
  console.error("  ✗ REFUSING to run: STRIPE_SECRET_KEY is not a test-mode key");
  process.exit(1);
}
if (spawnSync("stripe", ["version"], { stdio: "ignore" }).status !== 0) {
  bail("Stripe CLI not installed");
}

const secretRes = spawnSync("stripe", ["listen", "--print-secret", "--api-key", KEY], {
  encoding: "utf8",
});
const WHSEC = (secretRes.stdout ?? "").trim();
if (!WHSEC.startsWith("whsec_")) bail(`could not obtain a listen signing secret: ${secretRes.stderr}`);

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const stripe = new Stripe(KEY, { apiVersion: "2026-05-27.dahlia" });

// ── Server + listener ───────────────────────────────────────────────────────
function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-billing)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-billing",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      STRIPE_SECRET_KEY: KEY,
      STRIPE_WEBHOOK_SECRET: WHSEC,
      // Scenario 2 deletes an account with a refund request: keep its receipt
      // in a throwaway sink and its operator alert off Discord.
      CHAR_FAKE_EMAIL_LOG: `${process.env.TMPDIR ?? "/tmp"}/billing-livefire-${process.pid}.jsonl`,
      DISCORD_BILLING_WEBHOOK_URL: "",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

function startListener() {
  // Only the events our webhook route handles — keeps account-wide fixture
  // noise (product.created etc.) out of the forward stream.
  const child = spawn(
    "stripe",
    [
      "listen",
      "--api-key",
      KEY,
      "--forward-to",
      `${CHAR}/api/billing/webhook/stripe`,
      "--events",
      "checkout.session.completed,checkout.session.async_payment_succeeded,charge.refunded,charge.dispute.created,radar.early_fraud_warning.created",
    ],
    { detached: true, stdio: ["ignore", "pipe", "pipe"] }
  );
  let ready = false;
  const onData = (buf) => {
    const s = String(buf);
    if (s.includes("Ready!")) ready = true;
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  return { child, isReady: () => ready };
}

async function waitFor(what, fn, timeoutMs = 90_000, everyMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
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

async function signIn(email) {
  await fetch(`${CHAR}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: CHAR },
    body: JSON.stringify({ email, password: PASSWORD, name: "livefire" }),
  }).catch(() => {});
  const signin = await fetch(`${CHAR}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: CHAR },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!signin.ok) throw new Error(`sign-in failed: ${signin.status}`);
  let cookie = cookiesFrom(signin);
  return async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: cookie };
    if (opts.method && opts.method !== "GET") headers.Origin = CHAR;
    const res = await fetch(`${CHAR}${path}`, { ...opts, headers });
    cookie = cookiesFrom(res, cookie);
    return res;
  };
}

// ── Run ─────────────────────────────────────────────────────────────────────
const server = bootServer();
const listener = startListener();
const CAMP = `lfbonus${RUN}`;
let userId = null;
let userId2 = null;

/** A real fixture checkout for `uid` (named test payment method, never a raw
 *  PAN), stamped the way createTopupCheckout stamps it. */
function triggerCheckout(uid) {
  return spawnSync(
    "stripe",
    [
      "trigger",
      "checkout.session.completed",
      "--api-key",
      KEY,
      "--add",
      `checkout_session:metadata[userId]=${uid}`,
      "--add",
      `checkout_session:payment_intent_data[metadata][userId]=${uid}`,
    ],
    { encoding: "utf8" }
  );
}

async function main() {
  await waitFor("server up", async () => {
    try {
      const r = await fetch(`${CHAR}/api/billing/balance`);
      return r.status === 401;
    } catch {
      return false;
    }
  }, 120_000);
  await waitFor("stripe listen ready", () => listener.isReady(), 30_000, 500);
  console.log("Server + listener ready.");

  const f = await signIn(EMAIL);
  const sess = await f("/api/auth/get-session");
  userId = (await sess.json())?.user?.id ?? null;
  check("user session established", typeof userId === "string" && userId.length > 0);

  // 20% top-up bonus campaign, first-topup-only — what a real launch promo
  // looks like, seeded the way an admin would configure it.
  await pool.query(
    `INSERT INTO promo_campaign (id, name, kind, status, config, created_by)
     VALUES ($1, 'livefire bonus', 'topup_bonus', 'active',
             '{"minTopupMicro":0,"bonusPercent":20,"everyTopup":false}'::jsonb, $2)`,
    [CAMP, userId]
  );

  // A REAL checkout session, paid by Stripe's own fixture (named test payment
  // method — never a raw PAN), with our metadata exactly as createTopupCheckout
  // stamps it: session metadata.userId for the credit, payment_intent metadata
  // for refund/dispute attribution.
  console.log("\nTriggering a real checkout.session.completed…");
  const trigger = triggerCheckout(userId);
  check(
    "stripe trigger ran",
    trigger.status === 0 && /Trigger succeeded/i.test(trigger.stdout + trigger.stderr),
    (trigger.stdout + trigger.stderr).slice(-300)
  );

  // The credit arrives when Stripe delivers to `listen` and it forwards to us.
  const creditRow = await waitFor("stripe credit ledger row", async () => {
    const { rows } = await pool.query(
      `SELECT amount_micro, ref_id, meta FROM wallet_ledger
        WHERE user_id = $1 AND source = 'stripe' AND kind = 'credit'`,
      [userId]
    );
    return rows[0] ?? null;
  });
  const amountMicro = Number(creditRow.amount_micro);
  const eventId = creditRow.ref_id;
  const sessionId = creditRow.meta?.sessionId;
  check(
    "real delivery credited the session amount",
    amountMicro > 0 && String(eventId).startsWith("evt_") && String(sessionId).startsWith("cs_"),
    JSON.stringify({ amountMicro, eventId, sessionId })
  );

  const expectedBonus = Math.floor((amountMicro * 20) / 100);
  const bonusRow = await waitFor("bonus ledger row", async () => {
    const { rows } = await pool.query(
      `SELECT amount_micro, ref_id, meta FROM wallet_ledger
        WHERE user_id = $1 AND source = 'promo' AND amount_micro > 0`,
      [userId]
    );
    return rows[0] ?? null;
  }, 30_000);
  check(
    "20% bonus granted on the real top-up",
    Number(bonusRow.amount_micro) === expectedBonus,
    `${bonusRow.amount_micro}µ vs expected ${expectedBonus}µ`
  );
  check(
    "bonus meta carries the real payment_intent for clawback",
    String(bonusRow.meta?.providerTxRef ?? "").startsWith("pi_"),
    JSON.stringify(bonusRow.meta)
  );

  const wallet = await pool.query(`SELECT balance_micro FROM wallet WHERE user_id = $1`, [userId]);
  check(
    "balance = amount + bonus",
    Number(wallet.rows[0]?.balance_micro) === amountMicro + expectedBonus
  );

  // Payload archive of the REAL event.
  const arch = await pool.query(
    `SELECT raw_body IS NOT NULL AS has_body, payload->>'id' AS pid, user_id, outcome
       FROM webhook_event WHERE provider = 'stripe' AND event_id = $1`,
    [eventId]
  );
  const a = arch.rows[0];
  check(
    "real payload archived (raw body, parsed id, attribution, outcome)",
    !!a && a.has_body === true && a.pid === eventId && a.user_id === userId && a.outcome === "ok",
    JSON.stringify(a)
  );

  // ── The real refund: support-dashboard equivalent via the API ─────────────
  console.log("\nRefunding the real payment…");
  const pi = String(bonusRow.meta?.providerTxRef);
  // Belt-and-braces: our real checkout stamps payment_intent_data metadata; if
  // the fixture override was dropped, stamp the charge like production would be.
  const intent = await stripe.paymentIntents.retrieve(pi);
  const chargeId = typeof intent.latest_charge === "string" ? intent.latest_charge : intent.latest_charge?.id;
  check("real charge resolved from the payment_intent", String(chargeId).startsWith("ch_"));
  const charge = await stripe.charges.retrieve(chargeId);
  if (!charge.metadata?.userId) {
    await stripe.charges.update(chargeId, { metadata: { userId } });
  }
  await stripe.refunds.create({ payment_intent: pi });

  await waitFor("refund clawback ledger row", async () => {
    const { rows } = await pool.query(
      `SELECT 1 FROM wallet_ledger WHERE user_id = $1 AND kind = 'refund'`,
      [userId]
    );
    return rows[0] ?? null;
  });
  const bonusClaw = await waitFor("bonus clawback ledger row", async () => {
    const { rows } = await pool.query(
      `SELECT amount_micro FROM wallet_ledger
        WHERE user_id = $1 AND source = 'promo' AND ref_id LIKE 'clawback:%'`,
      [userId]
    );
    return rows[0] ?? null;
  }, 30_000);
  check(
    "full bonus withdrawn with the refund",
    Number(bonusClaw.amount_micro) === -expectedBonus,
    `${bonusClaw.amount_micro}µ`
  );
  const remaining = await pool.query(
    `SELECT remaining_micro FROM promo_redemption WHERE campaign_id = $1`,
    [CAMP]
  );
  check("bonus grant remaining zeroed", remaining.rows[0]?.remaining_micro === "0");

  const finalWallet = await pool.query(`SELECT balance_micro FROM wallet WHERE user_id = $1`, [userId]);
  check("balance back to zero after refund + bonus clawback", Number(finalWallet.rows[0]?.balance_micro) === 0);
  const invariant = await pool.query(
    `SELECT (SELECT balance_micro FROM wallet WHERE user_id = $1) =
            (SELECT COALESCE(SUM(amount_micro),0) FROM wallet_ledger WHERE user_id = $1) AS ok`,
    [userId]
  );
  check("ledger invariant holds after the live-fire round trip", invariant.rows[0]?.ok === true);

  await deletionRefundScenario();
}

/** Scenario 2 (audit F7) — see the header. */
async function deletionRefundScenario() {
  console.log("\nScenario 2: spend the bonus, delete with a refund, refund what the tombstone says…");
  const { debit } = await import("../src/lib/billing/wallet.ts");
  const f2 = await signIn(EMAIL2);
  userId2 = (await (await f2("/api/auth/get-session")).json())?.user?.id ?? null;
  check("second user session established", typeof userId2 === "string" && userId2.length > 0);

  const trigger = triggerCheckout(userId2);
  check("second stripe trigger ran", trigger.status === 0, (trigger.stdout + trigger.stderr).slice(-300));
  const creditRow = await waitFor("second credit row", async () => {
    const { rows } = await pool.query(
      `SELECT amount_micro FROM wallet_ledger WHERE user_id = $1 AND source = 'stripe' AND kind = 'credit'`,
      [userId2]
    );
    return rows[0] ?? null;
  });
  const paidMicro = Number(creditRow.amount_micro);
  const bonusRow = await waitFor("second bonus row", async () => {
    const { rows } = await pool.query(
      `SELECT amount_micro, meta FROM wallet_ledger WHERE user_id = $1 AND source = 'promo' AND amount_micro > 0`,
      [userId2]
    );
    return rows[0] ?? null;
  }, 30_000);
  const bonusMicro = Number(bonusRow.amount_micro);
  const pi = String(bonusRow.meta?.providerTxRef ?? "");
  check("bonus granted with its payment_intent", bonusMicro > 0 && pi.startsWith("pi_"), JSON.stringify(bonusRow.meta));

  // Spend exactly the bonus through the real ledger write (promo goes first).
  await debit({
    userId: userId2,
    amountMicro: bonusMicro,
    source: "livefire",
    refId: `livefire-spend-${RUN}`,
    cogs: { kind: "none", reason: "live-fire spend" },
  });
  const spent = await pool.query(`SELECT remaining_micro FROM promo_redemption WHERE user_id = $1`, [userId2]);
  check("the spend consumed the bonus first", spent.rows[0]?.remaining_micro === "0");

  const del = await f2("/api/auth/delete-user", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-char-refund-requested": "1" },
    body: JSON.stringify({ password: PASSWORD }),
  });
  check("real delete-user with the refund box ticked → 200", del.ok, `${del.status} ${await del.clone().text().catch(() => "")}`);
  const tomb = await waitFor("deletion tombstone", async () => {
    const { rows } = await pool.query(`SELECT data FROM deleted_account_audit WHERE id = $1`, [userId2]);
    return rows[0]?.data?.refund ? rows[0].data : null;
  }, 30_000);
  const refund = tomb.refund;
  check(
    "tombstone refund = paid − spent bonus (was: paid in full)",
    tomb.refundRequested === true && refund.reason === "refundable" &&
      refund.refundableMicro === paidMicro - bonusMicro && refund.bonusUsedMicro === bonusMicro,
    JSON.stringify(refund)
  );

  // The operator's manual refund, for exactly the recorded amount.
  const intent = await stripe.paymentIntents.retrieve(pi);
  const chargeId = typeof intent.latest_charge === "string" ? intent.latest_charge : intent.latest_charge?.id;
  const charge = await stripe.charges.retrieve(chargeId);
  if (!charge.metadata?.userId) await stripe.charges.update(chargeId, { metadata: { userId: userId2 } });
  await stripe.refunds.create({ payment_intent: pi, amount: Math.round(refund.refundableMicro / 10_000) });

  await waitFor("second refund claw row", async () => {
    const { rows } = await pool.query(`SELECT 1 FROM wallet_ledger WHERE user_id = $1 AND kind = 'refund'`, [userId2]);
    return rows[0] ?? null;
  });
  await waitFor("second bonus claw row", async () => {
    const { rows } = await pool.query(
      `SELECT 1 FROM wallet_ledger WHERE user_id = $1 AND source = 'promo' AND ref_id LIKE 'clawback:%'`,
      [userId2]
    );
    return rows[0] ?? null;
  }, 30_000);
  const w = await pool.query(`SELECT balance_micro FROM wallet WHERE user_id = $1`, [userId2]);
  check("deleted user's wallet ends at $0 after refund + bonus claw-back (was −bonus)", Number(w.rows[0]?.balance_micro) === 0, String(w.rows[0]?.balance_micro));
  const inv = await pool.query(
    `SELECT (SELECT balance_micro FROM wallet WHERE user_id = $1) =
            (SELECT COALESCE(SUM(amount_micro),0) FROM wallet_ledger WHERE user_id = $1) AS ok`,
    [userId2]
  );
  check("ledger invariant holds for the deleted user", inv.rows[0]?.ok === true);
}

async function cleanup() {
  try {
    await pool.query(`DELETE FROM promo_redemption WHERE campaign_id = $1`, [CAMP]);
    await pool.query(`DELETE FROM promo_audit WHERE campaign_id = $1`, [CAMP]);
    await pool.query(`DELETE FROM promo_campaign WHERE id = $1`, [CAMP]);
    const ids = [userId, userId2].filter(Boolean);
    for (const id of ids) {
      await pool.query(`DELETE FROM webhook_event WHERE provider = 'stripe' AND user_id = $1`, [id]);
      await pool.query(`DELETE FROM provider_snapshot WHERE user_id = $1`, [id]);
    }
    // ids too: scenario 2's user row is gone by cleanup time.
    await wipeTestFootprint(pool, { emailLike: `billing-test-lf-%${RUN}@local.dev`, ids });
  } finally {
    await pool.end().catch(() => {});
    try {
      process.kill(-listener.child.pid);
    } catch { /* already gone */ }
    try {
      process.kill(-server.pid);
    } catch { /* already gone */ }
  }
}

main()
  .catch((err) => {
    fail++;
    console.error(`  \x1b[31m✗ live-fire aborted:\x1b[0m`, err.message ?? err);
  })
  .finally(async () => {
    await cleanup();
    const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
    console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
    process.exit(fail === 0 ? 0 : 1);
  });
