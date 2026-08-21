// §11.21 end-to-end, over the REAL HTTP stack: the newest chat turn is bounded.
//
//   npm run test:message-cap:e2e
//
// Zero money: boots an isolated `next dev` (own port + .next-msgcap dist) with
// CHAR_FAKE_INFERENCE, so the provider response is faked while the route, the zod
// boundary, the budget allocator and the composer all run for real. BYOK openrouter
// with a dummy key → no wallet, no managed billing.
//
// WHAT THIS PINS (the unit suite proves compose() in isolation; this proves the two
// boundaries actually hold when a user drives them):
//
//  1. THE EDGE CAP — a message over MAX_MESSAGE_CHARS is rejected 400 by zod at the
//     boundary and is NOT persisted. (ChatRequestSchema.message was a bare z.string().)
//
//  2. THE COMPOSE-TIME CLAMP — a big paste that is comfortably UNDER the edge cap still
//     cannot fit a 4k-context model, so the composer clamps it: the dry-run budget
//     reports historyTrimmed > 0, the prompt lands inside the window, and `overflow`
//     stays false. Pre-fix this same request composed to ~3x the window with
//     overflow=false, sailed through the pre-flight gate, and came back to the user as
//     "The AI provider is having trouble right now" (§11.21 / §4.1).
//
//  3. IT IS A REAL TURN, NOT A REFUSAL — the same paste, sent for real, returns 200 and
//     the model answers. The user's message is TRUNCATED, never dropped and never
//     rejected: a truncated question beats a vanished one.
//
//  4. THE TRIM IS LOUD — the server's [chat:budget] trace carries `trimmed=…,history:N`
//     at warn level. We truncated the user's OWN words; that must never be silent
//     (fragility rule 7).

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { MAX_MESSAGE_CHARS } from "../src/lib/text-limits.ts";

const PORT = Number(process.env.E2E_PORT ?? 3198);
const BASE = process.env.CHAR_BASE ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `qa-msgcap-${RUN}@local.dev`;
const PASSWORD = "password12345";
// An undetectable model name → the window resolves from the manual override, which is
// how we get a 4k window without depending on any catalog/live listing.
const MODEL = "myco/private-llm-9000";
const WINDOW = 4096;

let pass = 0, fail = 0;
const check = (n, c, d = "") => { c ? (pass++, console.log(`  \x1b[32m✓\x1b[0m ${n}`)) : (fail++, console.log(`  \x1b[31m✗ ${n}\x1b[0m${d ? ` — ${d}` : ""}`)); };

function loadEnvLocal() {
  let raw = ""; try { raw = readFileSync(".env.local", "utf8"); } catch { return; }
  for (const l of raw.split("\n")) { const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(l); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, ""); }
}
function cookiesFrom(res, prev = "") {
  const set = res.headers.getSetCookie?.() ?? []; if (!set.length) return prev;
  const jar = new Map(prev ? prev.split("; ").map((c) => [c.split("=")[0], c]) : []);
  for (const c of set) { const f = c.split(";")[0]; jar.set(f.split("=")[0], f); } return [...jar.values()].join("; ");
}
async function signIn(email, password, name) {
  await fetch(`${BASE}/api/auth/sign-up/email`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ email, password, name }) }).catch(() => {});
  const s = await fetch(`${BASE}/api/auth/sign-in/email`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ email, password }) });
  if (!s.ok) throw new Error(`sign-in ${s.status}`); let cookie = cookiesFrom(s);
  return async (path, opts = {}) => { const headers = { ...(opts.headers ?? {}), Cookie: cookie }; if (opts.method && opts.method !== "GET") headers.Origin = BASE; const r = await fetch(`${BASE}${path}`, { ...opts, headers }); cookie = cookiesFrom(r, cookie); return r; };
}
const json = (b) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
const pool = () => new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });

function boot() {
  console.log(`Booting next dev :${PORT} (fake inference, isolated)…`);
  const c = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: { ...process.env, NEXT_DIST_DIR: ".next-msgcap", PORT: String(PORT), TURNSTILE_SECRET_KEY: "", NEXT_PUBLIC_TURNSTILE_SITE_KEY: "", AUTH_DISABLE_RATELIMIT: "1", CHAR_FAKE_INFERENCE: "1", CHAR_PROMPT_INSPECTOR: "1" },
    detached: true, stdio: ["ignore", "pipe", "pipe"],
  });
  globalThis.SERVER_LOG = "";
  c.stdout.on("data", (b) => { globalThis.SERVER_LOG += b; });
  c.stderr.on("data", (b) => { globalThis.SERVER_LOG += b; });
  return c;
}
async function waitForServer(ms = 180000) { const end = Date.now() + ms; while (Date.now() < end) { try { const r = await fetch(`${BASE}/api/auth/get-session`); if (r.status < 500) return true; } catch {} await new Promise((r) => setTimeout(r, 1000)); } return false; }
async function cleanup() {
  const p = pool();
  try {
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs).
    await wipeTestFootprint(p, { emailLike: `qa-msgcap-${RUN}%@local.dev` });
  } finally { await p.end().catch(() => {}); }
}

async function run() {
  const f = await signIn(EMAIL, PASSWORD, "QA MsgCap");
  // BYOK + a dummy key: CHAR_FAKE_INFERENCE fakes the provider reply, so no real call.
  await f("/api/connection/key", json({ source: "openrouter", value: "sk-or-v1-msgcap-dummy-key", label: "QA" }));
  await f("/api/settings", {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ connection: { source: "openrouter", model: MODEL, contextWindowOverride: WINDOW, maxTokens: 256 } }),
  });

  const form = new FormData();
  form.append("payload", JSON.stringify({ name: "Mara", description: "A guide.", firstMessage: "Welcome. What shall we do?" }));
  const created = await (await f("/api/characters", { method: "POST", body: form })).json();
  const id = created.characterId;
  // §10 A2: the per-character chats collection takes the humane SHORT ref.
  const ref = created.shortId;
  check("character created", !!id);
  // §10 A3: a turn is a message posted into ONE chat, so the chat must exist
  // first — `/api/chat` no longer creates one as a side effect. A bare POST to
  // the character's chats collection get-or-creates its active chat.
  const chatRef = (
    await (await f(`/api/characters/${encodeURIComponent(ref)}/chats`, json({}))).json()
  ).chat?.shortId;

  const sane = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json({ message: "Hello there.", dryRun: true }));
  const saneBudget = (await sane.json().catch(() => ({}))).budget ?? {};
  check("window resolves to the 4k override", saneBudget.limit === WINDOW, `limit=${saneBudget.limit}`);
  check("a normal message is not trimmed", saneBudget.historyTrimmed === 0);

  // ── 1. The edge cap: over MAX_MESSAGE_CHARS → 400 at the zod boundary ──────
  const overCap = "x".repeat(MAX_MESSAGE_CHARS + 1);
  const rejected = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json({ message: overCap }));
  check("over-cap message → 400 at the zod boundary", rejected.status === 400, `HTTP ${rejected.status}`);

  const p = pool();
  try {
    const { rows } = await p.query(
      `SELECT count(*)::int AS n FROM chat_message m JOIN chat c ON c.id = m.chat_id
       JOIN "user" u ON u.id = c.user_id WHERE u.email = $1 AND length(m.content) > $2`,
      [EMAIL, MAX_MESSAGE_CHARS]
    );
    check("the rejected message was NOT persisted", rows[0]?.n === 0, `${rows[0]?.n} oversized rows`);
  } finally { await p.end().catch(() => {}); }

  // ── 2. The clamp: a paste UNDER the cap still cannot fit a 4k model ────────
  // ~8000 tokens of prose — 0.4% of the edge cap, and 2x the whole window. The two
  // mechanisms answer different questions, and this is the request that proves it.
  const paste = "wordy ".repeat(8000);
  check("the paste is comfortably under the edge cap", paste.length < MAX_MESSAGE_CHARS);

  const dry = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json({ message: paste, dryRun: true }));
  const b = (await dry.json().catch(() => ({}))).budget ?? {};
  console.log("dry-run budget:", JSON.stringify(b));
  check("the paste IS clamped, and the trim is reported", (b.historyTrimmed ?? 0) > 0, `historyTrimmed=${b.historyTrimmed}`);
  check(
    "the composed prompt lands inside the window (pre-fix: ~3x over)",
    (b.estimatedTokens ?? Infinity) <= WINDOW,
    `est=${b.estimatedTokens} window=${WINDOW}`
  );
  check("overflow stays false — it fits, it is not refused", b.overflow === false);
  check("the turn still has history to answer", (b.includedHistory ?? 0) >= 1);

  // ── 3. A REAL turn: 200 and an answer, not a 400 and not a provider error ──
  const real = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json({ message: paste }));
  const status = real.status;
  await real.text();
  check("the same paste sent for real → HTTP 200 (truncated, not refused)", status === 200, `HTTP ${status}`);

  await new Promise((r) => setTimeout(r, 1000));
  const got = await (await f(`/api/characters/${encodeURIComponent(ref)}/chats`)).json();
  const msgs = got.chats?.[0]?.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const lastChar = [...msgs].reverse().find((m) => m.role === "character");
  check("the user's message is STORED whole (we clamp the prompt, not the record)", (lastUser?.content ?? "").length === paste.trim().length, `stored ${lastUser?.content?.length} of ${paste.trim().length}`);
  check("the character replied", (lastChar?.content ?? "").length > 0);

  // ── 4. The trim is LOUD in the trace, not silent ──────────────────────────
  const log = globalThis.SERVER_LOG ?? "";
  const trace = log.split("\n").filter((l) => l.includes("[chat:budget]")).find((l) => /history:[1-9]/.test(l)) ?? "";
  check("the [chat:budget] trace reports the history trim", /trimmed=depth:\d+,history:[1-9]\d*/.test(trace), trace.slice(0, 180) || "(no trimming trace captured)");
  console.log("trace:", trace.slice(0, 180) || "(none)");
}

async function main() {
  loadEnvLocal();
  if (!process.env.DATABASE_URL) { console.log("⊘ no DATABASE_URL"); return; }
  let server = null;
  try {
    server = boot();
    if (!(await waitForServer())) { console.log("✗ server not ready"); process.exitCode = 2; return; }
    await run();
  } catch (e) { console.error("harness error:", e); process.exitCode = 2; }
  finally {
    await cleanup().catch(() => {});
    if (server?.pid) { try { process.kill(-server.pid, "SIGTERM"); } catch { server.kill("SIGTERM"); } }
    console.log(`\n${pass} passed, ${fail} failed`);
    if (fail) process.exitCode = 1;
  }
}
main();
