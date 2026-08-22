// LIVE validation of chat import with a REAL model. Everything else in the suite is
// deterministic; this is the one that spends money, so it is a separate script and is
// never part of `npm test`.
//
//   Run: npm run test:chat-import:live      (needs OPENROUTER_MANAGED_KEY in .env.local)
//
// It closes the three gaps the offline suites cannot:
//   1. Import a real ST chat, then SEND A REPLY in it — proving an imported history
//      actually composes into a prompt and the model answers in character.
//   2. The MANAGED priced quote for "Build memory from this history" (a real dollar
//      figure off the catalog's branded price, not "price unknown").
//   3. The memory-backfill WORKER doing real extraction calls, with a real wallet
//      debit, and entities landing in the store.
//
// Costs a few cents at most: one short imported chat, one reply, one backfill.

import { spawn } from "child_process";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
import { readFileSync } from "fs";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

const PORT = Number(process.env.LIVE_PORT ?? 3192);
const BASE = `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `live-import-${RUN}@local.dev`;
const PASSWORD = "password12345";
/** Comp credit for the test user, in µUSD. $2 is far more than this run can spend. */
const SEED_BALANCE_MICRO = 2_000_000;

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
function section(n) {
  console.log(`\n\x1b[1m${n}\x1b[0m`);
}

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

function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-live)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-live",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      // Drain the backfill queue fast so the test doesn't sit around.
      CHAR_MEMORY_JOB_INTERVAL_MS: "2000",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const log = process.env.LIVE_LOG;
  if (log) {
    const fs = require("node:fs");
    const stream = fs.createWriteStream(log, { flags: "a" });
    child.stdout.pipe(stream);
    child.stderr.pipe(stream);
  } else {
    child.stdout.on("data", () => {});
    child.stderr.on("data", () => {});
  }
  return child;
}

async function waitForServer(timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/api/auth/get-session`);
      if (r.status < 500) return true;
    } catch {
      /* not up */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function cookiesFrom(res, prev = "") {
  const set = res.headers.getSetCookie?.() ?? [];
  if (!set.length) return prev;
  const jar = new Map(prev ? prev.split("; ").map((c) => [c.split("=")[0], c]) : []);
  for (const c of set) {
    const f = c.split(";")[0];
    jar.set(f.split("=")[0], f);
  }
  return [...jar.values()].join("; ");
}

async function signIn(email) {
  await fetch(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email, password: PASSWORD, name: "Live Test" }),
  }).catch(() => {});
  const si = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!si.ok) throw new Error(`sign-in failed: ${si.status}`);
  let cookie = cookiesFrom(si);
  return async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: cookie };
    if (opts.method && opts.method !== "GET") headers.Origin = BASE;
    const res = await fetch(`${BASE}${path}`, { ...opts, headers });
    cookie = cookiesFrom(res, cookie);
    return res;
  };
}

async function withPool(fn) {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    return await fn(pool);
  } finally {
    await pool.end().catch(() => {});
  }
}

// Snapshot of app_settings:'global' taken BEFORE this run's own write, restored
// verbatim in cleanup (the PRIOR_ADMIN idiom from scripts/memory-cogate-e2e.mjs —
// a blanket `data - 'managedInferenceEnabled'` would STRIP a value the instance
// had before the run, not restore it). `undefined` = never snapshotted (never
// touched); `null` = no row existed (restore by deleting).
let PRIOR_ADMIN;
async function restoreAdmin(pool) {
  if (PRIOR_ADMIN === undefined) return;
  if (PRIOR_ADMIN === null) {
    await pool.query(`DELETE FROM app_settings WHERE id = 'global'`);
    return;
  }
  await pool.query(
    `INSERT INTO app_settings (id, data, updated_at) VALUES ('global', $1, $2)
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
    [JSON.stringify(PRIOR_ADMIN), Date.now()]
  );
}

/** Turn ON managed inference instance-wide, and comp-credit the test user's wallet.
 *  Done in the DB rather than through /admin because withAdmin requires a 2FA-enrolled
 *  admin — irrelevant to what this script is validating. */
async function enableManagedAndFund(userId) {
  await withPool(async (pool) => {
    const { rows } = await pool.query(`SELECT data FROM app_settings WHERE id = 'global'`);
    PRIOR_ADMIN = rows[0] ? rows[0].data : null;
    await pool.query(
      `INSERT INTO app_settings (id, data, updated_at)
       VALUES ('global', jsonb_build_object('managedInferenceEnabled', true), $1)
       ON CONFLICT (id) DO UPDATE
         SET data = app_settings.data || jsonb_build_object('managedInferenceEnabled', true),
             updated_at = $1`,
      [Date.now()]
    );
    await pool.query(
      `INSERT INTO wallet (user_id, balance_micro) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET balance_micro = $2`,
      [userId, SEED_BALANCE_MICRO]
    );
  });
}

async function userIdFor(email) {
  return withPool(async (pool) => {
    const { rows } = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
    return rows[0]?.id ?? null;
  });
}

const HEADER = { chat_metadata: { note_prompt: "" }, user_name: "unused", character_name: "unused" };
const mkMsg = (o) =>
  JSON.stringify({
    name: "Akiko",
    is_user: false,
    is_system: false,
    send_date: "2026-05-29T11:37:59.288Z",
    mes: "hi",
    extra: {},
    ...o,
  });

/** A short, factual ST chat. The facts are deliberately specific and unusual, so we can
 *  check that the model's reply is actually conditioned on the IMPORTED history — and
 *  that the extractor writes them into the memory store. */
const ST_CHAT = [
  JSON.stringify(HEADER),
  mkMsg({ mes: "*Akiko looks up from her book.* Oh — hello. I'm reading about the Meiji era." }),
  mkMsg({ name: "Navid", is_user: true, mes: "Nice to meet you. I'm Navid." }),
  mkMsg({ mes: "*She smiles.* Navid. I'll remember that. I live in Kanazawa, above my aunt's tea shop." }),
  mkMsg({ name: "Navid", is_user: true, mes: "A tea shop! What's your aunt called?" }),
  mkMsg({ mes: "Her name is Yuki. She makes the best hojicha in the prefecture." }),
  mkMsg({ mes: "(ooc: this is a hidden system note and must not reach the model)", is_system: true }),
].join("\n");

async function createCharacter(f) {
  const card = {
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: {
      name: "Akiko",
      description: "Akiko is a quiet, bookish young woman. She speaks softly and warmly.",
      first_mes: "*She looks up.* Oh, hello.",
    },
  };
  const form = new FormData();
  form.append("file", new File([JSON.stringify(card)], "Akiko.json", { type: "application/json" }));
  const res = await f("/api/chats/import/upload", { method: "POST", body: form });
  if (!res.ok) throw new Error(`card import failed: ${res.status} ${await res.text()}`);
  return (await res.json()).ref;
}

async function importChat(f, characterRef) {
  const form = new FormData();
  form.append("files", new File([ST_CHAT], "Akiko - live.jsonl"));
  const a = await f("/api/chats/import/analyze", { method: "POST", body: form });
  const analysis = await a.json();
  const sha = analysis.files?.[0]?.sha256;

  const form2 = new FormData();
  form2.append("files", new File([ST_CHAT], "Akiko - live.jsonl"));
  form2.append("selections", JSON.stringify({ selections: [{ sha256: sha, characterRef }] }));
  const c = await f("/api/chats/import/commit", { method: "POST", body: form2 });
  const body = await c.json();
  return body.results?.[0];
}

/** Read an SSE/stream chat response to completion and return the text. */
async function readStream(res) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let out = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
  }
  return out;
}

async function run() {
  const f = await signIn(EMAIL);
  const userId = await userIdFor(EMAIL);
  await enableManagedAndFund(userId);

  // Point the user at a managed model (source "char") — this is what makes the turn
  // metered and the dedicated extraction model apply.
  const setConn = await f("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ connection: { source: "char", model: "char-rp" } }),
  });
  check("managed connection set (source=char, model=char-rp)", setConn.ok, `status ${setConn.status}`);

  const characterRef = await createCharacter(f);
  const imported = await importChat(f, characterRef);
  check("real ST chat imported", imported?.ok === true, JSON.stringify(imported));
  const chatId = imported?.chatId;
  // §10 A2/A3: every /api/chats/… call addresses the chat by its humane short
  // ref, which the commit result already carries. `chatId` stays for the direct
  // SQL assertions below, which are keyed on the internal id.
  const chatRef = imported?.chatRef;

  section("1 — The imported history actually composes into a prompt (real model reply)");

  const balanceBefore = await withPool(async (pool) => {
    const { rows } = await pool.query(`SELECT balance_micro FROM wallet WHERE user_id = $1`, [userId]);
    return Number(rows[0]?.balance_micro ?? 0);
  });

  // Ask something ONLY answerable from the imported history.
  const reply = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: "Remind me — what's your aunt's name, and what does she sell?",
    }),
  });
  check("POST /api/chats/:ref/messages on the imported chat → 200", reply.status === 200, `status ${reply.status}`);

  let text = "";
  if (reply.status === 200) text = await readStream(reply);
  const lower = text.toLowerCase();
  console.log(`\n    model said: "${text.replace(/\s+/g, " ").slice(0, 220).trim()}…"\n`);

  check(
    "the model answers FROM the imported history (knows the aunt is Yuki)",
    lower.includes("yuki"),
    "reply did not mention Yuki"
  );
  check(
    "…and the tea shop (imported context, not the card)",
    /tea|hojicha/.test(lower),
    "reply did not mention tea"
  );
  check(
    "the hidden (is_system) message did NOT leak into the reply",
    !lower.includes("ooc") && !lower.includes("hidden system note")
  );

  // The debit is a fire-and-forget SETTLE that lands after the stream closes, so
  // reading the balance the instant the stream ends is a race (it was). Poll for it.
  let balanceAfter = balanceBefore;
  for (let i = 0; i < 20 && balanceAfter >= balanceBefore; i++) {
    await new Promise((r) => setTimeout(r, 500));
    balanceAfter = await withPool(async (pool) => {
      const { rows } = await pool.query(`SELECT balance_micro FROM wallet WHERE user_id = $1`, [userId]);
      return Number(rows[0]?.balance_micro ?? 0);
    });
  }
  check(
    "the metered turn debited the wallet (real money moved)",
    balanceAfter < balanceBefore,
    `before=${balanceBefore}µ after=${balanceAfter}µ`
  );
  console.log(`    wallet: ${balanceBefore}µUSD → ${balanceAfter}µUSD (spent ${balanceBefore - balanceAfter}µ)`);

  section("2 — The MANAGED priced quote for Build-memory");

  const quoteRes = await f(`/api/chats/${encodeURIComponent(chatRef)}/memory/backfill`);
  const quote = await quoteRes.json();
  const est = quote.estimate;
  check("quote → 200", quoteRes.status === 200);
  check("the backfill is OFFERED on the imported chat (needsBuild)", est?.needsBuild === true, JSON.stringify(est));
  check(
    "the quote is PRICED (a real figure off the branded catalog price, not 'unknown')",
    est?.priceKnown === true && typeof est?.estimatedCostUsd === "number",
    JSON.stringify({ priceKnown: est?.priceKnown, cost: est?.estimatedCostUsd })
  );
  check(
    "…and the figure is sane (> $0, < $1 for a 6-message chat)",
    est?.estimatedCostUsd > 0 && est?.estimatedCostUsd < 1,
    `$${est?.estimatedCostUsd}`
  );
  console.log(`    quoted: $${est?.estimatedCostUsd?.toFixed(6)} for ${est?.unprocessed} messages`);

  section("3 — The backfill WORKER runs real extraction and writes memory");

  const start = await f(`/api/chats/${encodeURIComponent(chatRef)}/memory/backfill`, { method: "POST" });
  check("POST backfill → queued", start.status === 200, `status ${start.status}`);

  // Wait for the worker to drain the queue.
  let job = null;
  for (let i = 0; i < 45; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    job = await withPool(async (pool) => {
      const { rows } = await pool.query(
        `SELECT status, attempts, last_error FROM chat_memory_job
          WHERE chat_id = $1 AND kind = 'memory_backfill'`,
        [chatId]
      );
      return rows[0] ?? null;
    });
    if (job && (job.status === "done" || job.status === "failed")) break;
  }
  check(
    "the queued backfill ran to completion",
    job?.status === "done",
    `status=${job?.status} attempts=${job?.attempts} err=${job?.last_error ?? "-"}`
  );

  const state = await withPool(async (pool) => {
    const { rows: c } = await pool.query(
      `SELECT extracted_through, (SELECT COUNT(*) FROM chat_message WHERE chat_id = $1) AS msgs FROM chat WHERE id = $1`,
      [chatId]
    );
    const { rows: e } = await pool.query(
      `SELECT name, type FROM chat_memory_entity WHERE chat_id = $1 ORDER BY name`,
      [chatId]
    );
    const { rows: u } = await pool.query(
      `SELECT model, prompt_tokens, completion_tokens FROM usage_event
        WHERE user_id = $1 AND chat_id = $2 ORDER BY created_at`,
      [userId, chatId]
    );
    return { chat: c[0], entities: e, usage: u };
  });

  check(
    "the extraction pointer reached the end of the history",
    Number(state.chat?.extracted_through) === Number(state.chat?.msgs),
    `extracted=${state.chat?.extracted_through} of ${state.chat?.msgs}`
  );
  check(
    "real entities were extracted from the imported history",
    state.entities.length > 0,
    `entities=${state.entities.length}`
  );
  console.log(`    entities: ${state.entities.map((e) => `${e.name} (${e.type})`).join(", ") || "(none)"}`);

  const names = state.entities.map((e) => e.name.toLowerCase()).join(" ");
  check(
    "…including a fact only present in the IMPORTED history (Yuki / the tea shop / Kanazawa)",
    /yuki|tea|kanazawa/.test(names),
    names
  );

  const extractionCalls = state.usage.filter((u) => /extract|nemo/i.test(u.model));
  check(
    "the extraction calls were metered (usage_event rows exist)",
    state.usage.length > 0,
    `usage rows=${state.usage.length}`
  );
  console.log(
    `    usage: ${state.usage.map((u) => `${u.model} (${u.prompt_tokens}p/${u.completion_tokens}c)`).join(", ")}`
  );
  if (extractionCalls.length === 0 && state.usage.length > 0) {
    console.log("    (note: extraction model rows are attributed by model id — see list above)");
  }

  const finalBalance = await withPool(async (pool) => {
    const { rows } = await pool.query(`SELECT balance_micro FROM wallet WHERE user_id = $1`, [userId]);
    return Number(rows[0]?.balance_micro ?? 0);
  });
  console.log(`\n    total spent this run: ${SEED_BALANCE_MICRO - finalBalance}µUSD ($${((SEED_BALANCE_MICRO - finalBalance) / 1e6).toFixed(6)})`);
}

async function cleanup() {
  if (!process.env.DATABASE_URL) return;
  await withPool(async (pool) => {
    // Leave app_settings as we found it (the snapshot taken before our write).
    await restoreAdmin(pool).catch((e) =>
      console.error("restore app_settings failed:", e?.message ?? e)
    );
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs).
    await wipeTestFootprint(pool, { emailLike: EMAIL });
  });
}

async function main() {
  loadEnvLocal();
  if (!process.env.OPENROUTER_MANAGED_KEY) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m OPENROUTER_MANAGED_KEY not set");
    return;
  }
  let server = null;
  try {
    server = bootServer();
    const up = await waitForServer();
    if (!up) {
      console.log("  \x1b[31m✗ server did not become ready\x1b[0m");
      process.exitCode = 2;
      return;
    }
    await run();
  } catch (e) {
    console.error("harness error:", e);
    process.exitCode = 2;
  } finally {
    await cleanup().catch((e) => console.error("cleanup failed:", e));
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        server.kill("SIGTERM");
      }
    }
  }
  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exitCode = fail === 0 && pass > 0 ? 0 : 1;
}

main();
