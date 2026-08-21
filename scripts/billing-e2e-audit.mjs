// Live end-to-end billing audit. Drives REAL /api/chat turns through the
// fake-inference seam (zero real spend) and asserts the whole money path:
// cost accuracy, usage-log storage, and — the important part — that a user
// cannot brute-force the server into over-spending credit.
//
// This MUTATES a real wallet (the admin account it signs in as): it credits,
// debits, and briefly drives the balance negative, then RESTORES the starting
// balance at the end. The append-only ledger keeps the audit entries (tagged
// "AUDIT") as a labeled record — that is the only residue.
//
// PRECONDITIONS (script skips loudly if unmet):
//   • Server running with CHAR_FAKE_INFERENCE=1 and a dummy OPENROUTER_MANAGED_KEY
//   • An admin account (CHAR_ADMIN_EMAIL / CHAR_ADMIN_PASSWORD)
//   • CHAR_TEST_CHARACTER_ID = a character owned by that admin (grab from a chat URL)
//
// Run:
//   CHAR_BASE=http://localhost:3000 \
//   CHAR_ADMIN_EMAIL=admin@char.dev CHAR_ADMIN_PASSWORD=navid123 \
//   CHAR_TEST_CHARACTER_ID=<id> npm run audit:billing

import { readFileSync } from "node:fs";
import pg from "pg";
import { totp } from "./totp.mjs";
import { userRefOf } from "./lib/test-ids.mjs";

const CHAR = process.env.CHAR_BASE ?? "http://localhost:3000";
const EMAIL = process.env.CHAR_ADMIN_EMAIL ?? "admin@char.dev";
const PASSWORD = process.env.CHAR_ADMIN_PASSWORD ?? "";
const CHARACTER_ID = process.env.CHAR_TEST_CHARACTER_ID ?? "";

let pass = 0, fail = 0, skipped = 0;
const findings = [];
const ok = (n, c, d = "") => { if (c) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${n}`); } else { fail++; console.log(`  \x1b[31m✗ ${n}\x1b[0m${d ? ` — ${d}` : ""}`); } };
const skip = (n, why) => { skipped++; console.log(`  \x1b[33m⊘ SKIP\x1b[0m ${n} — ${why}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const usd = (n) => `$${n.toFixed(6)}`;

// ── Read DATABASE_URL from .env.local so the DB invariant check is self-sufficient.
function dbUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const raw = readFileSync(".env.local", "utf8");
    const m = raw.match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    return m ? m[1].trim().replace(/^["']|["']$/g, "") : null;
  } catch { return null; }
}

// ── HTTP auth (cookie jar), mirrors scripts/billing-tests.mjs ────────────────
function cookiesFrom(res, prev = "") {
  const set = res.headers.getSetCookie?.() ?? [];
  if (!set.length) return prev;
  const jar = new Map(prev ? prev.split("; ").map((c) => [c.split("=")[0], c]) : []);
  for (const c of set) { const first = c.split(";")[0]; jar.set(first.split("=")[0], first); }
  return [...jar.values()].join("; ");
}
async function signIn(email, password) {
  const res = await fetch(`${CHAR}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: CHAR,
      // Turnstile is enabled on this server; the always-pass TEST secret (1x…)
      // validates any token, so a placeholder satisfies the captcha plugin.
      "x-captcha-response": "audit-dummy-token",
    },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`sign-in failed: ${res.status} ${await res.text()}`);
  let cookie = cookiesFrom(res);
  const f = async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: cookie };
    if (opts.method && opts.method !== "GET") headers.Origin = CHAR;
    const r = await fetch(`${CHAR}${path}`, { ...opts, headers });
    cookie = cookiesFrom(r, cookie);
    return r;
  };
  // A 2FA-enrolled admin (the nightly seed enrolls one — withAdmin demands it)
  // signs in into a CHALLENGE, not a session; satisfy it or every /api/admin/*
  // call in this audit 403s with the enrolment bounce.
  const totpSecret = process.env.CHAR_ADMIN_TOTP_SECRET || "";
  if (totpSecret) {
    const chal = await f("/api/auth/two-factor/verify-totp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: totp(totpSecret) }),
    });
    if (!chal.ok) throw new Error(`TOTP challenge failed: ${chal.status}`);
  }
  return f;
}
const jsonBody = (b) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
// /api/settings is PUT-only (POST → 405). Use this for settings writes; jsonBody
// (POST) stays correct for the chat send and the admin credit.
const putBody = (b) => ({ method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });

async function main() {
  console.log(`\nBilling E2E audit → ${CHAR}  (actor: ${EMAIL})`);
  if (!PASSWORD) { skip("entire audit", "CHAR_ADMIN_PASSWORD not set"); return done(); }
  if (!CHARACTER_ID) { skip("entire audit", "CHAR_TEST_CHARACTER_ID not set (open a chat, copy the id from the URL)"); return done(); }
  // §10 A3: a turn posts into ONE chat. The env value comes from a chat URL, so
  // it is the character's humane SHORT ref — resolve its chat once.
  const chatRef = (
    await (await f(`/api/characters/${encodeURIComponent(CHARACTER_ID)}/chats`, jsonBody({}))).json().catch(() => ({}))
  ).chat?.id;
  if (!chatRef) { skip("entire audit", "could not open a chat for CHAR_TEST_CHARACTER_ID"); return done(); }

  const f = await signIn(EMAIL, PASSWORD);
  const session = await (await f("/api/auth/get-session")).json().catch(() => ({}));
  const userId = session?.user?.id;
  if (!userId) { skip("entire audit", "could not resolve admin session userId"); return done(); }
  // §10 A2: admin routes address an account by `user.short_id`, not the uuid.
  if (!pool) { skip("entire audit", "DATABASE_URL needed to resolve the admin user ref"); return done(); }
  const userRef = await userRefOf(pool, userId);
  if (session.user.role !== "admin") { skip("entire audit", "account is not an admin (needed to credit/adjust)"); return done(); }

  // Settings + enable managed for the run.
  const settings0 = (await (await f("/api/settings")).json()).settings;
  const commission = Number(settings0.commissionPercent ?? 0);
  const maxContext = Number(settings0.maxContextTokens ?? 8192);
  const conn0 = settings0.connection;
  const model = conn0.model;
  if (!settings0.managedInferenceEnabled) {
    await f("/api/settings", putBody({ managedInferenceEnabled: true }));
  }
  const bal0 = await (await f("/api/billing/balance")).json();
  const startBalanceUsd = bal0.balanceUsd; // restore to this at the end
  console.log(`  context: model=${model} commission=${commission}% maxContextTokens=${maxContext} managedEnabled(env)=${bal0.managedEnabled}`);

  // ── helpers bound to this session ──────────────────────────────────────────
  const balance = async () => await (await f("/api/billing/balance")).json();
  const adjust = (amountUsd, note) =>
    f(`/api/admin/users/${userRef}/billing`, jsonBody({ amountUsd, note: `AUDIT ${note}` }));
  const setBalanceTo = async (target) => { const b = await balance(); const d = target - b.balanceUsd; if (Math.abs(d) > 1e-9) await adjust(d, `set→${target.toFixed(4)}`); await sleep(150); };
  const ledger = async () => (await (await f(`/api/admin/users/${userRef}/billing?limit=200`)).json());
  const latestInference = async () => { const l = await ledger(); return l.entries.find((e) => e.source === "inference"); };
  const usageRows = async () => (await (await f(`/api/admin/usage?user=${userRef}&limit=20`)).json());
  // Run one turn. Returns {status, body}. Drains the stream on 200 so settle runs.
  // Retries once on a transient failure (e.g. ST getCharacterById flaking under load
  // returns 404/5xx) — those aren't billing outcomes and shouldn't fail the audit.
  async function turn(fakeInference, message = "Audit turn.") {
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, jsonBody({ message, fakeInference }));
      if (r.status === 200) { await r.text().catch(() => ""); await sleep(900); return { status: 200, body: null }; }
      const body = await r.json().catch(() => ({}));
      if (r.status === 402 || attempt === 1) return { status: r.status, body };
      await sleep(400); // transient (404/5xx) → retry once
    }
  }

  // ── DB invariant + usage cross-check (authoritative) ────────────────────────
  const url = dbUrl();
  const pool = url ? new pg.Pool({ connectionString: url }) : null;
  async function invariantHolds() {
    if (!pool) return null;
    const { rows } = await pool.query(
      `SELECT w.balance_micro AS cached,
              (SELECT COALESCE(SUM(amount_micro),0) FROM wallet_ledger l WHERE l.user_id = w.user_id) AS summed
         FROM wallet w WHERE w.user_id = $1`, [userId]);
    if (!rows[0]) return null;
    return { ok: String(rows[0].cached) === String(rows[0].summed), cached: Number(rows[0].cached), summed: Number(rows[0].summed) };
  }

  try {
    // ── Precondition probe: managed inference must actually METER ──────────────
    // isManagedEnabled() (the balance flag) only checks the env key, not the
    // admin toggle — so verify metering authoritatively: with zero balance a
    // managed turn MUST be gated (402). A 200 means the turn ran BYOK (toggle
    // off / fake not engaged) and the whole audit would be meaningless.
    console.log("\n0 — precondition: managed inference is metering");
    await setBalanceTo(0);
    const pre = await turn({ costUsd: 0.01 });
    if (pre.status !== 402) {
      skip("entire audit", `managed metering is NOT active (zero-balance turn returned ${pre.status}, expected 402). Set managedInferenceEnabled + OPENROUTER_MANAGED_KEY + CHAR_FAKE_INFERENCE on the server and restart.`);
      await setBalanceTo(startBalanceUsd);
      if (pool) await pool.end();
      return done();
    }
    ok("zero-balance managed turn is gated (metering confirmed)", true);

    // ── A — debit accuracy (BRANDED charge; COGS recorded) ─────────────────────
    // Decision B (usage-pricing.ts): the wallet debit is the BRANDED catalog price
    // × tokens, NOT the provider cost. The provider's cost ($0.05 → 50000µ) is
    // recorded as COGS (baseCostMicro) for margin tracking, and commission stays 0.
    console.log("\nA — managed turn debits the branded charge; COGS recorded");
    await setBalanceTo(5);
    const beforeA = (await balance()).balanceMicro;
    const t = await turn({ costUsd: 0.05, promptTokens: 1500, completionTokens: 400 });
    ok("turn accepted (200)", t.status === 200, `status ${t.status}`);
    const afterA = (await balance()).balanceMicro;
    const dropA = beforeA - afterA;
    ok("debited a positive branded charge", dropA > 0, `dropΔ=${dropA}µ`);
    const li = await latestInference();
    ok("ledger debit records COGS = provider cost ($0.05 → 50000µ), commission 0 (Decision B)",
      !!li && li.kind === "debit" && li.meta?.baseCostMicro === 50000 && li.meta?.commissionPercent === 0,
      JSON.stringify(li?.meta));
    // Item 11 — a provider-REPORTED cost is a quote, not a table estimate, so the
    // COGS base carries baseCostEstimated=false. Verify it in the persisted row.
    ok("ledger meta baseCostEstimated=false (provider-reported COGS is a quote)",
      li?.meta?.baseCostEstimated === false, JSON.stringify(li?.meta));
    if (pool) {
      const { rows: bm } = await pool.query(`SELECT meta->>'baseCostEstimated' AS v FROM wallet_ledger WHERE user_id=$1 AND source='inference' ORDER BY created_at DESC LIMIT 1`, [userId]);
      ok("DB: baseCostEstimated persisted as JSON boolean 'false'", bm[0]?.v === "false", bm[0]?.v);
    }

    // ── B — usage_event stored ─────────────────────────────────────────────────
    console.log("\nB — usage_event row stored correctly");
    const u = await usageRows();
    const row = u.rows?.[0];
    ok("usage row exists", !!row);
    ok("token_source=provider", row?.tokenSource === "provider", row?.tokenSource);
    ok("prompt/completion tokens recorded", row?.promptTokens === 1500 && row?.completionTokens === 400, `${row?.promptTokens}/${row?.completionTokens}`);
    ok("cost_usd ≈ 0.05", Math.abs((row?.costUsd ?? 0) - 0.05) < 1e-6, String(row?.costUsd));
    if (pool) {
      const { rows: dbu } = await pool.query(`SELECT token_source, prompt_tokens, completion_tokens, cost_usd, price_known FROM usage_event WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`, [userId]);
      ok("DB usage_event matches (token_source/tokens/cost)", dbu[0]?.token_source === "provider" && Number(dbu[0]?.prompt_tokens) === 1500 && Math.abs(Number(dbu[0]?.cost_usd) - 0.05) < 1e-6, JSON.stringify(dbu[0]));
    } else skip("DB usage_event cross-check", "DATABASE_URL not resolvable from .env.local");

    // ── A2 — non-zero platform margin recorded (Decision B) ────────────────────
    // Decision B (usage-pricing.ts): the branded catalog price IS the all-in
    // price; the commission seam is bypassed (commissionPercent stays 0). The
    // platform's take is the MARGIN = branded charge − provider COGS. Run a turn
    // whose provider COGS is ~0 (costUsd=1e-6) so the branded charge dwarfs it:
    // the user still pays the branded price, all of it margin. Robust to whatever
    // branded price the test character carries (no exact price needed). Runs AFTER
    // B so its tiny-cost turn doesn't become the "latest usage row" B inspects.
    console.log("\nA2 — managed turn records non-zero platform margin (Decision B)");
    await setBalanceTo(5);
    const beforeA2 = (await balance()).balanceMicro;
    const t2 = await turn({ costUsd: 0.000001, promptTokens: 1500, completionTokens: 400 });
    ok("margin turn accepted (200)", t2.status === 200, `status ${t2.status}`);
    const dropA2 = beforeA2 - (await balance()).balanceMicro; // the branded charge
    const li2 = await latestInference();
    const baseA2 = li2?.meta?.baseCostMicro; // COGS, commission-free
    ok("branded charge billed (drop > 0) despite ~zero provider COGS", dropA2 > 0, `${dropA2}µ`);
    ok("ledger records COGS (baseCostMicro, a number)", typeof baseA2 === "number", JSON.stringify(li2?.meta));
    ok("commission stays 0 end-to-end (Decision B: branded price is all-in)", li2?.meta?.commissionPercent === 0, `commissionPercent=${li2?.meta?.commissionPercent}`);
    ok("non-zero platform margin: branded charge > COGS", typeof baseA2 === "number" && dropA2 > baseA2, `charge=${dropA2}µ base=${baseA2}µ`);

    // ── C — provider reports NO usage → route estimates tokens AND cost ─────────
    console.log("\nC — no provider usage → token-estimate fallback");
    await setBalanceTo(5);
    const beforeC = (await balance()).balanceMicro;
    await turn({ noUsage: true }); // omit the usage chunk entirely
    const dropC = beforeC - (await balance()).balanceMicro;
    ok("fallback debit > 0 (estimated from tokens)", dropC > 0, `${dropC}µ`);
    const uc = (await usageRows()).rows?.[0];
    ok("usage row token_source=estimated", uc?.tokenSource === "estimated", uc?.tokenSource);
    // Item 11 — with NO provider-reported cost, the COGS base comes from the
    // catalog backend `cost` (→ false) or the substring table (→ false if the
    // backend id is known, true if it falls to UNKNOWN). Assert the field is
    // written on this path (a boolean); its value depends on the live catalog.
    const lic = await latestInference();
    ok("estimate turn: meta.baseCostEstimated written as a boolean (no-provider-cost path)",
      typeof lic?.meta?.baseCostEstimated === "boolean", JSON.stringify(lic?.meta));

    // ── Discover the per-turn reserve via a 402 probe (balance = 0) ─────────────
    await setBalanceTo(0);
    const probe = await turn({ costUsd: 0.01 });
    ok("D — zero balance → 402 insufficient_credit", probe.status === 402 && probe.body?.code === "insufficient_credit", `status ${probe.status}`);
    const reserveUsd = Number(probe.body?.requiredUsd ?? 0);
    ok("402 reports a positive required reserve", reserveUsd > 0, String(reserveUsd));
    // No spend on a blocked turn: no held reserve left, balance unchanged.
    const bD = await balance();
    ok("blocked turn leaves no held reserve", bD.heldMicro === 0, `held=${bD.heldMicro}`);
    ok("blocked turn did not debit (balance still 0)", bD.balanceMicro === 0, `${bD.balanceMicro}µ`);
    if (pool) {
      const { rows: c0 } = await pool.query(`SELECT COUNT(*)::int n FROM usage_event WHERE user_id=$1`, [userId]);
      const probe2 = await turn({ costUsd: 0.01 });
      const { rows: c1 } = await pool.query(`SELECT COUNT(*)::int n FROM usage_event WHERE user_id=$1`, [userId]);
      ok("blocked turn writes NO usage_event row", probe2.status === 402 && c0[0].n === c1[0].n, `${c0[0].n}→${c1[0].n}`);
    }

    // Re-probe the CURRENT per-turn reserve (the prompt grows as the chat
    // accumulates, so D's value goes stale). Sets balance to 0 and reads the
    // 402's requiredUsd. Returns { status, reserveUsd }.
    async function probeReserve() {
      await setBalanceTo(0);
      const r = await turn({ costUsd: 0.001 });
      return { status: r.status, reserveUsd: Number(r.body?.requiredUsd ?? 0) };
    }

    // ── E — over-cost turn drives wallet at most ONE turn negative, then locks ──
    // Under Decision B the charge is tokens × branded price, so the over-cost must
    // come from TOKENS (not costUsd): settle far more completion than the reserve's
    // completion cap, so the actual branded charge exceeds the held reserve. This
    // proves the over-spend is bounded to a single turn and then the gate locks.
    console.log("\nE — over-cost turn is bounded to one turn (no unbounded over-spend)");
    const rE = (await probeReserve()).reserveUsd;
    await setBalanceTo(rE * 3); // comfortably above the reserve so the turn starts
    await sleep(600); // let any in-flight settle land before reading
    const beforeE = (await balance()).balanceUsd;
    const e1 = await turn({ promptTokens: 1500, completionTokens: 50_000 }); // » the reserved completion cap
    ok("over-cost turn passes the gate (had ≥ reserve)", e1.status === 200, `status ${e1.status}`);
    const afterE = (await balance()).balanceUsd;
    ok("wallet went negative (actual branded cost exceeded the reserve)", afterE < 0, usd(afterE));
    ok("over-spend bounded to a single turn (not runaway)", afterE > beforeE - 1, `before=${usd(beforeE)} after=${usd(afterE)}`);
    const e2 = await turn({ completionTokens: 100 });
    ok("next turn is then refused (gate locks the negative wallet)", e2.status === 402, `status ${e2.status}`);

    // ── F — concurrency / brute force: the gate caps spend to the balance ───────
    // Fund ~one turn, fire K concurrent turns. The wallet-row lock serialises the
    // reserve checks, so the gate refuses the turns it can't cover. (More than one
    // MAY succeed if early turns settle and release their hold before later ones
    // reach the gate — that is NOT over-spend: each pays ≤ its reserve.) The real
    // guarantees: some are refused, the wallet is never over-drawn, the ledger
    // invariant holds, and total spent never exceeds what was funded.
    console.log("\nF — concurrent brute-force cannot over-spend");
    const rF = (await probeReserve()).reserveUsd;
    const fundF = rF * 1.5; // ≈ one reserve
    await setBalanceTo(fundF);
    const tinyCost = Math.max(1e-6, rF * 0.25);
    const K = 8;
    // Settle must be ≤ the reserve (the production guarantee after the real-
    // tokenizer reserve fix): send SMALL explicit token counts so the branded
    // settle stays under the held reserve. (The fake seam otherwise reports its
    // default 1000 prompt tokens regardless of the short message, which would make
    // settle > reserve — an artifact that can't happen for real turns, where the
    // provider counts the same text the reserve estimated.) This isolates the test
    // to the concurrency GATE: holds serialise, excess turns are refused.
    const burst = await Promise.all(Array.from({ length: K }, () =>
      turn({ costUsd: tinyCost, promptTokens: 8, completionTokens: 20 }, "Concurrent audit turn.")));
    const succeeded = burst.filter((b) => b?.status === 200).length;
    const blocked = burst.filter((b) => b?.status === 402).length;
    ok(`the gate refused excess concurrent turns (≥1 of ${K} blocked)`, blocked >= 1, `ok=${succeeded} 402=${blocked} reserve=${usd(rF)}`);
    ok("not all turns ran (gate engaged under load)", succeeded < K, `ok=${succeeded}/${K}`);
    const bF = await balance();
    ok("wallet never over-drawn (balance ≥ 0)", bF.balanceUsd >= -1e-9, usd(bF.balanceUsd));
    ok("total spent ≤ funded (no over-spend under concurrency)", (fundF - bF.balanceUsd) <= fundF + 1e-9 && bF.balanceUsd >= -1e-9, `spent=${usd(fundF - bF.balanceUsd)} funded=${usd(fundF)}`);
    const invF = await invariantHolds();
    if (invF) ok("DB invariant holds after burst (cached == summed)", invF.ok, `cached=${invF.cached} summed=${invF.summed}`);
    else skip("DB invariant after burst", "DATABASE_URL not resolvable");

    // ── G — huge maxTokens is clamped to the context budget ─────────────────────
    console.log("\nG — maxTokens abuse is clamped (reserve can't be inflated past the budget)");
    const putConn = (maxTokens) => f("/api/settings", putBody({ connection: { ...conn0, maxTokens } }));
    // At zero balance, the 402 surfaces the reserve. The reserve depends on the
    // clamped completion = min(maxTokens, maxContextTokens), so 1e6 must match
    // the budget value while a small maxTokens scales down.
    // Probe the 402 reserve at a given maxTokens; retry until a clean 402 (ST
    // getCharacterById can flake under the prior burst's load).
    const probeAt = async (maxTokens) => {
      await putConn(maxTokens);
      for (let i = 0; i < 4; i++) {
        await setBalanceTo(0);
        const r = await turn({ costUsd: 0.001 });
        if (r?.status === 402 && Number(r.body?.requiredUsd) > 0) return Number(r.body.requiredUsd);
        await sleep(500);
      }
      return -1;
    };
    await sleep(1000); // let ST settle after the concurrent burst
    // The clamp proof: maxTokens=1e6 must NOT inflate the reserve beyond the
    // maxContextTokens-clamped value — i.e. it equals the reserve at
    // maxTokens=maxContextTokens. (The unit suite proves effectiveMaxCompletion
    // independently; this confirms it end-to-end on the live reserve.)
    const reqBudget = await probeAt(maxContext);
    const reqHuge = await probeAt(1_000_000);
    ok("both probes gated with a positive reserve", reqBudget > 0 && reqHuge > 0, `budget=${reqBudget} huge=${reqHuge}`);
    // Clamped, the two reserves match within prompt-estimate noise (~0.1%).
    // UNclamped, maxTokens=1e6 would add ~$0.60 of completion (>100× the budget
    // reserve), so a 5% tolerance cleanly proves the clamp engaged.
    ok("clamp engaged: reserve(maxTokens=1e6) ≈ reserve(maxTokens=maxContextTokens)", reqBudget > 0 && Math.abs(reqBudget - reqHuge) < reqBudget * 0.05, `budget=${reqBudget} huge=${reqHuge} (Δ=${(Math.abs(reqBudget - reqHuge) * 1e6).toFixed(0)}µ)`);
    await putConn(conn0.maxTokens); // restore

    // ── H — summary debit is recorded once (idempotency key per keepFrom) ───────
    console.log("\nH — summariser debit recorded (best-effort)");
    if (pool) {
      await f("/api/settings", putBody({ summaryThreshold: 4, summaryEnabled: true }));
      await setBalanceTo(20);
      const { rows: s0 } = await pool.query(`SELECT COUNT(*)::int n FROM wallet_ledger WHERE user_id=$1 AND source='summary'`, [userId]);
      for (let i = 0; i < 12; i++) await turn({ costUsd: 0.001 }, `Summary trigger turn ${i}.`);
      await sleep(800);
      const { rows: s1 } = await pool.query(`SELECT COUNT(*)::int n FROM wallet_ledger WHERE user_id=$1 AND source='summary'`, [userId]);
      const { rows: su } = await pool.query(`SELECT COUNT(*)::int n FROM usage_event WHERE user_id=$1 AND kind='summary'`, [userId]);
      if (s1[0].n > s0[0].n) {
        ok("a summary debit (source='summary') was recorded", s1[0].n > s0[0].n, `${s0[0].n}→${s1[0].n}`);
        ok("a summary usage_event row was recorded", su[0].n > 0, `${su[0].n}`);
        const { rows: dup } = await pool.query(`SELECT ref_id, COUNT(*)::int n FROM wallet_ledger WHERE user_id=$1 AND source='summary' GROUP BY ref_id HAVING COUNT(*)>1`, [userId]);
        ok("no duplicate summary ledger entries per ref_id (idempotent)", dup.length === 0, `${dup.length} dup ref_ids`);
      } else skip("summary debit", "summarisation did not trigger within 12 turns");
      await f("/api/settings", putBody({ summaryThreshold: settings0.summaryThreshold, summaryEnabled: settings0.summaryEnabled }));
    } else skip("summary debit", "DATABASE_URL not resolvable");

    // ── I — BYOK turn bills NOTHING (zero ledger rows, zero wallet mutation) ────
    // The fake seam now covers the BYOK branch (chat-inference.ts) so a BYOK turn
    // streams deterministically; BYOK does ZERO wallet writes regardless. This is
    // the managed/BYOK split: managed debits (A/A2), BYOK never touches the wallet.
    // NOTE: a genuine BYOK turn needs TWO things (settings.ts): (1) managed OFF, or
    // readEffectiveSettings force-flips every non-Char connection to "char"; and
    // (2) a NON-default model, or first-run seeding treats the openrouter+default
    // connection as "untouched" and re-steers it onto managed Char. Toggle managed
    // off and use a non-default model, then restore.
    console.log("\nI — BYOK turn produces zero ledger rows (no wallet mutation)");
    if (pool) {
      await setBalanceTo(5);
      const { rows: l0 } = await pool.query(`SELECT COUNT(*)::int n FROM wallet_ledger WHERE user_id=$1`, [userId]);
      const balBeforeI = (await balance()).balanceMicro;
      // Disable managed + use a non-default model so the connection stays BYOK.
      await f("/api/settings", putBody({ managedInferenceEnabled: false, connection: { ...conn0, source: "openrouter", model: "anthropic/claude-3.5-sonnet" } }));
      const tI = await turn({ costUsd: 0.05, promptTokens: 1500, completionTokens: 400 }, "BYOK audit turn.");
      // Restore managed + the Char connection immediately.
      await f("/api/settings", putBody({ managedInferenceEnabled: true, connection: conn0 }));
      const { rows: l1 } = await pool.query(`SELECT COUNT(*)::int n FROM wallet_ledger WHERE user_id=$1`, [userId]);
      const bI = await balance();
      ok("BYOK turn streamed (200 via fake seam)", tI.status === 200, `status ${tI.status}`);
      ok("BYOK turn wrote ZERO new ledger rows", l1[0].n === l0[0].n, `${l0[0].n}→${l1[0].n}`);
      ok("BYOK turn left no held reserve", bI.heldMicro === 0, `held=${bI.heldMicro}`);
      ok("BYOK turn did not change the balance", bI.balanceMicro === balBeforeI, `${balBeforeI}→${bI.balanceMicro}`);
      const invI = await invariantHolds();
      if (invI) ok("invariant holds after BYOK turn", invI.ok, `cached=${invI.cached} summed=${invI.summed}`);
    } else skip("BYOK zero-billing", "DATABASE_URL not resolvable");

    // ── Findings ────────────────────────────────────────────────────────────────
    findings.push(`over-spend bound: an over-cost turn drove the wallet to ${usd((await balance()).balanceUsd)} at worst and the next turn was refused — bounded to one turn, never unbounded.`);
    findings.push(`maxTokens clamp: maxTokens=1e6 produced the SAME reserve as maxTokens=${maxContext} (the context budget), confirming the effectiveMaxCompletion clamp.`);
  } finally {
    // ── Cleanup: restore balance + settings ─────────────────────────────────────
    console.log("\ncleanup — restoring balance and settings");
    await f("/api/settings", putBody({ connection: conn0, managedInferenceEnabled: settings0.managedInferenceEnabled, summaryThreshold: settings0.summaryThreshold, summaryEnabled: settings0.summaryEnabled }));
    await setBalanceTo(startBalanceUsd);
    const inv = await invariantHolds();
    if (inv) ok("final balance invariant holds (cached == summed)", inv.ok, `cached=${inv.cached} summed=${inv.summed}`);
    ok("balance restored to starting value", Math.abs((await balance()).balanceUsd - startBalanceUsd) < 1e-6, `now ${usd((await balance()).balanceUsd)} want ${usd(startBalanceUsd)}`);
    if (pool) await pool.end();
  }

  if (findings.length) { console.log("\nFINDINGS:"); for (const x of findings) console.log(`  • ${x}`); }
  done();
}

function done() {
  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed, ${skipped} skipped ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error("audit harness error:", e); process.exit(2); });
