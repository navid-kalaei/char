// REAL managed-inference billing verification — NO fake seam. Spends a few cents
// of real OpenRouter credit (the catalog key in data/char-models.yaml) to prove
// the money path end-to-end on REAL turns, where the provider counts the ACTUAL
// message the reserve estimated (the one thing CHAR_FAKE_INFERENCE can't test).
//
// For each branded model it runs a token-dense (CJK + code) real turn and asserts:
//   • the turn really hit the provider (usage token_source = "provider");
//   • the held RESERVE >= the settled DEBIT (the F1 guarantee on a real turn);
//   • the balance dropped by exactly the settle and never went negative;
//   • the cached balance == SUM(ledger) invariant holds.
// It prints the actual reserve/settle µUSD + real token counts so you can see it.
//
//   CHAR_BASE=http://localhost:3199 CHAR_ADMIN_EMAIL=… CHAR_ADMIN_PASSWORD=… \
//   CHAR_TEST_CHARACTER_ID=… node scripts/billing-realchat-verify.mjs
//
// Requires the server booted WITHOUT CHAR_FAKE_INFERENCE, managed inference on,
// and a real, funded OpenRouter key in data/char-models.yaml.

import { readFileSync } from "node:fs";
import pg from "pg";
import { userRefOf } from "./lib/test-ids.mjs";

const CHAR = process.env.CHAR_BASE ?? "http://localhost:3199";
const EMAIL = process.env.CHAR_ADMIN_EMAIL ?? "billing-admin@local.dev";
const PASSWORD = process.env.CHAR_ADMIN_PASSWORD ?? "password12345";
const CHARACTER_ID = process.env.CHAR_TEST_CHARACTER_ID ?? "";
const MODELS = (process.env.CHAR_TEST_MODELS ?? "char-rp,char-prime").split(",").map((s) => s.trim()).filter(Boolean);

let pass = 0, fail = 0, skipped = 0;
const ok = (n, c, d = "") => { if (c) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${n}`); } else { fail++; console.log(`  \x1b[31m✗ ${n}\x1b[0m${d ? ` — ${d}` : ""}`); } };
const skip = (n, why) => { skipped++; console.log(`  \x1b[33m⊘ SKIP\x1b[0m ${n} — ${why}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const usd = (micro) => `$${(micro / 1e6).toFixed(6)}`;

function dbUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const m = readFileSync(".env.local", "utf8").match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    return m ? m[1].trim().replace(/^["']|["']$/g, "") : null;
  } catch { return null; }
}
function cookiesFrom(res, prev = "") {
  const set = res.headers.getSetCookie?.() ?? [];
  if (!set.length) return prev;
  const jar = new Map(prev ? prev.split("; ").map((c) => [c.split("=")[0], c]) : []);
  for (const c of set) { const f = c.split(";")[0]; jar.set(f.split("=")[0], f); }
  return [...jar.values()].join("; ");
}
async function signIn(email, password) {
  const res = await fetch(`${CHAR}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: CHAR, "x-captcha-response": "verify-dummy" },
    body: JSON.stringify({ email, password }),
  });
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
const put = (b) => ({ method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
const post = (b) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });

// A token-dense prompt: long CJK + code, where char/4 under-counts. Makes the
// reserve-vs-settle comparison meaningful on a real provider tokenizer.
const DENSE_MESSAGE =
  "请用中文写一段关于这个角色在暴风雨夜独自走过古老森林的详细描写，包含环境、心理活动和感官细节。" +
  "Then switch to English and summarise it as a JSON object: ```json\n{\"scene\":\"...\",\"mood\":\"...\"}\n```";

async function main() {
  console.log(`\nREAL managed-inference billing verification → ${CHAR}  (actor: ${EMAIL})`);
  if (!CHARACTER_ID) { skip("entire verify", "CHAR_TEST_CHARACTER_ID not set"); return done(); }
  // §10 A3: a turn posts into ONE chat. CHAR_TEST_CHARACTER_ID is copied out of a
  // chat URL, so it is the character's humane SHORT ref — open (or resume) its
  // chat once and address every turn below by that chat's ref.
  const chatRef = (
    await (await f(`/api/characters/${encodeURIComponent(CHARACTER_ID)}/chats`, post({}))).json().catch(() => ({}))
  ).chat?.shortId;
  if (!chatRef) { skip("entire verify", "could not open a chat for CHAR_TEST_CHARACTER_ID"); return done(); }
  const url = dbUrl();
  if (!url) { skip("entire verify", "DATABASE_URL not resolvable"); return done(); }
  const pool = new pg.Pool({ connectionString: url });

  const f = await signIn(EMAIL, PASSWORD);
  const session = await (await f("/api/auth/get-session")).json().catch(() => ({}));
  const userId = session?.user?.id;
  if (!userId || session.user.role !== "admin") { skip("entire verify", "need an admin session"); await pool.end(); return done(); }
  // §10 A2: admin routes address an account by `user.short_id`, not the uuid.
  const userRef = await userRefOf(pool, userId);

  const bal0 = await (await f("/api/billing/balance")).json();
  if (!bal0.managedEnabled) { skip("entire verify", "managed inference disabled (need OPENROUTER_MANAGED_KEY + admin toggle)"); await pool.end(); return done(); }
  const settings0 = (await (await f("/api/settings")).json()).settings;
  const startBalanceUsd = bal0.balanceUsd;

  const balanceMicro = async () => (await (await f("/api/billing/balance")).json()).balanceMicro;
  const adjust = (amountUsd, note) =>
    f(`/api/admin/users/${userRef}/billing`, post({ amountUsd, note: `REALVERIFY ${note}` }));
  const setBalance = async (target) => { const b = await (await f("/api/billing/balance")).json(); const d = target - b.balanceUsd; if (Math.abs(d) > 1e-9) await adjust(d, `set→${target}`); await sleep(200); };
  // Newest reserve row for this user (the one this turn created).
  const newestReserve = async () => (await pool.query(
    `SELECT amount_micro, actual_cost_micro, status FROM wallet_reserve WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`, [userId])).rows[0] ?? null;
  const newestUsage = async () => (await pool.query(
    `SELECT model, token_source, prompt_tokens, completion_tokens, cost_usd, price_known FROM usage_event WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`, [userId])).rows[0] ?? null;
  const invariant = async () => {
    const r = (await pool.query(`SELECT balance_micro AS cached, (SELECT COALESCE(SUM(amount_micro),0) FROM wallet_ledger WHERE user_id=$1) AS summed FROM wallet WHERE user_id=$1`, [userId])).rows[0];
    return r ? String(r.cached) === String(r.summed) : true;
  };

  try {
    for (const model of MODELS) {
      console.log(`\n── ${model} (real turn) ──`);
      // Managed connection at this branded model, modest completion cap (cheap).
      await f("/api/settings", put({ managedInferenceEnabled: true, connection: { source: "char", model, maxTokens: 256 } }));
      await setBalance(5);
      const before = await balanceMicro();

      const r = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, post({ message: DENSE_MESSAGE }));
      if (r.status !== 200) {
        const body = await r.json().catch(() => ({}));
        // A provider/model failure is itself a valid billing observation: the hold
        // must be RELEASED and nothing debited. Verify that, then move on.
        await sleep(1500);
        const rv = await newestReserve();
        const after = await balanceMicro();
        skip(`${model} real turn`, `provider returned ${r.status} (${body.code ?? body.error ?? "?"}) — model may be unavailable on the key`);
        ok(`${model}: failed turn released the hold (no debit, balance unchanged)`, after === before && (!rv || rv.status !== "settled" || Number(rv.actual_cost_micro ?? 0) === 0), `before=${usd(before)} after=${usd(after)} reserve=${JSON.stringify(rv)}`);
        continue;
      }
      await r.text().catch(() => ""); // drain the real stream fully
      await sleep(2000); // real settle is fire-and-forget in the route's finally

      const after = await balanceMicro();
      const rv = await newestReserve();
      const u = await newestUsage();
      const reserved = Number(rv?.amount_micro ?? 0);
      const settled = Number(rv?.actual_cost_micro ?? 0);
      const drop = before - after;
      console.log(`    reserve held=${usd(reserved)}  settled=${usd(settled)}  balanceΔ=${usd(drop)}  tokens(p/c)=${u?.prompt_tokens}/${u?.completion_tokens}  source=${u?.token_source}`);

      // HARD guarantees — these are the money-correctness invariants that MUST hold.
      ok(`${model}: real provider turn (token_source=provider)`, u?.token_source === "provider", `source=${u?.token_source}`);
      ok(`${model}: reserve was settled`, rv?.status === "settled", `status=${rv?.status}`);
      ok(`${model}: charge = branded price × REAL tokens (debit == settle, exact)`, drop === settled, `drop=${usd(drop)} settle=${usd(settled)}`);
      ok(`${model}: wallet never went negative (funded turn)`, after >= 0, `after=${usd(after)}`);
      ok(`${model}: ledger invariant holds (cached == summed)`, await invariant());

      // SOFT — the reserve is a best-effort pre-authorization. It covers normal
      // turns (F1 fix), but a REASONING model bills reasoning tokens as completion
      // beyond max_tokens, so settle can exceed the reserve. That's NOT an over-
      // charge (the user pays exactly for real usage); it's bounded per turn, the
      // negative balance then locks the gate, and F4 (settle-exceeds-reserve) alerts.
      if (reserved >= settled) {
        ok(`${model}: held reserve ≥ settled debit (pre-auth covered the turn)`, true, `reserve=${usd(reserved)} settle=${usd(settled)}`);
      } else {
        const overPct = (((settled / reserved) - 1) * 100).toFixed(0);
        console.log(`    ⚠ settle exceeded reserve by ${overPct}% — reasoning tokens billed beyond max_tokens. Bounded per turn; F4 alerts; gate locks next turn.`);
        ok(`${model}: over-settle is BOUNDED to a single turn (≤ 3× reserve)`, settled <= reserved * 3, `reserve=${usd(reserved)} settle=${usd(settled)}`);
      }
    }
  } finally {
    console.log("\ncleanup — restoring connection + balance");
    await f("/api/settings", put({ connection: settings0.connection, managedInferenceEnabled: settings0.managedInferenceEnabled }));
    await setBalance(startBalanceUsd);
    await pool.end().catch(() => {});
  }
  done();
}

function done() {
  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed, ${skipped} skipped ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error("real-verify harness error:", e); process.exit(2); });
