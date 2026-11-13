// The PRIVACY PASS suite (docs/roadmap/engineering/private-encrypted-chats.md
// §11.1, §11.2, §11.4, §11.6) — slice 3 over the REAL stack: an isolated
// `next dev`, real Postgres, the real wallet, the real mail seam.
//
//   npm run test:privacy-pass                      # all sections
//   npm run test:privacy-pass -- --only purchase   # one or more (comma list)
//
// Sections: purchase, renewal, clawback, lapse, credit, tfa, isolation, emails.
// Each section makes its own users, so `--only` works in any combination.
//
// HOW TIME IS DRIVEN (no sleeps): `runPrivacyPassSweep({ now })` is called
// IN-PROCESS (this suite runs under the TS loader) with the real clock, and a
// user's pass is moved through its life by `rewind()` — a SQL shift of every
// timestamp on the user's privacy_pass row (period_end, grace stamps, last
// attempt…) into the past. Shifting them all together keeps their relative order,
// so the sweep sees exactly the row it would have seen N days later; and the
// SERVER's own clock (which gates private turns over HTTP) agrees, which a
// fake `now` could not make it do.
//
// HOW THIS PROCESS ACTS AS THE BROWSER: the lapse section imports the REAL
// private-chat crypto through scripts/lib/private-chat-browser.mjs (as the leak
// suite does) — enrols, seals, appends, reads and opens.
//
// THE TOP-UP: "a top-up landing in grace renews at once" drives
// `handleStripeEvent` (the function the signed webhook route dispatches to) in
// process with a synthetic `checkout.session.completed` — the real credit path,
// MINUS the HTTP signature check (that needs the shared Stripe webhook secret;
// billing-tests.mjs owns it). Refunds/disputes go the same way (`charge.refunded`).
//
// NOT COVERED:
//  - the REAL browser (UI banners, the renew button replacing the composer,
//    the billing page's renewal row): the visual / browse pass owns those;
//  - the signed-webhook HTTP path and the NOWPayments rail (billing-tests.mjs);
//  - "retry at most daily" while the wallet stays short (no observable besides
//    the attempt stamp, whose column this suite does not pin);
//  - a price change notice (30-day email) — no such event exists yet;
//  - mail BODIES: CHAR_FAKE_EMAIL_LOG records {to, subject, at} only
//    (src/lib/email/send.ts), so neither "no content in the body" nor "the grace
//    email states N days" can be asserted over this sink — both are pinned by the
//    template/unit tests (pass-emails.test.ts) and here only by subject + address;
//  - the renewal warning's SECOND half (sent once the day's billing-notice slot
//    clears): the slot is per-process memory in notify.ts with no reset seam;
//  - BYOK private turns (managedInferenceEnabled forces the catalog);
//  - the in-flight window EDGE (exactly 10 minutes) — it is checked open (recent
//    rows) and shut (rows aged 11 minutes), not at the boundary.
//
// THE SWEEP IS GLOBAL: runPrivacyPassSweep has no user scope, so a run also
// renews/debits ANY due pass already in the dev database. The suite snapshots
// every pre-existing privacy_pass row (+ its wallet balance and pass-debit count)
// before the first section and asserts none moved afterwards (restoring the pass
// rows if they did; a moved balance/debit is reported, not rolled back).
//
// Boots its own server on :3188 (NEXT_DIST_DIR=.next-privacy-pass). Needs
// DATABASE_URL (.env.local). Run via the npm script (TS loader).

import { spawn, fork } from "node:child_process";
import { readFileSync, unlinkSync, existsSync } from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { enableTwoFactor } from "./lib/totp.mjs";

// ── config / env, BEFORE any product module loads ────────────────────────────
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
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required (set it in .env.local).");
  process.exit(2);
}

const PORT = Number(process.env.PRIVPASS_PORT ?? 3188);
const BASE = `http://localhost:${PORT}`;
const DIST_DIR = ".next-privacy-pass";
const RUN = Date.now();
const PASSWORD = "password12345";
const EMAIL_LIKE = `ppass-${RUN}-%@local.dev`;
const EMAIL_LOG = path.join(os.tmpdir(), `char-ppass-mail-${RUN}.jsonl`);
const MODEL = "char-rp";
const DAY = 86_400_000;

const POSTURE = {
  CHAR_PRIVATE_CHATS: "on",
  CHAR_FAKE_INFERENCE: "1",
  CHAR_FAKE_ZDR_HOSTS: "wafer,aion-labs",
  CHAR_PRIVACY_PASS_INTERVAL_MS: "0", // no background loop races the test
  CHAR_FAKE_EMAIL_LOG: EMAIL_LOG,
  AUTH_DISABLE_RATELIMIT: "1",
  CHAR_ALLOW_NO_OBSERVABILITY: "1",
};
Object.assign(process.env, POSTURE);

const args = process.argv.slice(2);
const onlyIdx = args.indexOf("--only");
const ONLY = onlyIdx >= 0 ? new Set((args[onlyIdx + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean)) : null;

let pass = 0;
let fail = 0;
function check(label, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${label}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const enc = encodeURIComponent;

// Product modules (dynamic: they read env at import).
const wallet = await import("../src/lib/billing/wallet.ts");
const { handleStripeEvent } = await import("../src/lib/billing/stripe.ts");
const { MICRO_PER_USD } = await import("../src/lib/billing/usage-pricing.ts");
const { maybeNotifyLowBalance } = await import("../src/lib/billing/notify.ts");
const cfg = await import("../src/lib/privacy/pass-config.ts");
const passLib = await import("../src/lib/privacy/pass.ts");
const { privacyPassEmail } = await import("../src/lib/email/templates.ts");
const promoAdmin = await import("../src/lib/billing/promo/promo-admin.ts");
const { redeemCode } = await import("../src/lib/billing/promo/promo.ts");
const urls = await import("../src/lib/api-urls.ts");
const bro = await import("./lib/private-chat-browser.mjs");
const { pc } = bro;

const PRICE = cfg.PRIVACY_PASS_PRICE_MICRO;
const PERIOD_DAYS = cfg.PASS_PERIOD_DAYS;
const GRACE_DAYS = cfg.PASS_GRACE_DAYS;
const WARN_DAYS = cfg.PASS_RENEWAL_WARNING_DAYS;
const PASS_API = urls.PRIVACY_PASS_API ?? "/api/privacy/pass";

/** What a kind's mail subject is — derived from the real template, never retyped. */
const SUBJECT = Object.fromEntries(
  ["activated", "renewed", "renewal_warning", "grace_started", "grace_ending", "lapsed", "cancelled", "ended_clawback"].map((k) => [
    k,
    privacyPassEmail(k, "x@x", { billingUrl: "u", priceUsd: 1, date: "d", days: 1 }).subject,
  ]),
);
const LOW_BALANCE_SUBJECT = "Your Char balance is running low";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 6 });
const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const countOf = async (sql, params = []) => Number((await q(sql, params))[0]?.n ?? 0);
const ms = (x) => (x == null ? null : typeof x === "number" ? x : Date.parse(x));

// ── HTTP client with a cookie jar ────────────────────────────────────────────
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
function client() {
  let cookie = "";
  return {
    async fetch(p, opts = {}) {
      const headers = { ...(opts.headers ?? {}), Cookie: cookie };
      if (opts.method && opts.method !== "GET") headers.Origin = BASE;
      const res = await fetch(`${BASE}${p}`, { ...opts, redirect: "manual", headers });
      cookie = cookiesFrom(res, cookie);
      return res;
    },
  };
}
const send = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const post = (b) => send("POST", b);
async function jsonOf(res) {
  const text = await res.text();
  try {
    return { status: res.status, text, body: JSON.parse(text) };
  } catch {
    return { status: res.status, text, body: null };
  }
}

// ── server ───────────────────────────────────────────────────────────────────
let SERVER_LOG = "";
let child = null;
function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=${DIST_DIR})…`);
  const env = { ...process.env, NEXT_DIST_DIR: DIST_DIR, PORT: String(PORT), TURNSTILE_SECRET_KEY: "", NEXT_PUBLIC_TURNSTILE_SITE_KEY: "" };
  child = spawn("npx", ["next", "dev", "-p", String(PORT)], { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (b) => (SERVER_LOG += b));
  child.stderr.on("data", (b) => (SERVER_LOG += b));
  child.on("exit", (code) => (SERVER_LOG += `\n[child exited ${code}]\n`));
}
async function waitForServer(timeoutMs = 240_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(`${BASE}/api/auth/get-session`);
      if (r.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await sleep(1000);
  }
  return false;
}
async function portInUse() {
  try {
    await fetch(`${BASE}/api/auth/get-session`, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

// ── fixtures ─────────────────────────────────────────────────────────────────
const userIds = [];
const userEmails = new Set(); // every address this run created (a deleted account leaves the "user" table)
let seq = 0;
let adminOwner = null; // promo campaigns' created_by

/** A signed-in, onboarded user; optionally 2FA-enrolled and funded with PAID credit. */
async function mkUser(label, { tfa = true, fundMicro = 0, promoMicro = 0 } = {}) {
  const email = `ppass-${RUN}-${label}-${++seq}@local.dev`.toLowerCase(); // Better Auth lowercases
  const c = client();
  const su = await c.fetch("/api/auth/sign-up/email", post({ email, password: PASSWORD, name: email }));
  if (!su.ok) throw new Error(`sign-up ${label}: ${su.status}`);
  await q(`UPDATE "user" SET "emailVerified" = true WHERE email = $1`, [email]);
  const si = await c.fetch("/api/auth/sign-in/email", post({ email, password: PASSWORD }));
  if (!si.ok) throw new Error(`sign-in ${label}: ${si.status}`);
  const [u] = await q(`SELECT id FROM "user" WHERE email = $1`, [email]);
  userIds.push(u.id);
  userEmails.add(email);
  await c.fetch("/api/onboarding", post({ birthdate: "1995-06-15", gender: "female" }));
  let secret = null;
  if (tfa) {
    const r = await enableTwoFactor(c, PASSWORD, BASE);
    if (!r.ok) throw new Error(`2FA enrol ${label} failed`);
    secret = r.secret;
  }
  const user = { label, email, id: u.id, c, secret };
  if (fundMicro) await fund(user, fundMicro);
  if (promoMicro) await grantPromo(user, promoMicro);
  return user;
}
let refSeq = 0;
const fund = (u, micro) => wallet.credit({ userId: u.id, amountMicro: micro, source: "admin", refId: `ppass-${RUN}-${++refSeq}`, meta: { reason: "privacy-pass suite" } });
async function grantPromo(u, micro) {
  adminOwner ??= `ppass-admin-${RUN}`;
  const made = await promoAdmin.createCampaign(adminOwner, { name: `ppass ${micro}`, kind: "redemption_code", config: { amountMicro: micro }, budgetMicro: null });
  if (!made.ok) throw new Error(`createCampaign: ${made.error}`);
  const act = await promoAdmin.updateCampaign(adminOwner, made.id, { status: "active" });
  if (!act.ok) throw new Error(`activate: ${act.error}`);
  const codes = await promoAdmin.generateCodes(adminOwner, made.id, { count: 1, maxRedemptions: 1, expiresAt: null });
  if (!codes.ok) throw new Error("generateCodes failed");
  const r = await redeemCode(u.id, codes.codes[0]);
  if (!r.ok) throw new Error(`redeemCode: ${JSON.stringify(r)}`);
}
const bal = async (u) => (await wallet.getBalance(u.id)).balanceMicro;
const promoRemaining = async (u) => Number((await q(`SELECT COALESCE(SUM(remaining_micro),0) AS n FROM promo_redemption WHERE user_id = $1`, [u.id]))[0].n);

const getPass = async (u) => jsonOf(await u.c.fetch(PASS_API));
const buy = async (u, body = { consent: true, attemptKey: crypto.randomUUID() }) => jsonOf(await u.c.fetch(PASS_API, post(body)));
const patchPass = async (u, body) => jsonOf(await u.c.fetch(PASS_API, send("PATCH", body)));
const stateOf = async (u) => (await getPass(u)).body?.state ?? `HTTP ${(await getPass(u)).status}`;
const passRow = async (u) => (await q(`SELECT * FROM privacy_pass WHERE user_id = $1`, [u.id]))[0] ?? null;
const passRows = (u) => countOf(`SELECT count(*) AS n FROM privacy_pass WHERE user_id = $1`, [u.id]);
const debits = (u) => q(`SELECT amount_micro, spend_category, ref_id FROM wallet_ledger WHERE user_id = $1 AND source = 'privacy_pass' ORDER BY created_at`, [u.id]);
const periodEndMs = async (u) => Number((await q(`SELECT period_end::float8 AS e FROM privacy_pass WHERE user_id = $1`, [u.id]))[0]?.e ?? NaN);
const reserveCount = (u) => countOf(`SELECT count(*) AS n FROM wallet_reserve WHERE user_id = $1`, [u.id]);

/** Shift every time stamp on the user's pass row into the past. The times are
 *  epoch-ms bigints; the four *_period_end dedupe stamps hold the period_end they
 *  were sent for, so they MUST move with it (equality is the "already sent" test). */
const SHIFTED = ["period_start", "period_end", "warned_period_end", "grace_started_period_end", "grace_ending_period_end", "lapsed_period_end", "last_attempt_at", "ended_at"];
async function rewind(u, deltaMs) {
  const sets = SHIFTED.map((c) => `${c} = ${c} - $2::bigint`).join(", ");
  await pool.query(`UPDATE privacy_pass SET ${sets} WHERE user_id = $1`, [u.id, Math.round(deltaMs)]);
}
const sweep = (now = Date.now()) => passLib.runPrivacyPassSweep({ now });

/** Pre-existing (non-suite) pass rows with their wallet balance and pass-debit
 *  count, as JSON by user id — taken BEFORE any suite user exists, so every row is
 *  foreign. The global sweep must leave all of them alone. */
async function foreignSnapshot() {
  const rows = await q(
    `SELECT p.*, COALESCE((SELECT balance_micro FROM wallet w WHERE w.user_id = p.user_id), 0)::text AS _bal,
            (SELECT count(*) FROM wallet_ledger l WHERE l.user_id = p.user_id AND l.source = 'privacy_pass')::text AS _debits
       FROM privacy_pass p ORDER BY p.user_id`,
  );
  return new Map(rows.map((r) => [r.user_id, r]));
}
async function assertForeignUntouched(before) {
  const after = await foreignSnapshot();
  const moved = [];
  for (const [id, b] of before) {
    const a = after.get(id);
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    moved.push(id);
    if (a) {
      // Put the pass row back; money (balance / ledger) is reported, not rolled back.
      const cols = Object.keys(b).filter((k) => k !== "user_id" && !k.startsWith("_"));
      await pool.query(`UPDATE privacy_pass SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE user_id = $1`, [id, ...cols.map((c) => b[c])]);
    }
  }
  check(
    `sweep scope: none of the ${before.size} pre-existing (non-suite) pass rows was touched by the global sweep`,
    moved.length === 0,
    `moved: ${moved.join(", ")} (pass rows restored; balances/ledger NOT rolled back — a background loop on a dev server can also cause this)`,
  );
}

/** What mail the log holds for an address, as subjects. */
function mailLog() {
  if (!existsSync(EMAIL_LOG)) return [];
  return readFileSync(EMAIL_LOG, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}
const mailCount = (u, kind) => mailLog().filter((m) => m.to === u.email && m.subject === (SUBJECT[kind] ?? kind)).length;
const lowBalanceMails = (u) => mailLog().filter((m) => m.to === u.email && m.subject === LOW_BALANCE_SUBJECT).length;
/** Mail is fire-and-forget on some paths: wait until the count reaches `n` (or give up). */
async function mailEventually(u, kind, n, ms_ = 3000) {
  const end = Date.now() + ms_;
  while (mailCount(u, kind) < n && Date.now() < end) await sleep(100);
  return mailCount(u, kind);
}

/** A synthetic Stripe event through the real dispatcher (see header). */
let evtSeq = 0;
const topup = (u, cents) =>
  handleStripeEvent({ id: `evt_ppass_${RUN}_${++evtSeq}`, type: "checkout.session.completed", data: { object: { id: `cs_test_ppass_${RUN}_${evtSeq}`, payment_status: "paid", currency: "usd", amount_total: cents, metadata: { userId: u.id }, payment_intent: null } } });
const refund = (u, cents) =>
  handleStripeEvent({ id: `evt_ppass_${RUN}_${++evtSeq}`, type: "charge.refunded", data: { object: { id: `ch_ppass_${RUN}_${evtSeq}`, currency: "usd", amount_refunded: cents, metadata: { userId: u.id }, customer: null, payment_intent: null } } });

// ═════════════════════════════════════════════════════════════════════════════
const SECTIONS = {};

SECTIONS.purchase = async () => {
  console.log("\nPurchase");
  // No 2FA → 403, nothing written.
  const n2 = await mkUser("noTfa", { tfa: false, fundMicro: PRICE * 2 });
  const b0 = await bal(n2);
  const r = await buy(n2);
  check("purchase: no 2FA → 403 two_factor_required", r.status === 403 && r.body?.code === "two_factor_required", `${r.status} ${r.text.slice(0, 120)}`);
  check("purchase: …no ledger row, no pass row, balance unchanged", (await debits(n2)).length === 0 && (await passRows(n2)) === 0 && (await bal(n2)) === b0);

  // Without consent → 400.
  const nc = await mkUser("noConsent", { fundMicro: PRICE * 2 });
  const rc1 = await buy(nc, { attemptKey: crypto.randomUUID() });
  const rc2 = await buy(nc, { consent: false, attemptKey: crypto.randomUUID() });
  check("purchase: no consent / consent:false → 400, nothing written", rc1.status === 400 && rc2.status === 400 && (await debits(nc)).length === 0 && (await passRows(nc)) === 0, `${rc1.status} ${rc2.status}`);

  // Too little PAID credit.
  const lo = await mkUser("short", { fundMicro: PRICE - 1 });
  const rl = await buy(lo);
  check("purchase: balance one µ short → 402 insufficient_credit", rl.status === 402 && rl.body?.code === "insufficient_credit", `${rl.status} ${rl.text.slice(0, 160)}`);
  // requiredUsd is a constant in the body, so it proves nothing about WHICH balance
  // is reported: assert the AVAILABLE figure, exactly.
  check("purchase: …the 402 reports availableUsd = the PAID available balance (price − 1µ)", rl.body?.availableUsd === (PRICE - 1) / MICRO_PER_USD && rl.body?.requiredUsd === PRICE / MICRO_PER_USD, rl.text.slice(0, 200));
  check("purchase: …nothing written", (await debits(lo)).length === 0 && (await passRows(lo)) === 0 && (await bal(lo)) === PRICE - 1);

  // Promo-only: promo ≥ price, paid < price.
  const po = await mkUser("promoOnly", { promoMicro: PRICE + 1_000_000, fundMicro: 100_000 });
  const rp = await buy(po);
  const pr0 = await promoRemaining(po);
  check("purchase: promo ≥ price but paid < price → 402 (promo never buys a pass)", rp.status === 402 && rp.body?.code === "insufficient_credit", `${rp.status} ${rp.text.slice(0, 160)}`);
  check("purchase: …nothing written, promo untouched", (await debits(po)).length === 0 && (await passRows(po)) === 0 && pr0 === PRICE + 1_000_000, `promo ${pr0}`);
  const poTotal = await bal(po);
  check(
    "purchase: …the 402 reports the PAID available amount (0.1), not the total balance",
    poTotal === PRICE + 1_100_000 && rp.body?.availableUsd === 100_000 / MICRO_PER_USD && rp.body?.availableUsd !== poTotal / MICRO_PER_USD,
    `total ${poTotal} body ${rp.text.slice(0, 200)}`,
  );

  // Expired promo is not paid money: the grant's expiry passed, remaining_micro is
  // still > 0 and the credit still sits in the balance — it must still not buy.
  const ex = await mkUser("promoExpired", { promoMicro: PRICE + 1_000_000 });
  await pool.query(`UPDATE promo_redemption SET expires_at = now() - interval '1 day' WHERE user_id = $1`, [ex.id]);
  const exRow = (await q(`SELECT remaining_micro, expires_at < now() AS past FROM promo_redemption WHERE user_id = $1`, [ex.id]))[0];
  check("purchase/expired promo: setup — expiry in the past, remaining > 0, balance intact", Number(exRow?.remaining_micro) > 0 && exRow?.past === true && (await bal(ex)) === PRICE + 1_000_000, JSON.stringify(exRow));
  const rex = await buy(ex);
  check("purchase/expired promo: the only funds are an EXPIRED promo grant → 402 insufficient_credit", rex.status === 402 && rex.body?.code === "insufficient_credit", `${rex.status} ${rex.text.slice(0, 160)}`);
  check("purchase/expired promo: …nothing written", (await debits(ex)).length === 0 && (await passRows(ex)) === 0, `${(await debits(ex)).length} debits`);

  // Happy path with promo present: promo must not be consumed.
  const ok = await mkUser("happy", { fundMicro: PRICE + 500_000, promoMicro: 1_000_000 });
  const promoBefore = await promoRemaining(ok);
  const key = crypto.randomUUID();
  const t0 = Date.now();
  const r1 = await buy(ok, { consent: true, attemptKey: key });
  check("purchase: 2FA + paid balance → 201", r1.status === 201, `${r1.status} ${r1.text.slice(0, 160)}`);
  const d = await debits(ok);
  check("purchase: exactly ONE privacy_pass debit of the price", d.length === 1 && Number(d[0].amount_micro) === -PRICE, JSON.stringify(d));
  check("purchase: …stamped spend_category = privacy_pass", d[0]?.spend_category === "privacy_pass", String(d[0]?.spend_category));
  check("purchase: …no promo consumed (remaining_micro unchanged)", (await promoRemaining(ok)) === promoBefore, `${await promoRemaining(ok)} vs ${promoBefore}`);
  const v = (await getPass(ok)).body;
  const days = (ms(v?.periodEnd) - t0) / DAY;
  check(`purchase: GET → state active, period ends in ~${PERIOD_DAYS} days`, v?.state === "active" && Math.abs(days - PERIOD_DAYS) < 0.01, JSON.stringify(v));
  check("purchase: GET view carries the price, autoRenew and twoFactorEnabled", v?.priceMicro === PRICE && v?.autoRenew === true && v?.twoFactorEnabled === true, JSON.stringify(v));
  check("purchase: 'activated' email sent once", (await mailEventually(ok, "activated", 1)) === 1);
  // Idempotency.
  const r2 = await buy(ok, { consent: true, attemptKey: key });
  const r3 = await buy(ok);
  check("purchase: a retried POST (same attemptKey) → 200 already, no second debit", r2.status === 200 && (await debits(ok)).length === 1, `${r2.status} ${r2.text.slice(0, 100)}`);
  check("purchase: a second POST while active (new key) → 200 already, no second debit", r3.status === 200 && (await debits(ok)).length === 1, `${r3.status} ${r3.text.slice(0, 100)}`);
  check("purchase: …and still one 'activated' email", mailCount(ok, "activated") === 1);
};

SECTIONS.renewal = async () => {
  console.log("\nRenewal, grace, lapse");
  // 1. Renewal with funds.
  const a = await mkUser("renewA", { fundMicro: PRICE * 3 });
  await buy(a);
  const pe0 = await periodEndMs(a);
  await rewind(a, PERIOD_DAYS * DAY + 1000); // just past the period end
  await sweep();
  const da = await debits(a);
  check("renewal: at period end with funds → one more debit (two in all)", da.length === 2 && Number(da[1]?.amount_micro) === -PRICE, JSON.stringify(da));
  check(`renewal: period extended exactly ${PERIOD_DAYS} days from the OLD end`, (await periodEndMs(a)) - (pe0 - PERIOD_DAYS * DAY - 1000) === PERIOD_DAYS * DAY, `${(await periodEndMs(a)) - (pe0 - PERIOD_DAYS * DAY - 1000)}`);
  check("renewal: state active, 'renewed' email once", (await stateOf(a)) === "active" && (await mailEventually(a, "renewed", 1)) === 1);
  await sweep();
  check("renewal: a second sweep is a no-op (no debit, no second email)", (await debits(a)).length === 2 && mailCount(a, "renewed") === 1);

  // 2. Two sweeps at once, in two OS processes.
  const b = await mkUser("renewRace", { fundMicro: PRICE * 3 });
  await buy(b);
  await rewind(b, PERIOD_DAYS * DAY + 1000);
  const replica = (() => {
    const cp = fork("scripts/lib/pass-sweep-worker.mjs", [JSON.stringify({ now: Date.now() })], { execArgv: process.execArgv });
    let rr;
    let rd;
    const ready = new Promise((r) => (rr = r));
    const done = new Promise((r) => (rd = r));
    let result = { ok: false, error: "no result" };
    cp.on("message", (m) => (m?.ready ? rr() : (result = m)));
    cp.on("exit", () => rd(result));
    return { ready, done, go: (startAt) => cp.send({ go: true, startAt }) };
  })();
  await replica.ready;
  const startAt = Date.now() + 300;
  replica.go(startAt);
  // Two in-process promises AND the forked process, released together.
  const inproc = [0, 1].map(async () => {
    while (Date.now() < startAt) await sleep(1);
    return sweep();
  });
  const [, , rep] = await Promise.all([...inproc, replica.done]);
  check("renewal race: the forked replica's sweep completed", rep?.ok === true, rep?.error?.slice(0, 200));
  const db_ = await debits(b);
  check("renewal race: two in-process sweeps + one in a second OS process → exactly ONE renewal debit (two in all)", db_.length === 2, `${db_.length} debits`);
  check("renewal race: …and one 'renewed' email", (await mailEventually(b, "renewed", 1)) === 1 && mailCount(b, "renewed") === 1);

  // 3. Renewal respects held funds.
  const h = await mkUser("renewHeld", { fundMicro: PRICE * 2 });
  await buy(h); // balance = PRICE
  const hold = await wallet.reserveForTurn({ userId: h.id, maxCostMicro: 100_000, priceKnown: true, model: MODEL });
  check("renewal/held: setup — a wallet_reserve hold is in place", hold.ok === true, JSON.stringify(hold));
  await rewind(h, PERIOD_DAYS * DAY + 1000);
  await sweep();
  check("renewal/held: paid-available (balance − hold) < price → NO debit, state grace", (await debits(h)).length === 1 && (await stateOf(h)) === "grace", `${(await debits(h)).length} ${await stateOf(h)}`);
  check("renewal/held: 'grace_started' once", (await mailEventually(h, "grace_started", 1)) === 1);
  if (hold.ok) await wallet.releaseReserve(h.id, hold.reserveId);

  // 3b. The sweep was down for longer than a whole period + grace (an outage, the
  // launch switch off then on): the pass gets ONE renewal, a period starting NOW —
  // never one debit per missed period, tick after tick.
  const gap = await mkUser("renewGap", { fundMicro: PRICE * 5 });
  await buy(gap);
  await rewind(gap, (PERIOD_DAYS * 2 + GRACE_DAYS + 5) * DAY);
  const gapAt = Date.now();
  await sweep();
  await sweep();
  await sweep();
  const gapDebits = await debits(gap);
  const [gapRow] = await q(`SELECT period_start, period_end FROM privacy_pass WHERE user_id = $1`, [gap.id]);
  check("renewal/gap: a 65-day sweep gap + 3 ticks → exactly ONE renewal debit (2 in all), not one per missed period", gapDebits.length === 2, `${gapDebits.length} debits`);
  check("renewal/gap: …the renewed period starts NOW (active, a full period ahead), not in the past", (await stateOf(gap)) === "active" && Number(gapRow?.period_start) >= gapAt - 5000 && Number(gapRow?.period_end) - Number(gapRow?.period_start) === PERIOD_DAYS * DAY, `${await stateOf(gap)} ${JSON.stringify(gapRow)}`);
  check("renewal/gap: …balance fell by exactly one price", (await bal(gap)) === PRICE * 3, `${await bal(gap)}`);

  // 4. No funds → grace → grace_ending → lapsed.
  const g = await mkUser("renewGrace", { fundMicro: PRICE });
  await buy(g); // balance 0
  await rewind(g, PERIOD_DAYS * DAY + 1000);
  await sweep();
  check("grace: no funds → state grace, no debit", (await stateOf(g)) === "grace" && (await debits(g)).length === 1);
  check("grace: 'grace_started' once", (await mailEventually(g, "grace_started", 1)) === 1);
  await sweep();
  await sweep();
  check("grace: further sweeps send no second 'grace_started'", mailCount(g, "grace_started") === 1);
  check("grace: no 'grace_ending' yet (not the last day)", mailCount(g, "grace_ending") === 0);
  await rewind(g, (GRACE_DAYS - 1) * DAY); // now inside the last day of grace
  await sweep();
  check("grace: 'grace_ending' once on the last day", (await mailEventually(g, "grace_ending", 1)) === 1 && (await stateOf(g)) === "grace", `${mailCount(g, "grace_ending")} ${await stateOf(g)}`);
  await sweep();
  check("grace: …and not repeated", mailCount(g, "grace_ending") === 1);
  await rewind(g, 2 * DAY); // past the end of grace
  await sweep();
  check("lapse: after grace → state lapsed, 'lapsed' email once", (await stateOf(g)) === "lapsed" && (await mailEventually(g, "lapsed", 1)) === 1, `${await stateOf(g)} ${mailCount(g, "lapsed")}`);
  await sweep();
  check("lapse: a further sweep sends nothing more and debits nothing", mailCount(g, "lapsed") === 1 && (await debits(g)).length === 1);

  // 5. A top-up after lapse does NOT renew.
  await topup(g, Math.ceil((PRICE * 2) / 10_000));
  await sleep(300);
  check("top-up after lapse: funds land but the pass stays lapsed, no debit", (await bal(g)) >= PRICE && (await stateOf(g)) === "lapsed" && (await debits(g)).length === 1, `${await stateOf(g)} bal ${await bal(g)}`);

  // 6. A top-up landing in grace renews at once and continues the period.
  const t = await mkUser("graceTopup", { fundMicro: PRICE });
  await buy(t);
  const peBefore = await periodEndMs(t);
  await rewind(t, PERIOD_DAYS * DAY + 1000);
  await sweep(); // → grace
  check("grace top-up: setup — in grace", (await stateOf(t)) === "grace");
  const peRewound = await periodEndMs(t);
  await topup(t, Math.ceil((PRICE * 2) / 10_000));
  const tstate = await (async () => {
    const end = Date.now() + 5000;
    let s = await stateOf(t);
    while (s !== "active" && Date.now() < end) {
      await sleep(200);
      s = await stateOf(t);
    }
    return s;
  })();
  check("grace top-up: the credit path renews AT ONCE (state active) — via handleStripeEvent, not a direct renewPassIfInGrace call", tstate === "active", tstate);
  check("grace top-up: one renewal debit", (await debits(t)).length === 2, `${(await debits(t)).length}`);
  check(`grace top-up: the period CONTINUES (old end + ${PERIOD_DAYS} days)`, (await periodEndMs(t)) - peRewound === PERIOD_DAYS * DAY, `${((await periodEndMs(t)) - peRewound) / DAY} days (peBefore ${new Date(peBefore).toISOString()})`);
  check("grace top-up: 'renewed' email once", (await mailEventually(t, "renewed", 1)) === 1);

  // 7. Cancel → no debit at period end, lapses without grace emails.
  const cx = await mkUser("cancel", { fundMicro: PRICE * 3 });
  await buy(cx);
  const pc1 = await patchPass(cx, { autoRenew: false });
  check("cancel: PATCH autoRenew:false → 200", pc1.status === 200 && pc1.body?.autoRenew === false, `${pc1.status} ${pc1.text.slice(0, 100)}`);
  check("cancel: 'cancelled' email once", (await mailEventually(cx, "cancelled", 1)) === 1);
  check("cancel: pass still active until the period ends", (await stateOf(cx)) === "active");
  await rewind(cx, PERIOD_DAYS * DAY + 1000);
  await sweep();
  await sweep();
  check("cancel: at period end NO debit", (await debits(cx)).length === 1);
  check("cancel: lapses (no grace) — state lapsed", (await stateOf(cx)) === "lapsed", await stateOf(cx));
  check("cancel: no 'grace_started' / 'grace_ending' emails", mailCount(cx, "grace_started") === 0 && mailCount(cx, "grace_ending") === 0);

  // 8. Renewal warning: once, WARN_DAYS before, only when the balance does not cover.
  const w = await mkUser("warn", { fundMicro: PRICE }); // balance 0 after purchase
  await buy(w);
  await sweep();
  check("warning: not sent outside the window", mailCount(w, "renewal_warning") === 0);
  await rewind(w, (PERIOD_DAYS - WARN_DAYS + 0.5) * DAY); // ~WARN_DAYS − 0.5 days left
  await sweep();
  check(`warning: balance short, ${WARN_DAYS} days out → 'renewal_warning' once`, (await mailEventually(w, "renewal_warning", 1)) === 1);
  await sweep();
  check("warning: not repeated", mailCount(w, "renewal_warning") === 1);
  const w2 = await mkUser("warnCovered", { fundMicro: PRICE * 3 });
  await buy(w2);
  await rewind(w2, (PERIOD_DAYS - WARN_DAYS + 0.5) * DAY);
  await sweep();
  check("warning: balance COVERS the renewal → no warning", mailCount(w2, "renewal_warning") === 0);
  // Not the same day as a low-balance notice.
  const w3 = await mkUser("warnLow", { fundMicro: PRICE });
  await buy(w3); // balance 0 → below the low-balance threshold
  await maybeNotifyLowBalance(w3.id);
  check("warning/low-balance: setup — the low-balance notice went out", (await (async () => { const end = Date.now() + 3000; while (lowBalanceMails(w3) < 1 && Date.now() < end) await sleep(100); return lowBalanceMails(w3); })()) === 1);
  await rewind(w3, (PERIOD_DAYS - WARN_DAYS + 0.5) * DAY);
  await sweep();
  await sleep(300);
  // The day's slot is taken, so no warning goes out — but the row must NOT be
  // stamped, or the warning is lost for good (the stamp is the "already sent" test).
  // The other half (it goes out once the slot clears) can't be driven: the slot is
  // per-process memory in notify.ts (`lastNotified`) with no reset seam.
  const w3row = await passRow(w3);
  check("warning/low-balance: the same day → NO renewal warning yet", mailCount(w3, "renewal_warning") === 0, `${mailCount(w3, "renewal_warning")}`);
  check("warning/low-balance: …and the row is NOT stamped (warned_period_end still null) so the warning is not lost", w3row != null && w3row.warned_period_end == null, `warned_period_end=${w3row?.warned_period_end} period_end=${w3row?.period_end}`);
  // And the reverse order: warning first, then the low-balance notice is suppressed.
  const w4 = await mkUser("warnThenLow", { fundMicro: PRICE });
  await buy(w4);
  await rewind(w4, (PERIOD_DAYS - WARN_DAYS + 0.5) * DAY);
  await sweep();
  await mailEventually(w4, "renewal_warning", 1);
  await maybeNotifyLowBalance(w4.id);
  await sleep(300);
  check("warning/low-balance: warning first → the low-balance notice yields (one notice a day)", mailCount(w4, "renewal_warning") === 1 && lowBalanceMails(w4) === 0, `${mailCount(w4, "renewal_warning")} ${lowBalanceMails(w4)}`);

  // 9. A deleted account is never renewed, even with money in the wallet.
  const dl = await mkUser("deleted", { fundMicro: PRICE * 3 });
  await buy(dl);
  const dlBefore = (await debits(dl)).length;
  const delRes = await dl.c.fetch("/api/auth/delete-user", post({ password: PASSWORD }));
  check("renewal/deleted: setup — the real /api/auth/delete-user accepts (200)", delRes.status === 200, `${delRes.status} ${(await delRes.text()).slice(0, 160)}`);
  await sleep(1500); // retireDeletedUser runs after the response
  const [gone] = await q(`SELECT id FROM "user" WHERE id = $1`, [dl.id]);
  check("renewal/deleted: setup — the user row is gone, the wallet is not", !gone && (await bal(dl)) >= PRICE * 2, `user row ${gone ? "still there" : "gone"}, bal ${await bal(dl)}`);
  await rewind(dl, PERIOD_DAYS * DAY + 1000);
  await sweep();
  await sweep();
  const dlRow = await passRow(dl);
  check("renewal/deleted: two sweeps past the period end → NO new privacy_pass debit", dlBefore === 1 && (await debits(dl)).length === 1, `${dlBefore} → ${(await debits(dl)).length} debits`);
  check("renewal/deleted: …and auto_renew is false (or the pass row is gone)", dlRow == null || dlRow.auto_renew === false, JSON.stringify(dlRow));
  check("renewal/deleted: …no 'renewed' mail", mailCount(dl, "renewed") === 0);
};

SECTIONS.clawback = async () => {
  console.log("\nClawback");
  const a = await mkUser("clawNeg", { fundMicro: PRICE * 2 });
  await buy(a); // balance PRICE
  const cents = Math.ceil((PRICE + 1_000_000) / 10_000);
  await refund(a, cents);
  check("clawback: a refund that leaves the wallet NEGATIVE → state lapsed at once", (await bal(a)) < 0 && (await (async () => { const end = Date.now() + 5000; let s = await stateOf(a); while (s !== "lapsed" && Date.now() < end) { await sleep(200); s = await stateOf(a); } return s; })()) === "lapsed", `bal ${await bal(a)} state ${await stateOf(a)}`);
  check("clawback: …no grace emails, 'ended_clawback' once", (await mailEventually(a, "ended_clawback", 1)) === 1 && mailCount(a, "grace_started") === 0);
  const b = await mkUser("clawPos", { fundMicro: PRICE * 3 });
  await buy(b); // balance 2×PRICE
  await refund(b, Math.ceil(PRICE / 2 / 10_000));
  await sleep(500);
  check("clawback: a refund that leaves the wallet non-negative → the pass is untouched", (await bal(b)) >= 0 && (await stateOf(b)) === "active" && mailCount(b, "ended_clawback") === 0, `bal ${await bal(b)} ${await stateOf(b)}`);

  // Promo keeps the TOTAL positive, but the PAID money is gone: the pass still ends.
  const c = await mkUser("clawPromo", { promoMicro: 10_000_000 });
  await topup(c, Math.ceil(PRICE / 10_000)); // paid = exactly the price
  await buy(c); // paid → 0, promo stays 10M
  check("clawback/promo: setup — pass active, purchase debited the price", (await stateOf(c)) === "active" && (await debits(c)).length === 1, `${await stateOf(c)} ${(await debits(c)).length} debits`);
  await refund(c, Math.ceil(PRICE / 10_000));
  const cState = await (async () => { const end = Date.now() + 5000; let s = await stateOf(c); while (s !== "lapsed" && Date.now() < end) { await sleep(200); s = await stateOf(c); } return s; })();
  const cBal = await bal(c);
  check("clawback/promo: setup — the refund left the TOTAL balance positive (promo-funded)", cBal > 0, `bal ${cBal}`);
  check("clawback/promo: …yet the pass ENDED (paid money clawed, balance still > 0)", cState === "lapsed", `state ${cState} bal ${cBal}`);
  check("clawback/promo: …'ended_clawback' mail once, row ended_reason=clawback", (await mailEventually(c, "ended_clawback", 1)) === 1 && (await passRow(c))?.ended_reason === "clawback", `${mailCount(c, "ended_clawback")} ${(await passRow(c))?.ended_reason}`);
};

// ── the lapse gate, over HTTP, as the browser ────────────────────────────────
let sealedUserSeq = 0;
async function chatUser(label, { fundMicro = PRICE * 4 } = {}) {
  const u = await mkUser(label, { fundMicro });
  await u.c.fetch("/api/settings", send("PUT", { connection: { source: "char", model: MODEL, maxTokens: 0 } }));
  u.passphrase = `pass pass ${crypto.randomBytes(5).toString("hex")} ${crypto.randomBytes(5).toString("hex")}`;
  const en = await bro.enrolBrowser(u.c, u.passphrase);
  u.crypto = en;
  const bought = await buy(u);
  if (bought.status !== 201) throw new Error(`${label}: purchase failed ${bought.status} ${bought.text.slice(0, 120)}`);
  const form = new FormData();
  u.charName = `PassChar ${RUN} ${label}`;
  form.append("payload", JSON.stringify({ name: u.charName, description: "A patient listener who answers in full sentences.", firstMessage: "Hello there." }));
  u.charRef = (await jsonOf(await u.c.fetch("/api/characters", { method: "POST", body: form }))).body?.ref;
  if (!u.charRef) throw new Error(`${label}: character create failed`);
  return u;
}
async function privChat(u, { withSwipes = false } = {}) {
  const chat = await bro.createPrivateChat(u.c, u.charRef, u.crypto.masterKey);
  if (chat.res.status !== 201) throw new Error(`private chat create: ${chat.res.status} ${chat.res.text.slice(0, 160)}`);
  await bro.storeMessages(u.c, chat, [{ role: "character", text: "Hello there." }]);
  await bro.storeMessages(u.c, chat, [{ role: "user", text: `hi ${++sealedUserSeq}` }]);
  await bro.storeMessages(u.c, chat, [withSwipes ? { role: "character", text: "reply one", swipes: ["reply one", "reply two"], swipeId: 0 } : { role: "character", text: "a reply" }]);
  const [row] = await q(`SELECT id FROM chat WHERE short_id = $1 AND user_id = $2`, [chat.ref, u.id]);
  chat.id = row?.id;
  return chat;
}
const turnBody = (chat, mode) => ({ transcript: chat.convo.map((m) => ({ role: m.role, content: m.text })), mode, fakeInference: { reply: "fake reply text" } });
async function turnRaw(c, ref, body) {
  for (let i = 0; i < 6; i++) {
    const res = await c.fetch(`/api/chats/${enc(ref)}/messages`, post(body));
    const text = await res.text();
    if (res.status !== 429) {
      let b = null;
      try { b = JSON.parse(text); } catch { /* streamed */ }
      return { status: res.status, text, body: b };
    }
    await sleep(12_000);
  }
  return { status: 429, text: "", body: null };
}
const patchChat = async (u, ref, body) => jsonOf(await u.c.fetch(`/api/chats/${enc(ref)}`, send("PATCH", body)));
const chatHash = async (chat) =>
  (await q(`SELECT md5(coalesce(string_agg(m::text, '|' ORDER BY m.id), '')) AS h FROM chat_message m WHERE chat_id = $1`, [chat.id]))[0].h +
  (await q(`SELECT md5(c::text) AS h FROM chat c WHERE id = $1`, [chat.id]))[0].h;

async function lapseUser(u) {
  // Starve the wallet first: a funded pass would simply RENEW at its period end.
  const have = await bal(u);
  if (have > 0) await wallet.adjust({ userId: u.id, amountMicro: -have, kind: "adjustment", source: "admin", refId: `ppass-drain-${RUN}-${++refSeq}` });
  await rewind(u, (PERIOD_DAYS + GRACE_DAYS + 2) * DAY);
  await sweep();
  await sweep();
}

SECTIONS.lapse = async () => {
  console.log("\nLapse gate (HTTP, as the browser)");
  const u = await chatUser("lapse", { fundMicro: PRICE * 3 });
  const P1 = await privChat(u, { withSwipes: true }); // will carry a recent turn (in-flight exception)
  const P2 = await privChat(u); // no recent turn
  const P3 = await privChat(u); // for DELETE
  const norm = (await jsonOf(await u.c.fetch(`/api/characters/${enc(u.charRef)}/chats`, post({ action: "new" })))).body?.chat;
  // Entitled: a private turn works, and writes a usage_event for P1.
  const live = await turnRaw(u.c, P1.ref, turnBody(P1, "reply"));
  check("lapse/setup: an ENTITLED private turn answers 200", live.status === 200, `${live.status} ${live.text.slice(0, 120)}`);
  // The in-flight window is open iff EITHER a usage_event or a wallet_reserve row
  // for this chat is < 10 min old (entitlement.ts privateTurnRecentlyStarted).
  const recentRows = async (chatId) => ({
    ue: await countOf(`SELECT count(*) AS n FROM usage_event WHERE user_id = $1 AND chat_id = $2 AND created_at > now() - interval '10 minutes'`, [u.id, chatId]),
    rs: await countOf(`SELECT count(*) AS n FROM wallet_reserve WHERE user_id = $1 AND chat_id = $2 AND created_at > now() - interval '10 minutes'`, [u.id, chatId]),
  });
  const win0 = await recentRows(P1.id);
  const windowOpen = win0.ue + win0.rs > 0;
  console.log(`    · recent rows for the entitled turn: usage_event ${win0.ue}, wallet_reserve ${win0.rs}`);
  check("lapse/setup: the entitled turn left a usage_event or wallet_reserve row for P1 (else the in-flight window cannot be exercised)", windowOpen, JSON.stringify(win0));

  // ── GRACE: everything works ──
  const gu = await chatUser("lapseGrace", { fundMicro: PRICE }); // balance 0 after purchase
  const GP = await privChat(gu);
  await rewind(gu, PERIOD_DAYS * DAY + 1000);
  await sweep();
  check("lapse/grace: setup — state grace", (await stateOf(gu)) === "grace", await stateOf(gu));
  await fund(gu, 100_000); // enough to run a turn, not enough to renew
  const gt = await turnRaw(gu.c, GP.ref, turnBody(GP, "reply"));
  check("lapse/grace: a private turn works in grace (200)", gt.status === 200, `${gt.status} ${gt.text.slice(0, 120)}`);

  // ── LAPSED ──
  await lapseUser(u);
  check("lapse: setup — state lapsed", (await stateOf(u)) === "lapsed", await stateOf(u));
  const res0 = await reserveCount(u);
  const h0 = await chatHash(P1);
  const refused = (label, r) => check(`lapse: ${label} → 403 private_pass_lapsed`, r.status === 403 && r.body?.code === "private_pass_lapsed", `${r.status} ${r.text.slice(0, 140)}`);
  for (const mode of ["reply", "swipe", "continue"]) refused(`a private ${mode} turn`, await turnRaw(u.c, P1.ref, turnBody(P1, mode)));
  // P2 has no recent turn: a sealed text edit is refused outright.
  const p2Idx = P2.convo.length - 1;
  const p2Id = P2.convo[p2Idx].id;
  const h2e = await chatHash(P2);
  refused("a text edit (PATCH editContent, sealed) on a chat with no recent turn", await patchChat(u, P2.ref, { editIndex: p2Idx, editContent: await bro.sealFor(P2, p2Id, "edited text"), messageId: p2Id }));
  check("lapse: …P2 is byte-identical after the refused edit", (await chatHash(P2)) === h2e);
  // P1 is INSIDE the window, yet a rewind / title is not a reply store: refused.
  refused("truncateFrom, even inside the in-flight window", await patchChat(u, P1.ref, { truncateFrom: 1 }));
  refused("a sealed title PATCH, even inside the in-flight window", await patchChat(u, P1.ref, { title: await pc.sealText(P1.dek, bro.titleBinding(P1), "a title") }));
  check("lapse: …P1 is byte-identical after every refusal, and NO wallet_reserve row was taken", (await chatHash(P1)) === h0 && (await reserveCount(u)) === res0, `${await reserveCount(u)} vs ${res0}`);
  // New private append with no recent turn (P2).
  const h2 = await chatHash(P2);
  const ap = await bro.storeMessages(u.c, P2, [{ role: "user", text: "a lapsed append" }]);
  refused("a new private append with no recent turn", { status: ap.status, body: ap.body, text: ap.text });
  check("lapse: …that chat is unchanged", (await chatHash(P2)) === h2);
  // Creating a new private chat.
  const nc = await bro.createPrivateChat(u.c, u.charRef, u.crypto.masterKey);
  refused("creating a new private chat", nc.res);
  // In-flight exception: P1 had a turn moments ago.
  const inflight = await bro.storeMessages(u.c, P1, [{ role: "character", text: "the reply that was in flight" }]);
  // Window open ⇔ either row is recent (re-read now, not the setup snapshot).
  const winNow = await recentRows(P1.id);
  const openNow = winNow.ue + winNow.rs > 0;
  if (openNow) {
    check("lapse/in-flight: an append within 10 min of the chat's last turn is accepted (201)", inflight.status === 201, `${inflight.status} ${inflight.text.slice(0, 120)}`);
    // No "consumed once" rule: further appends inside the window are fine too.
    const again = await bro.storeMessages(u.c, P1, [{ role: "character", text: "a second one" }]);
    check("lapse/in-flight: …a second append inside the same window is also accepted (201, no consumed-once rule)", again.status === 201, `${again.status} ${again.text.slice(0, 120)}`);
    // A reply store (editIndex only) is accepted inside the window.
    const eIdx = P1.convo.length - 1;
    const eId = P1.convo[eIdx].id;
    const edit = await patchChat(u, P1.ref, { editIndex: eIdx, editContent: await bro.sealFor(P1, eId, "edited in window"), messageId: eId });
    check("lapse/in-flight: an editIndex-only PATCH (reply store) is accepted (200)", edit.status === 200, `${edit.status} ${edit.text.slice(0, 140)}`);
    // Age the window shut: both tables, 11 minutes back.
    await pool.query(`UPDATE usage_event SET created_at = created_at - interval '11 minutes' WHERE user_id = $1 AND chat_id = $2`, [u.id, P1.id]);
    await pool.query(`UPDATE wallet_reserve SET created_at = created_at - interval '11 minutes' WHERE user_id = $1 AND chat_id = $2`, [u.id, P1.id]);
    const aged = await recentRows(P1.id);
    check("lapse/in-flight: setup — no usage_event / wallet_reserve row for P1 is < 10 min old any more", aged.ue + aged.rs === 0, JSON.stringify(aged));
    const late = await bro.storeMessages(u.c, P1, [{ role: "character", text: "too late" }]);
    refused("an append AFTER the window aged out (11 min)", { status: late.status, body: late.body, text: late.text });
    const lateEdit = await patchChat(u, P1.ref, { editIndex: eIdx, editContent: await bro.sealFor(P1, eId, "edited too late"), messageId: eId });
    refused("an editIndex-only PATCH after the window aged out", lateEdit);
  } else {
    check("lapse/in-flight: with NO recent usage_event/wallet_reserve row the append is refused", inflight.status === 403 && inflight.body?.code === "private_pass_lapsed", `${inflight.status} ${JSON.stringify(winNow)}`);
  }
  // Still allowed: read (ciphertext intact + decryptable), selectSwipe, setHidden, archive, DELETE.
  const opened = await bro.readAndOpen(u.c, P1.ref, { passphrase: u.passphrase }).catch((e) => ({ error: e }));
  check("lapse/allowed: GET the chat → ciphertext intact and decryptable with the passphrase", !opened.error && opened.messages.length >= 3, String(opened.error ?? ""));
  if (openNow) {
    const eId = P1.convo[P1.convo.length - 1].id;
    check("lapse/allowed: …and the in-window edit is what was stored (the post-window edit was not)", opened.messages?.find((m) => m.id === eId)?.text === "edited in window", `${opened.messages?.find((m) => m.id === eId)?.text}`);
  }
  // The in-flight appends land at the END, so the earlier indices still match.
  const sw = P1.convo.findIndex((m) => m.swipes);
  const ssw = await patchChat(u, P1.ref, { selectSwipe: { index: sw, swipeId: 1 }, messageId: P1.convo[sw].id });
  check("lapse/allowed: selectSwipe works", ssw.status === 200, `${ssw.status} ${ssw.text.slice(0, 120)}`);
  const hid = await patchChat(u, P1.ref, { setHidden: { index: 1, hidden: true }, messageId: P1.convo[1].id });
  check("lapse/allowed: setHidden works", hid.status === 200, `${hid.status} ${hid.text.slice(0, 120)}`);
  const arc = await patchChat(u, P1.ref, { archived: true });
  check("lapse/allowed: archive works", arc.status === 200, `${arc.status} ${arc.text.slice(0, 120)}`);
  // DELETE is a SOFT delete: 200, a chat_deleted row, the chat row stays, and the
  // chat leaves the user's lists.
  const listHas = async (ref) => (await u.c.fetch(`/api/chats`).then((r) => r.text())).includes(ref);
  const listedBefore = await listHas(P3.ref);
  const del = await u.c.fetch(`/api/chats/${enc(P3.ref)}`, { method: "DELETE" });
  const trash = await countOf(`SELECT count(*) AS n FROM chat_deleted WHERE item_id = $1 AND user_id = $2`, [P3.id, u.id]);
  const kept = await countOf(`SELECT count(*) AS n FROM chat WHERE id = $1`, [P3.id]);
  const listedAfter = await listHas(P3.ref);
  check("lapse/allowed: DELETE works — 200, chat_deleted row written, chat row kept (soft delete)", del.status === 200 && trash === 1 && kept === 1, `${del.status} chat_deleted ${trash} chat rows ${kept}`);
  check("lapse/allowed: …the chat is in the list before the delete and gone from it after", listedBefore && !listedAfter, `before ${listedBefore} after ${listedAfter}`);
  // A normal chat is unaffected. (lapseUser drained the wallet: fund it so a 402
  // can't pass for the pass gate.)
  await fund(u, 100_000);
  const nt = await turnRaw(u.c, norm?.id, { message: "hello from a normal chat", fakeInference: { reply: "normal reply" } });
  check("lapse: a NORMAL chat turn is unaffected (200)", nt.status === 200, `${nt.status} ${nt.text.slice(0, 120)}`);
  // Renewing restores everything at once.
  await topup(u, Math.ceil((PRICE * 2) / 10_000));
  const again2 = await buy(u);
  check("lapse: buying again restores the pass (201) and private turns", again2.status === 201 && (await turnRaw(u.c, P2.ref, turnBody(P2, "reply"))).status === 200, `${again2.status} ${again2.text.slice(0, 100)}`);
};

SECTIONS.credit = async () => {
  console.log("\nOut of credit is not expired");
  const u = await chatUser("credit", { fundMicro: PRICE + 200_000 });
  const P = await privChat(u);
  const b = await bal(u);
  await wallet.adjust({ userId: u.id, amountMicro: -(b - 1), kind: "adjustment", source: "admin", refId: `ppass-drain-${RUN}-${++refSeq}` });
  check("credit: setup — pass ACTIVE, wallet ~empty", (await stateOf(u)) === "active" && (await bal(u)) <= 1);
  const t = await turnRaw(u.c, P.ref, turnBody(P, "reply"));
  check("credit: an active pass with an empty wallet → 402 insufficient_credit", t.status === 402 && t.body?.code === "insufficient_credit", `${t.status} ${t.text.slice(0, 140)}`);
  check("credit: …never private_pass_lapsed", !t.text.includes("private_pass_lapsed"));
};

SECTIONS.tfa = async () => {
  console.log("\n2FA durability");
  const disable = async (u) => u.c.fetch("/api/auth/two-factor/disable", post({ password: PASSWORD }));
  const tfaOn = async (u) => (await q(`SELECT "twoFactorEnabled" AS t FROM "user" WHERE id = $1`, [u.id]))[0].t === true;
  // Active pass → refused.
  const a = await mkUser("tfaActive", { fundMicro: PRICE * 2 });
  await buy(a);
  const ra = await disable(a);
  check("2fa: disabling while holding an ACTIVE pass is refused (403)", ra.status === 403 && (await tfaOn(a)), `${ra.status}`);
  // Lapsed pass but a private chat → refused; chat gone → allowed.
  const b = await chatUser("tfaChat", { fundMicro: PRICE * 2 });
  const P = await privChat(b);
  await lapseUser(b);
  check("2fa: setup — lapsed", (await stateOf(b)) === "lapsed");
  const rb = await disable(b);
  check("2fa: disabling after the pass lapsed but WITH a private chat is refused (403)", rb.status === 403 && (await tfaOn(b)), `${rb.status}`);
  const del = await b.c.fetch(`/api/chats/${enc(P.ref)}`, { method: "DELETE" });
  const trashed = await countOf(`SELECT count(*) AS n FROM chat_deleted WHERE item_id = $1 AND user_id = $2`, [P.id, b.id]);
  const rb2 = await disable(b);
  check("2fa: lapsed AND the last private chat trashed → allowed (2xx, 2FA off)", del.status === 200 && trashed === 1 && rb2.status >= 200 && rb2.status < 300 && !(await tfaOn(b)), `del ${del.status} trashed ${trashed} disable ${rb2.status}`);
};

SECTIONS.isolation = async () => {
  console.log("\nIsolation");
  const a = await mkUser("isoA", { fundMicro: PRICE * 3 });
  const b = await mkUser("isoB", { fundMicro: PRICE * 3 });
  await buy(a);
  const bBefore = (await getPass(b)).body;
  check("isolation: B (no pass) GETs its OWN view — state none", bBefore?.state === "none" || bBefore?.state === "inactive" || (bBefore && bBefore.periodEnd == null), JSON.stringify(bBefore));
  check("isolation: …it reveals nothing of A's period", !JSON.stringify(bBefore).includes(String(ms((await getPass(a)).body?.periodEnd))));
  // B tries to act on A by smuggling a user id.
  const r = await buy(b, { consent: true, attemptKey: crypto.randomUUID(), userId: a.id });
  check("isolation: B's purchase (with a smuggled userId) debits B and only B", r.status === 201 && (await debits(b)).length === 1 && (await debits(a)).length === 1, `${r.status}`);
  const bRow = await passRow(b);
  await patchPass(a, { autoRenew: false });
  check("isolation: A's autoRenew PATCH leaves B's row untouched", JSON.stringify(await passRow(b)) === JSON.stringify(bRow) && (await getPass(b)).body?.autoRenew === true);
  // A lapses; B is unaffected.
  await lapseUser(a);
  check("isolation: A lapsed…", (await stateOf(a)) === "lapsed");
  check("isolation: …B is still active with an unchanged row", (await stateOf(b)) === "active" && JSON.stringify(await passRow(b)) === JSON.stringify(bRow));
};

SECTIONS.emails = async () => {
  console.log("\nEmails");
  // A full life for a user with reminders ON, one with reminders OFF.
  const mk = async (label, reminders) => {
    const u = await mkUser(label, { fundMicro: PRICE });
    if (!reminders) {
      // The Zod-defaults trap: a one-knob save must not reset anything else.
      await u.c.fetch("/api/settings", send("PUT", { summaryEnabled: false }));
      const put = await u.c.fetch("/api/settings", send("PUT", { privacyPassReminders: false }));
      const s = (await jsonOf(await u.c.fetch("/api/settings"))).body?.settings;
      check("emails: privacyPassReminders=false saves (PUT accepted)", put.ok && s?.privacyPassReminders === false, `${put.status} ${JSON.stringify(s?.privacyPassReminders)}`);
      check("emails: …and the one-knob save reset nothing else (summaryEnabled stays false)", s?.summaryEnabled === false, String(s?.summaryEnabled));
    } else {
      const s = (await jsonOf(await u.c.fetch("/api/settings"))).body?.settings;
      check("emails: privacyPassReminders defaults to true", s?.privacyPassReminders === true, String(s?.privacyPassReminders));
    }
    await buy(u); // balance 0
    await rewind(u, (PERIOD_DAYS - WARN_DAYS + 0.5) * DAY);
    await sweep();
    await rewind(u, (WARN_DAYS + 0.5) * DAY); // past the period end → grace
    await sweep();
    await rewind(u, (GRACE_DAYS - 2) * DAY); // last day of grace
    await sweep();
    await rewind(u, 2 * DAY); // past grace
    await sweep();
    await sweep();
    return u;
  };
  const on = await mk("remindOn", true);
  const off = await mk("remindOff", false);
  const once = (u, k, n) => check(`emails (${u.label}): '${k}' ×${n}`, mailCount(u, k) === n, `${mailCount(u, k)}`);
  await mailEventually(on, "lapsed", 1);
  for (const k of ["activated", "renewal_warning", "grace_started", "grace_ending", "lapsed"]) once(on, k, 1);
  for (const k of ["activated", "lapsed"]) once(off, k, 1);
  for (const k of ["renewal_warning", "grace_started", "grace_ending"]) once(off, k, 0);
  // Everything in the log is addressed to a suite user and carries no content.
  const log = mailLog();
  const mine = userEmails;
  const passSubjects = new Set(Object.values(SUBJECT));
  const passMails = log.filter((m) => passSubjects.has(m.subject));
  check("emails: every pass mail went to the account's own address", passMails.length > 0 && passMails.every((m) => mine.has(m.to)), `not ours: ${JSON.stringify(passMails.filter((m) => !mine.has(m.to)).slice(0, 3))}`);
  // NOT ASSERTED, deliberately: "no character name / chat title in the mail body"
  // and "grace_started states the real number of grace days". The dev mail sink
  // (src/lib/email/send.ts, CHAR_FAKE_EMAIL_LOG) records {to, subject, at} and
  // NEVER the body, so nothing here could see either — a check on this log would
  // pass whatever the body said. They are pinned by pass-emails.test.ts. What this
  // pins is the sink contract: if the log ever grows a body, this fails and the
  // content assertions belong here.
  check("emails: the log holds {to, subject, at} only (no body — body content is NOT assertable here)", log.length > 0 && log.every((m) => Object.keys(m).sort().join() === "at,subject,to"));
};

// ═════════════════════════════════════════════════════════════════════════════
async function cleanup() {
  try {
    await pool.query(`DELETE FROM privacy_pass WHERE user_id = ANY($1::text[])`, [userIds]).catch(() => {});
    await wipeTestFootprint(pool, { emailLike: EMAIL_LIKE, ids: userIds });
  } catch (e) {
    console.log(`cleanup: wipeTestFootprint threw: ${e.message}`);
  }
  if (adminOwner) {
    for (const sql of [
      "DELETE FROM promo_redemption WHERE campaign_id IN (SELECT id FROM promo_campaign WHERE created_by=$1)",
      "DELETE FROM promo_code WHERE campaign_id IN (SELECT id FROM promo_campaign WHERE created_by=$1)",
      "DELETE FROM promo_audit WHERE campaign_id IN (SELECT id FROM promo_campaign WHERE created_by=$1)",
      "DELETE FROM promo_campaign WHERE created_by=$1",
    ])
      await pool.query(sql, [adminOwner]).catch((e) => console.log(`cleanup: ${e.message}`));
  }
  try {
    const { rows } = await pool.query(`SELECT card_id FROM character_card WHERE card->>'name' LIKE $1`, [`PassChar ${RUN}%`]);
    const ids = rows.map((r) => r.card_id);
    if (ids.length) {
      await pool.query(`DELETE FROM character_card_label WHERE card_id = ANY($1::text[])`, [ids]);
      await pool.query(`DELETE FROM character_card WHERE card_id = ANY($1::text[])`, [ids]);
    }
  } catch (e) {
    console.log(`cleanup: card removal failed: ${e.message}`);
  }
  await pool.end().catch(() => {});
  try {
    unlinkSync(EMAIL_LOG);
  } catch {
    /* never written */
  }
  if (child) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}
process.on("SIGINT", async () => {
  await cleanup();
  process.exit(130);
});

const started = Date.now();
try {
  if (await portInUse()) throw new Error(`something already answers on :${PORT} — refusing to run against a foreign server`);
  bootServer();
  if (!(await waitForServer())) throw new Error(`server never became ready\n${SERVER_LOG.slice(-3000)}`);
  const foreignBefore = await foreignSnapshot();
  let ran = 0;
  for (const [name, fn] of Object.entries(SECTIONS)) {
    if (ONLY && !ONLY.has(name)) continue;
    await fn();
    ran++;
  }
  if (ran) await assertForeignUntouched(foreignBefore);
  if (ONLY) for (const n of ONLY) if (!SECTIONS[n]) { fail++; console.log(`\x1b[31m✗ unknown section ${n}\x1b[0m (have: ${Object.keys(SECTIONS).join(", ")})`); }
} catch (e) {
  fail++;
  console.error("\x1b[31m✗ suite aborted:\x1b[0m", e?.stack || e);
} finally {
  await cleanup();
}
console.log(`\n${pass} passed, ${fail} failed  (${Math.round((Date.now() - started) / 1000)}s)`);
process.exit(fail ? 1 : 0);
