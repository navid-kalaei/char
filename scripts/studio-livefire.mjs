#!/usr/bin/env node
// LIVE-FIRE studio queue verification — the missing half of test:studio's
// constructed-event webhook test: a REAL Stripe test-mode checkout fixture
// (`stripe trigger`, metadata overrides matching createTopupCheckout), a REAL
// signed delivery via `stripe listen`, against an isolated dev server whose
// REAL background queue runner (startStudioQueueLoop) then derives and
// generates the queued turn. Proves, with Stripe's own event shapes and
// delivery infra: zero-balance send → queued turn → webhook credit →
// kickQueuedStudioTurns → runner → delivered images.
//
//   npm run test:studio:livefire
//
// Requires: the Stripe CLI, a *test-mode* STRIPE_SECRET_KEY in .env.local, and
// the dev Postgres. Skips LOUDLY (exit 0) when any is missing; REFUSES a live
// key. Not in CI (external dependency) — run before prod deploys that touch
// billing or the studio queue. Recipe:
// docs/architecture/billing-reserve-and-reasoning.md §7.

import pg from "pg";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { shortIdSql } from "./lib/test-ids.mjs";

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
// 3186: below studio-tests' 3187 (see the port ledger comment in
// community-images-tests.mjs).
const PORT = Number(process.env.STUDIO_LIVEFIRE_PORT ?? 3186);
const CHAR = `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `studio-lf-${RUN}@local.dev`;
const PASSWORD = "password12345";

// Valid studio_turn JSON for the canned LLM reply (image provider + LLM stay
// faked — the live half under test is Stripe delivery + the queue runner).
const REPLY = JSON.stringify({
  reply: "Making it now.",
  imagePrompt: "a striking portrait, warm light",
  style: "photorealistic",
  orientation: "portrait",
  chips: ["More like this"],
  decline: null,
  useReference: true,
  traitChange: null,
});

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
console.log("\nLive-fire studio queue test (real Stripe test-mode delivery)");
if (!process.env.DATABASE_URL) bail("DATABASE_URL not set / .env.local not found");
if (!KEY) bail("STRIPE_SECRET_KEY not set");
if (!KEY.startsWith("sk_test_")) {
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

// ── Server + listener ───────────────────────────────────────────────────────
function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-studiolf)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-studiolf",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      STRIPE_SECRET_KEY: KEY,
      STRIPE_WEBHOOK_SECRET: WHSEC,
      CHAR_FAKE_IMAGE: "1",
      CHAR_FAKE_INFERENCE: `prompt=200;completion=80;cost=0.0005;reply=${REPLY}`,
      // The REAL runner is the thing under test — tight tick so the fire is fast.
      CHAR_STUDIO_QUEUE_INTERVAL_MS: "2000",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

function startListener() {
  const child = spawn(
    "stripe",
    [
      "listen",
      "--api-key",
      KEY,
      "--forward-to",
      `${CHAR}/api/billing/webhook/stripe`,
      "--events",
      "checkout.session.completed,payment_intent.succeeded,payment_intent.payment_failed",
    ],
    { detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  let ready = false;
  const onData = (buf) => {
    if (String(buf).includes("Ready!")) ready = true;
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

async function makeClient() {
  let cookie = "";
  const f = async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: cookie };
    if (opts.method && opts.method !== "GET") headers.Origin = CHAR;
    const res = await fetch(`${CHAR}${path}`, { ...opts, headers });
    cookie = cookiesFrom(res, cookie);
    return res;
  };
  const json = (body) => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let r = await f("/api/auth/sign-up/email", json({ email: EMAIL, password: PASSWORD, name: "LF" }));
  if (r.status !== 200) throw new Error(`sign-up failed: ${r.status}`);
  r = await f("/api/onboarding", json({ birthdate: "1995-06-15", gender: "female" }));
  if (r.status >= 300) throw new Error(`onboarding failed: ${r.status}`);
  return { f, json };
}

async function seedCharacter(uid) {
  const cardId = `studiolf${RUN}`;
  const lineageId = `studio-lf-${RUN}-lin`;
  const now = Date.now();
  await pool.query(
    `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1,$2,NULL,$3)
       ON CONFLICT (card_id) DO NOTHING`,
    [cardId, JSON.stringify({ name: "LF", spec: "chara_card_v3", description: "live-fire subject" }), now],
  );
  await pool.query(
    `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, tags_override, added_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, 'created', NULL, $4)`,
    [lineageId, uid, cardId, now],
  );
  await pool.query(
    `INSERT INTO character_lineage_history (lineage_id, card_id, seq, at) VALUES ($1,$2,1,$3)`,
    [lineageId, cardId, now],
  );
  const r = await pool.query(`SELECT short_id FROM character_lineage WHERE id = $1`, [lineageId]);
  return r.rows[0].short_id;
}

// ── Run ─────────────────────────────────────────────────────────────────────
const server = bootServer();
const listener = startListener();
let userId = null;

async function main() {
  await waitFor(
    "server up",
    async () => {
      try {
        return (await fetch(`${CHAR}/api/health`)).status < 500;
      } catch {
        return false;
      }
    },
    180_000,
  );
  await waitFor("stripe listen ready", () => listener.isReady(), 30_000, 500);
  console.log("Server + listener ready.\n");

  const { f, json } = await makeClient();
  const u = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [EMAIL]);
  userId = u.rows[0]?.id ?? null;
  check("user established", typeof userId === "string" && userId.length > 0);

  const charRef = await seedCharacter(userId);

  // Zero balance → the send must persist a QUEUED turn.
  const created = await (await f("/api/studio/sessions", json({ characterRef: charRef }))).json();
  const sessionRef = created.session?.id; // §10 A2: the wire id IS the ref
  check("studio session created", typeof sessionRef === "string");
  const turnRes = await f(`/api/studio/sessions/${sessionRef}/turns`, json({ text: "A portrait when funds land" }));
  const turnBody = await turnRes.json();
  check("broke send persists a QUEUED turn", turnRes.status === 200 && turnBody.turn?.status === "queued");
  const turnId = turnBody.turn?.id;

  // The REAL event: a fixture checkout with our metadata, delivered by Stripe.
  const trigger = spawnSync(
    "stripe",
    [
      "trigger",
      "checkout.session.completed",
      "--api-key",
      KEY,
      "--add",
      `checkout_session:metadata[userId]=${userId}`,
      "--add",
      `checkout_session:payment_intent_data[metadata][userId]=${userId}`,
    ],
    { encoding: "utf8" },
  );
  check(
    "stripe trigger ran",
    trigger.status === 0 && /Trigger succeeded/i.test(trigger.stdout + trigger.stderr),
    (trigger.stdout + trigger.stderr).slice(-300),
  );

  // Credit lands via the REAL signed delivery.
  const credit = await waitFor("stripe credit ledger row", async () => {
    const { rows } = await pool.query(
      `SELECT amount_micro FROM wallet_ledger WHERE user_id = $1 AND source = 'stripe' AND kind = 'credit'`,
      [userId],
    );
    return rows[0] ?? null;
  });
  check("webhook credited the wallet (real delivery)", Number(credit.amount_micro) > 0);

  // …and the REAL runner (no hand-driving) derives + generates the turn.
  const fired = await waitFor(
    "queued turn fired by the runner",
    async () => {
      const detail = await (await f(`/api/studio/sessions/${sessionRef}`)).json();
      const turn = (detail.turns ?? []).find((t) => t.id === turnId);
      return turn && turn.status === "ready" && turn.images.length === turn.imagesRequested
        ? turn
        : null;
    },
    120_000,
    2_000,
  );
  check(
    `runner delivered ${fired.images.length}/${fired.imagesRequested} images end-to-end`,
    fired.images.length > 0,
  );
  check("assistant reply persisted on the fired turn", fired.assistant?.reply === "Making it now.");

  // ── The in-sheet PaymentIntent rail (slice 2), same live delivery bar ──────
  // Our intent route creates the PI (+ its payment_topup row); a REAL Stripe
  // confirm with a named test pm then makes Stripe emit payment_intent.succeeded,
  // and the credit must land via the forwarded signed delivery ONLY.
  console.log("\nIn-sheet PaymentIntent rail (real confirm + delivery)\n");
  const balBefore = await (await f("/api/billing/balance")).json();
  const intentRes = await f("/api/billing/topups/intent", json({ amountUsd: 5 }));
  const intentBody = await intentRes.json();
  const clientSecret = intentBody.clientSecret ?? "";
  check("intent route returns a client secret", intentRes.status === 200 && /^pi_/.test(clientSecret), JSON.stringify(intentBody));
  const piId = clientSecret.split("_secret")[0];

  const confirmRes = await fetch(`https://api.stripe.com/v1/payment_intents/${piId}/confirm`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    // return_url: dynamic payment methods demand one at confirm (the real
    // Payment Element supplies it); a card never actually redirects.
    body: `payment_method=pm_card_visa&return_url=${encodeURIComponent(`${CHAR}/studio?topup=success`)}`,
  });
  const confirmed = await confirmRes.json();
  check("real test-mode confirm succeeded", confirmRes.ok && confirmed.status === "succeeded", JSON.stringify(confirmed).slice(0, 200));

  const piCredit = await waitFor("PI credit ledger row (real delivery)", async () => {
    const { rows } = await pool.query(
      `SELECT amount_micro FROM wallet_ledger
       WHERE user_id = $1 AND source = 'stripe' AND kind = 'credit' AND meta->>'paymentIntentId' = $2`,
      [userId, piId],
    );
    return rows[0] ?? null;
  });
  check("webhook credited the in-sheet PI (real delivery)", Number(piCredit.amount_micro) === 5_000_000);
  const piRow = await pool.query(
    `SELECT status FROM payment_topup WHERE provider = 'stripe' AND provider_ref = $1`,
    [piId],
  );
  check("payment_topup row settled to succeeded", piRow.rows[0]?.status === "succeeded");
  const balAfter = await (await f("/api/billing/balance")).json();
  check(
    "balance rose by exactly the $5.00 Stripe settled",
    Math.round((balAfter.availableUsd - balBefore.availableUsd) * 100) === 500,
    `Δ=${(balAfter.availableUsd - balBefore.availableUsd).toFixed(2)}`,
  );
}

async function cleanup() {
  try {
    await wipeTestFootprint(pool, {
      emailLike: `studio-lf-${RUN}%@local.dev`,
      cardIdLike: `studiolf${RUN}%`,
    });
  } catch (e) {
    console.error("cleanup failed:", e);
  }
  await pool.end().catch(() => {});
  for (const child of [server, listener.child]) {
    if (child?.pid) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
  }
}

try {
  await main();
} catch (err) {
  fail++;
  console.error("\x1b[31mFATAL\x1b[0m", err);
} finally {
  await cleanup();
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  process.exit(fail > 0 ? 1 : 0);
}
