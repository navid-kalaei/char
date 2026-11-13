// Private chats SLICE 4 — "crossing the line" (docs/roadmap/engineering/private-encrypted-chats.md
// §11.2, §11.3, §11.9 item 1): Make private (copy -> verify -> hard-delete the readable
// original), Copy to a normal chat, Publish a copy of a private chat, the lapsed-pass
// rules on each, and the `deleteChatsForCharacter` vector fix.
//
//   npm run test:make-private                       (all sections)
//   npm run test:make-private -- --only success,hold
//   sections: success failure hold published images pass copy publish isolation chardelete
//             fresh dump orchestrator
//
// THIS PROCESS IS THE BROWSER (as private-chat-leak-tests.mjs): it imports the REAL
// `src/lib/private-chat/crypto.ts` through `scripts/lib/private-chat-browser.mjs` (enrol,
// wrapped chat key, sealText / openText) and plays the conversion's wire sequence over
// HTTP with a cookie-jar client:  preflight -> read the original's `version` -> create
// private chat (`fresh:true`) -> upload sealed messages -> finalize {privateChatRef,
// deleteImages, originalVersion}. A fresh unlock from GET /api/privacy/crypto opens the
// result. Section `orchestrator` additionally runs the SHIPPED orchestrator
// (`src/lib/private-chat/make-private.ts`, pure: injected fetch/crypto) in this process.
//
// Isolated booted server on :3186 (NEXT_DIST_DIR=.next-make-private, override the port with
// MAKEPRIV_PORT). REQUIRES DATABASE_URL (.env.local) and, for the dump half, `pg_dump` on PATH
// or the dev Postgres container (falls back to a row-by-row JSON dump, and says so). The
// suite sets the server env itself (CHAR_PRIVATE_CHATS=on, fake inference, ZDR hosts, no
// observability sink); nothing else is needed. Run it through `npm run test:make-private`
// (the TS loader `--import ./scripts/ts-register.mjs` is required).
//
// RATE LIMITS the suite stays under: copy-to-normal (bucket private_copy_out, 5/min/user) and
// publish (bucket chat_publish, 5/min/user) — every call that counts goes through `copyOut` /
// `publishChat`, which keep a sliding window of 4 per 61 s per user (and sleep if needed).
// The 429 `rate_limited` of copy-to-normal itself is NOT asserted (it needs 5 real copies).
//
// FAKE-DATA NOTE. The derived stores of the "real history" chat (section success) are driven
// through the real paths first (turns -> summary, vector rows, entity extraction, scene
// snapshot ride the post-reply jobs under CHAR_FAKE_INFERENCE); whatever has not appeared
// after the wait is TOPPED UP with a direct INSERT (the suite cannot run real embeddings or
// a real summariser) and the run prints exactly which ones.
//
// WHERE THE ORIGINAL'S TEXT MAY LEGITIMATELY SURVIVE in a dump: `llm_task_run` (the prompt
// store keeps raw task bodies for RAW_BODY_RETENTION_DAYS) and nothing else — see
// ALLOWED_REMAINDER_TABLES. Any other table/column that still holds a canary is RED; the
// allowed ones are asserted SEPARATELY (listed, never exempted silently). For a PUBLISHED
// original (section dump) two more are kept ON PURPOSE as moderation records and are asserted
// to BE there, by name: the tombstoned `published_chat_message.content` and a screen-REFUSED
// `generated_image` row's prompt. Nothing else may hold the canary.
//
// NOT COVERED:
//  - 403 `private_unavailable` (CHAR_PRIVATE_CHATS off): this boot has the switch ON and the
//    suite does not fake the other state; 409 `too_long` (needs a transcript over the bound);
//    429 `rate_limited` of copy-to-normal (see above);
//  - image BYTES (R2/disk) after `deleteImages:true`: seeded rows have no blob, so only the
//    rows, `GET /api/images` and the other chats' images are asserted;
//  - the Sentry / Langfuse sinks and server logs (private-chat-leak-tests.mjs owns them; this
//    server runs with CHAR_ALLOW_NO_OBSERVABILITY=1 and no sink) — so trace-sink retention of
//    the original's text is NOT asserted here;
//  - 2FA / purchase for the pass: entitlement is a direct `privacy_pass` row (columns
//    discovered, so a schema drift fails loudly in setup), not the purchase flow;
//  - backups / replicas / R2, and the UI (modal copy, retry button) — visual/browser pass;
//  - a crash BETWEEN the server's own delete statements (a trigger on `DELETE FROM chat`
//    proves the one-transaction property, not process death);
//  - the "story so far" memory-snapshot note (§11.3): the by-hand conversion does not write one.

import { fork, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { shortIdSql } from "./lib/test-ids.mjs";
import { FINAL_MARKER, ERROR_MARKER } from "../src/lib/inference/protocol.ts";
import * as urls from "../src/lib/api-urls.ts";
import { pc, isEnvelope, enrolBrowser, createPrivateChat, readAndOpen, msgBinding, titleBinding, pickDumper, searchPgDump, searchRowsAsJson } from "./lib/private-chat-browser.mjs";

const PORT = Number(process.env.MAKEPRIV_PORT ?? 3186);
const BASE = `http://localhost:${PORT}`;
const DIST_DIR = ".next-make-private";
const RUN = Date.now();
const PASSWORD = "password12345";
const EMAIL_LIKE = `makepriv-${RUN}-%@local.dev`;
const email = (k) => `makepriv-${RUN}-${k}@local.dev`;
const enc = encodeURIComponent;
const MODEL = "char-rp";
const FILLER_CHARS = 6000;
const TURNS = Number(process.env.MAKEPRIV_TURNS ?? 9);

const makePrivateApi = urls.chatMakePrivateApi ?? ((ref) => `/api/chats/${enc(ref)}/make-private`);
const copyToNormalApi = urls.chatCopyToNormalApi ?? ((ref) => `/api/chats/${enc(ref)}/copy-to-normal`);

const tag = () => crypto.randomBytes(6).toString("hex");
const CAN = {
  user: `mpcanaryusr${tag()}`,
  reply: `mpcanaryrpl${tag()}`,
  edit: `mpcanaryedt${tag()}`,
  swipe: `mpcanaryswp${tag()}`,
  title: `mpcanaryttl${tag()}`,
  sum: `mpcanarysum${tag()}`, // what the summariser / extractor echo (env reply)
  seed: `mpcanaryseed${tag()}`, // topped-up derived rows
  pub: `mpcanarypub${tag()}`, // section dump: the published original's chat text
  imgp: `mpcanaryimg${tag()}`, // …an allowed image's prompt (deleteImages:true must erase it)
  task: `mpcanarytsk${tag()}`, // …a finished render task's prompt / user prompt / negative (blanked)
  refused: `mpcanaryrfs${tag()}`, // …a screen-REFUSED image's prompt (kept on purpose: moderation record)
};
const FAKE_REPLY_ENV = `{"status":"ok","entities":[{"type":"fact","name":"${CAN.sum} fact","description":"${CAN.sum} noted"}],"scene":{"location":"${CAN.sum} harbour"}}`;
const FAKE_STRICT_HOSTS = ["aion-labs", "wafer"];
/** The ONLY tables whose rows may still hold the original's text after a conversion. */
const ALLOWED_REMAINDER_TABLES = new Set(["llm_task_run"]);

// ── tiny harness ─────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const onlyIdx = argv.indexOf("--only");
const ONLY = onlyIdx >= 0 ? new Set((argv[onlyIdx + 1] ?? "").split(",").filter(Boolean)) : null;
let pass = 0;
let fail = 0;
const reds = [];
function check(label, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } else {
    fail++;
    reds.push(label);
    console.log(`  \x1b[31m✗ ${label}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}
const info = (s) => console.log(`    · ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30_000, step = 500) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(step);
  }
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
loadEnvLocal();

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
const J = async (u, method, p, body) => jsonOf(await (u.c ?? u).fetch(p, send(method, body))); // takes a user object or a bare client

// ── server ───────────────────────────────────────────────────────────────────
let SERVER_LOG = "";
function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=${DIST_DIR})…`);
  const env = {
    ...process.env,
    NEXT_DIST_DIR: DIST_DIR,
    PORT: String(PORT),
    TURNSTILE_SECRET_KEY: "",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
    AUTH_DISABLE_RATELIMIT: "1",
    CHAR_PRIVATE_CHATS: "on",
    CHAR_FAKE_INFERENCE: `reply=${FAKE_REPLY_ENV}`,
    CHAR_FAKE_ZDR_HOSTS: FAKE_STRICT_HOSTS.join(","),
    CHAR_PRIVACY_PASS_INTERVAL_MS: "0",
    // No sinks here (the leak suite owns them): never report into the developer's GlitchTip.
    CHAR_ALLOW_NO_OBSERVABILITY: "1",
    SENTRY_DSN: "",
    NEXT_PUBLIC_SENTRY_DSN: "",
  };
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (b) => (SERVER_LOG += b));
  child.stderr.on("data", (b) => (SERVER_LOG += b));
  return child;
}
async function waitForServer(ms = 240_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(`${BASE}/api/auth/get-session`)).status < 500) return true;
    } catch {
      /* not up */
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

// ── DB helpers ───────────────────────────────────────────────────────────────
let pool;
const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const countOf = async (sql, params = []) => Number((await q(sql, params))[0]?.n ?? 0);
const cleanupState = { users: [], triggers: [], holds: [], publicChars: [], cards: [] };

/** Every column that can hold a chat id, discovered: by NAME (chat-independent, so derived tables a
 *  given chat never populated are still checked) and, once, by VALUE against a fully-populated chat. */
let COLS = null;
async function nameColumns() {
  const rows = await q(`
    SELECT c.table_name AS t, c.column_name AS col FROM information_schema.columns c
      JOIN information_schema.tables tb ON tb.table_schema=c.table_schema AND tb.table_name=c.table_name AND tb.table_type='BASE TABLE'
     WHERE c.table_schema='public' AND c.data_type IN ('text','character varying','uuid')
       AND (c.column_name ~* '(chat_id|collection_id|item_id|chat_ref|chatid)' )
     ORDER BY 1,2`);
  return rows;
}
async function valueColumns(chatId) {
  const cols = await q(`
    SELECT c.table_name AS t, c.column_name AS col FROM information_schema.columns c
      JOIN information_schema.tables tb ON tb.table_schema=c.table_schema AND tb.table_name=c.table_name AND tb.table_type='BASE TABLE'
     WHERE c.table_schema='public' AND c.data_type IN ('text','character varying','uuid')`);
  const byT = new Map();
  for (const { t, col } of cols) byT.set(t, [...(byT.get(t) ?? []), col]);
  const hits = [];
  for (const [t, list] of byT) {
    const sel = list.map((col, i) => `count(*) FILTER (WHERE "${col}"::text = $1) AS c${i}`).join(", ");
    const [r] = await q(`SELECT ${sel} FROM "${t}"`, [chatId]);
    list.forEach((col, i) => Number(r[`c${i}`]) > 0 && hits.push({ t, col }));
  }
  return hits;
}
async function ensureCols() {
  if (!COLS) {
    const m = new Map();
    for (const { t, col } of await nameColumns()) m.set(`${t}.${col}`, { t, col });
    m.set("chat.id", { t: "chat", col: "id" });
    COLS = m;
  }
  return COLS;
}
/** "table.col" -> {n, h}: row count + md5 of the rows referencing the chat, for every discovered column. */
async function footprint(chatId, msgIds = []) {
  const cols = await ensureCols();
  const out = new Map();
  for (const [label, { t, col }] of cols) {
    const [r] = await q(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM "${t}" x WHERE "${col}"::text = $1`, [chatId]);
    if (r.n > 0) out.set(label, { n: r.n, h: r.h });
  }
  if (msgIds.length) {
    const [r] = await q(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM message_swipe x WHERE message_id = ANY($1::text[])`, [msgIds]);
    if (r.n > 0) out.set("message_swipe.message_id", { n: r.n, h: r.h });
  }
  return out;
}
const fpTotal = (fp) => [...fp.values()].reduce((s, v) => s + v.n, 0);
/** Wait until the chat's rows stop changing: a turn's settle, summary and memory
 *  jobs land AFTER the turn answers, and would make an "intact" baseline lie. */
async function quiet(chatId, msgIds = [], { stableMs = 2500, maxMs = 45_000 } = {}) {
  const end = Date.now() + maxMs;
  let last = await footprint(chatId, msgIds);
  let since = Date.now();
  while (Date.now() < end) {
    await sleep(500);
    const now = await footprint(chatId, msgIds);
    if (!fpEqual(last, now)) {
      last = now;
      since = Date.now();
    } else if (Date.now() - since >= stableMs) return true;
  }
  return false;
}
const fpEqual = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k)?.h === v.h && b.get(k)?.n === v.n);
/** Which "table.col" labels differ between two footprints (for a failure's detail). */
const fpDiff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k)?.h !== b.get(k)?.h || a.get(k)?.n !== b.get(k)?.n).map((k) => `${k}: ${a.get(k)?.n ?? 0}→${b.get(k)?.n ?? 0}`).join(", ");

/** The chat as the DB holds it: messages (+swipes) in order. */
async function srcOf(ref) {
  const [c] = await q(`SELECT id, short_id, title, user_id, lineage_id, character_id, private FROM chat WHERE short_id = $1`, [ref]);
  if (!c) return null;
  const msgs = await q(`SELECT id, seq, role, content, hidden, swipe_id FROM chat_message WHERE chat_id = $1 ORDER BY seq`, [c.id]);
  const sw = msgs.length ? await q(`SELECT message_id, idx, content FROM message_swipe WHERE message_id = ANY($1::text[]) ORDER BY idx`, [msgs.map((m) => m.id)]) : [];
  return {
    chat: c,
    messages: msgs.map((m) => ({ ...m, swipes: sw.filter((s) => s.message_id === m.id).map((s) => s.content) })),
  };
}
const idsOf = (src) => src.messages.map((m) => m.id);

// ── users (A main, B isolation, H held, C lapsed) ────────────────────────────
const U = {}; // label -> {c, id, ref, pass, master...}
async function grantPass(userId, { lapsed = false } = {}) {
  const cols = await q(`SELECT column_name AS n, data_type AS dt, is_nullable AS nl, column_default AS d FROM information_schema.columns WHERE table_name = 'privacy_pass' AND table_schema = 'public'`);
  if (!cols.length) throw new Error("privacy_pass table does not exist yet (slice 3 not migrated) — cannot grant entitlement");
  const now = Date.now();
  const DAY = 86_400_000;
  const known = {
    user_id: userId,
    period_start: now - 30 * DAY,
    period_end: lapsed ? now - 10 * DAY : now + 30 * DAY,
    auto_renew: !lapsed,
    ended_at: lapsed ? now - 10 * DAY : null,
    created_at: now - 30 * DAY,
    updated_at: now,
  };
  const row = {};
  for (const { n, dt, nl, d } of cols) {
    if (n in known) row[n] = known[n];
    else if (nl === "NO" && d == null) row[n] = n === "id" ? crypto.randomUUID() : /int|numeric/.test(dt) ? 0 : dt === "boolean" ? false : dt.includes("json") ? "{}" : "";
  }
  await q(`DELETE FROM privacy_pass WHERE user_id = $1`, [userId]);
  const keys = Object.keys(row);
  await q(`INSERT INTO privacy_pass (${keys.map((k) => `"${k}"`).join(",")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(",")})`, keys.map((k) => row[k]));
}
async function mkUser(key, { pass = "active", enrol = true, handle = true } = {}) {
  const c = client();
  const em = email(key);
  const su = await c.fetch("/api/auth/sign-up/email", post({ email: em, password: PASSWORD, name: `MP ${key}` }));
  check(`setup: sign-up ${key}`, su.ok, `status ${su.status}`);
  await q(`UPDATE "user" SET "emailVerified" = true WHERE email = $1`, [em]);
  const si = await c.fetch("/api/auth/sign-in/email", post({ email: em, password: PASSWORD }));
  check(`setup: sign-in ${key}`, si.ok, `status ${si.status}`);
  const [row] = await q(`SELECT id, short_id FROM "user" WHERE email = $1`, [em]);
  cleanupState.users.push(row.id);
  const ob = await c.fetch("/api/onboarding", post({ birthdate: "1995-06-15", gender: "female" }));
  check(`setup: ${key} onboarding`, ob.status < 300, `status ${ob.status}`);
  if (handle) {
    const hd = await c.fetch("/api/community/handle", post({ handle: `mp${key}${String(RUN).slice(-6)}` }));
    check(`setup: ${key} handle`, hd.status === 200, `status ${hd.status}`);
  }
  const { credit } = await import("../src/lib/billing/wallet.ts");
  await credit({ userId: row.id, amountMicro: 5_000_000, source: "admin", refId: `makepriv-${RUN}-${key}`, meta: { reason: "make-private suite" } });
  const put = await c.fetch("/api/settings", send("PUT", { memoryExtractionEveryNTurns: 1, memoryEnabled: true, summaryEnabled: true, connection: { source: "char", model: MODEL, maxTokens: 0 } }));
  check(`setup: ${key} settings`, put.ok, `status ${put.status}`);
  const u = { c, id: row.id, ref: row.short_id, key, passphrase: `mp pass ${key} ${tag()} ${tag()}` };
  if (enrol) {
    const e = await enrolBrowser(c, u.passphrase);
    check(`setup: ${key} enrolled (PUT /api/privacy/crypto 201)`, e.res.status === 201, `${e.res.status} ${e.res.text.slice(0, 100)}`);
    u.master = e.masterKey;
  }
  if (pass !== "none") await grantPass(row.id, { lapsed: pass === "lapsed" });
  U[key] = u;
  return u;
}
const mkChar = async (u, name) => {
  const form = new FormData();
  form.append("payload", JSON.stringify({ name, description: "A patient listener who answers in full sentences.", firstMessage: "Hello there." }));
  const ref = (await jsonOf(await u.c.fetch("/api/characters", { method: "POST", body: form }))).body?.ref;
  return ref;
};

// ── chat builders ────────────────────────────────────────────────────────────
const WORDS = "amber lantern harbour quill velvet ember cobalt thistle marrow gossamer sable orchid flint willow tallow brine cipher saffron moss dagger heron prism quartz rune".split(" ");
function filler(seed, chars = FILLER_CHARS) {
  let s = seed * 2654435761 + 12345;
  const out = [];
  let len = 0;
  while (len < chars) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const w = `${WORDS[s % WORDS.length]}${s % 97}`;
    out.push(w);
    len += w.length + 1;
  }
  return out.join(" ");
}
async function newChat(u, charRef) {
  // `fresh`: every helper chat is its own chat, never a reused empty draft.
  const r = await J(u, "POST", `/api/characters/${enc(charRef)}/chats`, { action: "new", fresh: true });
  return r.body?.chat?.id ?? null;
}
async function turn(u, ref, message, reply) {
  let res;
  let text = "";
  for (let i = 0; i < 6; i++) {
    res = await u.c.fetch(`/api/chats/${enc(ref)}/messages`, post({ message, fakeInference: { reply } }));
    text = await res.text();
    if (res.status !== 429) break;
    await sleep(12_000);
  }
  return { status: res.status, ok: res.status === 200 && text.includes(FINAL_MARKER) && !text.includes(ERROR_MARKER), text };
}
/** A normal chat with `n` real turns (user message + fake reply carry `tagText`). */
async function mkNormal(u, charRef, n, tagText, fill = 200) {
  const ref = await newChat(u, charRef);
  for (let i = 0; i < n; i++) await turn(u, ref, `${tagText} user ${i} ${fill ? filler(fill + i) : ""}`, `${tagText} reply ${i} ${fill ? filler(300 + i) : ""}`);
  return ref;
}
/** Build + seal a private copy of `src` by hand: create -> upload batches -> sealed title. */
async function makeCopy(u, charRef, src, { max = Infinity, batch = 25 } = {}) {
  // `fresh:true` as the shipped orchestrator sends it: never the user's empty private draft.
  const P = await createPrivateChat(u.c, charRef, u.master, { fresh: true });
  if (P.res.status !== 201) throw new Error(`createPrivateChat ${P.res.status} ${P.res.text.slice(0, 160)}`);
  const msgs = src.messages.slice(0, max);
  const wire = [];
  for (const m of msgs) {
    const id = crypto.randomUUID();
    const b = msgBinding(P, id);
    const o = { id, role: m.role };
    if (m.swipes.length > 0) {
      o.swipes = await Promise.all(m.swipes.map((s) => pc.sealText(P.dek, b, s)));
      o.swipeId = m.swipe_id ?? 0;
      o.content = o.swipes[o.swipeId];
    } else o.content = await pc.sealText(P.dek, b, m.content);
    if (m.hidden) o.hidden = true;
    wire.push(o);
  }
  const results = [];
  for (let i = 0; i < wire.length; i += batch) results.push(await J(u, "POST", urls.privateChatMessagesApi(P.ref), { messages: wire.slice(i, i + batch) }));
  if (src.chat.title) results.push(await J(u, "PATCH", `/api/chats/${enc(P.ref)}`, { title: await pc.sealText(P.dek, titleBinding(P), src.chat.title) }));
  const [row] = await q(`SELECT id FROM chat WHERE short_id = $1`, [P.ref]);
  return { P, ref: P.ref, id: row?.id, wire, results };
}
/** The original's `version` as the browser reads it (GET /api/chats/[ref] -> chat.version). */
async function versionOf(u, ref) {
  const r = await J(u, "GET", `/api/chats/${enc(ref)}`);
  return r.status === 200 && Number.isInteger(r.body?.chat?.version) ? r.body.chat.version : null;
}
/** Finalize as the browser does: STRICT body {privateChatRef, deleteImages, originalVersion}.
 *  `version` undefined = read it now (the browser reads it with the original); a ref the caller
 *  cannot read (isolation) falls back to 0 so the request reaches the ref checks. */
async function finalize(u, srcRef, privRef, deleteImages = false, version = undefined) {
  const originalVersion = version ?? (await versionOf(u, srcRef)) ?? 0;
  return J(u, "POST", makePrivateApi(srcRef), { privateChatRef: privRef, deleteImages, originalVersion });
}
const preflight = (u, ref) => J(u, "GET", makePrivateApi(ref));
/** Exact status AND code (never "any 4xx"). */
const isRefusal = (r, status, code) => r.status === status && (code === undefined || r.body?.code === code);
const sortedJson = (o) => JSON.stringify(o, Object.keys(o ?? {}).sort());

// Sliding-window pacer: the limits are per user per minute (see the header).
const PACE_LOG = new Map();
async function pace(key, perMin = 4) {
  const live = () => (PACE_LOG.get(key) ?? []).filter((t) => Date.now() - t < 61_000);
  const log = live();
  if (log.length >= perMin) await sleep(61_000 - (Date.now() - log[0]) + 250);
  const fresh = live();
  fresh.push(Date.now());
  PACE_LOG.set(key, fresh);
}
/** POST /api/community/chats (bucket chat_publish, 5/min). Every call counts, refusals too. */
const publishChat = async (u, body) => {
  await pace(`${u.id}:chat_publish`);
  return J(u, "POST", "/api/community/chats", body);
};
/** POST copy-to-normal (bucket private_copy_out, 5/min). Only calls that reach the limiter
 *  count (a 400/404/409 before it does not), so refusals pass `counted:false`. */
const copyOut = async (u, ref, body, counted = true) => {
  if (counted) await pace(`${u.id}:copy_out`);
  return J(u, "POST", copyToNormalApi(ref), body);
};
const trash = (u, ref) => J(u, "DELETE", `/api/chats/${enc(ref)}`);

/** Open the private copy with a fresh unlock and compare to what the original held. */
async function verifyCopy(u, privRef, privId, src) {
  const got = await readAndOpen(u.c, privRef, { passphrase: u.passphrase });
  const hid = new Map((await q(`SELECT id, hidden FROM chat_message WHERE chat_id = $1`, [privId])).map((r) => [r.id, r.hidden]));
  const exp = src.messages;
  const same =
    got.messages.length === exp.length &&
    got.messages.every((m, i) => {
      const e = exp[i];
      // a plain message: no swipes, or the store's lone echo of its own content
      const swOk = e.swipes.length ? JSON.stringify(m.swipes) === JSON.stringify(e.swipes) && m.swipeId === (e.swipe_id ?? 0) : !m.swipes || (m.swipes.length === 1 && m.swipes[0] === e.content);
      return m.role === e.role && m.text === e.content && swOk && Boolean(hid.get(m.id)) === Boolean(e.hidden);
    });
  return { same, got, title: got.title };
}
const allEnvelopes = async (privId) => {
  const rows = await q(`SELECT content FROM chat_message WHERE chat_id = $1`, [privId]);
  const sw = await q(`SELECT content FROM message_swipe WHERE message_id IN (SELECT id FROM chat_message WHERE chat_id = $1)`, [privId]);
  return rows.length > 0 && [...rows, ...sw].every((r) => isEnvelope(r.content));
};

// ── catalog + images seeding (row level, as chat-publish / community-images suites) ──
const PUBLIC_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
const fakePublicId = () => Array.from({ length: 12 }, () => PUBLIC_ALPHABET[crypto.randomInt(PUBLIC_ALPHABET.length)]).join("");
/** Put the chat's character snapshot into the public catalog so the B1 gate lets its chats publish. */
const CATALOGED = new Map(); // lineage_id -> public id (one live catalog row per character)
async function seedCatalog(chatRow, ownerId) {
  const have = CATALOGED.get(chatRow.lineage_id);
  if (have) return have;
  const pubId = fakePublicId();
  CATALOGED.set(chatRow.lineage_id, pubId);
  await q(`INSERT INTO published_character (public_id, card_id, source_user_id, source_lineage_id, tags_override, archived_at, published_at, current_seq) VALUES ($1,$2,$3,$4,NULL,NULL,$5,1)`, [pubId, chatRow.character_id, ownerId, chatRow.lineage_id, Date.now()]);
  await q(`INSERT INTO published_character_version (public_id, seq, card_id, screen_verdict, published_at) VALUES ($1,1,$2,NULL,$3)`, [pubId, chatRow.character_id, Date.now()]);
  cleanupState.publicChars.push(pubId);
  return pubId;
}
async function seedImage(userId, chatRow, anchor, label, { prompt = "seeded", verdict = "allow" } = {}) {
  const id = `makepriv-${RUN}-img-${label}`;
  const hash = crypto.createHash("sha256").update(id).digest("hex");
  await q(
    `INSERT INTO generated_image (id, short_id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, negative, params, explicit, screen_verdict, screen_reason, created_at, chat_id, anchor_index)
     VALUES ($1, ${shortIdSql()}, $2, $3, NULL, $4, 'realistic', $8, NULL, '{}'::jsonb, false, $9, $10, $5, $6, $7)`,
    [id, userId, chatRow.lineage_id, hash, Date.now(), anchor === null ? null : chatRow.id, anchor, prompt, verdict, verdict === "allow" ? null : "makepriv seeded refusal"],
  );
  const [r] = await q(`SELECT short_id FROM generated_image WHERE id = $1`, [id]);
  return { id, ref: r.short_id, hash };
}
/** A FINISHED render task of the chat (what hardDeleteChat blanks under deleteImages:true). */
async function seedTask(userId, chatRow, label, prompt) {
  const id = `makepriv-${RUN}-task-${label}`;
  const now = Date.now();
  await q(
    `INSERT INTO image_render_task (id, short_id, provider, task_id, endpoint_id, user_id, model_id, character_lineage_id, persona_id, origin, flow_id, prompt, user_prompt, negative, params, status, attempts, submitted_at, updated_at, chat_id, anchor_index)
     VALUES ($1, ${shortIdSql()}, 'makepriv', $1, 'makepriv-endpoint', $2, 'realistic', $3, NULL, 'images', 'makepriv-flow', $4, $4, $4, '{}'::jsonb, 'delivered', 0, $5, $5, $6, 0)`,
    [id, userId, chatRow.lineage_id, prompt, now, chatRow.id],
  );
  return { id };
}
const taskRow = async (id) => (await q(`SELECT prompt, user_prompt, negative, chat_id FROM image_render_task WHERE id = $1`, [id]))[0];

/**
 * A normal chat that is PUBLISHED, has 2 visible images (prompt = imgPrompt), 1 screen-REFUSED image
 * (prompt = refusedPrompt, a moderation record) and a finished render task (prompt = taskPrompt).
 */
async function publishedWithImages(u, charRef, label, { text, imgPrompt, taskPrompt, refusedPrompt }) {
  const ref = await mkNormal(u, charRef, 2, text, 0);
  const src = await srcOf(ref);
  await seedCatalog(src.chat, u.id);
  const pub = await publishChat(u, { chatId: src.chat.id, title: `Pub ${label} ${RUN}` });
  const imgs = [await seedImage(u.id, src.chat, 0, `${label}a`, { prompt: imgPrompt }), await seedImage(u.id, src.chat, 1, `${label}b`, { prompt: imgPrompt })];
  const refused = await seedImage(u.id, src.chat, 2, `${label}r`, { prompt: refusedPrompt, verdict: "refuse" });
  const task = await seedTask(u.id, src.chat, label, taskPrompt);
  return { ref, src, publicId: pub.body?.publicId ?? null, pubRes: pub, imgs, refused, task };
}

/**
 * The race guard of `nativeInsert` (vector-store.ts): the INSERT is conditional on the chat existing and
 * not being private. Calls the REAL `nativeInsert` through the TS loader; if it cannot run in this process
 * (no embedding model) it replays the SAME guarded INSERT by SQL with a constant vector and says so
 * ("replica": weaker — it cannot see drift in nativeInsert itself). The mode is decided by the first call
 * (the live-chat control) and then fixed.
 */
let VECTOR_MODE = null;
/** The real `nativeInsert`, in a worker process (scripts/lib/vector-insert-worker.mjs
 *  says why): resolves when it inserted (or was refused by its own guard), rejects
 *  when it could not run at all. The worker is always killed. */
function nativeInsertInWorker(args) {
  return new Promise((resolve, reject) => {
    const w = fork(new URL("./lib/vector-insert-worker.mjs", import.meta.url), [JSON.stringify(args)], { execArgv: process.execArgv, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const timer = setTimeout(() => done(new Error("vector worker timed out")), 120_000);
    const done = (err) => {
      clearTimeout(timer);
      w.removeAllListeners();
      w.kill("SIGKILL");
      if (err) reject(err);
      else resolve();
    };
    w.once("message", (m) => done(m?.ok ? null : new Error(m?.error ?? "vector worker failed")));
    w.once("error", done);
    w.once("exit", (code) => done(new Error(`vector worker exited ${code} before answering`)));
  });
}
async function guardedVectorInsert(userId, collectionId) {
  const hash = Math.floor(Math.random() * 1e12);
  if (VECTOR_MODE !== "replica") {
    try {
      await nativeInsertInWorker({ userId, collectionId, hash, text: `${CAN.seed} race ${hash}` });
      VECTOR_MODE = "native";
      return VECTOR_MODE;
    } catch (e) {
      if (VECTOR_MODE === "native") throw e; // it worked a moment ago: a real failure, not "no embeddings"
      VECTOR_MODE = "replica";
      info(`nativeInsert is not runnable in this process (${String(e?.message ?? e).slice(0, 120)}) — replaying its guarded INSERT by SQL (replica)`);
    }
  }
  await q(
    `INSERT INTO vector_memory (user_id, collection_id, idx, hash, content, embedding)
     SELECT $1::text, $2::text, 0, $3::bigint, $4::text, array_fill(0.1::real, ARRAY[384])::vector
      WHERE EXISTS (SELECT 1 FROM chat c WHERE c.id = $2::text AND c.user_id = $1::text AND NOT c.private)
     ON CONFLICT DO NOTHING`,
    [userId, collectionId, hash, `${CAN.seed} race ${hash}`],
  );
  return VECTOR_MODE;
}

// ── dump search ──────────────────────────────────────────────────────────────
const canaryForms = (c) => {
  const raw = Buffer.from(c);
  const forms = [{ label: `plain:${c}`, value: c }, { label: `hex:${c}`, value: raw.toString("hex") }];
  [0, 1, 2].forEach((k) => {
    const full = Buffer.concat([Buffer.alloc(k, 0x41), raw]).toString("base64");
    forms.push({ label: `b64@${k}:${c}`, value: full.slice([0, 2, 3][k], full.length - 4) });
  });
  return forms;
};
async function textColumns() {
  return q(`SELECT c.table_name AS t, c.column_name AS col FROM information_schema.columns c
      JOIN information_schema.tables tb ON tb.table_schema=c.table_schema AND tb.table_name=c.table_name AND tb.table_type='BASE TABLE'
     WHERE c.table_schema='public' AND (c.data_type IN ('text','character varying','json','jsonb') OR (c.data_type='ARRAY' AND c.udt_name IN ('_text','_varchar')))`);
}
async function attribute(canaries) {
  const patterns = canaries.map((c) => `%${c}%`);
  const byT = new Map();
  for (const { t, col } of await textColumns()) byT.set(t, [...(byT.get(t) ?? []), col]);
  const hits = new Map();
  for (const [t, list] of byT) {
    const sel = list.map((col, i) => `count(*) FILTER (WHERE "${col}"::text ILIKE ANY($1::text[])) AS c${i}`).join(", ");
    const [r] = await q(`SELECT ${sel} FROM "${t}"`, [patterns]);
    list.forEach((col, i) => Number(r[`c${i}`]) > 0 && hits.set(`${t}.${col}`, Number(r[`c${i}`])));
  }
  return hits;
}

// ── fail-on-delete trigger (dropped in finally) ──────────────────────────────
async function withDeleteTrigger(chatId, f) {
  const fn = `mp_block_${RUN}_${crypto.randomBytes(3).toString("hex")}`;
  await q(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'makepriv injected delete failure'; END $$ LANGUAGE plpgsql`);
  await q(`CREATE TRIGGER ${fn}_trg BEFORE DELETE ON chat FOR EACH ROW WHEN (OLD.id = '${chatId}') EXECUTE FUNCTION ${fn}()`);
  const drop = async () => {
    await q(`DROP TRIGGER IF EXISTS ${fn}_trg ON chat`);
    await q(`DROP FUNCTION IF EXISTS ${fn}()`);
  };
  cleanupState.triggers.push(drop);
  try {
    return await f();
  } finally {
    await drop();
  }
}
async function withInsertTrigger(chatId, f) {
  const fn = `mp_ins_${RUN}_${crypto.randomBytes(3).toString("hex")}`;
  await q(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'makepriv injected insert failure'; END $$ LANGUAGE plpgsql`);
  await q(`CREATE TRIGGER ${fn}_trg BEFORE INSERT ON chat_message FOR EACH ROW WHEN (NEW.chat_id = '${chatId}') EXECUTE FUNCTION ${fn}()`);
  const drop = async () => {
    await q(`DROP TRIGGER IF EXISTS ${fn}_trg ON chat_message`);
    await q(`DROP FUNCTION IF EXISTS ${fn}()`);
  };
  cleanupState.triggers.push(drop);
  try {
    return await f();
  } finally {
    await drop();
  }
}

// ═════════════════════════════════════════════════════════════════════════════
const S = {};
const shared = {};

// ── 1. success leaves nothing behind ─────────────────────────────────────────
S.success = async () => {
  const A = U.a;
  console.log("\n1. success — the original leaves nothing behind");
  const ref = await newChat(A, shared.charP);
  const [chatRow0] = await q(`SELECT id, lineage_id FROM chat WHERE short_id = $1`, [ref]);
  const chatId = chatRow0.id;
  for (let i = 0; i < TURNS; i++) {
    const r = await turn(A, ref, `${CAN.user} turn ${i} ${filler(i)}`, `${CAN.reply} reply ${i} ${filler(100 + i)}`);
    if (!r.ok) info(`turn ${i}: ${r.status} ${r.text.slice(0, 100)}`);
  }
  let src = await srcOf(ref);
  const chars = src.messages.map((m, i) => ({ ...m, i })).filter((m) => m.role === "character");
  const users = src.messages.map((m, i) => ({ ...m, i })).filter((m) => m.role === "user");
  check("success.build: real turns persisted (>= 2*TURNS messages)", src.messages.length >= 2 * TURNS, String(src.messages.length));
  // edit, swipe, hidden, rename — through the real PATCH door
  const e1 = await J(A, "PATCH", `/api/chats/${enc(ref)}`, { editIndex: users[0].i, editContent: `${CAN.edit} edited opener`, messageId: users[0].id });
  const s1 = await J(A, "PATCH", `/api/chats/${enc(ref)}`, { addSwipe: { index: chars.at(-1).i, content: `${CAN.swipe} second take` }, messageId: chars.at(-1).id });
  const h1 = await J(A, "PATCH", `/api/chats/${enc(ref)}`, { setHidden: { index: users[1].i, hidden: true }, messageId: users[1].id });
  const t1 = await J(A, "PATCH", `/api/chats/${enc(ref)}`, { title: `${CAN.title} renamed` });
  check("success.build: edit / swipe / hide / rename accepted", [e1, s1, h1, t1].every((r) => r.status === 200), JSON.stringify([e1.status, s1.status, h1.status, t1.status]));
  // derived stores: wait for the real paths, then top up the gaps (and say which)
  info("waiting for summary / vectors / entities / scene from the real paths …");
  await until(async () => {
    const [r] = await q(`SELECT (SELECT summary FROM chat WHERE id=$1) AS s, (SELECT count(*)::int FROM vector_memory WHERE collection_id=$1) AS v, (SELECT count(*)::int FROM chat_memory_entity WHERE chat_id=$1) AS e, (SELECT count(*)::int FROM chat_scene_state WHERE chat_id=$1) AS sc`, [chatId]);
    return r.s && r.v > 0 && r.e > 0 && r.sc > 0 ? r : null;
  }, 60_000, 1000);
  await sleep(3000);
  // TOP-UP: the suite cannot run real embeddings or a real summariser, so whatever the real paths did not
  // produce in the wait above is written by DIRECT INSERT/UPDATE (never through product code) — purely so the
  // conversion has every derived store to delete. The run prints which ones were topped up vs real.
  const topped = [];
  const [d0] = await q(`SELECT (SELECT summary FROM chat WHERE id=$1) AS s, (SELECT count(*)::int FROM vector_memory WHERE collection_id=$1) AS v, (SELECT count(*)::int FROM chat_memory_entity WHERE chat_id=$1) AS e, (SELECT count(*)::int FROM chat_scene_state WHERE chat_id=$1) AS sc, (SELECT count(*)::int FROM chat_memory_job WHERE chat_id=$1) AS j`, [chatId]);
  const now = Date.now();
  if (!d0.s) {
    await q(`UPDATE chat SET summary = $2 WHERE id = $1`, [chatId, `${CAN.seed} summary of the story so far`]);
    topped.push("summary");
  }
  if (d0.v === 0) {
    await q(`INSERT INTO vector_memory (user_id, collection_id, idx, hash, content, embedding) VALUES ($1,$2,0,$3,$4, array_fill(0.1::real, ARRAY[384])::vector)`, [A.id, chatId, Math.floor(Math.random() * 1e12), `${CAN.seed} vector content`]);
    topped.push("vector_memory");
  }
  if (d0.e === 0) {
    await q(`INSERT INTO chat_memory_entity (id, short_id, chat_id, type, name, description, created_at, updated_at) VALUES ($1, ${shortIdSql()}, $2, 'fact', $3, $3, $4, $4)`, [`mp-ent-${RUN}`, chatId, `${CAN.seed} entity`, now]);
    topped.push("chat_memory_entity");
  }
  if (d0.sc === 0) {
    await q(`INSERT INTO chat_scene_state (id, chat_id, seq, origin, scene, created_at) VALUES ($1,$2,1,'extracted',$3::jsonb,$4)`, [`mp-scn-${RUN}`, chatId, JSON.stringify({ location: `${CAN.seed} harbour`, present: [] }), now]);
    topped.push("chat_scene_state");
  }
  if (d0.j === 0) {
    await q(`INSERT INTO chat_memory_job (id, user_id, chat_id, kind, status, next_attempt_at, created_at, updated_at) VALUES ($1,$2,$3,'vector_backfill','done',$4,$4,$4)`, [`mp-job-${RUN}`, A.id, chatId, now]);
    topped.push("chat_memory_job");
  }
  info(`derived stores from the REAL paths: ${["summary", "vector_memory", "chat_memory_entity", "chat_scene_state", "chat_memory_job"].filter((x) => !topped.includes(x)).join(", ") || "none"}; TOPPED UP by direct insert: ${topped.join(", ") || "none"}`);
  // anchored images: must survive detached
  const img1 = await seedImage(A.id, { id: chatId, lineage_id: chatRow0.lineage_id }, 0, "s1a");
  const img2 = await seedImage(A.id, { id: chatId, lineage_id: chatRow0.lineage_id }, 2, "s1b");
  src = await srcOf(ref);
  const msgIds = idsOf(src);
  // brute-force VALUE discovery of every column holding this chat id (and union into the name list)
  const valCols = await valueColumns(chatId);
  const cols = await ensureCols();
  for (const { t, col } of valCols) cols.set(`${t}.${col}`, { t, col });
  const before = await footprint(chatId, msgIds);
  info(`columns that hold this chat id (${before.size}): ${[...before].map(([k, v]) => `${k}=${v.n}`).join(", ")}`);
  for (const must of ["chat.id", "chat_message.chat_id", "message_swipe.message_id", "vector_memory.collection_id", "chat_memory_entity.chat_id", "chat_scene_state.chat_id", "generated_image.chat_id"]) {
    check(`success.control: the original really populated ${must} before conversion`, before.has(must));
  }
  const chatSummaryNow = (await q(`SELECT summary FROM chat WHERE id = $1`, [chatId]))[0]?.summary ?? "";
  // The text that must vanish: every canary the original carried.
  const canaries = [CAN.user, CAN.reply, CAN.edit, CAN.swipe, CAN.title, CAN.sum, CAN.seed];
  const dumper = pickDumper(process.env.DATABASE_URL);
  const needles = canaries.flatMap(canaryForms);
  const dumpFind = () => (dumper ? searchPgDump(dumper, needles) : searchRowsAsJson(pool, needles));
  const ctl = await dumpFind();
  info(`dump method: ${dumper?.method ?? "row-by-row JSON fallback (no pg_dump)"}; control found ${ctl.found.size} needle forms before conversion`);
  check("success.control: the dump search FINDS the original's plain canaries before conversion", [CAN.user, CAN.reply, CAN.title].every((c) => ctl.found.has(`plain:${c}`)), JSON.stringify([...ctl.found].slice(0, 6)));
  // convert
  const pf = await preflight(A, ref);
  check("success.preflight: eligible, counts the messages", pf.status === 200 && pf.body?.eligible === true && pf.body?.messageCount === src.messages.length && pf.body?.imageCount === 2, `${pf.status} ${pf.text.slice(0, 160)}`);
  // a live normal chat: the control for the vector race guard below (a normal chat DOES accept the insert)
  const ctlRef = await newChat(A, shared.charP);
  const ctlId = (await srcOf(ctlRef)).chat.id;
  const copy = await makeCopy(A, shared.charP, src);
  check("success.copy: every upload batch + the sealed title stored (2xx)", copy.results.every((r) => r.status >= 200 && r.status < 300), JSON.stringify(copy.results.map((r) => r.status)));
  const fin = await finalize(A, ref, copy.ref, false);
  check("success.finalize: 200 {ok:true, images:{detached:2, deleted:0}}", fin.status === 200 && fin.body?.ok === true && fin.body?.images?.detached === 2 && fin.body?.images?.deleted === 0, `${fin.status} ${fin.text.slice(0, 200)}`);
  // the original is gone from EVERY table
  const after = await footprint(chatId, msgIds);
  // Named exceptions: generated_image.chat_id is asserted on its own below, and the
  // two BILLING tables keep their rows with a dangling chat id (money truth; they
  // have no text column — the dump check below proves no canary survives in them).
  const BILLING_REFS = new Set(["usage_event.chat_id", "wallet_reserve.chat_id"]);
  const residue = [...after].filter(([k]) => k !== "generated_image.chat_id" && !BILLING_REFS.has(k));
  check("success.zero-rows: the old chat id has ZERO rows in every chat-referencing table (incl. chat, chat_deleted, vectors, entities, scenes, jobs, swipes)", residue.length === 0, residue.map(([k, v]) => `${k}=${v.n}`).join(", "));
  check("success.zero-rows: …and nothing references the old chat's SHORT ref either", (await countOf(`SELECT count(*) AS n FROM chat WHERE short_id = $1`, [ref])) === 0);
  const imgs = await q(`SELECT id, chat_id, anchor_index FROM generated_image WHERE id = ANY($1::text[])`, [[img1.id, img2.id]]);
  check("success.images: both generated_image rows SURVIVE with chat_id IS NULL (deleteImages:false)", imgs.length === 2 && imgs.every((r) => r.chat_id === null), JSON.stringify(imgs));
  const gone = await A.c.fetch(`/api/chats/${enc(ref)}`);
  check("success.url: the old ref answers 404", gone.status === 404, String(gone.status));
  const goneById = await A.c.fetch(`/api/chats/${enc(chatId)}`);
  check("success.url: the old UUID answers 404 too", goneById.status === 404, String(goneById.status));
  // the copy decrypts to exactly the original
  const v = await verifyCopy(A, copy.ref, copy.id, src);
  check("success.copy: a fresh unlock opens EXACTLY the original text, order, roles, hidden flags, swipes and active swipe", v.same);
  check("success.copy: the sealed title opens to the original title", v.title === src.chat.title, v.title);
  check("success.copy: every stored row of the new chat is an envelope", await allEnvelopes(copy.id));
  check("success.copy: the new chat is private and has no derived rows (no vectors / entities / scenes / summary)", (await countOf(`SELECT (SELECT count(*) FROM vector_memory WHERE collection_id=$1) + (SELECT count(*) FROM chat_memory_entity WHERE chat_id=$1) + (SELECT count(*) FROM chat_scene_state WHERE chat_id=$1) AS n`, [copy.id])) === 0);
  // the dump
  const dump = await dumpFind();
  const leftForms = canaries.flatMap((c) => canaryForms(c).filter((f) => dump.found.has(f.label)).map((f) => ({ c, f })));
  // Every canary form still in the dump must be ATTRIBUTABLE to a text column, and every such column must be an
  // allowed remainder table. A form the dump finds but no text column holds (bytea/WAL) is red too.
  const leftCanaries = [...new Set(leftForms.map((x) => x.c))];
  const where = leftCanaries.length ? await attribute(leftCanaries) : new Map();
  const stray = [...where.keys()].filter((k) => !ALLOWED_REMAINDER_TABLES.has(k.split(".")[0]));
  info(`canary forms left in the dump: ${leftForms.length}; held by: ${[...where].map(([k, n]) => `${k}=${n}`).join(", ") || "(nothing)"}`);
  check(
    "success.dump: no canary survives outside the allowed remainder (llm_task_run) — every other table is clean, and nothing is unattributed",
    stray.length === 0 && (leftForms.length === 0 || where.size > 0),
    `stray: ${stray.join(", ") || "(none)"}; forms left: ${leftForms.map((x) => x.f.label).slice(0, 6).join(", ")}`,
  );
  check("success.dump: …and the allowed remainder is only llm_task_run (listed, not exempted silently)", [...where.keys()].every((k) => k.startsWith("llm_task_run.")), [...where.keys()].join(", "));
  // the old summary text in particular
  check("success.dump: the old chat.summary text is gone (summary row was part of the chat)", chatSummaryNow.length > 0 && !(await dumpFind()).found.has(`plain:${CAN.seed}`));
  // RACE GUARD (vector-store.ts nativeInsert): a late derived-store write for the hard-deleted chat id inserts NOTHING.
  const modeCtl = await guardedVectorInsert(A.id, ctlId);
  check(`success.race: control — the guarded vector insert DOES write for a live normal chat (${modeCtl})`, (await countOf(`SELECT count(*) AS n FROM vector_memory WHERE collection_id = $1`, [ctlId])) === 1);
  await guardedVectorInsert(A.id, chatId);
  check(`success.race: the guarded vector insert for the HARD-DELETED chat id inserts nothing (${VECTOR_MODE})`, (await countOf(`SELECT count(*) AS n FROM vector_memory WHERE collection_id = $1`, [chatId])) === 0);
  await guardedVectorInsert(A.id, copy.id);
  check(`success.race: …nor for the PRIVATE copy (NOT private is part of the guard) (${VECTOR_MODE})`, (await countOf(`SELECT count(*) AS n FROM vector_memory WHERE collection_id = $1`, [copy.id])) === 0);
  shared.successCopy = { ref: copy.ref, id: copy.id };
};

// ── 2. failure after the copy keeps the original ─────────────────────────────
S.failure = async () => {
  const A = U.a;
  console.log("\n2. failure — an error after the copy keeps the original");
  const mk = async (label) => {
    const ref = await mkNormal(A, shared.charP, 2, `${CAN.user}${label}`, 0);
    const src = await srcOf(ref);
    await quiet(src.chat.id, idsOf(src));
    // "Intact" = the chat's own rows. chat_active is the CHARACTER's "which chat is
    // open" pointer: creating the copy moves it off the original, which is not a
    // change to the original.
    const fp = async () => {
      const f = await footprint(src.chat.id, idsOf(src));
      f.delete("chat_active.chat_id");
      return f;
    };
    return { ref, src, fp };
  };
  // (a) fewer messages
  {
    const o = await mk("fa");
    const fp0 = await o.fp();
    const copy = await makeCopy(A, shared.charP, o.src, { max: o.src.messages.length - 1 });
    const r = await finalize(A, o.ref, copy.ref);
    check("failure.a: a private copy with FEWER messages -> 409 copy_mismatch", r.status === 409 && r.body?.code === "copy_mismatch", `${r.status} ${r.text.slice(0, 140)}`);
    { const fpNow = await o.fp(); check("failure.a: …the original is byte-identical in every table", fpEqual(fp0, fpNow), fpDiff(fp0, fpNow)); }
    check("failure.a: …and the half-made private copy is untouched (still there)", (await countOf(`SELECT count(*) AS n FROM chat WHERE id = $1`, [copy.id])) === 1);
    // (e) wire-level retry: complete the copy, finalize succeeds without duplicates
    const rest = await makeCopy(A, shared.charP, o.src); // a second, full copy (fresh ids)
    const v = await versionOf(A, o.ref);
    const r2 = await finalize(A, o.ref, rest.ref, false, v);
    check("failure.e: a full copy then finalizes 200 on the same original (retry path)", r2.status === 200, `${r2.status} ${r2.text.slice(0, 120)}`);
    check("failure.e: …the new chat holds each message exactly once", (await countOf(`SELECT count(*) AS n FROM chat_message WHERE chat_id = $1`, [rest.id])) === o.src.messages.length);
    // a finalize RESENT after success (the browser lost the answer): the original is gone -> 404, the copy is untouched
    const again = await finalize(A, o.ref, rest.ref, false, v);
    check("failure.resend: a finalize resent after success -> 404 (the original is gone)", isRefusal(again, 404), `${again.status} ${again.text.slice(0, 100)}`);
    check("failure.resend: …and the copy is intact (still private, same messages, all envelopes)", (await countOf(`SELECT count(*) AS n FROM chat WHERE id = $1 AND private`, [rest.id])) === 1 && (await countOf(`SELECT count(*) AS n FROM chat_message WHERE chat_id = $1`, [rest.id])) === o.src.messages.length && (await allEnvelopes(rest.id)));
  }
  // (b) another character's private chat
  {
    const o = await mk("fb");
    const fp0 = await o.fp();
    const copy = await makeCopy(A, shared.charN, o.src);
    const r = await finalize(A, o.ref, copy.ref);
    check("failure.b: a private copy of ANOTHER character -> 409 copy_mismatch", isRefusal(r, 409, "copy_mismatch"), `${r.status} ${r.text.slice(0, 140)}`);
    { const fpNow = await o.fp(); check("failure.b: …original intact", fpEqual(fp0, fpNow), fpDiff(fp0, fpNow)); }
  }
  // (c) a NORMAL chat as the "copy"
  {
    const o = await mk("fc");
    const twin = await mkNormal(A, shared.charP, 2, `${CAN.user}fct`, 0);
    const fp0 = await o.fp();
    const r = await finalize(A, o.ref, twin);
    check("failure.c: a NORMAL chat given as the private copy -> 409 copy_mismatch", isRefusal(r, 409, "copy_mismatch"), `${r.status} ${r.text.slice(0, 140)}`);
    { const fpNow = await o.fp(); check("failure.c: …original intact", fpEqual(fp0, fpNow), fpDiff(fp0, fpNow)); }
    const sameAsItself = await finalize(A, o.ref, o.ref);
    check("failure.c: the original given as its OWN private copy -> 409 copy_mismatch, still intact", isRefusal(sameAsItself, 409, "copy_mismatch") && fpEqual(fp0, await o.fp()), `${sameAsItself.status} ${sameAsItself.text.slice(0, 100)}`);
    // a PRIVATE chat as the "original" (already private)
    const p1 = await makeCopy(A, shared.charP, o.src);
    const p2 = await makeCopy(A, shared.charP, o.src);
    const priv = await finalize(A, p1.ref, p2.ref);
    check("failure.c: a PRIVATE chat given as the original -> 409 copy_mismatch, both chats still there", isRefusal(priv, 409, "copy_mismatch") && (await countOf(`SELECT count(*) AS n FROM chat WHERE id = ANY($1::text[])`, [[p1.id, p2.id]])) === 2, `${priv.status} ${priv.text.slice(0, 100)}`);
  }
  // (d) injected failure during the delete
  {
    const o = await mk("fd");
    const fp0 = await o.fp();
    const copy = await makeCopy(A, shared.charP, o.src);
    const r = await withDeleteTrigger(o.src.chat.id, () => finalize(A, o.ref, copy.ref));
    check("failure.d: an injected failure on DELETE FROM chat -> 500 delete_failed", isRefusal(r, 500, "delete_failed"), `${r.status} ${r.text.slice(0, 140)}`);
    { const fpNow = await o.fp(); check("failure.d: …the original is fully intact in EVERY table (the delete is one transaction)", fpEqual(fp0, fpNow), fpDiff(fp0, fpNow)); }
    const use = await turn(A, o.ref, `${CAN.user}fd still usable`, `${CAN.reply}fd answer`);
    check("failure.d: …and still usable (a turn streams)", use.ok, `${use.status}`);
    // the turn added messages to the original, so the OLD copy no longer matches (count is EQUAL-or-refused):
    const stale = await finalize(A, o.ref, copy.ref);
    check("failure.d: the old copy no longer matches the grown original -> 409 copy_mismatch (nothing deleted)", isRefusal(stale, 409, "copy_mismatch") && (await countOf(`SELECT count(*) AS n FROM chat WHERE id = $1`, [o.src.chat.id])) === 1, `${stale.status} ${stale.text.slice(0, 100)}`);
    const grown = await srcOf(o.ref);
    const copy2 = await makeCopy(A, shared.charP, grown);
    const r2 = await finalize(A, o.ref, copy2.ref);
    check("failure.d: a retry with a fresh copy after removing the trigger succeeds", r2.status === 200, `${r2.status} ${r2.text.slice(0, 140)}`);
    check("failure.d: …and the original is gone", (await countOf(`SELECT count(*) AS n FROM chat WHERE id = $1`, [o.src.chat.id])) === 0);
  }
  // (d2) THE atomicity check: a PUBLISHED original WITH images, deleteImages:true, the delete failing AFTER the
  // tombstone and the prompt blanking ran in the same transaction (trigger) — and, separately, a stale version.
  // Both must leave the publication LIVE, the images present and every prompt unblanked.
  {
    const d2Task = `mpd2tsk${tag()} fdp`; // its own canaries: section dump greps the whole DB for CAN.imgp / CAN.task / CAN.refused
    const o = await publishedWithImages(A, shared.charP, "fdp", { text: `${CAN.user}fdp`, imgPrompt: `mpd2img${tag()} fdp`, taskPrompt: d2Task, refusedPrompt: `mpd2rfs${tag()} fdp` });
    check("failure.d2: setup — the original is published", !!o.publicId, `${o.pubRes.status} ${o.pubRes.text.slice(0, 120)}`);
    const copy = await makeCopy(A, shared.charP, o.src);
    const fp0 = await footprint(o.src.chat.id, idsOf(o.src));
    const pubState = async () => (await q(`SELECT removed_at, removed_kind FROM published_chat WHERE public_id = $1`, [o.publicId]))[0];
    const untouched = async (what) => {
      const pub = await pubState();
      const imgs = await q(`SELECT id, chat_id FROM generated_image WHERE id = ANY($1::text[])`, [[...o.imgs.map((i) => i.id), o.refused.id]]);
      const t = await taskRow(o.task.id);
      const pf = await preflight(A, o.ref);
      check(`failure.d2 (${what}): the publication is still LIVE (not tombstoned)`, !!pub && pub.removed_at === null && pub.removed_kind === null, JSON.stringify(pub));
      check(`failure.d2 (${what}): …the preflight still reports published:true`, pf.body?.published === true, pf.text.slice(0, 120));
      check(`failure.d2 (${what}): …all 3 image rows still exist, still anchored to the chat`, imgs.length === 3 && imgs.every((i) => i.chat_id === o.src.chat.id), JSON.stringify(imgs));
      check(`failure.d2 (${what}): …the finished render task's prompt is NOT blanked (the blanking rolled back with the delete)`, t?.prompt === d2Task && t?.user_prompt === d2Task && t?.chat_id === o.src.chat.id, JSON.stringify(t));
      check(`failure.d2 (${what}): …and the original is byte-identical in every table`, fpEqual(fp0, await footprint(o.src.chat.id, idsOf(o.src))));
    };
    const trig = await withDeleteTrigger(o.src.chat.id, () => finalize(A, o.ref, copy.ref, true));
    check("failure.d2 (trigger): 500 delete_failed", isRefusal(trig, 500, "delete_failed"), `${trig.status} ${trig.text.slice(0, 140)}`);
    await untouched("trigger");
    const realV = await versionOf(A, o.ref);
    const stale = await finalize(A, o.ref, copy.ref, true, (realV ?? 0) + 1);
    check("failure.d2 (stale version): 409 copy_mismatch", isRefusal(stale, 409, "copy_mismatch"), `${stale.status} ${stale.text.slice(0, 140)}`);
    await untouched("stale version");
  }
  // (g) a count-NEUTRAL change to the original between the read and the finalize: the version token catches it
  {
    const o = await mk("fg");
    const v0 = await versionOf(A, o.ref);
    const copy = await makeCopy(A, shared.charP, o.src);
    const idx = o.src.messages.findIndex((m) => m.role === "user");
    const edit = await J(A, "PATCH", `/api/chats/${enc(o.ref)}`, { editIndex: idx, editContent: `${CAN.edit} fg edited after the copy`, messageId: o.src.messages[idx].id });
    const v1 = await versionOf(A, o.ref);
    check("failure.g: control — the edit was accepted and bumped the original's version", edit.status === 200 && v1 !== null && v0 !== null && v1 > v0, `${edit.status} ${v0} -> ${v1}`);
    check("failure.g: control — the message COUNT is unchanged (so only the version can catch this)", (await countOf(`SELECT count(*) AS n FROM chat_message WHERE chat_id = $1`, [o.src.chat.id])) === o.src.messages.length && (await countOf(`SELECT count(*) AS n FROM chat_message WHERE chat_id = $1`, [copy.id])) === o.src.messages.length);
    const r = await finalize(A, o.ref, copy.ref, false, v0);
    check("failure.g: finalize with the STALE version -> 409 copy_mismatch", isRefusal(r, 409, "copy_mismatch"), `${r.status} ${r.text.slice(0, 140)}`);
    const [row] = await q(`SELECT content FROM chat_message WHERE id = $1`, [o.src.messages[idx].id]);
    check("failure.g: …the original is intact and the EDIT is preserved", row?.content === `${CAN.edit} fg edited after the copy`, JSON.stringify(row));
  }
  // (h) a TRASHED copy as the target; a TRASHED original; missing / unknown body keys
  {
    const o = await mk("fh");
    const fp0 = await o.fp();
    const copy = await makeCopy(A, shared.charP, o.src);
    const t = await trash(A, copy.ref);
    check("failure.h: setup — the copy was soft-deleted (a chat_deleted row appeared)", t.status < 300 && (await countOf(`SELECT count(*) AS n FROM chat_deleted WHERE item_id = $1`, [copy.id])) === 1, `${t.status} ${t.text.slice(0, 100)}`);
    const r = await finalize(A, o.ref, copy.ref);
    check("failure.h: a TRASHED copy as the target -> 409 copy_mismatch", isRefusal(r, 409, "copy_mismatch"), `${r.status} ${r.text.slice(0, 140)}`);
    { const fpNow = await o.fp(); check("failure.h: …original intact", fpEqual(fp0, fpNow), fpDiff(fp0, fpNow)); }
    const live = await makeCopy(A, shared.charP, o.src);
    const missing = await J(A, "POST", makePrivateApi(o.ref), { privateChatRef: live.ref, deleteImages: false });
    check("failure.h: a body WITHOUT originalVersion -> 400", missing.status === 400, `${missing.status} ${missing.text.slice(0, 140)}`);
    const extra = await J(A, "POST", makePrivateApi(o.ref), { privateChatRef: live.ref, deleteImages: false, originalVersion: 0, userId: "x" });
    check("failure.h: an unknown key (STRICT body) -> 400", extra.status === 400, `${extra.status} ${extra.text.slice(0, 140)}`);
    { const fpNow = await o.fp(); check("failure.h: …neither deleted anything", fpEqual(fp0, fpNow), fpDiff(fp0, fpNow)); }
    // trashed ORIGINAL (soft-deleted in another tab mid-run): the preflight refuses to START
    // on it, but a finalize still HARD-deletes it — a soft delete keeps every plaintext row,
    // so "404, row stays" would report "made private" with the readable text left behind.
    const tr = await trash(A, o.ref);
    const pf = await preflight(A, o.ref);
    check("failure.h: a TRASHED original — preflight eligible:false reason not_available", tr.status < 300 && pf.body?.eligible === false && pf.body?.reason === "not_available", `${tr.status} ${pf.text.slice(0, 120)}`);
    // read the version straight from the row: the trashed original no longer answers GET
    const [vrow] = await q(`SELECT version FROM chat WHERE id = $1`, [o.src.chat.id]);
    const f = await J(A, "POST", makePrivateApi(o.ref), { privateChatRef: live.ref, deleteImages: false, originalVersion: Number(vrow?.version) });
    const left = {
      chat: await countOf(`SELECT count(*) AS n FROM chat WHERE id = $1`, [o.src.chat.id]),
      trash: await countOf(`SELECT count(*) AS n FROM chat_deleted WHERE item_id = $1`, [o.src.chat.id]),
      msgs: await countOf(`SELECT count(*) AS n FROM chat_message WHERE chat_id = $1`, [o.src.chat.id]),
    };
    check("failure.h: …finalize -> 200, and the trashed original is HARD-deleted (no chat row, no trash row, no messages)", f.status === 200 && left.chat === 0 && left.trash === 0 && left.msgs === 0, `${f.status} ${f.text.slice(0, 120)} ${JSON.stringify(left)}`);
  }
  // (e) a failing upload batch (wire-level; the orchestrator itself is not driven)
  {
    const o = await mk("fe");
    const fp0 = await o.fp();
    const P = await createPrivateChat(A.c, shared.charP, A.master);
    const [prow] = await q(`SELECT id FROM chat WHERE short_id = $1`, [P.ref]);
    const wire = [];
    for (const m of o.src.messages) {
      const id = crypto.randomUUID();
      wire.push({ id, role: m.role, content: await pc.sealText(P.dek, msgBinding(P, id), m.content) });
    }
    const bad = await withInsertTrigger(prow.id, () => J(A, "POST", urls.privateChatMessagesApi(P.ref), { messages: wire }));
    check("failure.e: a failing upload batch -> error status", bad.status >= 400, `${bad.status}`);
    check("failure.e: …nothing stored for it, original untouched", (await countOf(`SELECT count(*) AS n FROM chat_message WHERE chat_id = $1`, [prow.id])) === 0 && fpEqual(fp0, await o.fp()));
    const fin0 = await finalize(A, o.ref, P.ref);
    check("failure.e: finalizing the EMPTY copy -> copy_mismatch, original intact", fin0.status === 409 && fin0.body?.code === "copy_mismatch" && fpEqual(fp0, await o.fp()), `${fin0.status} ${fin0.text.slice(0, 100)}`);
    const ok = await J(A, "POST", urls.privateChatMessagesApi(P.ref), { messages: wire });
    check("failure.e: re-uploading the same batch after the failure stores it once", ok.status === 201 && (await countOf(`SELECT count(*) AS n FROM chat_message WHERE chat_id = $1`, [prow.id])) === o.src.messages.length, `${ok.status}`);
    const fin1 = await finalize(A, o.ref, P.ref);
    check("failure.e: finalize now completes (200) with no duplicated messages", fin1.status === 200 && (await countOf(`SELECT count(*) AS n FROM chat_message WHERE chat_id = $1`, [prow.id])) === o.src.messages.length, `${fin1.status} ${fin1.text.slice(0, 100)}`);
  }
};

// ── 3. legal hold ────────────────────────────────────────────────────────────
S.hold = async () => {
  const H = U.h;
  console.log("\n3. legal hold — a held account cannot destroy its chat");
  const hold = await import("../src/lib/community/legal-hold.ts");
  const ref = await mkNormal(H, shared.charH, 2, `${CAN.user}hold`, 0);
  const src = await srcOf(ref);
  const msgIds = idsOf(src);
  const copy = await makeCopy(H, shared.charH, src);
  // a publication + an image that must stay untouched
  const pubChar = await seedCatalog(src.chat, H.id);
  const pub = await publishChat(H, { chatId: src.chat.id, title: `Held story ${RUN}` });
  const img = await seedImage(H.id, src.chat, 0, "hold");
  // The NON-held twin: the same shape (2 turns, 1 image, published) on A, who holds no hold.
  const A = U.a;
  const twinRef = await mkNormal(A, shared.charP, 2, `${CAN.user}holdtwin`, 0);
  const twin = await srcOf(twinRef);
  await seedCatalog(twin.chat, A.id);
  const twinPub = await publishChat(A, { chatId: twin.chat.id, title: `Twin story ${RUN}` });
  await seedImage(A.id, twin.chat, 0, "holdtwin");
  const pfOpen = await preflight(H, ref); // the held chat BEFORE the hold
  const pfTwin = await preflight(A, twinRef);
  check("hold.setup: both the held account's chat and its twin are published", pfOpen.body?.published === true && pfTwin.body?.published === true && !!twinPub.body?.publicId, `${pfOpen.text.slice(0, 100)} | ${pfTwin.text.slice(0, 100)}`);
  const fp0 = await footprint(src.chat.id, msgIds);
  const imgBefore = await q(`SELECT chat_id FROM generated_image WHERE id = $1`, [img.id]);
  const row = await hold.placeHold({ userId: H.id, placedBy: U.a.id, reason: "csam_report", until: hold.holdUntil(hold.HOLD_DAYS_CA), reference: `makepriv-${RUN}` });
  cleanupState.holds.push(row.id);
  const pfHeld = await preflight(H, ref);
  check("hold.preflight: control — the non-held twin's preflight is eligible with real counts", pfTwin.status === 200 && pfTwin.body?.eligible === true && pfTwin.body?.messageCount > 0 && pfTwin.body?.imageCount === 1, pfTwin.text.slice(0, 160));
  check("hold.preflight: a held account's preflight is IDENTICAL, values included, to the same chat before the hold AND to the non-held twin (no 'hold')", pfHeld.status === 200 && sortedJson(pfHeld.body) === sortedJson(pfOpen.body) && sortedJson(pfHeld.body) === sortedJson(pfTwin.body) && !/hold/i.test(pfHeld.text), `held ${pfHeld.text.slice(0, 120)} | before ${pfOpen.text.slice(0, 120)} | twin ${pfTwin.text.slice(0, 120)}`);
  const r = await finalize(H, ref, copy.ref, true);
  check("hold.finalize: generic 409 {code:'conflict'}", r.status === 409 && r.body?.code === "conflict", `${r.status} ${r.text.slice(0, 160)}`);
  check("hold.finalize: the body never says 'hold' (nor 'legal')", !/hold|legal/i.test(r.text), r.text.slice(0, 160));
  check("hold.finalize: the original is intact in EVERY table", fpEqual(fp0, await footprint(src.chat.id, msgIds)));
  const imgAfter = await q(`SELECT chat_id FROM generated_image WHERE id = $1`, [img.id]);
  check("hold.finalize: images untouched even with deleteImages:true (row present, anchor kept)", imgAfter.length === 1 && imgAfter[0].chat_id === imgBefore[0]?.chat_id);
  if (pub.status === 200 && pub.body?.publicId) {
    const [pr] = await q(`SELECT removed_at, removed_kind FROM published_chat WHERE public_id = $1`, [pub.body.publicId]);
    check("hold.finalize: the publication is NOT tombstoned", pr && pr.removed_at === null, JSON.stringify(pr));
  } else check("hold.finalize: (setup) the chat published so the tombstone check means something", false, `${pub.status} ${pub.text.slice(0, 140)}`);
  const rel = await hold.releaseHold(row.id, U.a.id);
  check("hold.release: the hold releases", rel.ok === true, JSON.stringify(rel));
  const r2 = await finalize(H, ref, copy.ref, false);
  check("hold.release: after release the SAME request succeeds (200)", r2.status === 200, `${r2.status} ${r2.text.slice(0, 160)}`);
  void pubChar;
};

// ── 4. published chat ────────────────────────────────────────────────────────
S.published = async () => {
  const A = U.a;
  const B = U.b;
  console.log("\n4. published chat — the publication is tombstoned, forks are untouched");
  const ref = await mkNormal(A, shared.charP, 2, `${CAN.user}pub`, 0);
  const src = await srcOf(ref);
  await seedCatalog(src.chat, A.id);
  const pub = await publishChat(A, { chatId: src.chat.id, title: `Convert me ${RUN}` });
  const publicId = pub.body?.publicId;
  check("published.setup: the chat published", pub.status === 200 && !!publicId, `${pub.status} ${pub.text.slice(0, 160)}`);
  if (!publicId) return;
  const pf = await preflight(A, ref);
  check("published.preflight: reports published:true", pf.body?.published === true, pf.text.slice(0, 160));
  const forkRes = await J(B, "POST", `/api/community/chats/${enc(publicId)}/fork`, {});
  const forkRef = forkRes.body?.chat?.id ?? forkRes.body?.chatId ?? forkRes.body?.id;
  check("published.setup: B forked it", forkRes.status < 300 && !!forkRef, `${forkRes.status} ${forkRes.text.slice(0, 160)}`);
  const [forkRow] = await q(`SELECT id, short_id FROM chat WHERE (short_id = $1 OR id = $1) AND user_id = $2`, [String(forkRef), B.id]);
  const forkIds = forkRow ? (await q(`SELECT id FROM chat_message WHERE chat_id = $1`, [forkRow.id])).map((r) => r.id) : [];
  const forkFp0 = forkRow ? await footprint(forkRow.id, forkIds) : new Map();
  const copy = await makeCopy(A, shared.charP, src);
  const pubMsgs0 = await countOf(`SELECT count(*) AS n FROM published_chat_message WHERE published_chat_id = $1`, [publicId]);
  const fin = await finalize(A, ref, copy.ref);
  check("published.finalize: 200", fin.status === 200, `${fin.status} ${fin.text.slice(0, 160)}`);
  const [pr] = await q(`SELECT removed_at, removed_kind FROM published_chat WHERE public_id = $1`, [publicId]);
  check("published.tombstone: published_chat row kept and tombstoned as an author removal", !!pr && pr.removed_at !== null && pr.removed_kind === "author", JSON.stringify(pr));
  check("published.tombstone: …its published_chat_message rows are KEPT (what others read and forked; the moderation record)", pubMsgs0 > 0 && (await countOf(`SELECT count(*) AS n FROM published_chat_message WHERE published_chat_id = $1`, [publicId])) === pubMsgs0, String(pubMsgs0));
  const page = await fetch(`${BASE}/s/${publicId}`, { redirect: "manual" });
  const html = page.status === 200 ? await page.text() : "";
  check("published.page: the public page 404s or shows the author-removal stub", page.status === 404 || (page.status === 200 && html.includes("deleted by its author")), `${page.status}`);
  check("published.page: …and renders no transcript", !html.includes(`${CAN.user}pub`));
  if (forkRow) {
    check("published.forks: B's fork is untouched in every table", fpEqual(forkFp0, await footprint(forkRow.id, forkIds)) && fpTotal(forkFp0) > 0);
    const bFork = await B.c.fetch(`/api/chats/${enc(forkRow.short_id)}`);
    check("published.forks: …and B can still open it (200)", bFork.status === 200, String(bFork.status));
  }
};

// ── 5. images ────────────────────────────────────────────────────────────────
S.images = async () => {
  const A = U.a;
  console.log("\n5. images — keep detached, or delete through the image door");
  const mk = async (label) => {
    const ref = await mkNormal(A, shared.charP, 1, `${CAN.user}${label}`, 0);
    const src = await srcOf(ref);
    return { ref, src };
  };
  const keep = await mk("ik");
  const other = await mk("io");
  const imgsKeep = [];
  for (let i = 0; i < 3; i++) imgsKeep.push(await seedImage(A.id, keep.src.chat, i, `keep${i}`));
  const imgsOther = [await seedImage(A.id, other.src.chat, 0, "other0"), await seedImage(A.id, other.src.chat, 1, "other1")];
  const pf = await preflight(A, keep.ref);
  check("images.preflight: imageCount === 3", pf.body?.imageCount === 3, pf.text.slice(0, 160));
  const copy = await makeCopy(A, shared.charP, keep.src);
  const fin = await finalize(A, keep.ref, copy.ref, false);
  check("images.keep: 200 with detached:3, deleted:0", fin.status === 200 && fin.body?.images?.detached === 3 && fin.body?.images?.deleted === 0, `${fin.status} ${fin.text.slice(0, 160)}`);
  const rows = await q(`SELECT id, chat_id FROM generated_image WHERE id = ANY($1::text[])`, [imgsKeep.map((i) => i.id)]);
  check("images.keep: all 3 rows survive with chat_id IS NULL", rows.length === 3 && rows.every((r) => r.chat_id === null), JSON.stringify(rows));
  const list = await A.c.fetch(urls.IMAGES_API);
  const listText = await list.text();
  check("images.keep: still listed in My images (GET /api/images)", list.status === 200 && imgsKeep.every((i) => listText.includes(i.ref)), `${list.status}`);
  // delete variant on the second chat; the first chat's (now detached) images and the third chat's stay
  const del = await mk("id");
  const delImgs = [await seedImage(A.id, del.src.chat, 0, "del0"), await seedImage(A.id, del.src.chat, 1, "del1")];
  const copy2 = await makeCopy(A, shared.charP, del.src);
  const fin2 = await finalize(A, del.ref, copy2.ref, true);
  check("images.delete: 200 with deleted:2, detached:0", fin2.status === 200 && fin2.body?.images?.deleted === 2 && fin2.body?.images?.detached === 0, `${fin2.status} ${fin2.text.slice(0, 160)}`);
  check("images.delete: the 2 rows are gone (through the image door)", (await countOf(`SELECT count(*) AS n FROM generated_image WHERE id = ANY($1::text[])`, [delImgs.map((i) => i.id)])) === 0);
  const list2 = await (await A.c.fetch(urls.IMAGES_API)).text();
  check("images.delete: …and no longer listed in My images", delImgs.every((i) => !list2.includes(i.ref)));
  check("images.delete: the earlier detached images are untouched", (await countOf(`SELECT count(*) AS n FROM generated_image WHERE id = ANY($1::text[])`, [imgsKeep.map((i) => i.id)])) === 3);
  const o = await q(`SELECT id, chat_id FROM generated_image WHERE id = ANY($1::text[])`, [imgsOther.map((i) => i.id)]);
  check("images.isolation: images of the user's OTHER chat are untouched (still anchored)", o.length === 2 && o.every((r) => r.chat_id === other.src.chat.id), JSON.stringify(o));
};

// ── 6. pass gate ─────────────────────────────────────────────────────────────
S.pass = async () => {
  const C = U.c;
  console.log("\n6. pass gate — a lapsed pass blocks Make private, not Copy / Publish");
  // built while entitled, then lapsed
  await grantPass(C.id, { lapsed: false });
  const ref = await mkNormal(C, shared.charC, 2, `${CAN.user}pass`, 0);
  const src = await srcOf(ref);
  const copy = await makeCopy(C, shared.charC, src);
  const plainBefore = ["a first line", "a second line"];
  const msgs = [{ id: crypto.randomUUID(), role: "user", text: plainBefore[0] }, { id: crypto.randomUUID(), role: "character", text: plainBefore[1] }];
  for (const m of msgs) m.content = await pc.sealText(copy.P.dek, msgBinding(copy.P, m.id), m.text);
  await J(C, "POST", urls.privateChatMessagesApi(copy.ref), { messages: msgs.map((m) => ({ id: m.id, role: m.role, content: m.content })) });
  await grantPass(C.id, { lapsed: true });
  const fp0 = await footprint(src.chat.id, idsOf(src));
  const pf = await preflight(C, ref);
  check("pass.preflight: eligible:false, reason private_pass_lapsed", pf.status === 200 && pf.body?.eligible === false && pf.body?.reason === "private_pass_lapsed", `${pf.status} ${pf.text.slice(0, 160)}`);
  const fin = await finalize(C, ref, copy.ref);
  check("pass.finalize: 403 private_pass_lapsed", fin.status === 403 && fin.body?.code === "private_pass_lapsed", `${fin.status} ${fin.text.slice(0, 160)}`);
  check("pass.finalize: the original is intact", fpEqual(fp0, await footprint(src.chat.id, idsOf(src))));
  // copy-to-normal on the existing private chat is allowed
  const privSrc = await srcOf(copy.ref);
  const hashBefore = (await q(`SELECT md5(string_agg(x::text, '|' ORDER BY x::text)) AS h FROM chat_message x WHERE chat_id = $1`, [copy.id]))[0].h;
  const body = { title: "Copied while lapsed", messages: privSrc.messages.map(() => null) };
  const opened = await readAndOpen(C.c, copy.ref, { passphrase: C.passphrase });
  body.messages = opened.messages.map((m) => ({ role: m.role, content: m.text }));
  const cp = await copyOut(C, copy.ref, body);
  check("pass.copy: copy-to-normal on a private chat while LAPSED -> 201", cp.status === 201, `${cp.status} ${cp.text.slice(0, 160)}`);
  const newRef = cp.body?.chat?.id;
  const newSrc = newRef ? await srcOf(newRef) : null;
  check("pass.copy: the new chat is a NORMAL chat holding the plaintext", !!newSrc && newSrc.chat.private === false && newSrc.messages.map((m) => m.content).join("|") === opened.messages.map((m) => m.text).join("|"));
  const hashAfter = (await q(`SELECT md5(string_agg(x::text, '|' ORDER BY x::text)) AS h FROM chat_message x WHERE chat_id = $1`, [copy.id]))[0].h;
  check("pass.copy: the private original is byte-identical and still all envelopes", hashBefore === hashAfter && (await allEnvelopes(copy.id)));
  // publishing a copy is allowed
  await seedCatalog((await srcOf(copy.ref)).chat, C.id);
  const pub = await publishChat(C, { chatId: copy.id, title: `Lapsed publish ${RUN}`, transcript: opened.messages.map((m) => ({ role: m.role, content: m.text })) });
  check("pass.publish: publishing a copy of a private chat while lapsed -> 200", pub.status === 200, `${pub.status} ${pub.text.slice(0, 160)}`);
};

// ── 7. copy to a normal chat ─────────────────────────────────────────────────
S.copy = async () => {
  const A = U.a;
  console.log("\n7. copy to a normal chat");
  const P = await createPrivateChat(A.c, shared.charP, A.master);
  const [prow] = await q(`SELECT id FROM chat WHERE short_id = $1`, [P.ref]);
  const mk = async (role, text, swipes) => {
    const id = crypto.randomUUID();
    const b = msgBinding(P, id);
    const o = { id, role };
    if (swipes) {
      o.swipes = await Promise.all(swipes.map((s) => pc.sealText(P.dek, b, s)));
      o.swipeId = 1;
      o.content = o.swipes[1];
    } else o.content = await pc.sealText(P.dek, b, text);
    return o;
  };
  const plain = [];
  const wire = [];
  for (let i = 0; i < 10; i++) {
    const role = i % 2 === 0 ? "user" : "character";
    const text = `${CAN.user}cp ${i} ${filler(500 + i)}`;
    if (role === "character" && i === 3) {
      const sw = [`${CAN.swipe}cp zero`, `${CAN.swipe}cp one`];
      wire.push(await mk(role, null, sw));
      plain.push({ role, content: sw[1], swipes: sw, swipeId: 1 });
    } else {
      const w = await mk(role, text);
      if (i === 4) w.hidden = true;
      wire.push(w);
      plain.push({ role, content: text, ...(i === 4 ? { hidden: true } : {}) });
    }
  }
  const up = await J(A, "POST", urls.privateChatMessagesApi(P.ref), { messages: wire });
  check("copy.setup: the private chat stored 10 sealed messages", up.status === 201, `${up.status} ${up.text.slice(0, 120)}`);
  const [chat0] = await q(`SELECT lineage_id, character_id FROM chat WHERE id = $1`, [prow.id]);
  const privFp = await q(`SELECT md5(string_agg(x::text, '|' ORDER BY x::text)) AS h FROM chat_message x WHERE chat_id = $1`, [prow.id]);
  // the contrast control for the memory pointers below: an ORDINARY chat of comparable size
  const ordinaryRef = await mkNormal(A, shared.charP, 3, `${CAN.user}cpo`, 0);
  const NOTE = `${CAN.edit} a note for the copy`;
  const r = await copyOut(A, P.ref, { title: `Plain copy ${RUN}`, authorsNote: NOTE, messages: plain.map((m) => ({ role: m.role, content: m.content, ...(m.hidden ? { hidden: true } : {}), ...(m.swipes ? { swipes: m.swipes, swipeId: m.swipeId } : {}) })) });
  check("copy.ok: 201 {chat}", r.status === 201 && !!r.body?.chat?.id, `${r.status} ${r.text.slice(0, 160)}`);
  const n = r.body?.chat?.id ? await srcOf(r.body.chat.id) : null;
  check("copy.ok: a NORMAL chat with the same character and snapshot", !!n && n.chat.private === false && n.chat.lineage_id === chat0.lineage_id && n.chat.character_id === chat0.character_id);
  check("copy.ok: order / roles / plaintext / hidden / swipes / active swipe preserved", !!n && n.messages.length === plain.length && n.messages.every((m, i) => m.role === plain[i].role && m.content === plain[i].content && Boolean(m.hidden) === Boolean(plain[i].hidden) && (plain[i].swipes ? JSON.stringify(m.swipes) === JSON.stringify(plain[i].swipes) && m.swipe_id === plain[i].swipeId : m.swipes.length === 0)));
  check("copy.ok: the private original is byte-identical", (await q(`SELECT md5(string_agg(x::text, '|' ORDER BY x::text)) AS h FROM chat_message x WHERE chat_id = $1`, [prow.id]))[0].h === privFp[0].h && (await allEnvelopes(prow.id)));
  // an envelope in the body
  const env = await pc.sealText(P.dek, msgBinding(P, crypto.randomUUID()), "sealed");
  const chatsBefore = await countOf(`SELECT count(*) AS n FROM chat WHERE user_id = $1`, [A.id]);
  const bad = await copyOut(A, P.ref, { title: "x", messages: [{ role: "user", content: env }] }, false);
  check("copy.envelope: an envelope in the body -> 400 ciphertext_in_prompt, no chat created", isRefusal(bad, 400, "ciphertext_in_prompt") && (await countOf(`SELECT count(*) AS n FROM chat WHERE user_id = $1`, [A.id])) === chatsBefore, `${bad.status} ${bad.text.slice(0, 120)}`);
  const badSwipe = await copyOut(A, P.ref, { title: "x", messages: [{ role: "character", content: "hi", swipes: ["hi", env], swipeId: 0 }] }, false);
  check("copy.envelope: an envelope hidden in a swipe -> 400 ciphertext_in_prompt", isRefusal(badSwipe, 400, "ciphertext_in_prompt"), `${badSwipe.status} ${badSwipe.text.slice(0, 100)}`);
  const badNote = await copyOut(A, P.ref, { title: "x", authorsNote: env, messages: [{ role: "user", content: "hi" }] }, false);
  check("copy.envelope: an envelope in the author's note -> 400 ciphertext_in_prompt", isRefusal(badNote, 400, "ciphertext_in_prompt"), `${badNote.status} ${badNote.text.slice(0, 100)}`);
  const normalRef = await mkNormal(A, shared.charP, 1, `${CAN.user}cpn`, 0);
  const onNormal = await copyOut(A, normalRef, { title: "x", messages: [{ role: "user", content: "hello" }] }, false);
  check("copy.source: a NORMAL chat as the source -> 409 not_private", isRefusal(onNormal, 409, "not_private"), `${onNormal.status} ${onNormal.text.slice(0, 120)}`);
  if (n) {
    const [cn] = await q(`SELECT authors_note FROM chat WHERE id = $1`, [n.chat.id]);
    check("copy.ok: the author's note came along", cn?.authors_note === NOTE, JSON.stringify(cn));
  }
  // MEMORY POINTERS (asserted directly): the copied history must not drag through the METERED summariser / extractor
  // on the first reply, so the copy is born with summarised_through = extracted_through = its message count and has
  // no memory job queued. A summariser debit check cannot show that with ten short messages (it never triggers), so
  // the mechanism itself is asserted, with a CONTRAST CONTROL: an ordinary chat is NOT born that way.
  const pointers = (id) => q(`SELECT summarised_through AS s, extracted_through AS e, (SELECT count(*)::int FROM chat_memory_job j WHERE j.chat_id = chat.id) AS jobs, (SELECT count(*)::int FROM chat_message m WHERE m.chat_id = chat.id) AS msgs FROM chat WHERE id = $1`, [id]).then((r) => r[0]);
  if (n) {
    const p0 = await pointers(n.chat.id);
    const ordinary = await pointers((await srcOf(ordinaryRef)).chat.id);
    check("copy.summary: the copy is born with summarised_through = extracted_through = its message count", p0?.msgs === plain.length && p0.s === plain.length && p0.e === plain.length, JSON.stringify(p0));
    check("copy.summary: …and no chat_memory_job row exists for it", p0?.jobs === 0, JSON.stringify(p0));
    check("copy.summary: control — an ORDINARY chat is not born that way (summarised_through < its message count), so the pointer check discriminates", ordinary && ordinary.s < ordinary.msgs, JSON.stringify(ordinary));
    const t = await turn(A, r.body.chat.id, "A first new line.", "A first new answer.");
    await sleep(3000);
    const p1 = await pointers(n.chat.id);
    check("copy.summary: a first turn on the copy streams, and the pointers never go back (no re-summarising of the copied history)", t.ok && p1.s >= plain.length && p1.e >= plain.length, `${t.status} ${JSON.stringify(p1)}`);
  }
};

// ── 8. publish a copy of a private chat ──────────────────────────────────────
S.publish = async () => {
  const A = U.a;
  console.log("\n8. publish a copy of a private chat");
  const P = await createPrivateChat(A.c, shared.charP, A.master);
  const [prow] = await q(`SELECT id, lineage_id, character_id FROM chat WHERE short_id = $1`, [P.ref]);
  const texts = [`${CAN.user}pb one`, `${CAN.reply}pb two`, `${CAN.user}pb three`, `${CAN.reply}pb four`];
  const wire = [];
  for (const [i, t] of texts.entries()) {
    const id = crypto.randomUUID();
    wire.push({ id, role: i % 2 === 0 ? "user" : "character", content: await pc.sealText(P.dek, msgBinding(P, id), t) });
  }
  await J(A, "POST", urls.privateChatMessagesApi(P.ref), { messages: wire });
  await seedCatalog(prow, A.id);
  const hash0 = (await q(`SELECT md5(string_agg(x::text, '|' ORDER BY x::text)) AS h FROM chat_message x WHERE chat_id = $1`, [prow.id]))[0].h;
  const noT = await publishChat(A, { chatId: prow.id, title: `Private no transcript ${RUN}` });
  check("publish.no-transcript: a private source WITHOUT transcript -> 400 transcript_required", isRefusal(noT, 400, "transcript_required"), `${noT.status} ${noT.text.slice(0, 140)}`);
  const normalRef = await mkNormal(A, shared.charP, 1, `${CAN.user}pbn`, 0);
  const [nrow] = await q(`SELECT id, lineage_id, character_id FROM chat WHERE short_id = $1`, [normalRef]);
  await seedCatalog(nrow, A.id).catch(() => null);
  const onNormal = await publishChat(A, { chatId: nrow.id, title: `Normal with transcript ${RUN}`, transcript: [{ role: "user", content: "x" }] });
  check("publish.normal: `transcript` on a NORMAL source -> 400 transcript_refused", isRefusal(onNormal, 400, "transcript_refused"), `${onNormal.status} ${onNormal.text.slice(0, 140)}`);
  const withT = await publishChat(A, { chatId: prow.id, title: `Private with transcript ${RUN}`, transcript: texts.map((t, i) => ({ role: i % 2 === 0 ? "user" : "character", content: t })) });
  check("publish.ok: with a transcript -> 200 {publicId}", withT.status === 200 && !!withT.body?.publicId, `${withT.status} ${withT.text.slice(0, 160)}`);
  if (withT.body?.publicId) {
    const rows = await q(`SELECT content FROM published_chat_message WHERE published_chat_id = $1 ORDER BY seq`, [withT.body.publicId]);
    check("publish.ok: published_chat_message holds the PLAINTEXT (public by the user's act)", rows.length > 0 && texts.every((t) => rows.some((r) => String(r.content).includes(t))), JSON.stringify(rows).slice(0, 160));
  }
  const hash1 = (await q(`SELECT md5(string_agg(x::text, '|' ORDER BY x::text)) AS h FROM chat_message x WHERE chat_id = $1`, [prow.id]))[0].h;
  check("publish.ok: the private original is byte-identical and still all envelopes", hash0 === hash1 && (await allEnvelopes(prow.id)));
  const nCountBefore = await countOf(`SELECT count(*) AS n FROM published_chat WHERE source_chat_id = $1`, [prow.id]);
  check("publish.ok: exactly one publication row sources the private chat", nCountBefore === 1, String(nCountBefore));
};

// ── 9. isolation ─────────────────────────────────────────────────────────────
S.isolation = async () => {
  const A = U.a;
  const B = U.b;
  console.log("\n9. isolation — B cannot touch A's chats");
  const aRef = await mkNormal(A, shared.charP, 2, `${CAN.user}iso`, 0);
  const aSrc = await srcOf(aRef);
  const aCopy = await makeCopy(A, shared.charP, aSrc);
  const bRef = await mkNormal(B, shared.charB, 2, `${CAN.user}isob`, 0);
  const bSrc = await srcOf(bRef);
  const bCopy = await makeCopy(B, shared.charB, bSrc);
  const aFp = await footprint(aSrc.chat.id, idsOf(aSrc));
  const aPrivFp = await footprint(aCopy.id, []);
  const bFp = await footprint(bSrc.chat.id, idsOf(bSrc));
  check("isolation.preflight: B cannot preflight A's chat (404)", (await preflight(B, aRef)).status === 404);
  check("isolation.finalize: B cannot finalize A's chat with B's own private copy (404)", (await finalize(B, aRef, bCopy.ref)).status === 404);
  const useAs = await finalize(B, bRef, aCopy.ref);
  check("isolation.target: B cannot use A's PRIVATE chat as their copy target -> 404 (foreign = unknown)", isRefusal(useAs, 404), `${useAs.status} ${useAs.text.slice(0, 100)}`);
  check("isolation.copy: B cannot copy-to-normal A's private chat (404)", (await copyOut(B, aCopy.ref, { title: "stolen", messages: [{ role: "user", content: "hi" }] }, false)).status === 404);
  const pubB = await publishChat(B, { chatId: aCopy.id, title: "stolen", transcript: [{ role: "user", content: "hi" }] });
  check("isolation.publish: B cannot publish A's private chat (404)", pubB.status === 404, `${pubB.status} ${pubB.text.slice(0, 100)}`);
  check("isolation.untouched: A's chats are intact after every refused attempt", fpEqual(aFp, await footprint(aSrc.chat.id, idsOf(aSrc))) && fpEqual(aPrivFp, await footprint(aCopy.id, [])));
  // A's conversion does not touch B's rows
  const fin = await finalize(A, aRef, aCopy.ref);
  check("isolation.convert: A's own conversion succeeds", fin.status === 200, `${fin.status} ${fin.text.slice(0, 100)}`);
  check("isolation.convert: B's chat + private copy are untouched by A's conversion", fpEqual(bFp, await footprint(bSrc.chat.id, idsOf(bSrc))) && (await countOf(`SELECT count(*) AS n FROM chat WHERE id = $1`, [bCopy.id])) === 1);
};

// ── 10. deleteChatsForCharacter ──────────────────────────────────────────────
S.chardelete = async () => {
  const A = U.a;
  console.log("\n10. deleteChatsForCharacter leaves no vector_memory");
  const charRef = await mkChar(A, `MPD ${RUN}`);
  const ref = await mkNormal(A, charRef, 2, `${CAN.user}cd`, 0);
  const src = await srcOf(ref);
  await q(`INSERT INTO vector_memory (user_id, collection_id, idx, hash, content, embedding) VALUES ($1,$2,0,$3,$4, array_fill(0.1::real, ARRAY[384])::vector)`, [A.id, src.chat.id, Math.floor(Math.random() * 1e12), `${CAN.seed} cd vector`]);
  check("chardelete.control: the chat has a vector_memory row before the delete", (await countOf(`SELECT count(*) AS n FROM vector_memory WHERE collection_id = $1`, [src.chat.id])) === 1);
  const del = await A.c.fetch(`/api/characters/${enc(charRef)}`, { method: "DELETE", headers: { Origin: BASE } });
  check("chardelete: DELETE /api/characters/<ref> (also delete chats) -> 2xx", del.status < 300, `${del.status}`);
  check("chardelete: the chat is gone", (await countOf(`SELECT count(*) AS n FROM chat WHERE id = $1`, [src.chat.id])) === 0);
  check("chardelete: NO vector_memory row remains for the deleted chat", (await countOf(`SELECT count(*) AS n FROM vector_memory WHERE collection_id = $1`, [src.chat.id])) === 0);
};

// ── 11. `fresh: true` ────────────────────────────────────────────────────────
S.fresh = async () => {
  const A = U.a;
  console.log("\n11. fresh — `fresh:true` never reuses the empty draft");
  const charRef = await mkChar(A, `MPF ${RUN}`);
  const d1 = await createPrivateChat(A.c, charRef, A.master);
  const d2 = await createPrivateChat(A.c, charRef, A.master);
  check("fresh.control: WITHOUT `fresh`, a second private create hands back the SAME empty draft", d1.res.status === 201 && !!d1.ref && d2.ref === d1.ref, `${d1.res.status} ${d1.ref} / ${d2.res.status} ${d2.ref}`);
  const d3 = await createPrivateChat(A.c, charRef, A.master, { fresh: true });
  check("fresh: `fresh:true` creates a NEW private chat even though an empty private draft exists", d3.res.status === 201 && !!d3.ref && d3.ref !== d1.ref, `${d3.res.status} ${d3.ref} vs ${d1.ref}`);
  const rows = await q(`SELECT short_id, private, (SELECT count(*)::int FROM chat_message m WHERE m.chat_id = chat.id) AS msgs FROM chat WHERE short_id = ANY($1::text[])`, [[d1.ref, d3.ref]]);
  check("fresh: …both exist, both private, both EMPTY (no server-written opener)", rows.length === 2 && rows.every((r) => r.private === true && r.msgs === 0), JSON.stringify(rows));
  // normal chats: same contract (control without `fresh`, then with)
  const n1 = await J(A, "POST", `/api/characters/${enc(charRef)}/chats`, { action: "new" });
  const n2 = await J(A, "POST", `/api/characters/${enc(charRef)}/chats`, { action: "new" });
  const n3 = await J(A, "POST", `/api/characters/${enc(charRef)}/chats`, { action: "new", fresh: true });
  check("fresh.normal: control — without `fresh` the empty normal draft is reused; with it a new chat is made", !!n1.body?.chat?.id && n2.body?.chat?.id === n1.body.chat.id && !!n3.body?.chat?.id && n3.body.chat.id !== n1.body.chat.id, `${n1.body?.chat?.id} ${n2.body?.chat?.id} ${n3.body?.chat?.id}`);
};

// ── 12. the dump, on a PUBLISHED original with images ────────────────────────
S.dump = async () => {
  const A = U.a;
  console.log("\n12. dump — a published original with images: what is gone, and the named exceptions");
  const o = await publishedWithImages(A, shared.charP, "dmp", { text: CAN.pub, imgPrompt: `${CAN.imgp} prompt`, taskPrompt: `${CAN.task} prompt`, refusedPrompt: `${CAN.refused} prompt` });
  check("dump.setup: the original is published", !!o.publicId, `${o.pubRes.status} ${o.pubRes.text.slice(0, 120)}`);
  if (!o.publicId) return;
  const pf = await preflight(A, o.ref);
  check("dump.preflight: eligible, published, 2 images + 1 blocked (refused) image counted separately", pf.body?.eligible === true && pf.body?.published === true && pf.body?.imageCount === 2 && pf.body?.blockedImageCount === 1 && pf.body?.messageCount === o.src.messages.length, pf.text.slice(0, 200));
  const canaries = [CAN.pub, CAN.imgp, CAN.task, CAN.refused];
  const dumper = pickDumper(process.env.DATABASE_URL);
  const needles = canaries.flatMap(canaryForms);
  const dumpFind = () => (dumper ? searchPgDump(dumper, needles) : searchRowsAsJson(pool, needles));
  const ctl = await dumpFind();
  check("dump.control: the dump search FINDS all four canaries before the conversion", canaries.every((c) => ctl.found.has(`plain:${c}`)), JSON.stringify([...ctl.found].slice(0, 8)));
  const before = await attribute(canaries);
  check("dump.control: …held by chat_message, published_chat_message, generated_image.prompt and image_render_task.prompt", ["chat_message.content", "published_chat_message.content", "generated_image.prompt", "image_render_task.prompt"].every((k) => before.has(k)), JSON.stringify([...before]));
  const pubCanaryRows = await countOf(`SELECT count(*) AS n FROM published_chat_message WHERE published_chat_id = $1 AND content ILIKE $2`, [o.publicId, `%${CAN.pub}%`]);
  const copy = await makeCopy(A, shared.charP, o.src);
  const fin = await finalize(A, o.ref, copy.ref, true);
  check("dump.finalize: 200 {images:{deleted:2, detached:0}} — the refused image is not counted, never deleted", fin.status === 200 && fin.body?.images?.deleted === 2 && fin.body?.images?.detached === 0, `${fin.status} ${fin.text.slice(0, 160)}`);
  const after = await dumpFind();
  const formsLeft = (c) => canaryForms(c).filter((f) => after.found.has(f.label)).map((f) => f.label);
  // gone EVERYWHERE: the allowed image's prompt, the finished task's prompt / user prompt / negative
  for (const [label, c] of [["an allowed image's prompt", CAN.imgp], ["a finished render task's prompt", CAN.task]]) {
    const holders = await attribute([c]);
    check(`dump.gone: ${label} survives in NO table and in no dump form`, holders.size === 0 && formsLeft(c).length === 0, `${[...holders].map(([k, n]) => `${k}=${n}`).join(", ")} ${formsLeft(c).join(",")}`);
  }
  const task = await taskRow(o.task.id);
  check("dump.gone: the render task ROW is kept but blanked (prompt '', user_prompt/negative NULL) and detached", !!task && task.prompt === "" && task.user_prompt === null && task.negative === null && task.chat_id === null, JSON.stringify(task));
  check("dump.gone: the 2 allowed images are deleted", (await countOf(`SELECT count(*) AS n FROM generated_image WHERE id = ANY($1::text[])`, [o.imgs.map((i) => i.id)])) === 0);
  // NAMED EXCEPTION 1: the refused image row (moderation record) keeps its prompt, detached
  const refusedHolders = await attribute([CAN.refused]);
  const refusedRow = (await q(`SELECT chat_id, screen_verdict FROM generated_image WHERE id = $1`, [o.refused.id]))[0];
  check("dump.exception: the screen-REFUSED image's prompt is kept ON PURPOSE — only in generated_image.prompt (1 row), detached from the chat", !!refusedRow && refusedRow.chat_id === null && refusedRow.screen_verdict === "refuse" && refusedHolders.size === 1 && refusedHolders.get("generated_image.prompt") === 1, `${JSON.stringify(refusedRow)} ${JSON.stringify([...refusedHolders])}`);
  // NAMED EXCEPTION 2: the tombstoned publication keeps its transcript; nothing ELSE holds the chat text
  const pubHolders = await attribute([CAN.pub]);
  const strayPub = [...pubHolders.keys()].filter((k) => k !== "published_chat_message.content" && !ALLOWED_REMAINDER_TABLES.has(k.split(".")[0]));
  check("dump.exception: the tombstoned published_chat_message rows still hold the chat text (kept ON PURPOSE)", pubCanaryRows > 0 && pubHolders.get("published_chat_message.content") === pubCanaryRows, `${pubCanaryRows} vs ${JSON.stringify([...pubHolders])}`);
  check("dump.exception: …and NOTHING else holds it (no chat_message / vector / entity / scene / summary / swipe; only llm_task_run may)", strayPub.length === 0, strayPub.join(", "));
  const [pr] = await q(`SELECT removed_at, removed_kind FROM published_chat WHERE public_id = $1`, [o.publicId]);
  check("dump.exception: the publication row is TOMBSTONED (author removal), not live", !!pr && pr.removed_at !== null && pr.removed_kind === "author", JSON.stringify(pr));
  check("dump.exception: the original chat row is gone", (await countOf(`SELECT count(*) AS n FROM chat WHERE id = $1`, [o.src.chat.id])) === 0);
  check("dump.copy: the private copy opens to the original's text", (await verifyCopy(A, copy.ref, copy.id, o.src)).same);
};

// ── 13. the SHIPPED orchestrator, end to end ─────────────────────────────────
// `src/lib/private-chat/make-private.ts` is pure (injected get/send/crypto, no WebCrypto / fetch / React), so it is
// imported here through the TS loader and run in THIS process with `fetch` = the suite's cookie-jar client and the
// real crypto module as seal/open. What it cannot exercise is the React hook around it (use-make-private.ts: key
// session, beforeunload, UI) — that is a browser pass.
S.orchestrator = async () => {
  const A = U.a;
  console.log("\n13. orchestrator — the shipped runMakePrivate, driven end to end");
  const { runMakePrivate, newMakePrivateRun } = await import("../src/lib/private-chat/make-private.ts");
  const { ApiError } = await import("../src/lib/api-client.ts");
  const steps = [];
  const asApi = async (r) => {
    if (r.status >= 200 && r.status < 300) return r.body;
    throw new ApiError(r.status, r.body?.error ?? r.text.slice(0, 120), r.body?.code, r.body);
  };
  const plainSend = async (method, url, body) => asApi(await J(A, method, url, body));
  const mkDeps = (extra = {}) => ({
    get: async (url) => asApi(await J(A, "GET", url)),
    send: plainSend,
    newId: () => crypto.randomUUID(),
    isUnlocked: () => true,
    newWrappedDek: async () => (await pc.createChatKey(A.master)).wrappedDek,
    keysFor: async (_ref, wrappedDek) => {
      const dek = await pc.openChatKey(A.master, wrappedDek);
      return { seal: (b, t) => pc.sealText(dek, b, t), open: (b, e) => pc.openText(dek, b, e) };
    },
    onStep: (s) => steps.push(s),
    ...extra,
  });
  const wireOf = async (ref) => (await J(A, "GET", `/api/chats/${enc(ref)}`)).body?.chat;

  // (1) a real chat: title + author's note + reply cap + a swipe + a hidden message
  const ref = await mkNormal(A, shared.charP, 3, `${CAN.user}orc`, 0);
  const s0 = await srcOf(ref);
  const chars = s0.messages.map((m, i) => ({ ...m, i })).filter((m) => m.role === "character");
  const users = s0.messages.map((m, i) => ({ ...m, i })).filter((m) => m.role === "user");
  const patches = [
    await J(A, "PATCH", `/api/chats/${enc(ref)}`, { title: `${CAN.title} orc title` }),
    await J(A, "PATCH", `/api/chats/${enc(ref)}`, { authorsNote: `${CAN.edit} orc note` }),
    await J(A, "PATCH", `/api/chats/${enc(ref)}`, { replyTokens: 300 }),
    await J(A, "PATCH", `/api/chats/${enc(ref)}`, { addSwipe: { index: chars.at(-1).i, content: `${CAN.swipe} orc second take` }, messageId: chars.at(-1).id }),
    await J(A, "PATCH", `/api/chats/${enc(ref)}`, { setHidden: { index: users[1].i, hidden: true }, messageId: users[1].id }),
  ];
  check("orchestrator.setup: title / note / reply cap / swipe / hidden accepted (one field per PATCH)", patches.every((r) => r.status === 200), JSON.stringify(patches.map((r) => r.status)));
  const w0 = await wireOf(ref);
  const [meta0] = await q(`SELECT title, authors_note AS note, reply_tokens_override AS rt FROM chat WHERE short_id = $1`, [ref]);
  check("orchestrator.setup: the original really carries a swipe set, a hidden message, a note and a reply cap", w0.messages.some((m) => (m.swipes?.length ?? 0) >= 2) && w0.messages.some((m) => m.hidden) && meta0.note === `${CAN.edit} orc note` && meta0.rt === 300, JSON.stringify({ meta0, swipes: w0.messages.map((m) => m.swipes?.length ?? 0), hidden: w0.messages.map((m) => !!m.hidden) }));
  const run = newMakePrivateRun({ originalRef: ref, characterRef: shared.charP, deleteImages: false });
  const res = await runMakePrivate(mkDeps(), run);
  check("orchestrator.run: ok, done, a private chat ref returned", res.ok === true && run.done === true && !!res.privateChatRef, JSON.stringify(res).slice(0, 240));
  if (!res.ok) return;
  check("orchestrator.run: it went through checking -> encrypting -> saving -> verifying -> removing, in order", JSON.stringify(steps) === JSON.stringify(["checking", "encrypting", "saving", "verifying", "removing"]), JSON.stringify(steps));
  check("orchestrator.run: the original is GONE (row, short ref, uuid)", (await countOf(`SELECT count(*) AS n FROM chat WHERE short_id = $1 OR id = $2`, [ref, s0.chat.id])) === 0 && (await A.c.fetch(`/api/chats/${enc(ref)}`)).status === 404);
  // the copy decrypts to the original (expected form = the orchestrator's normalisation of what the original's wire held)
  const [copyRow] = await q(`SELECT id, private, title AS t, authors_note AS note, reply_tokens_override AS rt FROM chat WHERE short_id = $1`, [res.privateChatRef]);
  const opened = await readAndOpen(A.c, res.privateChatRef, { passphrase: A.passphrase });
  const hid = new Map((await q(`SELECT id, hidden FROM chat_message WHERE chat_id = $1`, [copyRow.id])).map((r) => [r.id, r.hidden]));
  const exp = w0.messages.map((m) => {
    const sw = m.swipes ?? [];
    return m.role === "character" && sw.length >= 2 ? { role: m.role, text: sw[m.swipe_id ?? 0], swipes: sw, swipeId: m.swipe_id ?? 0, hidden: !!m.hidden } : { role: m.role, text: m.content, hidden: !!m.hidden };
  });
  const diffs = [];
  if (opened.messages.length !== exp.length) diffs.push(`count ${opened.messages.length} vs ${exp.length}`);
  exp.forEach((e, i) => {
    const g = opened.messages[i];
    if (!g) return diffs.push(`#${i} missing`);
    const swOk = e.swipes ? JSON.stringify(g.swipes) === JSON.stringify(e.swipes) && g.swipeId === e.swipeId : !g.swipes || (g.swipes.length === 1 && g.swipes[0] === e.text);
    if (g.role !== e.role || g.text !== e.text || !swOk || Boolean(hid.get(g.id)) !== e.hidden) diffs.push(`#${i}`);
  });
  check("orchestrator.copy: a fresh unlock opens EXACTLY the original — every text, role, swipe set, active swipe and hidden flag", copyRow.private === true && diffs.length === 0, diffs.join(", "));
  check("orchestrator.copy: the sealed title and author's note open to the original's, the reply cap carried over", opened.title === meta0.title && opened.note === meta0.note && copyRow.rt === 300, JSON.stringify({ title: opened.title, note: opened.note, rt: copyRow.rt }));
  check("orchestrator.copy: every stored row of the copy is an envelope (title and note too)", (await allEnvelopes(copyRow.id)) && isEnvelope(copyRow.t) && isEnvelope(copyRow.note), `${copyRow.t?.slice(0, 20)} ${copyRow.note?.slice(0, 20)}`);

  // (2) the original changes (count-neutral) between the orchestrator's read and its finalize: the run STOPS, the original is kept
  const ref2 = await mkNormal(A, shared.charP, 2, `${CAN.user}orc2`, 0);
  const w2 = await wireOf(ref2);
  const idx = w2.messages.findIndex((m) => m.role === "user");
  let edited = null;
  const run2 = newMakePrivateRun({ originalRef: ref2, characterRef: shared.charP, deleteImages: false });
  const res2 = await runMakePrivate(
    mkDeps({
      send: async (method, url, body) => {
        if (edited === null && method === "POST" && url === makePrivateApi(ref2)) {
          edited = await J(A, "PATCH", `/api/chats/${enc(ref2)}`, { editIndex: idx, editContent: `${CAN.edit} orc2 late edit`, messageId: w2.messages[idx].id });
        }
        return plainSend(method, url, body);
      },
    }),
    run2,
  );
  check("orchestrator.stale: control — the late edit landed between the read and the finalize", edited?.status === 200, String(edited?.status));
  check("orchestrator.stale: the run FAILS at `removing` with copy_mismatch and says the original is KEPT (originalKept:true)", res2.ok === false && res2.failure.step === "removing" && res2.failure.code === "copy_mismatch" && res2.failure.originalKept === true && run2.done === false, JSON.stringify(res2).slice(0, 260));
  const [still] = await q(`SELECT content FROM chat_message WHERE id = $1`, [w2.messages[idx].id]);
  check("orchestrator.stale: …the original is intact with the late edit, and the half-made copy was NOT deleted", still?.content === `${CAN.edit} orc2 late edit` && !!run2.copy && (await countOf(`SELECT count(*) AS n FROM chat WHERE short_id = $1 AND private`, [run2.copy.chatRef])) === 1);
};

// ═════════════════════════════════════════════════════════════════════════════
const ORDER = ["success", "failure", "hold", "published", "images", "pass", "copy", "publish", "isolation", "chardelete", "fresh", "dump", "orchestrator"];
const wanted = (s) => !ONLY || ONLY.has(s);

async function run() {
  console.log("\nSetup");
  await mkUser("a");
  await mkUser("b");
  if (wanted("hold")) await mkUser("h");
  if (wanted("pass")) await mkUser("c", { pass: "active" });
  shared.charP = await mkChar(U.a, `MPP ${RUN}`);
  shared.charN = await mkChar(U.a, `MPN ${RUN}`);
  check("setup: A's characters created", !!(shared.charP && shared.charN));
  if (U.b) shared.charB = await mkChar(U.b, `MPB ${RUN}`);
  if (U.h) shared.charH = await mkChar(U.h, `MPH ${RUN}`);
  if (U.c) shared.charC = await mkChar(U.c, `MPC ${RUN}`);
  for (const s of ORDER) {
    if (!wanted(s)) continue;
    const t0 = Date.now();
    try {
      await S[s]();
    } catch (e) {
      fail++;
      reds.push(`section ${s} aborted`);
      console.log(`  \x1b[31m✗ section ${s} aborted\x1b[0m — ${e?.stack || e}`);
    }
    info(`section ${s}: ${Math.round((Date.now() - t0) / 1000)}s`);
  }
}

let child = null;
async function cleanup() {
  for (const drop of cleanupState.triggers) await drop().catch(() => {});
  try {
    if (cleanupState.holds.length && pool) {
      const hold = await import("../src/lib/community/legal-hold.ts");
      for (const id of cleanupState.holds) await hold.releaseHold(id, cleanupState.users[0] ?? "makepriv").catch(() => {});
    }
    if (cleanupState.users.length) await pool.query(`DELETE FROM privacy_pass WHERE user_id = ANY($1::text[])`, [cleanupState.users]).catch(() => {});
    if (cleanupState.publicChars.length) {
      await pool.query(`DELETE FROM published_character_version WHERE public_id = ANY($1::text[])`, [cleanupState.publicChars]).catch(() => {});
      await pool.query(`DELETE FROM published_character WHERE public_id = ANY($1::text[])`, [cleanupState.publicChars]).catch(() => {});
    }
    // a hold row is a write, never a delete — drop the test rows by user so the footprint wipe can run
    if (cleanupState.users.length) await pool.query(`DELETE FROM legal_hold WHERE user_id = ANY($1::text[])`, [cleanupState.users]).catch(() => {});
  } catch (e) {
    console.log(`cleanup: ${e.message}`);
  }
  try {
    await wipeTestFootprint(pool, { emailLike: EMAIL_LIKE, ids: cleanupState.users });
  } catch (e) {
    console.log(`cleanup: wipeTestFootprint threw: ${e.message}`);
  }
  try {
    const { rows } = await pool.query(`SELECT card_id FROM character_card WHERE card->>'name' LIKE $1`, [`MP_ ${RUN}`]);
    const ids = rows.map((r) => r.card_id);
    if (ids.length) {
      await pool.query(`DELETE FROM character_card_label WHERE card_id = ANY($1::text[])`, [ids]);
      await pool.query(`DELETE FROM character_card WHERE card_id = ANY($1::text[])`, [ids]);
    }
  } catch (e) {
    console.log(`cleanup: card removal failed: ${e.message}`);
  }
  await pool.end().catch(() => {});
  if (child) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      /* gone */
    }
  }
}
process.on("SIGINT", async () => {
  await cleanup();
  process.exit(130);
});

const started = Date.now();
pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
try {
  if (await portInUse()) throw new Error(`something already answers on :${PORT} — refusing to run against a foreign server`);
  // the suite also calls product code in-process (wallet credit, legal hold): same posture as the server
  Object.assign(process.env, { CHAR_PRIVATE_CHATS: "on", CHAR_FAKE_INFERENCE: `reply=${FAKE_REPLY_ENV}`, CHAR_FAKE_ZDR_HOSTS: FAKE_STRICT_HOSTS.join(","), CHAR_ALLOW_NO_OBSERVABILITY: "1", SENTRY_DSN: "" });
  child = bootServer();
  if (!(await waitForServer())) throw new Error(`server never became ready\n${SERVER_LOG.slice(-3000)}`);
  await run();
} catch (e) {
  fail++;
  reds.push("suite aborted");
  console.error("\x1b[31m✗ suite aborted:\x1b[0m", e?.stack || e);
} finally {
  await cleanup();
}
if (reds.length) console.log(`\nRED:\n${reds.map((r) => `  - ${r}`).join("\n")}`);
console.log(`\n${pass} passed, ${fail} failed  (${Math.round((Date.now() - started) / 1000)}s)`);
process.exit(fail ? 1 : 0);
