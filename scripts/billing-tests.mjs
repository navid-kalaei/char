// Billing / prepaid-wallet integration tests for char.
//
// Drives the wallet end-to-end over the public HTTP API the same way the browser
// and Stripe do: auth gating, balance/ledger shape, top-up amount validation,
// and — when Stripe test env is present — signature-verified webhook crediting,
// idempotency, concurrent-credit safety (no lost updates / ledger==balance), and
// refund clawback. Pure pricing math is covered separately by
// scripts/billing-pricing-tests.ts (the pricing-exactness ship gate).
//
// Run against a dev server with the captcha bypassed (TURNSTILE_SECRET_KEY blank):
//   npm run dev          # or the port-3100 test server
//   node scripts/billing-tests.mjs
//
// Webhook tests are GATED on STRIPE_SECRET_KEY + STRIPE_WEBHOOK_SECRET being set
// in THIS process AND matching the running server's values (they must share the
// same .env). When unset, those tests are SKIPPED LOUDLY (logged, never silently
// passed). Admin comp-credit tests run only when CHAR_ADMIN_EMAIL/PASSWORD point
// at an admin account.

import Stripe from "stripe";

const CHAR = process.env.CHAR_BASE ?? "http://localhost:3100";
const EMAIL = process.env.BILLING_TEST_EMAIL ?? "billing-test@local.dev";
const PASSWORD = process.env.BILLING_TEST_PASSWORD ?? "password12345";
const STRIPE_SECRET = process.env.STRIPE_SECRET_KEY ?? "";
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? "";
const RUN = Date.now(); // unique suffix so event ids don't collide across runs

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

// Build + sign a synthetic Stripe event and POST it to the webhook.
function makeStripe() {
  return new Stripe(STRIPE_SECRET || "sk_test_dummy", { apiVersion: "2026-05-27.dahlia" });
}
async function postWebhook(stripe, event, { badSig = false } = {}) {
  const payload = JSON.stringify(event);
  const header = badSig
    ? "t=1,v1=deadbeef"
    : stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
  return fetch(`${CHAR}/api/billing/webhook/stripe`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": header },
    body: payload,
  });
}
function checkoutEvent(id, userId, cents) {
  return {
    id,
    type: "checkout.session.completed",
    data: {
      object: {
        id: `cs_${id}`,
        object: "checkout.session",
        payment_status: "paid",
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

async function main() {
  console.log(`\nBilling tests → ${CHAR}`);

  // TEST 0 — auth gating: every billing route rejects an anonymous caller.
  console.log("\nTEST 0 — unauthenticated requests are rejected");
  {
    const b = await fetch(`${CHAR}/api/billing/balance`);
    check("GET /api/billing/balance without session → 401", b.status === 401);
    const l = await fetch(`${CHAR}/api/billing/ledger`);
    check("GET /api/billing/ledger without session → 401", l.status === 401);
    const t = await fetch(`${CHAR}/api/billing/topup/create`, json({ amountUsd: 25 }));
    check("POST /api/billing/topup/create without session → 401", t.status === 401);
    const a = await fetch(`${CHAR}/api/admin/billing?userId=x`);
    check("GET /api/admin/billing without session → 401", a.status === 401);
  }

  const f = await signIn(EMAIL, PASSWORD, "billing-test");
  const userId = await getUserId(f);
  check("resolved a session userId", typeof userId === "string" && userId.length > 0);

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
    const tooSmall = await f("/api/billing/topup/create", json({ amountUsd: 5 }));
    check("below $10 minimum → 400", tooSmall.status === 400);
    // Cool down the per-user throttle before the next create.
    await new Promise((r) => setTimeout(r, 2100));
    const ten = await f("/api/billing/topup/create", json({ amountUsd: 10 }));
    if (STRIPE_SECRET) {
      const data = await ten.json().catch(() => ({}));
      check("$10 with Stripe configured → 200 + Checkout url", ten.status === 200 && typeof data.url === "string");
    } else {
      check("$10 with Stripe unconfigured → 503 (config)", ten.status === 503);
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
  }

  // TEST 6 — admin comp-credit. Requires an admin account.
  console.log("\nTEST 6 — admin comp-credit");
  if (!process.env.CHAR_ADMIN_EMAIL || !process.env.CHAR_ADMIN_PASSWORD) {
    skip("admin comp-credit", "CHAR_ADMIN_EMAIL / CHAR_ADMIN_PASSWORD not set");
  } else {
    try {
      const admin = await signIn(process.env.CHAR_ADMIN_EMAIL, process.env.CHAR_ADMIN_PASSWORD, "admin");
      const before = (await getBalance(f)).balanceUsd;
      const res = await admin("/api/admin/billing", json({ userId, amountUsd: 7, note: "test grant" }));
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
    const characterId = process.env.CHAR_TEST_CHARACTER_ID;
    // Commission is an admin setting (default 0%); override via env if changed.
    const COMMISSION = Number(process.env.CHAR_TEST_COMMISSION ?? 0);
    if (!process.env.CHAR_FAKE_INFERENCE) {
      skip("metered inference debit", "server not running with CHAR_FAKE_INFERENCE");
    } else if (!bal0?.managedEnabled) {
      skip("metered inference debit", "managed inference disabled (need OPENROUTER_MANAGED_KEY + admin Metered billing ON)");
    } else if (!characterId) {
      skip("metered inference debit", "set CHAR_TEST_CHARACTER_ID to a character to chat with");
    } else {
      const admin =
        process.env.CHAR_ADMIN_EMAIL && process.env.CHAR_ADMIN_PASSWORD
          ? await signIn(process.env.CHAR_ADMIN_EMAIL, process.env.CHAR_ADMIN_PASSWORD, "admin").catch(() => null)
          : null;
      // Ensure enough balance for a turn (top up via admin if we can).
      if (admin) await admin("/api/admin/billing", json({ userId, amountUsd: 5, note: "fake-inference test float" }));
      await new Promise((r) => setTimeout(r, 200));

      const before = (await getBalance(f)).balanceUsd;
      const costUsd = 0.05;
      const turn = await f("/api/chat", json({
        characterId,
        message: "Test turn for billing.",
        fakeInference: { costUsd, promptTokens: 1500, completionTokens: 400 },
      }));
      check("chat turn → 200", turn.status === 200, `status ${turn.status}`);
      await turn.text().catch(() => ""); // drain the streamed reply fully
      // settleTurn runs async in the route's finally — allow a beat.
      await new Promise((r) => setTimeout(r, 600));
      const after = (await getBalance(f)).balanceUsd;

      // Debit basis is the provider's reported cost only: round(cost×(1+pct)).
      const expectedMicro = Math.round(costUsd * (1 + COMMISSION / 100) * 1_000_000);
      const dropMicro = Math.round((before - after) * 1_000_000);
      check(
        `balance dropped by exactly $${(expectedMicro / 1e6).toFixed(6)} (cost×commission)`,
        dropMicro === expectedMicro,
        `dropΔ=${dropMicro}µ expected=${expectedMicro}µ (commission=${COMMISSION}%)`
      );

      // 402 path: drive balance to ~0, a turn must be refused at the reserve gate.
      if (admin) {
        const cur = (await getBalance(f)).balanceUsd;
        if (cur > 0) await admin("/api/admin/billing", json({ userId, amountUsd: -cur, note: "fake-inference test drain" }));
        await new Promise((r) => setTimeout(r, 200));
        const blocked = await f("/api/chat", json({
          characterId,
          message: "Should be blocked.",
          fakeInference: { costUsd },
        }));
        const body = await blocked.json().catch(() => ({}));
        check("zero balance → 402 insufficient_credit", blocked.status === 402 && body.code === "insufficient_credit", `status ${blocked.status}`);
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
  console.log("\nTEST 8 — /api/chat per-user rate limit (non-admin)");
  {
    const perMin = Number(process.env.CHAT_RATE_PER_MIN ?? 30);
    const burst = Math.max(perMin + 3, 5);
    const results = [];
    for (let i = 0; i < burst; i++) {
      const r = await f("/api/chat", json({ characterId: "rate-test", message: "x" }));
      let code;
      if (r.status === 429) code = (await r.json().catch(() => ({}))).code;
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

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed, ${skipped} skipped ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
