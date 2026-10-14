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
//
// Check 3 — billing audit F5, the memory wallet gate. The manual memory routes
// (`/memory/extract`, `/memory/backfill`) and the pre-compose summariser must refuse
// a MANAGED user at or below $0 (402, and no usage/ledger row), keep working for a
// funded one, sit in the `memory_manual` rate bucket (429), and never gate BYOK.
// Managed turns run on a temp FILE catalog (CHAR_CATALOG_SOURCE=file) whose one
// model has a tiny context window, so the summariser genuinely fires — the dev
// catalog's 100k+ windows would make "no summary row" pass vacuously. The
// instance-wide `managedInferenceEnabled` is forced OFF for the whole run (restored
// after): ON, readEffectiveSettings flips every BYOK connection onto the catalog
// default, and every BYOK case — checks 1 and 2 included — would silently run managed.

import { spawn } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

const PORT = Number(process.env.E2E_PORT ?? 3196);
const BASE = process.env.CHAR_BASE ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `qa-cogate-${RUN}@local.dev`;
// Check 3's extra users share the prefix so ONE wipe pattern sweeps them all.
const EMAIL_LIKE = `qa-cogate-${RUN}%@local.dev`;
const F5_MODEL = "char-cogate-tiny";
const CATALOG_PATH = path.join(os.tmpdir(), `char-models-cogate-${process.pid}.yaml`);
// One managed model, small window (as check 2's BYOK override) so history ages out.
const CATALOG_YAML = `
credentials:
  or-primary:
    provider: openrouter
    apiKey: sk-or-test
defaultModelId: ${F5_MODEL}
catalog:
  - id: ${F5_MODEL}
    name: Cogate Tiny
    description: Small-window fixture model.
    contextWindow: 1200
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: or-primary, model: openai/gpt-4o-mini, priority: 1 }
`;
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
  writeFileSync(CATALOG_PATH, CATALOG_YAML, "utf-8");
  const c = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: { ...process.env, NEXT_DIST_DIR: ".next-cogate", PORT: String(PORT), TURNSTILE_SECRET_KEY: "", NEXT_PUBLIC_TURNSTILE_SITE_KEY: "", AUTH_DISABLE_RATELIMIT: "1", CHAR_FAKE_INFERENCE: "1", CHAR_FAKE_EXTRACTION: FAKE_COMBINED, CHAR_CATALOG_SOURCE: "file", CHAR_MODELS_CONFIG: CATALOG_PATH },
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
/** Set admin keys instance-wide, preserving every other admin key. */
async function setAdmin(p, patch) {
  const { rows } = await p.query(`SELECT data FROM app_settings WHERE id='global'`);
  const next = { ...(rows[0]?.data ?? {}), ...patch };
  await p.query(
    `INSERT INTO app_settings (id, data, updated_at) VALUES ('global', $1, $2)
     ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=EXCLUDED.updated_at`,
    [JSON.stringify(next), Date.now()]
  );
}
const setCombinedPass = (p, on) => setAdmin(p, { memoryCombinedPass: on });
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
    await wipeTestFootprint(p, { emailLike: EMAIL_LIKE });
  } finally { await p.end().catch(() => {}); rmSync(CATALOG_PATH, { force: true }); }
}


// ── Check 3 helpers (F5) ─────────────────────────────────────────────────────
/** Pin a user's wallet to `micro` (µUSD) with a matching ledger row, so
 *  ledger == balance holds for the residue/invariant sweeps. */
async function setBalance(p, uid, micro) {
  const { rows } = await p.query(`SELECT balance_micro FROM wallet WHERE user_id=$1`, [uid]);
  const prev = Number(rows[0]?.balance_micro ?? 0);
  await p.query(
    `INSERT INTO wallet (user_id, balance_micro) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET balance_micro=EXCLUDED.balance_micro, updated_at=now()`,
    [uid, micro]
  );
  await p.query(
    `INSERT INTO wallet_ledger (id, user_id, kind, amount_micro, balance_after_micro, source, meta)
     VALUES (gen_random_uuid(), $1, 'adjustment', $2, $3, 'test', '{"note":"cogate F5 fixture"}')`,
    [uid, micro - prev, micro]
  );
}
async function memoryRows(p, uid) {
  const { rows } = await p.query(`SELECT count(*)::int n FROM usage_event WHERE user_id=$1 AND kind IN ('summary','extraction')`, [uid]);
  return rows[0]?.n ?? 0;
}
async function debitRows(p, uid, source) {
  const { rows } = await p.query(`SELECT count(*)::int n FROM wallet_ledger WHERE user_id=$1 AND kind='debit' AND source=$2`, [uid, source]);
  return rows[0]?.n ?? 0;
}
async function anyDebits(p, uid) {
  const { rows } = await p.query(`SELECT count(*)::int n FROM wallet_ledger WHERE user_id=$1 AND kind='debit'`, [uid]);
  return rows[0]?.n ?? 0;
}
/** A signed-in user with one chat; resolves its id + the chat's ref and row id. */
async function f5User(p, tag, connection) {
  const email = `qa-cogate-${RUN}-${tag}@local.dev`;
  const f = await signIn(email, PASSWORD, `QA ${tag}`);
  const { rows } = await p.query(`SELECT id FROM "user" WHERE email=$1`, [email]);
  const uid = rows[0]?.id;
  if (connection.source !== "char") await f("/api/connection/key", json({ source: connection.source, value: "sk-or-v1-cogate-dummy-key", label: "QA" }));
  await putSettings(f, { connection: { ...connection, maxTokens: 256 }, memoryEnabled: true, summaryEnabled: true, memoryExtractionEveryNTurns: 1 });
  const form = new FormData();
  form.append("payload", JSON.stringify({ name: `F5 ${tag}`, description: "A guide who remembers.", firstMessage: "Welcome." }));
  const created = await (await f("/api/characters", { method: "POST", body: form })).json();
  const chatRef = (await (await f(`/api/characters/${encodeURIComponent(created.ref)}/chats`, json({}))).json()).chat?.id;
  const chat = await chatRow(p, uid);
  return { f, uid, chatRef, chatId: chat?.id };
}
const extract = (f, ref) => f(`/api/chats/${encodeURIComponent(ref)}/memory/extract`, { method: "POST" });
const backfill = (f, ref) => f(`/api/chats/${encodeURIComponent(ref)}/memory/backfill`, json({}));
/** Wait (bounded) for a queued backfill to drain, so cleanup never races the runner. */
async function drainJobs(p, uid, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const { rows } = await p.query(`SELECT count(*)::int n FROM chat_memory_job WHERE user_id=$1 AND status IN ('queued','running')`, [uid]);
    if ((rows[0]?.n ?? 0) === 0) return;
    await sleep(1000);
  }
}

const FILLER = "Tell me more — describe the place, the weather, the people, and what we do next in vivid detail. ";

async function run() {
  const f = await signIn(EMAIL, PASSWORD, "QA Cogate");
  // BYOK connection: a dummy key is fine — CHAR_FAKE_INFERENCE fakes the reply and
  // CHAR_FAKE_EXTRACTION fakes extraction, so no real provider call is ever made.
  await f("/api/connection/key", json({ source: "openrouter", value: "sk-or-v1-cogate-dummy-key", label: "QA" }));
  const p = pool();
  await snapshotAdmin(p);
  // ON, managedInferenceEnabled flips every BYOK connection onto the catalog
  // default at read time (readEffectiveSettings) — this suite's BYOK user would run
  // managed at $0 and 402 every turn. Off for the whole run; restored in cleanup.
  await setAdmin(p, { managedInferenceEnabled: false });
  const uid = await userId(p);
  check("signed up + resolved user id", !!uid);

  const form = new FormData();
  form.append("payload", JSON.stringify({ name: "Mara", description: "A guide who remembers.", firstMessage: "Welcome. What shall we do?" }));
  const createdChar = await (await f("/api/characters", { method: "POST", body: form })).json();
  // The create response is { ref, cardId, avatarFile } (URL-redesign wire shape).
  const id = createdChar.cardId;
  const chatRef = (
    await (await f(`/api/characters/${encodeURIComponent(createdChar.ref)}/chats`, json({}))).json()
  ).chat?.id;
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

  // ── Check 3 — billing audit F5: the memory wallet gate ──────────────────────
  // Combined OFF so the pre-compose summariser is the one under test
  // (managedInferenceEnabled is already off for the run — see run()'s top).
  await setCombinedPass(p, false);
  const MANAGED = { source: "char", model: F5_MODEL };
  const BYOK = { source: "openrouter", model: "myco/private-llm-cogate", contextWindowOverride: 1200 };
  const LONG = FILLER.repeat(8);

  // 3a. Send path, managed at $0: every turn 402s, the user's message is still
  // appended (unchanged behaviour), and the summariser never runs or debits.
  const broke = await f5User(p, "broke", MANAGED);
  await setBalance(p, broke.uid, 0);
  const brokeStatuses = [];
  for (let i = 0; i < 8; i++) brokeStatuses.push(await turn(broke.f, broke.chatRef, `${LONG}(${i})`));
  check("F5 SEND: managed $0 → every turn 402s", brokeStatuses.every((s) => s === 402), `statuses=${brokeStatuses.join(",")}`);
  check("F5 SEND: the 402'd messages still appended (history grows)", (await msgCount(p, broke.chatId)) >= 8, `msgs=${await msgCount(p, broke.chatId)}`);
  check("F5 SEND: managed $0 → NO summary/extraction usage row", (await memoryRows(p, broke.uid)) === 0, `rows=${await memoryRows(p, broke.uid)}`);
  check("F5 SEND: managed $0 → NO wallet debit", (await anyDebits(p, broke.uid)) === 0, `debits=${await anyDebits(p, broke.uid)}`);

  // 3b. Manual routes, managed at $0 and below: 402, nothing written. The chat has
  // history now (3a's appended messages), so backfill reaches the gate rather than
  // answering "nothing to do".
  const ex0 = await extract(broke.f, broke.chatRef);
  const bf0 = await backfill(broke.f, broke.chatRef);
  check("F5 MANUAL: extract at $0 → 402", ex0.status === 402, `status ${ex0.status}`);
  check("F5 MANUAL: backfill at $0 → 402", bf0.status === 402, `status ${bf0.status}`);
  check("F5 MANUAL: the 402 carries code insufficient_credit", (await ex0.json().catch(() => ({}))).code === "insufficient_credit");
  await setBalance(p, broke.uid, -1000);
  const exNeg = await extract(broke.f, broke.chatRef);
  const bfNeg = await backfill(broke.f, broke.chatRef);
  check("F5 MANUAL: extract at a negative balance → 402", exNeg.status === 402, `status ${exNeg.status}`);
  check("F5 MANUAL: backfill at a negative balance → 402", bfNeg.status === 402, `status ${bfNeg.status}`);
  check("F5 MANUAL: no usage row and no debit after the refusals", (await memoryRows(p, broke.uid)) === 0 && (await anyDebits(p, broke.uid)) === 0);
  const { rows: jobRows } = await p.query(`SELECT count(*)::int n FROM chat_memory_job WHERE user_id=$1`, [broke.uid]);
  check("F5 MANUAL: a refused backfill queues no job", (jobRows[0]?.n ?? 0) === 0);

  // 3c. Funded managed user: the send path still summarises and debits, and the
  // manual routes still run.
  const funded = await f5User(p, "funded", MANAGED);
  await setBalance(p, funded.uid, 5_000_000);
  const fundedStatuses = [];
  for (let i = 0; i < 8; i++) fundedStatuses.push(await turn(funded.f, funded.chatRef, `${LONG}(${i})`));
  await sleep(800);
  check("F5 SEND: funded managed turns → 200", fundedStatuses.every((s) => s === 200), `statuses=${fundedStatuses.join(",")}`);
  const fc = await chatRow(p, funded.uid);
  check("F5 SEND: funded → the summariser ran (summarisedThrough advanced)", Number(fc?.summarised_through) > 0, `summarised_through=${fc?.summarised_through}`);
  check("F5 SEND: funded → summary usage row(s) written", (await usageCount(p, funded.uid, "summary")) >= 1, `rows=${await usageCount(p, funded.uid, "summary")}`);
  check("F5 SEND: funded → summary debited to the wallet", (await debitRows(p, funded.uid, "summary")) >= 1, `debits=${await debitRows(p, funded.uid, "summary")}`);
  // The post-reply passes leave nothing unread; a fresh message gives "Update now" work.
  await turn(funded.f, funded.chatRef, "One more thing before we go.");
  const exFunded = await extract(funded.f, funded.chatRef);
  check("F5 MANUAL: funded extract → 200", exFunded.status === 200, `status ${exFunded.status}`);
  const bfFunded = await backfill(funded.f, funded.chatRef);
  check("F5 MANUAL: funded backfill → 200 queued", bfFunded.status === 200 && (await bfFunded.json().catch(() => ({}))).queued === true, `status ${bfFunded.status}`);
  await drainJobs(p, funded.uid);

  // 3d. BYOK at $0 is never balance-gated: the manual routes run on the user's own key.
  const byok = await f5User(p, "byok", BYOK);
  await setBalance(p, byok.uid, 0);
  await turn(byok.f, byok.chatRef, "We set out at dawn.");
  const exByok = await extract(byok.f, byok.chatRef);
  check("F5 MANUAL: BYOK at $0 → extract allowed (200)", exByok.status === 200, `status ${exByok.status}`);
  const bfByok = await backfill(byok.f, byok.chatRef);
  check("F5 MANUAL: BYOK at $0 → backfill allowed (200)", bfByok.status === 200, `status ${bfByok.status}`);
  check("F5 MANUAL: BYOK writes no wallet debit", (await anyDebits(p, byok.uid)) === 0);
  await drainJobs(p, byok.uid);

  // 3e. Isolation: another user's chat ref is a 404 on both routes — and the 404
  // comes before the rate bucket, so probing ids burns no allowance.
  const exOther = await extract(broke.f, byok.chatRef);
  const bfOther = await backfill(broke.f, byok.chatRef);
  check("F5 ISOLATION: extract on another user's chat → 404", exOther.status === 404, `status ${exOther.status}`);
  check("F5 ISOLATION: backfill on another user's chat → 404", bfOther.status === 404, `status ${bfOther.status}`);

  // 3f. Rate bucket: fill this minute's memory_manual window, then both routes 429
  // (checked before the wallet, so even a funded user is braked).
  await p.query(`DELETE FROM chat_rate_hit WHERE user_id=$1 AND bucket='memory_manual'`, [funded.uid]);
  await p.query(`INSERT INTO chat_rate_hit (user_id, bucket) SELECT $1, 'memory_manual' FROM generate_series(1, 6)`, [funded.uid]);
  const exRate = await extract(funded.f, funded.chatRef);
  const bfRate = await backfill(funded.f, funded.chatRef);
  check("F5 RATE: extract over the memory_manual bucket → 429", exRate.status === 429 && !!exRate.headers.get("retry-after"), `status ${exRate.status}`);
  check("F5 RATE: backfill over the memory_manual bucket → 429", bfRate.status === 429, `status ${bfRate.status}`);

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
