// Concern 6 — route-level co-gate, end-to-end over the real /api/chat route.
//
//   npm run test:memory:cogate
//
// Scenario R (test:memory) covers the cadence predicate, the extractor gate, and
// combined-bills-once at the LIB layer. What it can't cover is the WIRING in
// src/app/api/chat/route.ts: that a real HTTP turn (a) doesn't fire the extractor
// off-boundary, and (b) with memoryCombinedPass ON, skips the pre-compose
// summariser and lets the single combined pass own the summary. This drives those
// two things through the actual route.
//
// Zero money: boots an isolated `next dev` with CHAR_FAKE_INFERENCE (the reply is
// faked) AND CHAR_FAKE_EXTRACTION set to a canned COMBINED object — that extraction
// seam short-circuits BEFORE any provider call for BOTH managed and BYOK, so a BYOK
// connection needs no real key and spends nothing. (The two-call summariser path is
// already exercised with real inference by scripts/context-budget-e2e.mjs, so we
// don't re-prove it here.) Reads chat/usage state straight from Postgres.
//
// A note on the fake seam: CHAR_FAKE_EXTRACTION is one canned object for the whole
// process. The combined JSON `{summary, status, entities}` doubles as a plain
// extraction fixture (the non-combined parser just ignores the extra `summary`
// key), so ONE boot serves both checks; combined mode is toggled mid-run, not by
// a reboot.
//
// How the flag is toggled — and why NOT via PUT /api/settings: `memoryCombinedPass`
// is an ADMIN_SETTING_KEY (settings.ts), i.e. an INSTANCE-wide knob stored in the
// `app_settings` singleton doc. A non-admin PUT has it stripped, and even a stored
// per-user value is overridden at read time by readEffectiveSettings. So this test
// writes the admin doc directly over SQL (the same doc writeAdminSettings owns) and
// RESTORES the prior value on cleanup. Driving it through the per-user PUT is what
// silently made this suite stop exercising combined mode at all.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

const PORT = Number(process.env.E2E_PORT ?? 3196);
const BASE = process.env.CHAR_BASE ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `qa-cogate-${RUN}@local.dev`;
const PASSWORD = "password12345";
const MARK = "COGATE_SUMMARY_MARKER";
// One canned COMBINED object: summary + status + one entity. Used verbatim for
// every extraction call this process makes (managed or BYOK).
const FAKE_COMBINED = JSON.stringify({
  summary: `${MARK}: the party reached the ford and regrouped.`,
  status: "ok",
  entities: [{ type: "character", name: "CogateScout", state: "arrived at the ford" }],
});

let pass = 0, fail = 0;
const check = (n, c, d = "") => { c ? (pass++, console.log(`  \x1b[32m✓\x1b[0m ${n}`)) : (fail++, console.log(`  \x1b[31m✗ ${n}\x1b[0m${d ? ` — ${d}` : ""}`)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
const putSettings = (f, patch) => f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
// Drive one turn and wait for the fire-and-forget post-reply memory tail to settle.
// §10 A3: a turn is a message posted into ONE chat, addressed by its short ref.
async function turn(f, chatRef, message) { const r = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json({ message })); await r.text().catch(() => {}); await sleep(1200); return r.status; }

function boot() {
  console.log(`Booting next dev :${PORT} (faked inference + faked extraction, isolated)…`);
  const c = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: { ...process.env, NEXT_DIST_DIR: ".next-cogate", PORT: String(PORT), TURNSTILE_SECRET_KEY: "", NEXT_PUBLIC_TURNSTILE_SITE_KEY: "", AUTH_DISABLE_RATELIMIT: "1", CHAR_FAKE_INFERENCE: "1", CHAR_FAKE_EXTRACTION: FAKE_COMBINED },
    detached: true, stdio: ["ignore", "pipe", "pipe"],
  });
  globalThis.SERVER_LOG = "";
  c.stdout.on("data", (b) => { globalThis.SERVER_LOG += b; }); c.stderr.on("data", (b) => { globalThis.SERVER_LOG += b; });
  return c;
}
async function waitForServer(ms = 180000) { const end = Date.now() + ms; while (Date.now() < end) { try { const r = await fetch(`${BASE}/api/auth/get-session`); if (r.status < 500) return true; } catch {} await sleep(1000); } return false; }

const pool = () => new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
async function userId(p) { const { rows } = await p.query(`SELECT id FROM "user" WHERE email=$1`, [EMAIL]); return rows[0]?.id; }
async function chatRow(p, uid) { const { rows } = await p.query(`SELECT id, extracted_through, summarised_through, summary FROM chat WHERE user_id=$1 ORDER BY updated_at DESC LIMIT 1`, [uid]); return rows[0]; }
async function msgCount(p, chatId) { const { rows } = await p.query(`SELECT count(*)::int n FROM chat_message WHERE chat_id=$1`, [chatId]); return rows[0]?.n ?? 0; }
async function usageCount(p, uid, kind) { const { rows } = await p.query(`SELECT count(*)::int AS n FROM usage_event WHERE user_id=$1 AND kind=$2`, [uid, kind]); return rows[0]?.n ?? 0; }

// ── The instance-wide admin doc (app_settings:"global") ──────────────────────
// memoryCombinedPass lives here, not in per-user settings (see the header note).
// Snapshot it before we touch it, restore it in cleanup — this is a SHARED
// singleton, so a leaked `true` would flip the combined pass on for the whole dev
// instance. `undefined` = no row existed (restore by deleting).
let PRIOR_ADMIN;
async function snapshotAdmin(p) {
  const { rows } = await p.query(`SELECT data FROM app_settings WHERE id='global'`);
  PRIOR_ADMIN = rows[0] ? rows[0].data : null;
}
/** Set memoryCombinedPass instance-wide, preserving every other admin key. */
async function setCombinedPass(p, on) {
  const { rows } = await p.query(`SELECT data FROM app_settings WHERE id='global'`);
  const next = { ...(rows[0]?.data ?? {}), memoryCombinedPass: on };
  await p.query(
    `INSERT INTO app_settings (id, data, updated_at) VALUES ('global', $1, $2)
     ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=EXCLUDED.updated_at`,
    [JSON.stringify(next), Date.now()]
  );
}
async function restoreAdmin(p) {
  if (PRIOR_ADMIN === undefined) return; // never snapshotted → never touched
  if (PRIOR_ADMIN === null) { await p.query(`DELETE FROM app_settings WHERE id='global'`); return; }
  await p.query(
    `INSERT INTO app_settings (id, data, updated_at) VALUES ('global', $1, $2)
     ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=EXCLUDED.updated_at`,
    [JSON.stringify(PRIOR_ADMIN), Date.now()]
  );
}

async function cleanup() {
  const p = pool();
  try { await restoreAdmin(p).catch(() => {});
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs) — orders
    // character_lineage_history before character_lineage, which the old
    // hand-rolled list didn't (the FK failure was swallowed).
    await wipeTestFootprint(p, { emailLike: EMAIL });
  } finally { await p.end().catch(() => {}); }
}

const FILLER = "Tell me more — describe the place, the weather, the people, and what we do next in vivid detail. ";

async function run() {
  const f = await signIn(EMAIL, PASSWORD, "QA Cogate");
  // BYOK connection: a dummy key is fine — CHAR_FAKE_INFERENCE fakes the reply and
  // CHAR_FAKE_EXTRACTION fakes extraction, so no real provider call is ever made.
  await f("/api/connection/key", json({ source: "openrouter", value: "sk-or-v1-cogate-dummy-key", label: "QA" }));
  const p = pool();
  await snapshotAdmin(p);
  const uid = await userId(p);
  check("signed up + resolved user id", !!uid);

  const form = new FormData();
  form.append("payload", JSON.stringify({ name: "Mara", description: "A guide who remembers.", firstMessage: "Welcome. What shall we do?" }));
  const createdChar = await (await f("/api/characters", { method: "POST", body: form })).json();
  const id = createdChar.characterId;
  const chatRef = (
    await (await f(`/api/characters/${encodeURIComponent(createdChar.shortId)}/chats`, json({}))).json()
  ).chat?.shortId;
  check("character created", !!id);

  // ── Check 1 — cadence gate through the route, tested via the setting itself ──
  // (a turn stores 2 messages — the greeting isn't one — so exact message-count
  // boundaries are brittle; toggle the cadence instead.) With a very high everyN a
  // turn must NOT extract; drop it to 1 and the next turn must.
  await setCombinedPass(p, false); // instance-wide: the two-call path for check 1
  await putSettings(f, { connection: { source: "openrouter", model: "openai/gpt-4o-mini" }, memoryEnabled: true, summaryEnabled: true, memoryExtractionEveryNTurns: 50 });
  await turn(f, chatRef, "We set out from the village at dawn.");
  let c = await chatRow(p, uid);
  check("CADENCE: below everyN the extractor is a no-op (pointer held at 0)", Number(c?.extracted_through) === 0, `extracted_through=${c?.extracted_through}`);
  check("CADENCE: below everyN no extraction usage row", (await usageCount(p, uid, "extraction")) === 0);

  await putSettings(f, { memoryExtractionEveryNTurns: 1 }); // partial patch — connection preserved
  await turn(f, chatRef, "We follow the river north and make camp.");
  c = await chatRow(p, uid);
  check("CADENCE: at the boundary the extractor runs (pointer advances)", Number(c?.extracted_through) > 0, `extracted_through=${c?.extracted_through}`);
  check("CADENCE: the boundary produced an extraction usage row", (await usageCount(p, uid, "extraction")) >= 1);
  check("CADENCE: the faked extraction wrote its entity", await (async () => { const { rows } = await p.query(`SELECT count(*)::int n FROM chat_memory_entity WHERE chat_id=$1 AND name='CogateScout'`, [c.id]); return (rows[0]?.n ?? 0) >= 1; })());

  // ── Check 2 — combined pass owns the summary: no separate summary call, one bill ──
  // Flip memoryCombinedPass ON + a small context so the summariser boundary
  // (keepFrom) is > 0. contextWindowOverride only applies to an UNDETECTABLE model
  // (a detected model like gpt-4o-mini ignores it and keeps its 128k budget, so
  // nothing ages out), hence the private model id + maxTokens cap. Drive longish
  // turns: the route must skip the pre-compose summariser and let the single
  // combined pass write the summary — so a summary appears but ZERO usage rows of
  // kind 'summary' ever exist (the summariser was never called).
  await setCombinedPass(p, true); // instance-wide (admin key) — a per-user PUT would be dropped
  await putSettings(f, { connection: { source: "openrouter", model: "myco/private-llm-cogate", contextWindowOverride: 1200, maxTokens: 256 }, memoryEnabled: true, summaryEnabled: true, memoryExtractionEveryNTurns: 1 });
  for (let i = 0; i < 12; i++) await turn(f, chatRef, `${FILLER.repeat(3)}(${i})`);
  await sleep(800);
  c = await chatRow(p, uid);
  console.log(`[dbg] after check2: msgs=${await msgCount(p, c.id)} extracted=${c?.extracted_through} summarised=${c?.summarised_through} summaryLen=${(c?.summary ?? "").length} extractionRows=${await usageCount(p, uid, "extraction")} summaryRows=${await usageCount(p, uid, "summary")}`);
  check("COMBINED: the combined pass persisted a summary", (c?.summary ?? "").includes(MARK), `summary="${(c?.summary ?? "").slice(0, 60)}"`);
  check("COMBINED: summarisedThrough advanced (verbatim-tail boundary)", Number(c?.summarised_through) > 0, `summarised_through=${c?.summarised_through}`);
  // §11.23 — the combined summary rides on the EXTRACTION call, so it can only cover
  // messages that call read: up to `extracted_through`. The pointer must never claim
  // more than the model was given (deterministically proven under a forced chunk
  // deferral by test:memory scenario R.6; asserted here as the route-level invariant).
  check("COMBINED: summarisedThrough never advances past the text the model read (≤ extractedThrough)", Number(c?.summarised_through) <= Number(c?.extracted_through), `summarised=${c?.summarised_through} extracted=${c?.extracted_through}`);
  check("COMBINED: the extractor kept billing (≥1 extraction usage row)", (await usageCount(p, uid, "extraction")) >= 1);
  check("COMBINED: the pre-compose summariser was SKIPPED — ZERO summary usage rows", (await usageCount(p, uid, "summary")) === 0, `summary rows=${await usageCount(p, uid, "summary")}`);

  await p.end().catch(() => {});
}

async function main() {
  loadEnvLocal();
  if (!process.env.DATABASE_URL) { console.log("⊘ no DATABASE_URL"); return; }
  let server = null;
  try { server = boot(); if (!(await waitForServer())) { console.log("✗ server not ready\n" + (globalThis.SERVER_LOG ?? "").slice(-1500)); process.exitCode = 2; return; } await run(); }
  catch (e) { console.error("harness error:", e); console.error((globalThis.SERVER_LOG ?? "").slice(-1500)); process.exitCode = 2; }
  finally { await cleanup().catch(() => {}); if (server?.pid) { try { process.kill(-server.pid, "SIGTERM"); } catch { server.kill("SIGTERM"); } } console.log(`\n${pass} passed, ${fail} failed`); if (fail) process.exitCode = 1; }
}
main();
