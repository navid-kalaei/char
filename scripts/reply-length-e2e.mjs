// Reply length, end to end: the picker's value must reach the PROMPT, and the
// prompt must actually bound the reply.
//
//   npm run test:reply-length            free — dry-run only, no model called
//   npm run test:reply-length -- --real  REAL turns, real money (a few cents)
//
// Free mode proves the WIRING: for every step (and Default), PATCH the chat's
// override, dry-run a turn, and assert the composed system prompt carries that
// step's ceiling clause and none of the others. This is the regression guard —
// it is what breaks if the table, the resolver, or the composer wiring drifts.
//
// --real mode is the CALIBRATION BENCHMARK behind the numbers in
// REPLY_LENGTH_CHOICES: N samples at every step against a real reasoning model,
// measuring words per reply. Two pass conditions, both following from "the
// setting is a CEILING, not a target":
//   1. the ceiling HOLDS — no sample materially over its limit, nothing cut
//      mid-sentence;
//   2. the knob MOVES — medians rise monotonically across the steps.
// A reply shorter than its ceiling is not a failure; that is the ceiling working.
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR — never the
// running dev server (CLAUDE.md, "Dev server etiquette").

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { REPLY_LENGTH_CHOICES, replyLengthPhrase } from "../src/lib/prompts/composer.ts";
import { FINAL_MARKER, ERROR_MARKER, NOTICE_MARKER } from "../src/lib/inference/protocol.ts";
// NOTE: `wallet.ts` is imported LAZILY inside run(), never at module scope — it
// builds its pg client at import time, and loadEnvLocal() has not run yet up
// here, so a static import gets a client with no DATABASE_URL and throws with an
// empty message. Same import-order trap as the eval harness's env.ts.

const REAL = process.argv.includes("--real");
const PORT = Number(process.env.E2E_PORT ?? 3189);
const BASE = process.env.CHAR_BASE ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `qa-replylen-${RUN}@local.dev`;
const PASSWORD = "password12345";
// A REASONING model on purpose: hidden thinking is what made the original bug
// invisible (770-847 of ~880 completion tokens), so the benchmark must run on
// the class of model the product actually ships.
// The MANAGED catalog model, not a BYOK id: this instance has
// `managedInferenceEnabled`, which forces every connection onto the catalog at
// read time (readEffectiveSettings), so the managed path IS the product path —
// and it is a reasoning model, which is what made the original bug invisible
// (770-847 of ~880 completion tokens were hidden thinking).
const MODEL = process.env.QA_MODEL ?? "char-deep-0813";
const SOURCE = process.env.QA_SOURCE ?? "char";
/** Managed turns bill a real wallet, so the throwaway user gets a grant first.
 *  Wiped with everything else by wipeTestFootprint. */
const GRANT_MICRO = Number(process.env.QA_GRANT_MICRO ?? 2_000_000); // $2
const SAMPLES = Number(process.env.QA_SAMPLES ?? 3);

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
  if (!s.ok) throw new Error(`sign-in ${s.status}`);
  let cookie = cookiesFrom(s);
  return async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: cookie };
    if (opts.method && opts.method !== "GET") headers.Origin = BASE;
    const r = await fetch(`${BASE}${path}`, { ...opts, headers });
    cookie = cookiesFrom(r, cookie);
    return r;
  };
}
const json = (b) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
const put = (b) => ({ method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
const patch = (b) => ({ method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });

function boot() {
  console.log(`Booting next dev :${PORT} (${REAL ? "REAL inference" : "dry-run only"}, isolated)…`);
  const c = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-replylen",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_PROMPT_INSPECTOR: "1",
      // Dry runs never reach a provider; --real must not fake one.
      CHAR_FAKE_INFERENCE: REAL ? "" : "1",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  globalThis.SERVER_LOG = "";
  c.stdout.on("data", (b) => { globalThis.SERVER_LOG += b; });
  c.stderr.on("data", (b) => { globalThis.SERVER_LOG += b; });
  return c;
}
async function waitForServer(ms = 180000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(`${BASE}/api/auth/get-session`); if (r.status < 500) return true; } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

/** The system prompt as the model will receive it (dry run returns it verbatim). */
async function systemPrompt(f, chatRef, message) {
  const r = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json({ message, dryRun: true }));
  if (!r.ok) throw new Error(`dryRun ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const body = await r.json();
  return (body.messages ?? []).filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
}

/** Provider flakiness is real (an empty 200 = the upstream aborted the stream).
 *  Retried a bounded number of times and COUNTED — a benchmark that silently
 *  re-rolls until it likes the answer is not a measurement. */
let retries = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function realTurnRetrying(f, chatRef, message, attempts = 3) {
  for (let i = 1; ; i++) {
    try {
      return await realTurnOnce(f, chatRef, message);
    } catch (e) {
      if (i >= attempts) throw e;
      retries++;
      console.log(`     ↻ retry ${i}/${attempts - 1}: ${e.message.slice(0, 90)}`);
      await sleep(3000 * i);
    }
  }
}

/** One REAL turn → the canonical reply the server persisted (after FINAL_MARKER). */
async function realTurnOnce(f, chatRef, message) {
  const r = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json({ message }));
  const raw = await r.text();
  if (!r.ok) throw new Error(`turn ${r.status}: ${raw.slice(0, 200)}`);
  if (raw.includes(ERROR_MARKER)) throw new Error(`stream error: ${raw.split(ERROR_MARKER)[1]?.slice(0, 160)}`);
  const after = raw.split(FINAL_MARKER)[1];
  // No FINAL_MARKER means the stream died before the canonical reply — count
  // nothing rather than silently measuring a partial (rule 7: a failed load is
  // its own state, never a quiet zero).
  if (after === undefined) throw new Error(`no FINAL_MARKER in stream (${raw.length}b): ${JSON.stringify(raw.slice(0, 300))}`);
  return after.split(NOTICE_MARKER)[0].trim();
}

const words = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);
const median = (xs) => { const a = [...xs].sort((x, y) => x - y); return a.length % 2 ? a[(a.length - 1) / 2] : Math.round((a[a.length / 2 - 1] + a[a.length / 2]) / 2); };
/** A reply that stops mid-sentence is a TRUNCATION, not an honoured ceiling.
 *  CURLY quotes count: the dialogue convention renders ” and ’, so a straight-
 *  quote-only test called 13 of 18 perfectly-terminated replies truncated. */
const endsCleanly = (s) => /[.!?…"'”’»*)\]}]\s*$/u.test(s.trim());

async function cleanup() {
  const p = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try { await wipeTestFootprint(p, { emailLike: EMAIL }); } finally { await p.end().catch(() => {}); }
}

/** usage_event evidence for this chat: visible = completion − reasoning. */
async function visibleTokens(chatId) {
  const p = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    const { rows } = await p.query(
      `select completion_tokens, coalesce(reasoning_tokens,0) as reasoning, created_at
         from usage_event where chat_id = $1 and kind = 'chat' order by created_at`,
      [chatId]
    );
    return rows.map((r) => ({ visible: r.completion_tokens - r.reasoning, completion: r.completion_tokens, reasoning: r.reasoning }));
  } finally { await p.end().catch(() => {}); }
}

async function run() {
  const f = await signIn(EMAIL, PASSWORD, "QA ReplyLen");
  if (REAL) {
    const me = await (await f("/api/auth/get-session")).json();
    const uid = me?.user?.id;
    if (!uid) throw new Error("no session user id — cannot fund the wallet");
    const { credit } = await import("../src/lib/billing/wallet.ts");
    const { balanceMicro } = await credit({
      userId: uid,
      amountMicro: GRANT_MICRO,
      source: "admin",
      refId: `qa-replylen-${RUN}`,
      meta: { reason: "reply-length calibration benchmark" },
    });
    check(`wallet funded ($${(balanceMicro / 1e6).toFixed(2)})`, balanceMicro >= GRANT_MICRO);
  }
  // Setup is ASSERTED, not assumed: a silently-rejected key or connection PUT
  // sends the turn down the managed path, where it dies on a wallet gate that
  // has nothing to do with reply length (seen once — a 402 that looked like a
  // product bug was a broken fixture).
  const sr = await f("/api/settings", put({ connection: { source: SOURCE, model: MODEL, maxTokens: 0 } }));
  check("connection set", sr.ok, `status ${sr.status}: ${(await sr.clone().text()).slice(0, 200)}`);
  const live = await (await f("/api/settings")).json();
  check(
    `connection really is ${SOURCE}/${MODEL}`,
    live?.settings?.connection?.source === SOURCE && live?.settings?.connection?.model === MODEL,
    JSON.stringify(live?.settings?.connection ?? live).slice(0, 220)
  );

  const form = new FormData();
  form.append("payload", JSON.stringify({
    name: "Mara",
    description: "A warm, talkative guide who describes places in vivid detail and never runs out of things to say.",
    firstMessage: "Welcome to the harbour. What shall we do?",
  }));
  // POST /api/characters answers { ref, cardId, avatarFile } — `ref` is the
  // humane short id every later path takes (§10 A2).
  const created = await (await f("/api/characters", { method: "POST", body: form })).json();
  check("character created", !!created.ref, JSON.stringify(created).slice(0, 160));
  const charRef = created.ref;
  const chatRef = (await (await f(`/api/characters/${encodeURIComponent(charRef)}/chats`, json({}))).json()).chat?.id;
  check("chat opened", !!chatRef);

  // ── 1. WIRING: every step's ceiling reaches the composed prompt ───────────
  console.log("\n1. the picked value reaches the prompt (dry run, free)");
  const allPhrases = REPLY_LENGTH_CHOICES.map((c) => replyLengthPhrase(c.tokens));
  for (const choice of REPLY_LENGTH_CHOICES) {
    const r = await f(`/api/chats/${encodeURIComponent(chatRef)}`, patch({ replyTokens: choice.tokens }));
    const stored = (await r.json()).chat?.replyTokensOverride;
    const sys = await systemPrompt(f, chatRef, "and then?");
    const mine = replyLengthPhrase(choice.tokens);
    const others = allPhrases.filter((p) => p !== mine);
    const label = choice.words > 0 ? `${choice.words} words` : "Max";
    check(`${label}: stored as ${choice.tokens}`, stored === choice.tokens, String(stored));
    check(`${label}: prompt says "Keep replies to ${mine}."`, sys.includes(`Keep replies to ${mine}.`));
    check(`${label}: prompt says nothing else about length`, !others.some((p) => sys.includes(`Keep replies to ${p}.`)));
  }

  // Default (null) must follow the ACCOUNT setting, not a hardcoded fallback.
  await f("/api/settings", put({ connection: { source: "openrouter", model: MODEL, maxTokens: 512 } }));
  await f(`/api/chats/${encodeURIComponent(chatRef)}`, patch({ replyTokens: null }));
  const inherited = await systemPrompt(f, chatRef, "and then?");
  check("Default inherits the account setting (512 → 300 words)", inherited.includes(`Keep replies to ${replyLengthPhrase(512)}.`));

  if (!REAL) {
    console.log("\n(skipping the real-model calibration — pass --real to spend)");
    return;
  }

  // ── 2. CALIBRATION: does the ceiling hold, and does the knob move? ────────
  console.log(`\n2. real turns on ${MODEL} — ${SAMPLES} samples × ${REPLY_LENGTH_CHOICES.length} steps`);
  const PROMPT = "Tell me about this harbour — what you see, who is here, and what happens next.";
  const results = [];
  for (const choice of REPLY_LENGTH_CHOICES) {
    await f(`/api/chats/${encodeURIComponent(chatRef)}`, patch({ replyTokens: choice.tokens }));
    const sample = [];
    for (let i = 0; i < SAMPLES; i++) {
      // A fresh chat per sample so history length never confounds reply length.
      const ref = (await (await f(`/api/characters/${encodeURIComponent(charRef)}/chats`, json({}))).json()).chat?.id;
      await f(`/api/chats/${encodeURIComponent(ref)}`, patch({ replyTokens: choice.tokens }));
      const reply = await realTurnRetrying(f, ref, PROMPT);
      await sleep(1500); // pace the provider — back-to-back turns drew empty streams
      sample.push({ words: words(reply), clean: endsCleanly(reply), reply, ref });
    }
    results.push({ choice, sample });
    const w = sample.map((s) => s.words);
    console.log(`   ${String(choice.words || "Max").padStart(4)} → words ${Math.min(...w)}/${median(w)}/${Math.max(...w)} (min/med/max)`);
  }

  // Real turns cost money: keep the raw samples so a question about them can be
  // re-answered by reading a file instead of by spending again.
  const dump = process.env.QA_DUMP ?? `reply-length-samples-${RUN}.json`;
  writeFileSync(dump, JSON.stringify(results.map(({ choice, sample }) => ({
    words: choice.words, tokens: choice.tokens,
    samples: sample.map((s) => ({ words: s.words, clean: s.clean, reply: s.reply })),
  })), null, 2));
  console.log(`\n   raw samples → ${dump}`);
  console.log("\n   step | ceiling | words min/med/max | ends cleanly");
  for (const { choice, sample } of results) {
    const w = sample.map((s) => s.words);
    console.log(`   ${String(choice.words || "Max").padStart(4)} | ${String(choice.tokens).padStart(5)}t | ${String(Math.min(...w)).padStart(4)}/${String(median(w)).padStart(4)}/${String(Math.max(...w)).padStart(4)} | ${sample.filter((s) => s.clean).length}/${sample.length}`);
  }

  // Pass 1 — the ceiling HOLDS. 10% slack: the model counts words approximately
  // and the token cap already carries matching headroom.
  for (const { choice, sample } of results) {
    if (choice.words === 0) continue;
    const worst = Math.max(...sample.map((s) => s.words));
    check(`≤${choice.words} words: honoured (worst ${worst})`, worst <= choice.words * 1.1, `${worst} > ${Math.round(choice.words * 1.1)}`);
  }
  // Pass 1b — nothing was CUT. A ceiling that truncates is a different bug.
  const cut = results.flatMap(({ sample }) => sample).filter((s) => !s.clean);
  check("no reply ends mid-sentence", cut.length === 0, `${cut.length} truncated`);

  // Pass 2 — the knob MOVES. Medians must rise across the bounded steps.
  const meds = results.filter((r) => r.choice.words > 0).map((r) => median(r.sample.map((s) => s.words)));
  check("medians rise monotonically across the steps", meds.every((m, i) => i === 0 || m >= meds[i - 1]), meds.join(" → "));
  check("the top bounded step writes materially more than the shortest", meds[meds.length - 1] >= meds[0] * 2, meds.join(" → "));

  // The evidence trail the original diagnosis used: visible = completion − reasoning.
  const perChat = await Promise.all(results.flatMap(({ sample }) => sample.map((s) => visibleTokens(s.ref))));
  const visible = perChat.flat().map((r) => r.visible).filter((n) => n > 0);
  if (visible.length) console.log(`\n   visible tokens across all samples: min ${Math.min(...visible)} med ${median(visible)} max ${Math.max(...visible)}`);
  const caps = [...globalThis.SERVER_LOG.matchAll(/cap=(\d+)\/(\d+)\((\w+)\)/g)].map((m) => `${m[1]}/${m[2]}(${m[3]})`);
  if (caps.length) console.log(`   caps sent (visible/provider): ${[...new Set(caps)].join(", ")}`);

  check("provider flakiness stayed low", retries <= results.length, `${retries} retries across ${results.length * SAMPLES} turns`);
  console.log("\n   ── transcript (judge these by eye) ──");
  for (const { choice, sample } of results) {
    console.log(`\n   [≤${choice.words || "Max"} words] ${sample[0].reply.slice(0, 400)}${sample[0].reply.length > 400 ? "…" : ""}`);
  }
}

loadEnvLocal();
const child = boot();
try {
  if (!(await waitForServer())) throw new Error("server never became ready");
  await run();
} catch (e) {
  fail++;
  console.error("\x1b[31m✗\x1b[0m", e.message || e);
  if (process.env.QA_DEBUG) console.error(e.stack);
  if (process.env.QA_DEBUG) console.error(globalThis.SERVER_LOG.slice(-4000));
} finally {
  await cleanup().catch(() => {});
  try { process.kill(-child.pid, "SIGKILL"); } catch {}
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
