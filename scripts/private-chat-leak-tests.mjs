// The private-chat LEAK TEST (docs/roadmap/engineering/private-encrypted-chats.md
// §5.3 + §7.1 + §7.2) over the REAL stack: an isolated `next dev`, real Postgres,
// a real Sentry-protocol sink and a real Langfuse-protocol sink (tiny HTTP
// servers inside this process), and the server's stdout/stderr captured whole.
//
//   npm run test:private-chat-leak
//
// SLICE 2 ("encryption at rest"). THE PROMISE UNDER TEST: a full dump of the
// database contains none of a private chat's text, and the text is recoverable
// only with the passphrase (or the recovery key).
//
// THIS PROCESS IS THE BROWSER. It imports the REAL `src/lib/private-chat/crypto.ts`
// (pure WebCrypto, runs under Node) through `scripts/lib/private-chat-browser.mjs`
// and does what the chat room does: enrol (passphrase → wrapped master key +
// recovery wrap → PUT), create a private chat with a wrapped chat key, seal and
// store the opener, seal and store each user message, call the turn with the
// PLAINTEXT transcript, seal and store the reply, PATCH edits / swipes / the
// title / the note as envelopes. The server only ever sees ciphertext at rest.
//
// ALLOWED_PLAINTEXT_COLUMNS is EMPTY: a private chat's canaries appear in NO
// column of ANY table. Two independent methods look for them — a dynamic
// information_schema sweep of every text-like column, and a byte search of a
// full `pg_dump --data-only` (one flawed check reproduces its own blind spot).
// Neither would be believed without the controls: the NORMAL chat's canary is
// FOUND by both, and the private canaries are RECOVERED with the passphrase.
//
// Two unique canaries per run per chat, because the NORMAL chat is the control
// that proves every "absent" check could have seen the text.
//
// Sections (labels are stable — a section letter + short name):
//   E   enrolment: GET/PUT /api/privacy/crypto, set-once, schema refusals, an
//       extra `passphrase` field, the stored row holds only envelopes
//   A7  creation: wrappedDek required (400 otherwise), no server-written opener,
//       never reuses a normal draft
//   A6  routing: provider block `zdr:true`; an ineligible model → 409 with the
//       browser-stored user message intact and no hold
//   A8  edit / add-swipe / swipe turn / continue turn / title / note as
//       envelopes; scene task refusal
//   T   a turn stores NOTHING it sees (rows, title, note unchanged; the reply
//       and the plaintext note are in no column until the browser seals them);
//       an envelope inside the transcript → 400 ciphertext_in_prompt, no hold
//   P   the server cannot be talked into storing plaintext (every route/field,
//       a mixed body, `{message}`, a plaintext wrappedDek) — DB unchanged
//   A3  injected FAILING WRITE of the sealed reply; Sentry + server logs
//   A4  admin (2FA-enrolled): list ± ?q=, transcript, whole-account export
//   A5  owner sinks: list (wrappedDek + encryptedTitle), search, export, tokens,
//       image anchor, publish, every memory route, Discover HTML
//   A2  trace sink (Langfuse): redacted, a redacted trace DID arrive
//   R   recoverable: a FRESH unlock from GET /api/privacy/crypto opens every
//       message / swipe / title / note (passphrase, then recovery key)
//   X   crypto behaviour over HTTP: wrong secrets, a ciphertext moved to another
//       row / another chat fails to open, a passphrase change rewrites EXACTLY
//       one row of the database, a stale version → 409
//   C   isolation: B never gets A's record / chat / key / budget; a colliding
//       message id answers 409 with A's row untouched
//   M   emails: enrol + passphrase change each mail the right address, and no
//       mail line carries a canary, a secret or a character name
//   L   LIBRARY layer, in-process, incl. the store-level plaintext backstop
//   A9  creation gates in the STORE and over HTTP at the ceiling
//   A1  database sweep (all columns) + pg_dump byte search + envelope structure
//   K   key material (passphrases, recovery keys, raw derived keys) in no sink
//   B   control: the SAME checks FIND the normal canary where a normal chat
//       legitimately exposes text
//   D   cleanup (wipeTestFootprint, trigger dropped, sinks + server stopped)
//
// NOT COVERED:
//  - the 403 `private_unavailable` over HTTP when CHAR_PRIVATE_CHATS is off
//    (needs a second boot; the store half is A9.store);
//  - a BYOK private turn: this instance runs with `managedInferenceEnabled`,
//    which forces every connection onto the catalog at read time, so BYOK
//    cannot be driven (the A6 probe prints what happened, asserts nothing);
//  - the picker's `privateEligibility` being ABSENT with the switch off;
//  - publishing a NORMAL chat as a control (it would publish publicly);
//  - the REAL browser: React components, IndexedDB key persistence, the lock
//    timer, cross-tab lock, the setup/unlock UI, streaming parse in the
//    browser — this suite plays a browser's wire behaviour with the real crypto
//    module but is not one (the visual/browser pass covers the UI);
//  - the passphrase-strength policy and recovery-key display (client-only);
//  - ciphertext at rest in places that are not the database: R2 object store,
//    backups, replicas, the Next/Postgres server logs of a production host
//    (only this run's stdout/stderr, the two sinks, and the DB are searched);
//  - raw master/chat key bytes are searched only in the forms this process can
//    derive (it re-derives KEK / RKEK / master / chat keys with node:crypto);
//    the product's own non-extractable CryptoKey handles cannot be exported;
//  - a hostile DB-write attacker beyond AAD-binding (swap / move tests cover
//    that); a rollback to an older ciphertext of the SAME row is not detected;
//  - the PBKDF2 cost itself (the module's unit tests own that).
//
// A note on the log scan: Next's dev access log prints the full URL of every
// request, and this suite's own `?q=<canary>` probes are requests. So the logs
// are scanned twice — once UNFILTERED before any canary-bearing URL is sent,
// and once at the end with Next's `METHOD /path 200 in Nms` access lines removed.
//
// Boots its own server on :3187 (NEXT_DIST_DIR=.next-private-leak). REQUIRES
// DATABASE_URL and, for the pg_dump half of A1, `pg_dump` on PATH or the dev
// Postgres container (`docker exec char-postgres pg_dump`); without either it
// falls back to a row-by-row JSON dump of every table and says so. Run via the
// npm script (it needs the TS loader for wallet.ts and the crypto module).

import { spawn } from "node:child_process";
import { readFileSync, unlinkSync } from "node:fs";
import crypto from "node:crypto";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { FINAL_MARKER, ERROR_MARKER, decodeLiveText, joinContinuation } from "../src/lib/inference/protocol.ts";
// The SHIPPED browser sequencing (pure, injected seal/send/stream): the suite's
// private steps run THROUGH it so they exercise what the app sends, not a copy.
import { runPrivateTurn, createPrivateChat as shippedCreatePrivateChat, patchTitle } from "../src/lib/private-chat/private-turn.ts";
import { ApiError } from "../src/lib/api-client.ts";
import {
  pc,
  isEnvelope,
  getRecord,
  putRecord,
  patchRecord,
  enrolBrowser,
  fetchRecord,
  createPrivateChat,
  storeMessages,
  sealFor,
  readAndOpen,
  titleBinding,
  noteBinding,
  msgBinding,
  deriveRawKeys,
  needlesForBytes,
  searchStream,
  pickDumper,
  searchPgDump,
  searchRowsAsJson,
  snapshotRows,
  diffSnapshots,
  PRIVACY_CRYPTO,
} from "./lib/private-chat-browser.mjs";
// wallet.ts builds its pg client at import time — imported lazily in setup(),
// after loadEnvLocal() has put DATABASE_URL in the environment.

const PORT = Number(process.env.PRIVLEAK_PORT ?? 3187);
const BASE = `http://localhost:${PORT}`;
const DIST_DIR = ".next-private-leak";
const RUN = Date.now();
const PASSWORD = "password12345";
const EMAIL_LIKE = `privleak-${RUN}-%@local.dev`;
const EMAIL_A = `privleak-${RUN}-a@local.dev`;
const EMAIL_B = `privleak-${RUN}-b@local.dev`;
const EMAIL_ADMIN = `privleak-${RUN}-admin@local.dev`;
const EMAIL_C = `privleak-${RUN}-c@local.dev`;
/** The server's CHAR_FAKE_EMAIL_LOG sink (to + subject only, by design). */
const EMAIL_LOG = path.join(os.tmpdir(), `char-privleak-mail-${RUN}.jsonl`);
const SUBJECT_ENROLLED = "Private chats are on for your Char account";
const SUBJECT_CHANGED = "Your Char private-chat passphrase was changed";

/** The MANAGED catalog model the turns run on (32k window → history ages out
 *  fast enough to trigger summarisation) and one forced ZDR-ineligible. */
const MODEL = "char-rp";
const INELIGIBLE_MODEL = "char-flash";

// ── Canaries: lowercase alphanumeric only, so no normaliser can mangle one ──
const tag = () => crypto.randomBytes(6).toString("hex");
// SEALED: the browser encrypts and stores these, so they live in the DB ONLY as
// ciphertext and must be RECOVERABLE with the passphrase (section R).
const CANARY_PRIVATE = `privcanaryusr${tag()}`;
const CANARY_PRIVATE_REPLY = `privcanaryrpl${tag()}`;
const CANARY_PRIVATE_FAIL_USER = `privcanaryfu${tag()}`;
const CANARY_PRIVATE_EDIT = `privcanaryedt${tag()}`;
const CANARY_PRIVATE_ADDSWIPE = `privcanaryasw${tag()}`;
const CANARY_PRIVATE_SWIPE = `privcanaryswp${tag()}`;
const CANARY_PRIVATE_CONT = `privcanarycnt${tag()}`;
const CANARY_PRIVATE_REFUSED = `privcanaryref${tag()}`; // user message stored, turn refused
const CANARY_PRIVATE_TITLE = `privcanaryttl${tag()}`;
const CANARY_PRIVATE_NOTE = `privcanarynot${tag()}`;
const CANARY_PRIVATE_TURN_USER = `privcanarytu${tag()}`; // section T
const CANARY_PRIVATE_TURN_REPLY = `privcanarytr${tag()}`; // section T: unstored, THEN sealed
const CANARY_PRIVATE_MOVE = `privcanaryosw${tag()}`;
// NEVER STORED in any form (a refused request, a failed write, a turn-only
// field): in NO column, and not recoverable either.
const CANARY_PRIVATE_FAIL_REPLY = `privcanaryfr${tag()}`; // the sealed append FAILS
const CANARY_PRIVATE_TURN_NOTE = `privcanarytn${tag()}`; // plaintext authorsNote of a turn
const CANARY_PRIVATE_SCENE = `privcanaryscn${tag()}`;
const CANARY_PRIVATE_LIB = `privcanarylib${tag()}`;
const CANARY_PRIVATE_LIB_PT = `privcanarylpt${tag()}`; // store-level plaintext backstop
const CANARY_PT = {
  append: `privcanarypa${tag()}`,
  mixed: `privcanarypm${tag()}`,
  swipes: `privcanarypw${tag()}`,
  edit: `privcanarype${tag()}`,
  addSwipe: `privcanarypx${tag()}`,
  setSwipes: `privcanarypy${tag()}`,
  title: `privcanarypt${tag()}`,
  note: `privcanarypn${tag()}`,
  combined: `privcanarypc${tag()}`,
  message: `privcanarypg${tag()}`, // `{message}` on a private chat
  cipherPrompt: `privcanarypp${tag()}`, // plaintext next to an envelope in a refused transcript
};
const CANARY_NORMAL = `normcanaryusr${tag()}`;
const CANARY_NORMAL_REPLY = `normcanaryrpl${tag()}`;
const CANARY_NORMAL_TITLE = `normcanaryttl${tag()}`;
const CANARY_NORMAL_NOTE = `normcanarynot${tag()}`;
const CANARY_NORMAL_SCENE = `normcanaryscn${tag()}`;
const CANARY_NORMAL_LIB = `normcanarylib${tag()}`;
const CANARY_NORMAL_TRANSCRIPT = `normcanarytrn${tag()}`;

const PRIVATE_SEALED = [
  CANARY_PRIVATE,
  CANARY_PRIVATE_REPLY,
  CANARY_PRIVATE_FAIL_USER,
  CANARY_PRIVATE_EDIT,
  CANARY_PRIVATE_ADDSWIPE,
  CANARY_PRIVATE_SWIPE,
  CANARY_PRIVATE_CONT,
  CANARY_PRIVATE_REFUSED,
  CANARY_PRIVATE_TITLE,
  CANARY_PRIVATE_NOTE,
  CANARY_PRIVATE_TURN_USER,
  CANARY_PRIVATE_TURN_REPLY,
  CANARY_PRIVATE_MOVE,
];
const PRIVATE_NEVER_STORED = [
  CANARY_PRIVATE_FAIL_REPLY,
  CANARY_PRIVATE_TURN_NOTE,
  CANARY_PRIVATE_SCENE,
  CANARY_PRIVATE_LIB,
  CANARY_PRIVATE_LIB_PT,
  ...Object.values(CANARY_PT),
];
const PRIVATE_CANARIES = [...PRIVATE_SEALED, ...PRIVATE_NEVER_STORED];

/** The env reply every NON-chat fake call echoes (summary, extraction, tasks).
 *  It is a VALID extraction result (one entity + a scene, both carrying the
 *  normal canary), so the extractor writes real entity/scene rows for the
 *  control chat, and the summariser stores the same text as `chat.summary`. */
const FAKE_REPLY_ENV = `{"status":"ok","entities":[{"type":"fact","name":"${CANARY_NORMAL_REPLY} fact","description":"${CANARY_NORMAL_REPLY} noted"}],"scene":{"location":"${CANARY_NORMAL_REPLY} harbour"}}`;
/** CHAR_FAKE_ZDR_HOSTS: the strict set. A multi-host model must be narrowed to it. */
const FAKE_STRICT_HOSTS = ["aion-labs", "wafer"];
const SECOND_MODEL = "char-deep-0813"; // pins 5 hosts, 1 of them strict here

// Passphrases (no backslash / quote: they must survive a pg_dump COPY verbatim,
// so "absent from the dump" cannot be an escaping artefact).
const PASS_A = `leak pass a ${tag()} ${tag()}`;
const PASS_A2 = `leak pass a2 ${tag()} ${tag()}`;
const PASS_A3 = `leak pass a3 ${tag()} ${tag()}`;
const CANARY_FAKE = `privcanaryfake${tag()}`; // the fake-envelope limit test (stored, found, deleted)
const PASS_B = `leak pass b ${tag()} ${tag()}`;

/**
 * THE slice-1 → slice-2 switch, now thrown: columns where a private chat's
 * plaintext may live. EMPTY — the sweep demands the canaries appear NOWHERE.
 */
const ALLOWED_PLAINTEXT_COLUMNS = new Set();

/** Turns per chat. Enough padded history that summarisation / extraction /
 *  vector indexing fire on the NORMAL chat (the control) on a 32k window. */
const TURNS = Number(process.env.PRIVLEAK_TURNS ?? 9);
const FILLER_CHARS = 6000;

let pass = 0;
let fail = 0;
function check(label, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } else {
    fail++;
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

// ── HTTP client with a cookie jar (as two-factor-tests.mjs) ──────────────────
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
    async fetch(path, opts = {}) {
      const headers = { ...(opts.headers ?? {}), Cookie: cookie };
      if (opts.method && opts.method !== "GET") headers.Origin = BASE;
      const res = await fetch(`${BASE}${path}`, { ...opts, redirect: "manual", headers });
      cookie = cookiesFrom(res, cookie);
      return res;
    },
  };
}
const send = (method, body) => ({
  method,
  headers: { "Content-Type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const post = (b) => send("POST", b);
const enc = encodeURIComponent;
async function jsonOf(res) {
  const text = await res.text();
  try {
    return { status: res.status, text, body: JSON.parse(text) };
  } catch {
    return { status: res.status, text, body: null };
  }
}

// ── TOTP (RFC 6238) for the admin's 2FA enrolment ────────────────────────────
function base32Decode(s) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let val = 0;
  const out = [];
  for (const c of s.replace(/=+$/, "").toUpperCase()) {
    const idx = A.indexOf(c);
    if (idx < 0) continue;
    val = (val << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((val >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
function totp(secretB32, { digits = 6, period = 30 } = {}) {
  const key = base32Decode(secretB32);
  let counter = Math.floor(Date.now() / 1000 / period);
  const buf = Buffer.alloc(8);
  for (let i = 7; i >= 0; i--) {
    buf[i] = counter & 0xff;
    counter = Math.floor(counter / 256);
  }
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const off = hmac[hmac.length - 1] & 0xf;
  const bin =
    ((hmac[off] & 0x7f) << 24) | ((hmac[off + 1] & 0xff) << 16) | ((hmac[off + 2] & 0xff) << 8) | (hmac[off + 3] & 0xff);
  return String(bin % 10 ** digits).padStart(digits, "0");
}

// ── The two sinks ────────────────────────────────────────────────────────────
function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let buf = Buffer.concat(chunks);
      try {
        if (req.headers["content-encoding"] === "gzip") buf = zlib.gunzipSync(buf);
        else if (req.headers["content-encoding"] === "deflate") buf = zlib.inflateSync(buf);
      } catch {
        /* keep raw bytes — a scan of compressed bytes is still conservative */
      }
      resolve(buf.toString("utf8"));
    });
  });
}
function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

/** Sentry/GlitchTip ingest: answers 200 to everything (the boot probe included)
 *  and keeps every body. */
async function startSentrySink() {
  const bodies = [];
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    bodies.push({ url: req.url ?? "", body });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"id":"00000000000000000000000000000001"}');
  });
  const port = await listen(server);
  return { server, port, bodies };
}

/** Langfuse: `GET /api/public/projects` (the boot probe) and
 *  `POST /api/public/ingestion` (traces); everything else is a 200 `{}`. */
async function startLangfuseSink() {
  const ingestions = []; // parsed batches, flattened to events
  const raw = [];
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    raw.push({ url: req.url ?? "", body });
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.method === "POST" && (req.url ?? "").startsWith("/api/public/ingestion")) {
      let batch = [];
      try {
        batch = JSON.parse(body).batch ?? [];
      } catch {
        /* unparsable → no events, still answer */
      }
      ingestions.push(...batch);
      res.end(JSON.stringify({ successes: batch.map((b) => ({ id: b.id, status: 201 })), errors: [] }));
      return;
    }
    res.end(JSON.stringify({ data: [], meta: { totalPages: 0 } }));
  });
  const port = await listen(server);
  return { server, port, events: ingestions, raw };
}

// ── The server under test ────────────────────────────────────────────────────
let SERVER_LOG = "";
function bootServer(sentryPort, langfusePort) {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=${DIST_DIR})…`);
  const dsn = `http://leakkey0123456789@127.0.0.1:${sentryPort}/1`;
  const env = {
    ...process.env,
    NEXT_DIST_DIR: DIST_DIR,
    PORT: String(PORT),
    TURNSTILE_SECRET_KEY: "",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
    AUTH_DISABLE_RATELIMIT: "1",
    CHAR_PRIVATE_CHATS: "on",
    CHAR_FAKE_EMAIL_LOG: EMAIL_LOG,
    // The env reply is what the SUMMARISER echoes (it ignores per-turn
    // overrides) — it carries the normal reply canary so the control can find a
    // summary. Every chat turn overrides it per request.
    CHAR_FAKE_INFERENCE: `reply=${FAKE_REPLY_ENV}`,
    CHAR_FAKE_ZDR_INELIGIBLE: INELIGIBLE_MODEL,
    // Fake mode gives every backend one strict host; char-rp PINS its host
    // (providerPrefs.only), so that host must be named or char-rp reads as
    // having no zero-retention route (private-inference.ts fakeZdrIndex).
    CHAR_FAKE_ZDR_HOSTS: FAKE_STRICT_HOSTS.join(","),
    SENTRY_DSN: dsn,
    NEXT_PUBLIC_SENTRY_DSN: dsn,
    CHAR_PROMPT_PLATFORM: "langfuse",
    LANGFUSE_HOST: `http://127.0.0.1:${langfusePort}`,
    LANGFUSE_PUBLIC_KEY: "pk-lf-privleak",
    LANGFUSE_SECRET_KEY: "sk-lf-privleak",
  };
  delete env.CHAR_ALLOW_NO_OBSERVABILITY;
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (b) => (SERVER_LOG += b));
  child.stderr.on("data", (b) => (SERVER_LOG += b));
  child.on("exit", (code) => (SERVER_LOG += `\n[child exited ${code}]\n`));
  return child;
}
async function waitForServer(timeoutMs = 240_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(`${BASE}/api/auth/get-session`);
      if (r.status < 500) return true;
    } catch {
      /* not up yet */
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

// ── Helpers over the DB ──────────────────────────────────────────────────────
let pool;
const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const countOf = async (sql, params = []) => Number((await q(sql, params))[0]?.n ?? 0);

/** Which of `canaries` occur (case-insensitively) in `text`. */
const found = (text, canaries) => canaries.filter((c) => text.toLowerCase().includes(c.toLowerCase()));
const scrubAccessLog = (log) =>
  log
    .split("\n")
    .filter((l) => !/^\s*(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \S+ \d{3} in \d+/.test(l))
    .join("\n");

/** Every text-like column of every base table in `public`, discovered. */
async function textColumns() {
  return q(`
    SELECT c.table_name AS t, c.column_name AS col
      FROM information_schema.columns c
      JOIN information_schema.tables tb
        ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE'
     WHERE c.table_schema = 'public'
       AND (c.data_type IN ('text', 'character varying', 'json', 'jsonb')
            OR (c.data_type = 'ARRAY' AND c.udt_name IN ('_text', '_varchar')))
     ORDER BY c.table_name, c.column_name`);
}
/** Row counts per `table.column` whose text matches any canary (ILIKE). */
async function sweep(canaries, cols) {
  const patterns = canaries.map((c) => `%${c}%`);
  const byTable = new Map();
  for (const { t, col } of cols) byTable.set(t, [...(byTable.get(t) ?? []), col]);
  const hits = new Map();
  for (const [t, list] of byTable) {
    const selects = list.map((col, i) => `count(*) FILTER (WHERE "${col}"::text ILIKE ANY($1::text[])) AS c${i}`).join(", ");
    const [row] = await q(`SELECT ${selects} FROM "${t}"`, [patterns]);
    list.forEach((col, i) => {
      const n = Number(row[`c${i}`]);
      if (n > 0) hits.set(`${t}.${col}`, n);
    });
  }
  return hits;
}

// ── Filler so the NORMAL chat's history outgrows the 32k window ──────────────
const WORDS = "amber lantern harbour quill velvet ember cobalt thistle marrow gossamer sable orchid flint willow tallow brine cipher saffron moss dagger heron prism quartz rune".split(" ");
function filler(seed) {
  let s = seed * 2654435761 + 12345;
  const out = [];
  let len = 0;
  while (len < FILLER_CHARS) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const w = `${WORDS[s % WORDS.length]}${s % 97}`;
    out.push(w);
    len += w.length + 1;
  }
  return out.join(" ");
}

/** One streamed turn from a raw body. */
async function turnRaw(c, chatRef, body) {
  // The per-minute send limiter (429 rate_limited) is not what any check here is about:
  // wait it out and retry, so a long suite does not fail on its own pace.
  let res;
  let text;
  for (let attempt = 0; attempt < 6; attempt++) {
    res = await c.fetch(`/api/chats/${enc(chatRef)}/messages`, post(body));
    text = await res.text();
    if (res.status !== 429) break;
    await sleep(Number(res.headers.get("retry-after") ?? 0) * 1000 || 12_000);
  }
  return {
    status: res.status,
    headers: res.headers,
    text,
    ok: res.status === 200 && text.includes(FINAL_MARKER) && !text.includes(ERROR_MARKER),
  };
}
/** One streamed turn. The per-request `fakeInference.reply` is the model reply. */
const turn = (c, chatRef, message, reply) => turnRaw(c, chatRef, { message, fakeInference: { reply } });
const parseBlock = (h) => {
  try {
    return h ? JSON.parse(h) : null;
  } catch {
    return null;
  }
};
/** An ACTIVE, non-renewing Privacy pass row (the entitlement, no debit). */
async function grantPass(userId) {
  const now = Date.now();
  await q(
    `INSERT INTO privacy_pass (user_id, period_start, period_end, auto_renew, price_micro, created_at, updated_at)
     VALUES ($1, $2, $3, false, 0, $2, $2) ON CONFLICT (user_id) DO NOTHING`,
    [userId, now, now + 30 * 86_400_000],
  );
}
const inStrictSet = (arr) => Array.isArray(arr) && arr.length > 0 && arr.every((h) => FAKE_STRICT_HOSTS.includes(h));
// ═════════════════════════════════════════════════════════════════════════════
async function run(ctx) {
  const { sentry, langfuse } = ctx;
  const A = client();
  const B = client();
  const ADM = client();
  const ids = {};

  // ── Setup ──────────────────────────────────────────────────────────────────
  console.log("\nSetup");
  for (const [c, email] of [[A, EMAIL_A], [B, EMAIL_B], [ADM, EMAIL_ADMIN]]) {
    const su = await c.fetch("/api/auth/sign-up/email", post({ email, password: PASSWORD, name: email }));
    check(`setup: sign-up ${email.split("-").pop().split("@")[0]}`, su.ok, `status ${su.status}`);
  }
  // Verified email (the publish route's gate sits BEFORE the private gate) and
  // the admin role; THEN sign in so the session sees both.
  await q(`UPDATE "user" SET "emailVerified" = true WHERE email = $1`, [EMAIL_A]);
  await q(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [EMAIL_ADMIN]);
  for (const [c, email] of [[A, EMAIL_A], [B, EMAIL_B], [ADM, EMAIL_ADMIN]]) {
    const si = await c.fetch("/api/auth/sign-in/email", post({ email, password: PASSWORD }));
    check(`setup: sign-in ${email.split("-").pop().split("@")[0]}`, si.ok, `status ${si.status}`);
  }
  for (const [k, email] of [["a", EMAIL_A], ["b", EMAIL_B], ["admin", EMAIL_ADMIN]]) {
    const [u] = await q(`SELECT id, short_id FROM "user" WHERE email = $1`, [email]);
    ids[k] = u?.id;
    ids[`${k}Ref`] = u?.short_id;
    if (u?.id) ctx.userIds.push(u.id);
  }
  check("setup: all three users exist with a short ref", !!(ids.a && ids.b && ids.admin && ids.aRef));
  // Creating and continuing a private chat needs an active Privacy pass (the
  // pass has its own suite, test:privacy-pass); this suite is about what the
  // server stores and sends, so its users are simply entitled.
  for (const id of [ids.a, ids.b, ids.admin]) if (id) await grantPass(id);
  // A is fully onboarded (18+ birthdate, gender, @handle): `/` redirects an
  // un-onboarded viewer, and Discover's resume card is what A5.discover reads.
  const ob = await A.fetch("/api/onboarding", post({ birthdate: "1995-06-15", gender: "female" }));
  check("setup: A onboarding accepted", ob.status < 300, `status ${ob.status}`);
  const hd = await A.fetch("/api/community/handle", post({ handle: `pl${RUN}` }));
  check("setup: A handle claimed", hd.status === 200, `status ${hd.status}`);

  // Admin enrols TOTP (withAdmin requires a 2FA-enrolled admin).
  const en = await jsonOf(await ADM.fetch("/api/auth/two-factor/enable", post({ password: PASSWORD })));
  const uri = en.body?.totpURI ?? en.body?.data?.totpURI;
  check("setup: admin 2FA enable returns a TOTP secret", typeof uri === "string" && uri.includes("secret="), en.text.slice(0, 120));
  if (uri) {
    const u = new URL(uri);
    const vr = await ADM.fetch(
      "/api/auth/two-factor/verify-totp",
      post({ code: totp(u.searchParams.get("secret"), { digits: Number(u.searchParams.get("digits") || 6), period: Number(u.searchParams.get("period") || 30) }) }),
    );
    check("setup: admin 2FA verify-totp → 200", vr.ok, `status ${vr.status}`);
  }
  const adminProbe = await ADM.fetch(`/api/admin/users/${enc(ids.aRef)}/chats`);
  check("setup: enrolled admin reaches the admin chat list (withAdmin)", adminProbe.status === 200, `status ${adminProbe.status}`);

  // Wallet + settings for A: a managed model, extraction every turn.
  const { credit } = await import("../src/lib/billing/wallet.ts");
  const funded = await credit({ userId: ids.a, amountMicro: 5_000_000, source: "admin", refId: `privleak-${RUN}`, meta: { reason: "private-chat leak suite" } });
  check("setup: wallet funded", funded.balanceMicro >= 5_000_000, String(funded.balanceMicro));
  const put = await A.fetch("/api/settings", send("PUT", { memoryExtractionEveryNTurns: 1, memoryEnabled: true, summaryEnabled: true, connection: { source: "char", model: MODEL, maxTokens: 0 } }));
  check("setup: settings PUT accepted", put.ok, `status ${put.status}`);
  const live = (await jsonOf(await A.fetch("/api/settings"))).body?.settings;
  check(`setup: connection really is char/${MODEL}`, live?.connection?.source === "char" && live?.connection?.model === MODEL, JSON.stringify(live?.connection));
  check("setup: memoryExtractionEveryNTurns=1 and memory on", live?.memoryExtractionEveryNTurns === 1 && live?.memoryEnabled === true, JSON.stringify({ n: live?.memoryExtractionEveryNTurns, m: live?.memoryEnabled }));


  // ── What the browser does, as small helpers over the REAL crypto module ────
  /** md5 of one row/aggregate — "did this change at all". */
  const hashOf = async (sql, params = []) => (await q(`SELECT md5(x::text) AS h FROM (${sql}) x`, params))[0]?.h ?? null;
  /** One private turn: the PLAINTEXT transcript in, the decoded reply out. */
  const privTurn = async (U, chat, reply, o = {}) => {
    const transcript = (o.transcript ?? chat.convo).map((m) => ({ role: m.role, content: m.text }));
    const body = {
      transcript,
      mode: o.mode ?? "reply",
      fakeInference: { reply },
      ...(o.note !== undefined ? { authorsNote: o.note } : {}),
      ...(o.replyMessageId ? { replyMessageId: o.replyMessageId } : {}),
    };
    const r = await turnRaw(U, chat.ref, body);
    return { ...r, reply: r.status === 200 ? decodeLiveText(r.text).text : "" };
  };
  /** A fetch bound to a user's cookie jar, in the shape private-turn.ts injects:
   *  resolves the JSON body, rejects ApiError on non-2xx (as api-client does). */
  const jarSend = (U) => async (method, url, body) => {
    const r = await jsonOf(await U.fetch(url, send(method, body)));
    if (r.status < 200 || r.status >= 300) throw new ApiError(r.status, r.body?.error ?? r.text.slice(0, 80), r.body?.code, r.body);
    return r.body;
  };
  const sealerOf = (chat) => (binding, plaintext) => pc.sealText(chat.dek, binding, plaintext);
  /** The room's messages for a chat, carrying their ids as private-turn.ts expects. */
  const historyOf = (chat) => chat.convo.map((m) => ({ id: m.id, role: m.role, content: m.text, ...(m.swipes ? { swipes: m.swipes, swipeId: m.swipeId ?? 0 } : {}) }));
  /** One turn through the SHIPPED sequencing (runPrivateTurn). `plan` is a
   *  TurnPlan; the fake-inference reply rides in the body the stream sends.
   *  Returns the turn result plus the raw stream response (`pr`) and the
   *  store outcome (`sr`), and keeps `chat.convo` in step with what the server holds. */
  const shippedTurn = async (chat, plan, reply, { note = "", U = A, undecryptable = new Set() } = {}) => {
    let pr = { status: 0, headers: new Headers(), text: "", ok: false, reply: "" };
    const deps = {
      seal: sealerOf(chat),
      send: jarSend(U),
      newId: () => crypto.randomUUID(),
      budget: async () => {
        const r = await jsonOf(await U.fetch(`/api/chats/${enc(chat.ref)}/private/budget`));
        return r.status === 200 ? r.body : null;
      },
      stream: async (body) => {
        const r = await turnRaw(U, chat.ref, { ...body, fakeInference: { reply } });
        const text = r.status === 200 ? decodeLiveText(r.text).text : "";
        pr = { ...r, reply: text };
        if (!r.ok) return null;
        return body.mode === "continue" ? joinContinuation(historyOf(chat).at(-1)?.content ?? "", text) : text;
      },
    };
    const history = historyOf(chat);
    const res = await runPrivateTurn(deps, { chatRef: chat.ref, history, undecryptable, note, plan });
    // Mirror what the server now holds.
    if (plan.mode === "reply" && plan.newUser && res.kind !== "user_not_stored") chat.convo.push({ id: plan.newUser.id, role: "user", text: plan.newUser.text });
    if (res.kind === "saved") {
      if (plan.mode === "reply") chat.convo.push({ id: res.replyId, role: "character", text: res.text });
      else if (plan.mode === "swipe") {
        const m = chat.convo.at(-1);
        Object.assign(m, { swipes: [...(m.swipes ?? [m.text]), res.text], swipeId: (m.swipes ?? [m.text]).length, text: res.text });
      } else chat.convo.at(-1).text = res.text;
    }
    return { res, pr, su: { status: res.kind === "user_not_stored" ? (res.error?.status ?? 500) : 201 }, sr: res.kind === "saved" ? { status: 201, text: "" } : res.kind === "reply_not_saved" ? { status: 500, text: "" } : null };
  };
  /** The browser's whole exchange: a user message, then the reply. */
  const privExchange = (chat, userText, reply, o = {}) => shippedTurn(chat, { mode: "reply", newUser: { id: crypto.randomUUID(), text: userText, deriveTitle: false } }, reply, o);
  // The fast whole-database search (a pg_dump stream, ~10 s) for mid-run checks;
  // the column sweep scans 150 MB of jsonb::text per pass, so it runs only at the end.
  const dumper = pickDumper(process.env.DATABASE_URL);
  const dumpFind = (needles) => (dumper ? searchPgDump(dumper, needles) : searchRowsAsJson(pool, needles));
  /** Every form a canary could be stored in by a buggy client: plain, hex, and base64
   *  at the three byte alignments (a canary inside base64(0x02 ‖ text) sits at offset
   *  1; the chars whose bits depend on the unknown neighbours are trimmed off). */
  const canaryForms = (c) => {
    const raw = Buffer.from(c);
    const forms = [{ label: `canary:${c}`, value: c }, { label: `canaryhex:${c}`, value: raw.toString("hex") }];
    [0, 1, 2].forEach((k) => {
      const full = Buffer.concat([Buffer.alloc(k, 0x41), raw]).toString("base64");
      const lead = [0, 2, 3][k];
      forms.push({ label: `b64@${k}:${c}`, value: full.slice(lead, full.length - 4) });
    });
    return forms;
  };
  const patchChat = async (U, ref, body) => jsonOf(await U.fetch(`/api/chats/${enc(ref)}`, send("PATCH", body)));
  const msgCount = (chatId) => countOf(`SELECT count(*) AS n FROM chat_message WHERE chat_id = $1`, [chatId]);
  const reserveCount = () => countOf(`SELECT count(*) AS n FROM wallet_reserve WHERE user_id = $1`, [ids.a]);
  const mkChar = async (U, name) => {
    const form = new FormData();
    form.append("payload", JSON.stringify({ name, description: "A patient listener who answers in full sentences.", firstMessage: "Hello there." }));
    return (await jsonOf(await U.fetch("/api/characters", { method: "POST", body: form }))).body?.ref;
  };
  const charP = await mkChar(A, `LeakP ${RUN}`);
  const charN = await mkChar(A, `LeakN ${RUN}`);
  check("setup: both characters created", !!(charP && charN), `${charP} ${charN}`);

  // ── E. Enrolment ───────────────────────────────────────────────────────────
  console.log("\nE. Enrolment (the browser makes its keys; the server stores wrapped keys only)");
  const unauth = await fetch(`${BASE}${PRIVACY_CRYPTO}`, { redirect: "manual" });
  check("E.get: an unauthenticated GET /api/privacy/crypto is refused (not 200)", unauth.status !== 200, `status ${unauth.status}`);
  const rec0 = await getRecord(A);
  check("E.get: a user who never enrolled → 200 {enrolled:false}", rec0.status === 200 && rec0.body?.enrolled === false, rec0.text.slice(0, 100));
  const cryptA = await enrolBrowser(A, PASS_A);
  check("E.enrol: PUT the browser-made record → 201 {enrolled:true, version:1}", cryptA.res.status === 201 && cryptA.res.body?.enrolled === true && cryptA.res.body?.version === 1, `${cryptA.res.status} ${cryptA.res.text.slice(0, 120)}`);
  const [uc] = await q(`SELECT * FROM user_crypto WHERE user_id = $1`, [ids.a]);
  check("E.enrol: user_crypto holds both wraps as well-formed envelopes (isEnvelope)", isEnvelope(uc?.wrapped_master_key) && isEnvelope(uc?.recovery_wrapped_master_key));
  check("E.enrol: …stored verbatim (what the browser sent, not transformed)", uc?.wrapped_master_key === cryptA.record.wrappedMasterKey && uc?.recovery_wrapped_master_key === cryptA.record.recoveryWrappedMasterKey && uc?.salt === cryptA.record.salt);
  check("E.enrol: the stored KDF is pbkdf2-sha256 at ≥ 600k iterations", uc?.kdf === "pbkdf2-sha256" && Number(uc?.kdf_params?.iterations) >= 600_000, JSON.stringify(uc?.kdf_params));
  const rec1 = await getRecord(A);
  check("E.get: after enrolling, GET returns {enrolled:true} and the same record", rec1.body?.enrolled === true && rec1.body.wrappedMasterKey === cryptA.record.wrappedMasterKey && rec1.body.version === 1);
  const aRowHash0 = await hashOf(`SELECT * FROM user_crypto WHERE user_id = $1`, [ids.a]);
  const dup = await putRecord(A, (await pc.enrol(`${PASS_A} other`)).record);
  check("E.enrol-twice: a second PUT → 409 already_enrolled", dup.status === 409 && dup.body?.code === "already_enrolled", `${dup.status} ${dup.text.slice(0, 100)}`);
  check("E.enrol-twice: …and the stored row is byte-identical afterwards", (await hashOf(`SELECT * FROM user_crypto WHERE user_id = $1`, [ids.a])) === aRowHash0);

  // The setup page answers an ENROLLED user honestly: it renders "already set"
  // and no setup form. It is NOT a redirect — `settings/loading.tsx` wraps the
  // subtree in Suspense, so a redirect from there degrades to a 200 carrying a
  // client-side hop (this probe caught exactly that). The privacy pages still
  // bounce a logged-out request to /login (never a 200).
  const setupPage = await A.fetch("/settings/privacy/passphrase");
  const pageBody = await setupPage.text();
  check(
    "E.page: an ENROLLED user's GET /settings/privacy/passphrase → 200 with the already-set notice, no setup form, no degraded redirect",
    setupPage.status === 200 &&
      pageBody.includes('data-testid="passphrase-already-set"') &&
      !pageBody.includes("NEXT_REDIRECT") &&
      !/http-equiv="refresh"/i.test(pageBody) &&
      !pageBody.includes('autocomplete="new-password"'),
    `${setupPage.status} already-set=${pageBody.includes('data-testid="passphrase-already-set"')} NEXT_REDIRECT=${pageBody.includes("NEXT_REDIRECT")} form=${pageBody.includes('autocomplete="new-password"')}`,
  );
  for (const pth of ["/settings/privacy", "/settings/privacy/passphrase"]) {
    const r = await fetch(`${BASE}${pth}`, { redirect: "manual" });
    check(`E.page: a LOGGED-OUT GET ${pth} bounces to /login (no 200)`, r.status >= 300 && r.status < 400 && /\/login/.test(r.headers.get("location") ?? ""), `${r.status} ${r.headers.get("location")}`);
  }

  // B enrols — first through the refusals (each must leave no row), then with extra fields.
  const bMade = await pc.enrol(PASS_B);
  const bRows = () => countOf(`SELECT count(*) AS n FROM user_crypto WHERE user_id = $1`, [ids.b]);
  for (const [what, body] of [
    ["a plaintext wrappedMasterKey", { ...bMade.record, wrappedMasterKey: "not-an-envelope" }],
    ["a plaintext recoveryWrappedMasterKey", { ...bMade.record, recoveryWrappedMasterKey: "not-an-envelope" }],
    ["a missing recovery wrap", { ...bMade.record, recoveryWrappedMasterKey: undefined }],
    ["a KDF below the 600k floor", { ...bMade.record, kdfParams: { iterations: 1000 } }],
    ["an unknown KDF", { ...bMade.record, kdf: "md5" }],
  ]) {
    const r = await putRecord(B, body);
    check(`E.enrol-invalid: PUT with ${what} → 400, no user_crypto row`, r.status === 400 && (await bRows()) === 0, `${r.status} ${r.text.slice(0, 100)}`);
  }
  const extraFields = { passphrase: PASS_B, kek: "deadbeefdeadbeef", masterKey: "cafebabecafebabe", recoveryKey: "AAAA-BBBB" };
  const extra = await putRecord(B, { ...bMade.record, ...extraFields });
  check("E.extra-field: PUT with an extra passphrase / kek / masterKey / recoveryKey field → 400 (the schema is strict) and NOTHING stored", extra.status === 400 && (await bRows()) === 0, `${extra.status} ${extra.text.slice(0, 120)}`);
  const extraUnknown = await putRecord(B, { ...bMade.record, favouriteColour: "teal" });
  check("E.extra-field: …any other unknown field is refused too, nothing stored", extraUnknown.status === 400 && (await bRows()) === 0, `${extraUnknown.status}`);
  const noProof = await putRecord(B, Object.fromEntries(Object.entries(bMade.record).filter(([k]) => k !== "authProof")));
  check("E.proof: PUT without the authProof → 400, nothing stored", noProof.status === 400 && (await bRows()) === 0, `${noProof.status} ${noProof.text.slice(0, 100)}`);
  const badProofShape = await putRecord(B, { ...bMade.record, recoveryAuthProof: "not-a-proof" });
  check("E.proof: PUT with a malformed recoveryAuthProof → 400, nothing stored", badProofShape.status === 400 && (await bRows()) === 0, `${badProofShape.status}`);
  if (extra.status !== 201) {
    const ok = await putRecord(B, bMade.record);
    check("E.enrol: B enrols with a clean record", ok.status === 201, `${ok.status}`);
  }
  const [bUc] = await q(`SELECT * FROM user_crypto WHERE user_id = $1`, [ids.b]);
  check("E.extra-field: …and B's stored row holds none of the extra values", !!bUc && !JSON.stringify(bUc).includes(PASS_B) && !JSON.stringify(bUc).includes("deadbeefdeadbeef") && !JSON.stringify(bUc).includes("cafebabecafebabe"));
  const proofOf = (b64) => crypto.createHash("sha256").update(Buffer.from(b64, "base64")).digest("hex");
  check("E.proof: the enrol body carried both proofs (32-byte base64), and user_crypto stores ONLY their SHA-256 — never the proof", /^[A-Za-z0-9+/]{43}=$/.test(cryptA.record.authProof ?? "") && /^[A-Za-z0-9+/]{43}=$/.test(cryptA.record.recoveryAuthProof ?? "") && JSON.stringify(uc).includes(proofOf(cryptA.record.authProof)) && !JSON.stringify(uc).includes(cryptA.record.authProof) && !JSON.stringify(uc).includes(cryptA.record.recoveryAuthProof), JSON.stringify(Object.keys(uc ?? {})));
  const getKeys = Object.keys(rec1.body ?? {}).sort();
  check("E.get: GET returns exactly the record + version — no proof and no hash of one", JSON.stringify(getKeys) === JSON.stringify(["enrolled", "kdf", "kdfParams", "recoveryWrappedMasterKey", "salt", "version", "wrappedMasterKey"]) && !rec1.text.includes(cryptA.record.authProof) && !rec1.text.includes(proofOf(cryptA.record.authProof)) && !rec1.text.includes(proofOf(cryptA.record.recoveryAuthProof)), getKeys.join());
  const cryptB = { record: bMade.record, recoveryKey: bMade.recoveryKey, masterKey: bMade.masterKey, passphrase: PASS_B };

  // ── A7. Creation gates ─────────────────────────────────────────────────────
  console.log("\nA7. Creation");
  const chatsA = () => countOf(`SELECT count(*) AS n FROM chat WHERE user_id = $1`, [ids.a]);
  const createRaw = async (body) => jsonOf(await A.fetch(`/api/characters/${enc(charP)}/chats`, post(body)));
  const draft = (await createRaw({ action: "new" })).body?.chat;
  check("A7.creation: a normal {action:new} draft is not private", draft?.private === false, JSON.stringify(draft?.private));
  const nChats0 = await chatsA();
  const noKey = await createRaw({ action: "new", private: true });
  check("A7.creation: {action:new,private:true} WITHOUT a wrappedDek → 400 and no chat row", noKey.status === 400 && (await chatsA()) === nChats0, `${noKey.status} ${noKey.text.slice(0, 120)}`);
  const plainKey = await createRaw({ action: "new", private: true, wrappedDek: "not-an-envelope" });
  check("A7.creation: a PLAINTEXT wrappedDek → 400 and no chat row", plainKey.status === 400 && (await chatsA()) === nChats0, `${plainKey.status} ${plainKey.text.slice(0, 120)}`);
  const rawKey = await createRaw({ action: "new", private: true, wrappedDek: crypto.randomBytes(32).toString("base64") });
  check("A7.creation: a raw (unwrapped) base64 key as wrappedDek → 400 and no chat row", rawKey.status === 400 && (await chatsA()) === nChats0, `${rawKey.status} ${rawKey.text.slice(0, 120)}`);
  const P = await createPrivateChat(A, charP, cryptA.masterKey);
  const privChat = P.res.body?.chat;
  check("A7.creation: {action:new,private:true,wrappedDek} → 201 and chat.private === true", P.res.status === 201 && privChat?.private === true, P.res.text.slice(0, 160));
  check("A7.creation: the response carries the wrappedDek it was sent and a seed with the card's opener", privChat?.wrappedDek === P.wrappedDek && typeof P.seed?.firstMessage === "string" && Array.isArray(P.seed?.alternateGreetings), JSON.stringify(P.seed));
  check("A7.creation: a private request is NEVER handed the normal empty draft back", !!P.ref && P.ref !== draft?.id, `${P.ref} vs ${draft?.id}`);
  const privRef = P.ref;
  const [privRow] = await q(`SELECT id, private, wrapped_dek FROM chat WHERE short_id = $1 AND user_id = $2`, [privRef, ids.a]);
  check("A7.creation: the DB row is private=true and its wrapped_dek is the envelope the browser sent", privRow?.private === true && privRow.wrapped_dek === P.wrappedDek && isEnvelope(privRow.wrapped_dek));
  const privId = privRow?.id;
  check("A7.creation: the server wrote NO opener row (a seeded row would be plaintext)", !!privId && (await msgCount(privId)) === 0);
  const opener = await storeMessages(A, P, [{ role: "character", text: P.seed?.firstMessage ?? "Hello there." }]);
  check("A7.creation: the browser seals the opener and appends it → 201 {appended:1}", opener.status === 201 && opener.body?.appended === 1, opener.text.slice(0, 100));
  const normChat = (await jsonOf(await A.fetch(`/api/characters/${enc(charN)}/chats`, post({ action: "new" })))).body?.chat;
  const normRef = normChat?.id;
  const [normRow] = await q(`SELECT id, private FROM chat WHERE short_id = $1 AND user_id = $2`, [normRef, ids.a]);
  check("A7.creation: the control chat is private=false", normRow?.private === false);
  const normId = normRow?.id;
  if (!privId || !normId) throw new Error("chats were not created — cannot continue");

  // ── Turns ──────────────────────────────────────────────────────────────────
  console.log(`\nTurns (${TURNS} per chat, ~${FILLER_CHARS} chars each way)`);
  let privBlockHeader = null;
  let normBlockHeader = null;
  let privOk = 0;
  let normOk = 0;
  const turnDeltas = [];
  for (let i = 0; i < TURNS; i++) {
    const su = await storeMessages(A, P, [{ role: "user", text: `${CANARY_PRIVATE} private turn ${i} ${filler(i)}` }]);
    if (su.status !== 201) info(`private user store ${i}: ${su.status} ${su.text.slice(0, 100)}`);
    const rid = crypto.randomUUID();
    const before = await msgCount(privId);
    const pr = await privTurn(A, P, `${CANARY_PRIVATE_REPLY} private reply ${i} ${filler(100 + i)}`, { replyMessageId: rid });
    turnDeltas.push((await msgCount(privId)) - before);
    if (pr.ok && pr.reply.includes(CANARY_PRIVATE_REPLY)) {
      const sr = await storeMessages(A, P, [{ id: rid, role: "character", text: pr.reply }]);
      if (sr.status === 201) privOk++;
      else info(`private reply store ${i}: ${sr.status} ${sr.text.slice(0, 100)}`);
    } else info(`private turn ${i}: status ${pr.status} ${pr.text.slice(0, 120)}`);
    if (i === 0) privBlockHeader = pr.headers.get("x-char-fake-provider-block");
    const nr = await turn(A, normRef, `${CANARY_NORMAL} normal turn ${i} ${filler(200 + i)}`, `${CANARY_NORMAL_REPLY} normal reply ${i} ${filler(300 + i)}`);
    if (nr.ok && nr.text.includes(CANARY_NORMAL_REPLY)) normOk++;
    else info(`normal turn ${i}: status ${nr.status} ${nr.text.slice(0, 120)}`);
    if (i === 0) normBlockHeader = nr.headers.get("x-char-fake-provider-block");
  }
  check(`turns: every private turn streamed 200 + its reply, and the browser stored the sealed reply (${privOk}/${TURNS})`, privOk === TURNS);
  check(`turns: every normal turn streamed 200 + its reply (${normOk}/${TURNS})`, normOk === TURNS);
  check("T.turn-writes: no private turn changed the chat_message count (the server appends nothing — the browser stores)", turnDeltas.length === TURNS && turnDeltas.every((d) => d === 0), JSON.stringify(turnDeltas));

  // Let post-reply extraction / summarisation / indexing settle (the control).
  info("waiting for the normal chat's summary / vector memory (control) …");
  const normDerived = await until(async () => {
    const [r] = await q(
      `SELECT (SELECT summary FROM chat WHERE id = $1) AS summary,
              (SELECT count(*)::int FROM vector_memory WHERE collection_id LIKE $2) AS vecs`,
      [normId, `%${normId}%`],
    );
    return r?.summary && r.summary.length > 0 && r?.vecs > 0 ? r : null;
  }, 60_000, 1000);
  await sleep(4000);

  // ── A6. Routing (headers captured on turn 0) ───────────────────────────────
  console.log("\nA6. Routing");
  const privBlock = parseBlock(privBlockHeader);
  check("A6.routing: private managed turn carries a provider block with zdr === true", privBlock?.zdr === true, String(privBlockHeader));
  const normBlock = parseBlock(normBlockHeader);
  check("A6.routing: the NORMAL chat's provider block has no zdr:true (control)", normBlock?.zdr !== true, String(normBlockHeader));
  info(`normal block: ${normBlockHeader ?? "(absent)"}`);
  check("A6.routing: private block's `only` is a non-empty array of strict-ZDR hosts only", inStrictSet(privBlock?.only), String(privBlockHeader));

  // A model that pins SEVERAL hosts: narrowing to the strict set must be visible
  // (char-rp pins exactly one host, so on it narrowing cannot be told apart).
  const swDeep = await A.fetch("/api/settings", send("PUT", { connection: { source: "char", model: SECOND_MODEL, maxTokens: 0 } }));
  check(`A6.routing: user switched to ${SECOND_MODEL}`, swDeep.ok, `status ${swDeep.status}`);
  const deepEx = await privExchange(P, `${CANARY_PRIVATE} on ${SECOND_MODEL}`, `${CANARY_PRIVATE_REPLY} deep reply`);
  const deepP = deepEx.pr;
  const deepN = await turn(A, normRef, `${CANARY_NORMAL} on ${SECOND_MODEL}`, `${CANARY_NORMAL_REPLY} deep reply`);
  check(`A6.routing: private turn on ${SECOND_MODEL} streamed`, deepP.ok, `${deepP.status} ${deepP.text.slice(0, 120)}`);
  check(`A6.routing: normal turn on ${SECOND_MODEL} streamed`, deepN.ok, `${deepN.status} ${deepN.text.slice(0, 120)}`);
  const deepPB = parseBlock(deepP.headers.get("x-char-fake-provider-block"));
  const deepNB = parseBlock(deepN.headers.get("x-char-fake-provider-block"));
  check(`A6.routing: on a multi-host model the private block's \`only\` is NARROWED to the strict set (${FAKE_STRICT_HOSTS.join(",")})`, deepPB?.zdr === true && inStrictSet(deepPB?.only), JSON.stringify(deepPB));
  check("A6.routing: …while the NORMAL chat's block on that model keeps hosts outside the strict set (control)", Array.isArray(deepNB?.only) && deepNB.only.some((h) => !FAKE_STRICT_HOSTS.includes(h)) && deepNB?.zdr !== true, JSON.stringify(deepNB));
  await A.fetch("/api/settings", send("PUT", { connection: { source: "char", model: MODEL, maxTokens: 0 } }));

  // ── A8. Edit / add-swipe / swipe / continue / title / author's note / task ─
  console.log("\nA8. Edit, swipes, continue, title, author's note, scene task (private, sealed by the browser)");
  const editIdx = P.convo.findIndex((m) => m.role === "user");
  const editText = `${CANARY_PRIVATE_EDIT} edited message`;
  const edit = await patchChat(A, P.ref, { editIndex: editIdx, messageId: P.convo[editIdx].id, editContent: await sealFor(P, P.convo[editIdx].id, editText) });
  check("A8.edit: PATCH editIndex/editContent with an ENVELOPE on a private chat → 200", edit.status === 200, `${edit.status} ${edit.text.slice(0, 120)}`);
  if (edit.status === 200) P.convo[editIdx].text = editText;
  const lastCharIdx = P.convo.map((m) => m.role).lastIndexOf("character");
  const addText = `${CANARY_PRIVATE_ADDSWIPE} added swipe`;
  const addSw = await patchChat(A, P.ref, { messageId: P.convo[lastCharIdx].id, addSwipe: { index: lastCharIdx, content: await sealFor(P, P.convo[lastCharIdx].id, addText) } });
  check("A8.add-swipe: PATCH addSwipe with an envelope on a private chat → 200", addSw.status === 200, `${addSw.status} ${addSw.text.slice(0, 120)}`);
  if (addSw.status === 200) Object.assign(P.convo[lastCharIdx], { swipes: [P.convo[lastCharIdx].text, addText], swipeId: 1, text: addText });
  // The swipe turn, through the shipped sequencing: re-roll the last reply, PATCH addSwipe.
  const swipeEx = await shippedTurn(P, { mode: "swipe" }, `${CANARY_PRIVATE_SWIPE} regenerated reply`);
  check("A8.swipe: a mode:swipe turn on a private chat streams 200 with the reply (runPrivateTurn)", swipeEx.pr.ok && swipeEx.pr.reply.includes(CANARY_PRIVATE_SWIPE), `${swipeEx.pr.status} ${swipeEx.pr.text.slice(0, 120)}`);
  check("A8.swipe: the browser stores the regenerated reply as a sealed swipe via PATCH addSwipe → saved", swipeEx.res.kind === "saved", swipeEx.res.kind);
  // The continue turn: extend the LAST reply; the browser PATCHes editContent with the joined text.
  const contBase = await privExchange(P, `${CANARY_PRIVATE} follow-up before continue`, `${CANARY_PRIVATE_REPLY} short reply to extend`);
  check("A8.continue: the reply to extend was stored", contBase.sr?.status === 201, `${contBase.sr?.status}`);
  const contEx = await shippedTurn(P, { mode: "continue" }, `${CANARY_PRIVATE_CONT} continued text`);
  check("A8.continue: a mode:continue turn on a private chat streams 200 with the continuation (runPrivateTurn)", contEx.pr.ok && contEx.pr.reply.includes(CANARY_PRIVATE_CONT), `${contEx.pr.status} ${contEx.pr.text.slice(0, 120)}`);
  check("A8.continue: the browser saves the joined text sealed via PATCH editContent → saved", contEx.res.kind === "saved" && contEx.res.text.includes(CANARY_PRIVATE_CONT), contEx.res.kind);
  // Title + author's note: ENVELOPES are accepted and stored.
  const titleEnv = await pc.sealText(P.dek, titleBinding(P), `${CANARY_PRIVATE_TITLE} renamed`);
  const noteEnv = await pc.sealText(P.dek, noteBinding(P), `${CANARY_PRIVATE_NOTE} note`);
  let ttlErr = null;
  await patchTitle({ seal: sealerOf(P), send: jarSend(A) }, P.ref, `${CANARY_PRIVATE_TITLE} renamed`).catch((e) => (ttlErr = e));
  const titleStored = (await q(`SELECT title FROM chat WHERE id = $1`, [privId]))[0]?.title;
  const nt = await patchChat(A, P.ref, { authorsNote: noteEnv });
  check("A8.rename: the shipped patchTitle (seal → PATCH title) on a private chat succeeds", !ttlErr && isEnvelope(titleStored), String(ttlErr));
  check("A8.authors-note: PATCH authorsNote with an envelope on a private chat → 200", nt.status === 200, `${nt.status} ${nt.text.slice(0, 100)}`);
  const [pcol] = await q(`SELECT title, authors_note FROM chat WHERE id = $1`, [privId]);
  check("A8.rename: chat.title in the DB is the envelope the browser sent", pcol?.title === titleStored && isEnvelope(pcol?.title) && (await pc.openText(P.dek, titleBinding(P), pcol.title).catch(() => "")).includes(CANARY_PRIVATE_TITLE), JSON.stringify(pcol?.title)?.slice(0, 60));
  check("A8.authors-note: chat.authors_note in the DB is the envelope the browser sent", pcol?.authors_note === noteEnv && isEnvelope(pcol?.authors_note), JSON.stringify(pcol?.authors_note)?.slice(0, 60));
  // B. control: the same PATCHes on the NORMAL chat succeed and land in the columns IN THE CLEAR.
  const nrn = await patchChat(A, normRef, { title: `${CANARY_NORMAL_TITLE} renamed` });
  const nnt = await patchChat(A, normRef, { authorsNote: `${CANARY_NORMAL_NOTE} note` });
  check("B.rename: PATCH title / authorsNote on the NORMAL chat → 200", nrn.status === 200 && nnt.status === 200, `${nrn.status} ${nnt.status}`);
  const [ncol] = await q(`SELECT title, authors_note FROM chat WHERE id = $1`, [normId]);
  check("B.rename: the canary IS in chat.title of the normal chat", (ncol?.title ?? "").includes(CANARY_NORMAL_TITLE), JSON.stringify(ncol?.title));
  check("B.authors-note: the canary IS in chat.authors_note of the normal chat", (ncol?.authors_note ?? "").includes(CANARY_NORMAL_NOTE), JSON.stringify(ncol?.authors_note));

  // The chat room's image-prompt task excerpts chat text into llm_task_run.
  const taskBody = (chatRef, scene) => ({
    task: "image_prompt_from_scene",
    variables: { name: "LeakP", description: "A patient listener", scene, prompt_format: "prose" },
    groupId: crypto.randomUUID(),
    attempt: 1,
    chatRef,
  });
  const taskRows = (canary) => countOf(`SELECT count(*) AS n FROM llm_task_run t WHERE t::text ILIKE $1`, [`%${canary}%`]);
  const tPriv = await jsonOf(await A.fetch("/api/tasks/generations", post(taskBody(privRef, `${CANARY_PRIVATE_SCENE} the harbour at dusk`))));
  check("A8.task: image_prompt_from_scene with a PRIVATE chatRef → 409 private_chat", tPriv.status === 409 && tPriv.body?.code === "private_chat", `${tPriv.status} ${tPriv.text.slice(0, 120)}`);
  check("A8.task: …and no llm_task_run row carries the scene canary", (await taskRows(CANARY_PRIVATE_SCENE)) === 0);
  const tUnknown = await jsonOf(await A.fetch("/api/tasks/generations", post(taskBody("zzzzzzzzzzzz", `${CANARY_PRIVATE_SCENE} unknown chat`))));
  check("A8.task: an UNKNOWN chatRef → 404", tUnknown.status === 404, `${tUnknown.status} ${tUnknown.text.slice(0, 120)}`);
  const tNorm = await jsonOf(await A.fetch("/api/tasks/generations", post(taskBody(normRef, `${CANARY_NORMAL_SCENE} the harbour at dusk`))));
  check("B.task: the same task on the NORMAL chat runs (200)", tNorm.status === 200, `${tNorm.status} ${tNorm.text.slice(0, 160)}`);
  check("B.task: …and llm_task_run DOES carry the normal scene canary (so the private check could have failed)", (await taskRows(CANARY_NORMAL_SCENE)) > 0);

  // ── T. A turn stores nothing it sees ───────────────────────────────────────
  console.log("\nT. A turn stores nothing it sees");
  await storeMessages(A, P, [{ role: "user", text: `${CANARY_PRIVATE_TURN_USER} asks something` }]);
  const tState = async () => ({
    msgs: await hashOf(`SELECT md5(string_agg(m::text, '|' ORDER BY seq)) AS h FROM chat_message m WHERE chat_id = $1`, [privId]),
    swipes: await hashOf(`SELECT md5(coalesce(string_agg(s::text, '|' ORDER BY message_id, idx), '')) AS h FROM message_swipe s WHERE message_id IN (SELECT id FROM chat_message WHERE chat_id = $1)`, [privId]),
    chat: await hashOf(`SELECT (to_jsonb(c) - 'updated_at' - 'version') AS j FROM chat c WHERE id = $1`, [privId]),
    n: await msgCount(privId),
  });
  const t0 = await tState();
  const tRid = crypto.randomUUID();
  const tr = await privTurn(A, P, `${CANARY_PRIVATE_TURN_REPLY} the model's answer`, { note: `${CANARY_PRIVATE_TURN_NOTE} per-turn note`, replyMessageId: tRid });
  check("T.turn: streams 200 and the reply reaches the browser", tr.ok && tr.reply.includes(CANARY_PRIVATE_TURN_REPLY), `${tr.status} ${tr.text.slice(0, 100)}`);
  const t1 = await tState();
  check("T.turn: the chat_message count is unchanged by the turn", t1.n === t0.n, `${t0.n} → ${t1.n}`);
  check("T.turn: every message row, every swipe row and every chat column (title, note, summary, pointers) is byte-identical after it", t1.msgs === t0.msgs && t1.swipes === t0.swipes && t1.chat === t0.chat, JSON.stringify({ msgs: t1.msgs === t0.msgs, swipes: t1.swipes === t0.swipes, chat: t1.chat === t0.chat }));
  const unstored = await dumpFind([CANARY_PRIVATE_TURN_REPLY, CANARY_PRIVATE_TURN_NOTE, CANARY_PRIVATE_TURN_USER].map((c) => ({ label: c, value: c })));
  check("T.turn: the reply, the plaintext authorsNote and the user text are in NOTHING in the database (full dump) before the browser has sealed the reply", unstored.found.size === 0 && unstored.bytes > 1_000_000, [...unstored.found].join(", "));
  const tStore = await storeMessages(A, P, [{ id: tRid, role: "character", text: tr.reply }]);
  check("T.turn: the browser then seals the reply under the id it announced → 201, count +1", tStore.status === 201 && (await msgCount(privId)) === t0.n + 1, `${tStore.status}`);
  // An envelope inside the transcript: a bug upstream (ciphertext sent as prose).
  const envInPrompt = await pc.sealText(P.dek, msgBinding(P, crypto.randomUUID()), "sealed text");
  const rsvBefore = await reserveCount();
  const mBefore = await msgCount(privId);
  const cip = await turnRaw(A, P.ref, { transcript: [...P.convo.map((m) => ({ role: m.role, content: m.text })), { role: "user", content: `${CANARY_PT.cipherPrompt} ${envInPrompt}` }], mode: "reply", fakeInference: { reply: "irrelevant" } });
  let cipBody = null;
  try {
    cipBody = JSON.parse(cip.text);
  } catch {
    /* stays null */
  }
  check("T.ciphertext-in-prompt: an envelope inside the transcript → 400 ciphertext_in_prompt", cip.status === 400 && cipBody?.code === "ciphertext_in_prompt", `${cip.status} ${cip.text.slice(0, 120)}`);
  check("T.ciphertext-in-prompt: …no wallet_reserve row was written and no message row appeared", (await reserveCount()) === rsvBefore && (await msgCount(privId)) === mBefore);

  // ── P. The server cannot be talked into storing plaintext ──────────────────
  console.log("\nP. The server cannot be talked into storing plaintext (private chat)");
  const pState = async () => JSON.stringify(await tState());
  const pBase = await pState();
  const unchanged = async (label, r) => check(`${label} — and the DB is unchanged`, r.status === 400 && (await pState()) === pBase, `${r.status} ${r.text.slice(0, 120)}`);
  const envFor = async (text, id = crypto.randomUUID()) => ({ id, role: "user", content: await pc.sealText(P.dek, msgBinding(P, id), text) });
  const postMsgs = async (messages) => jsonOf(await A.fetch(`/api/chats/${enc(P.ref)}/private/messages`, post({ messages })));
  await unchanged("P.append: a plaintext message → 400", await postMsgs([{ id: crypto.randomUUID(), role: "user", content: `${CANARY_PT.append} hello` }]));
  await unchanged("P.append: a MIXED body (a valid envelope + a plaintext message) → 400 and the valid one is not stored either", await postMsgs([await envFor("valid sealed one"), { id: crypto.randomUUID(), role: "user", content: `${CANARY_PT.mixed} hello` }]));
  const swId = crypto.randomUUID();
  const swEnv = await pc.sealText(P.dek, msgBinding(P, swId), "sealed swipe");
  await unchanged("P.append: a swipe set with one plaintext swipe → 400", await postMsgs([{ id: swId, role: "character", content: swEnv, swipes: [swEnv, `${CANARY_PT.swipes} plain swipe`], swipeId: 0 }]));
  const anyId = P.convo[1].id;
  const anyEnv = await sealFor(P, anyId, "sealed replacement");
  const plainPatch = async (label, body) => {
    const r = await patchChat(A, P.ref, body);
    check(`${label} — code plaintext_refused`, r.status === 400 && r.body?.code === "plaintext_refused", `${r.status} ${r.text.slice(0, 120)}`);
    check(`${label} — and the DB is unchanged`, (await pState()) === pBase);
    return r;
  };
  await plainPatch("P.edit: PATCH editContent plaintext → 400", { editIndex: 1, messageId: P.convo[1].id, editContent: `${CANARY_PT.edit} text` });
  await plainPatch("P.add-swipe: PATCH addSwipe plaintext → 400", { messageId: P.convo[lastCharIdx].id, addSwipe: { index: lastCharIdx, content: `${CANARY_PT.addSwipe} text` } });
  await plainPatch("P.set-swipes: PATCH setSwipes [envelope, plaintext] → 400", { messageId: P.convo[lastCharIdx].id, setSwipes: { index: lastCharIdx, swipes: [anyEnv, `${CANARY_PT.setSwipes} text`], swipeId: 0 } });
  await plainPatch("P.title: PATCH title plaintext → 400", { title: `${CANARY_PT.title} renamed` });
  await plainPatch("P.authors-note: PATCH authorsNote plaintext → 400", { authorsNote: `${CANARY_PT.note} note` });
  await plainPatch("P.combined: a COMBINED body (replyTokens + plaintext title) cannot slip past the gate → 400", { replyTokens: 300, title: `${CANARY_PT.combined} combined` });
  await plainPatch("P.mixed-patch: {title: envelope, authorsNote: plaintext} → 400 (the valid title is not applied)", { title: titleEnv, authorsNote: `${CANARY_PT.combined} mixed` });
  const mBefore2 = await msgCount(privId);
  const plainTurn = await turnRaw(A, P.ref, { message: `${CANARY_PT.message} a plaintext turn`, fakeInference: { reply: "irrelevant" } });
  check("P.turn: `{message}` on a private chat → 400 (a private turn takes only a transcript)", plainTurn.status === 400, `${plainTurn.status} ${plainTurn.text.slice(0, 120)}`);
  check("P.turn: …and no row was written", (await msgCount(privId)) === mBefore2 && (await pState()) === pBase);
  const nMsgs0 = await msgCount(normId);
  const rsvN = await reserveCount();
  const tNormal = await turnRaw(A, normRef, { transcript: [{ role: "user", content: `${CANARY_NORMAL_TRANSCRIPT} hi` }], mode: "reply", fakeInference: { reply: "irrelevant" } });
  check("P.turn: `{transcript}` on a NORMAL chat → 400", tNormal.status === 400, `${tNormal.status} ${tNormal.text.slice(0, 120)}`);
  check("P.turn: …no row, no hold, and its text is in no chat_message column", (await msgCount(normId)) === nMsgs0 && (await reserveCount()) === rsvN && (await countOf(`SELECT count(*) AS n FROM chat_message WHERE content ILIKE $1`, [`%${CANARY_NORMAL_TRANSCRIPT}%`])) === 0);
  const toNormal = await jsonOf(await A.fetch(`/api/chats/${enc(normRef)}/private/messages`, post({ messages: [await envFor("sealed text for a normal chat")] })));
  check("P.not-private: POST …/private/messages on a NORMAL chat → 409 not_private", toNormal.status === 409 && toNormal.body?.code === "not_private", `${toNormal.status} ${toNormal.text.slice(0, 100)}`);
  check("P.not-private: …and nothing was written to it", (await msgCount(normId)) === nMsgs0);


  // ── P (cont.). messageId on index-addressed PATCHes ────────────────────────
  const idAt = (i) => P.convo[i].id;
  const okEnv = await sealFor(P, idAt(1), "sealed text for the messageId probes");
  const swEnvOk = await sealFor(P, idAt(lastCharIdx), "sealed swipe for the messageId probes");
  const idProbes = [
    ["editIndex/editContent", (extra) => ({ editIndex: 1, editContent: okEnv, ...extra })],
    ["addSwipe", (extra) => ({ addSwipe: { index: lastCharIdx, content: swEnvOk }, ...extra })],
    ["setSwipes", (extra) => ({ setSwipes: { index: lastCharIdx, swipes: [swEnvOk], swipeId: 0 }, ...extra })],
  ];
  for (const [what, mk] of idProbes) {
    const noId = await patchChat(A, P.ref, mk({}));
    check(`P.message-id: PATCH ${what} on a private chat WITHOUT a top-level messageId → 400`, noId.status === 400, `${noId.status} ${noId.text.slice(0, 120)}`);
    check(`P.message-id: …and the DB is unchanged`, (await pState()) === pBase);
    const wrongId = await patchChat(A, P.ref, mk({ messageId: what === "editIndex/editContent" ? idAt(2) : idAt(lastCharIdx - 1) }));
    check(`P.message-id: PATCH ${what} with a messageId that is NOT the row at that index → 409 message_moved`, wrongId.status === 409 && wrongId.body?.code === "message_moved", `${wrongId.status} ${wrongId.text.slice(0, 120)}`);
    check(`P.message-id: …and nothing was written`, (await pState()) === pBase);
  }
  const fakeId = crypto.randomUUID();
  const goodId = await patchChat(A, P.ref, { editIndex: 1, messageId: idAt(1), editContent: await sealFor(P, idAt(1), P.convo[1].text) });
  check("P.message-id (control): the SAME edit with the correct messageId → 200 (re-sealing the same text)", goodId.status === 200, `${goodId.status} ${goodId.text.slice(0, 100)}`);
  const pBase2 = await pState();

  // ── F. Fake envelopes: the documented LIMIT. isEnvelope is a SHAPE check; the
  // server has no key to tell `enc:v2:` + base64(0x02 ‖ plaintext) from ciphertext.
  // A buggy client could store recoverable text — so the searches also look for every
  // canary's BASE64 form (3 byte alignments) and hex form, and this proves they work.
  console.log("\nF. Fake envelope (documents the limit; proves the base64 needles can see it)");
  const fakeBody = Buffer.concat([Buffer.from([0x02]), Buffer.from(`${CANARY_FAKE} a buggy client stored this as if it were ciphertext`)]);
  const fakeEnvelope = `enc:v2:${fakeBody.toString("base64")}`;
  check("F.fake: the test's fake envelope passes isEnvelope (it is only a shape)", isEnvelope(fakeEnvelope));
  const fakeStore = await postMsgs([{ id: fakeId, role: "user", content: fakeEnvelope }]);
  check("F.fake: the server ACCEPTS it (2xx) — it cannot tell it from ciphertext; that is the design, documented here", fakeStore.status === 201, `${fakeStore.status} ${fakeStore.text.slice(0, 100)}`);
  const fakeDump = await dumpFind(canaryForms(CANARY_FAKE)).catch((e) => ({ error: e }));
  const fakeLabels = fakeDump.error ? [] : [...fakeDump.found];
  check("F.fake: the full-dump search FINDS that canary through the base64 needles (and NOT through the plain / hex ones — it is stored base64-encoded)", !fakeDump.error && fakeLabels.some((l) => l.startsWith("b64@")) && !fakeLabels.some((l) => l === `canary:${CANARY_FAKE}`), fakeDump.error ? String(fakeDump.error) : fakeLabels.join());
  await q(`DELETE FROM chat_message WHERE id = $1`, [fakeId]);
  const fakeAfter = await dumpFind(canaryForms(CANARY_FAKE)).catch((e) => ({ error: e }));
  check("F.fake: after the row is deleted the dump no longer holds it (the needles are not matching anything else)", !fakeAfter.error && fakeAfter.found.size === 0, fakeAfter.error ? String(fakeAfter.error) : [...fakeAfter.found].join());
  check("F.fake: the chat is back to its pre-test state", (await pState()) === pBase2);

  // ── A3. Injected failing write (trigger on the character-message insert) ───
  console.log("\nA3. Injected failing write");
  const fn = `privleak_fail_${RUN}`;
  ctx.triggerDrop = async () => {
    await q(`DROP TRIGGER IF EXISTS ${fn}_trg ON chat_message`).catch(() => {});
    await q(`DROP FUNCTION IF EXISTS ${fn}()`).catch(() => {});
  };
  const withFailTrigger = async (chatId, f) => {
    await q(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$
      BEGIN
        IF NEW.role = 'character' AND NEW.chat_id = '${chatId}' THEN
          RAISE EXCEPTION 'privleak injected failure';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await q(`CREATE TRIGGER ${fn}_trg BEFORE INSERT ON chat_message FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
    try {
      return await f();
    } finally {
      await ctx.triggerDrop();
    }
  };
  const charRows = (chatId) => countOf(`SELECT count(*) AS n FROM chat_message WHERE chat_id = $1 AND role = 'character'`, [chatId]);
  const charBefore = await charRows(privId);
  const failEx = await withFailTrigger(privId, () => privExchange(P, `${CANARY_PRIVATE_FAIL_USER} failing-write turn`, `${CANARY_PRIVATE_FAIL_REPLY} reply that cannot be stored`));
  info(`failing private append → status ${failEx.sr?.status}, body ${failEx.sr?.text?.slice(0, 120)}`);
  check("A3.failing-write: the browser's turn streamed (the model answered)", failEx.pr.ok && failEx.pr.reply.includes(CANARY_PRIVATE_FAIL_REPLY), `${failEx.pr.status}`);
  check("A3.failing-write: the injected trigger really broke the sealed-reply append (non-2xx, no new character row)", (failEx.sr?.status ?? 0) >= 400 && (await charRows(privId)) === charBefore, `status ${failEx.sr?.status}`);
  check("A3.failing-write: …and the failed append's response carries no canary", found(failEx.sr?.text ?? "", PRIVATE_CANARIES).length === 0);
  const recoverEx = await privExchange(P, `${CANARY_PRIVATE} after the failure`, `${CANARY_PRIVATE_REPLY} private restored`);
  check("A3.failing-write: the private chat recovers (trigger dropped, the sealed reply stores)", recoverEx.sr?.status === 201, `${recoverEx.sr?.status}`);
  // Control for the log/Sentry scan: the SAME failure on the normal chat. Not
  // asserted (the scrubbed normal path may legitimately print nothing), but
  // reported — if the control canary shows up, the scan demonstrably sees it.
  const NORMAL_FAIL_REPLY = `normcanaryfr${tag()}`;
  await withFailTrigger(normId, () => turn(A, normRef, `${CANARY_NORMAL} failing-write`, `${NORMAL_FAIL_REPLY} reply that cannot be stored`));
  // …then one clean normal turn, so the normal chat's LAST message is a reply
  // carrying the control canary (list preview / Discover snippet read the last message).
  const restore = await turn(A, normRef, `${CANARY_NORMAL} after the failure`, `${CANARY_NORMAL_REPLY} restored`);
  check("A3.failing-write: the normal chat recovers with a clean turn (trigger dropped)", restore.ok, `${restore.status}`);
  await sleep(6000); // Sentry flush + Langfuse writes
  const sentryNow = () => sentry.bodies.map((b) => b.body).join("\n");
  const langfuseNow = () => JSON.stringify(langfuse.events);
  info(`control failing write on the normal chat → canary in logs: ${found(SERVER_LOG, [NORMAL_FAIL_REPLY]).length > 0}, in Sentry: ${found(sentryNow(), [NORMAL_FAIL_REPLY]).length > 0}`);

  // Snapshot BEFORE any canary-bearing URL (the ?q= probes below land in Next's
  // access log): unfiltered.
  const logBeforeProbes = SERVER_LOG;
  const sentryBeforeProbes = sentryNow();

  // ── A4. Admin ──────────────────────────────────────────────────────────────
  console.log("\nA4. Admin (2FA-enrolled)");
  const adminBase = `/api/admin/users/${enc(ids.aRef)}/chats`;
  const adminBodies = [];
  const adminGet = async (path) => {
    const r = await jsonOf(await ADM.fetch(path));
    adminBodies.push(r.text);
    return r;
  };
  const aList = await adminGet(adminBase);
  const aRowP = aList.body?.items?.find((r) => r.chatRef === privRef);
  const aRowN = aList.body?.items?.find((r) => r.chatRef === normRef);
  check("A4.admin-list: private chat row present with private:true", aRowP?.private === true, JSON.stringify(aRowP));
  check("A4.admin-list: private row carries the fixed title, not text", aRowP?.title === "Private chat", aRowP?.title);
  check("A4.admin-list: no private canary in the list body", found(aList.text, PRIVATE_CANARIES).length === 0, found(aList.text, PRIVATE_CANARIES).join());
  for (const c of PRIVATE_CANARIES) {
    const s = await adminGet(`${adminBase}?q=${enc(c)}`);
    check(`A4.admin-search: ?q=<${c.slice(0, 14)}…> finds no private row and echoes no canary`, !s.body?.items?.some((r) => r.chatRef === privRef) && s.body?.total === 0 && found(s.text, PRIVATE_CANARIES).length === 0, `${s.body?.total} rows; ${found(s.text, PRIVATE_CANARIES).join()}`);
  }
  const aTr = await adminGet(`${adminBase}/${enc(privRef)}`);
  check("A4.admin-transcript: private:true and messages: []", aTr.body?.chat?.private === true && Array.isArray(aTr.body?.chat?.messages) && aTr.body.chat.messages.length === 0, aTr.text.slice(0, 200));
  check("A4.admin-transcript: summary is empty", aTr.body?.chat?.summary === "");
  check("A4.admin-transcript: no private canary in the body", found(aTr.text, PRIVATE_CANARIES).length === 0, found(aTr.text, PRIVATE_CANARIES).join());
  const aExp = await adminGet(`/api/admin/users/${enc(ids.aRef)}/chats/export`);
  const expPriv = aExp.body?.chats?.find((c) => c.id === privRef);
  check("A4.admin-export: private chat exported as metadata only (private:true, messages: [], summary \"\")", expPriv?.private === true && expPriv.messages.length === 0 && expPriv.summary === "" && expPriv.title === "Private chat", JSON.stringify(expPriv)?.slice(0, 200));
  check("A4.admin-export: no private canary anywhere in the whole-account export", found(aExp.text, PRIVATE_CANARIES).length === 0, found(aExp.text, PRIVATE_CANARIES).join());
  check("A4.admin-all: no private canary in ANY admin response", found(adminBodies.join("\n"), PRIVATE_CANARIES).length === 0, found(adminBodies.join("\n"), PRIVATE_CANARIES).join());
  // B. control — the admin viewer DOES show a normal chat's text.
  check("B.admin-list: the NORMAL row is listed", !!aRowN, JSON.stringify(aList.body?.items?.map((r) => r.chatRef)));
  const sN = await adminGet(`${adminBase}?q=${enc(CANARY_NORMAL)}`);
  check("B.admin-search: ?q=<normal canary> FINDS the normal chat (search reads message bodies)", sN.body?.items?.some((r) => r.chatRef === normRef), sN.text.slice(0, 160));
  const nTr = await adminGet(`${adminBase}/${enc(normRef)}`);
  check("B.admin-transcript: the normal transcript carries the user AND reply canary", nTr.text.includes(CANARY_NORMAL) && nTr.text.includes(CANARY_NORMAL_REPLY));
  check("B.admin-export: the whole-account export carries the normal canary", aExp.text.includes(CANARY_NORMAL) && aExp.text.includes(CANARY_NORMAL_REPLY));


  check("A4.admin-all: no ciphertext envelope in ANY admin response either (the viewer is blind, not just text-free)", !adminBodies.join("\n").includes("enc:v2:"), "an enc:v2: value reached an admin response");

  // ── A5. Owner-facing sinks ─────────────────────────────────────────────────
  console.log("\nA5. Owner sinks");
  const list = await jsonOf(await A.fetch("/api/chats"));
  const rowP = list.body?.items?.find((r) => r.chatRef === privRef);
  const rowN = list.body?.items?.find((r) => r.chatRef === normRef);
  check('A5.list: private row is {private:true, title:"Private chat", preview:""}', rowP?.private === true && rowP.title === "Private chat" && rowP.preview === "", JSON.stringify(rowP));
  check("A5.list: the private row carries the chat's wrappedDek and an encryptedTitle only the browser can open", rowP?.wrappedDek === P.wrappedDek && isEnvelope(rowP?.encryptedTitle) && String(await pc.openText(P.dek, titleBinding(P), rowP.encryptedTitle).catch(() => "")).includes(CANARY_PRIVATE_TITLE), JSON.stringify({ d: !!rowP?.wrappedDek, t: rowP?.encryptedTitle?.slice(0, 20) }));
  check("A5.list: no private canary anywhere in the list body", found(list.text, PRIVATE_CANARIES).length === 0, found(list.text, PRIVATE_CANARIES).join());
  for (const c of PRIVATE_CANARIES) {
    const s = await jsonOf(await A.fetch(`/api/chats?q=${enc(c)}`));
    check(`A5.search: ?q=<${c.slice(0, 14)}…> returns no private row`, s.status !== 0 && Array.isArray(s.body?.items) && !s.body.items.some((r) => r.chatRef === privRef) && found(s.text, PRIVATE_CANARIES).length === 0, s.text.slice(0, 120));
  }
  // B. control: preview + search DO expose a normal chat's last message.
  check("B.list-preview: the normal row's preview carries the reply canary", (rowN?.preview ?? "").includes(CANARY_NORMAL_REPLY), rowN?.preview?.slice(0, 80));
  const sNorm = await jsonOf(await A.fetch(`/api/chats?q=${enc(CANARY_NORMAL_REPLY)}`));
  check("B.list-search: ?q=<normal reply canary> FINDS the normal chat", sNorm.body?.items?.some((r) => r.chatRef === normRef), sNorm.text.slice(0, 120));
  check("B.logs: stdout capture SEES a canary that reaches the log (Next prints the ?q= URL) — the log scan is not blind", !!(await until(() => SERVER_LOG.includes(CANARY_NORMAL_REPLY), 8000)));

  const exp = await jsonOf(await A.fetch(`/api/chats/${enc(privRef)}/export`));
  check("A5.export: GET …/export on a private chat → 409 private_chat", exp.status === 409 && exp.body?.code === "private_chat", `${exp.status} ${exp.text.slice(0, 100)}`);
  check("A5.export: …and the refusal carries no canary", found(exp.text, PRIVATE_CANARIES).length === 0);
  const expN = await A.fetch(`/api/chats/${enc(normRef)}/export`);
  const expNText = await expN.text();
  check("B.owner-export: the NORMAL chat's export is 200 and carries the canary", expN.status === 200 && expNText.includes(CANARY_NORMAL), `status ${expN.status}`);

  const tok = await jsonOf(await A.fetch("/api/tokens/context", post({ characterRef: charP, chatRef: privRef, draft: "hello" })));
  check("A5.tokens: POST /api/tokens/context with a private chatRef → 409", tok.status === 409 && tok.body?.code === "private_chat", `${tok.status} ${tok.text.slice(0, 100)}`);
  const tokN = await A.fetch("/api/tokens/context", post({ characterRef: charN, chatRef: normRef, draft: "hello" }));
  check("B.tokens: the same call on the NORMAL chat is 200", tokN.status === 200, `status ${tokN.status}`);

  const imgBefore = await countOf(`SELECT (SELECT count(*) FROM generated_image WHERE user_id = $1) + (SELECT count(*) FROM image_render_task WHERE user_id = $1) AS n`, [ids.a]);
  const img = await jsonOf(await A.fetch("/api/images", post({ modelId: "any-model", subject: { characterRef: charP }, prompt: `${CANARY_PRIVATE} a portrait`, anchor: { chatRef: privRef, afterIndex: 0 } })));
  check("A5.images: POST /api/images with anchor.chatRef of a private chat → 409", img.status === 409 && img.body?.code === "private_chat", `${img.status} ${img.text.slice(0, 120)}`);
  const imgAfter = await countOf(`SELECT (SELECT count(*) FROM generated_image WHERE user_id = $1) + (SELECT count(*) FROM image_render_task WHERE user_id = $1) AS n`, [ids.a]);
  check("A5.images: …and no generated_image / image_render_task row was written", imgAfter === imgBefore, `${imgBefore} → ${imgAfter}`);

  const pub = await jsonOf(await A.fetch("/api/community/chats", post({ chatId: privId, title: "Leak test story" })));
  // Slice 4: a private chat is published only as a COPY the browser decrypted —
  // without a `transcript` the server (which cannot read the rows) refuses.
  check("A5.publish: POST /api/community/chats on a private chat WITHOUT a transcript → 400 transcript_required", pub.status === 400 && pub.body?.code === "transcript_required", `${pub.status} ${pub.text.slice(0, 120)}`);
  check("A5.publish: …and no published_chat row exists for the account", (await countOf(`SELECT count(*) AS n FROM published_chat WHERE publisher_user_id = $1`, [ids.a])) === 0);

  const memBase = `/api/chats/${enc(privRef)}/memory`;
  const fakeEntity = crypto.randomUUID();
  const memRoutes = [
    ["POST …/memory", `${memBase}`, post({ type: "fact", name: "n", description: "d" })],
    ["PATCH …/memory/{id}", `${memBase}/${fakeEntity}`, send("PATCH", { name: "x" })],
    ["DELETE …/memory/{id}", `${memBase}/${fakeEntity}`, send("DELETE")],
    ["POST …/memory/{id}/promote", `${memBase}/${fakeEntity}/promote`, post({})],
    ["POST …/memory/extract", `${memBase}/extract`, post({})],
    ["PATCH …/memory/scene", `${memBase}/scene`, send("PATCH", { location: "somewhere" })],
    ["GET …/memory/backfill", `${memBase}/backfill`, undefined],
    ["POST …/memory/backfill", `${memBase}/backfill`, post({})],
  ];
  for (const [name, path, init] of memRoutes) {
    const r = await jsonOf(await A.fetch(path, init));
    check(`A5.memory: ${name} → 409 private_chat`, r.status === 409 && r.body?.code === "private_chat", `${r.status} ${r.text.slice(0, 100)}`);
  }
  const memView = await jsonOf(await A.fetch(memBase));
  const emptyView = memView.body && ["cast", "places", "facts"].every((k) => Array.isArray(memView.body[k]) && memView.body[k].length === 0);
  check("A5.memory: GET …/memory → 200, empty lists, memoryEnabled:false", memView.status === 200 && emptyView && memView.body?.memoryEnabled === false && (memView.body?.scene ?? null) === null, `${memView.status} ${memView.text.slice(0, 160)}`);
  const memViewN = await jsonOf(await A.fetch(`/api/chats/${enc(normRef)}/memory`));
  check("B.memory: GET …/memory on the NORMAL chat reports memoryEnabled:true", memViewN.status === 200 && memViewN.body?.memoryEnabled === true, `${memViewN.status} ${memViewN.text.slice(0, 120)}`);

  // Discover's "Jump back in" snippet (getResumeInfoMap) is server-rendered into `/`.
  const home = await A.fetch("/");
  const homeHtml = await home.text();
  check("A5.discover: GET / as the owner → 200", home.status === 200, `status ${home.status}`);
  check("A5.discover: the page HTML carries no private canary (empty resume snippet)", found(homeHtml, PRIVATE_CANARIES).length === 0, found(homeHtml, PRIVATE_CANARIES).join());
  check("B.discover: the NORMAL chat's resume snippet DOES carry its canary", homeHtml.includes(CANARY_NORMAL_REPLY), `html ${homeHtml.length}b`);


  // ── A2. Trace sink ─────────────────────────────────────────────────────────
  console.log("\nA2. Trace sink (Langfuse)");
  const traceFor = (chatId) =>
    langfuse.events.filter((e) => e.type === "generation-create" && e.body?.name === "chat_reply" && e.body?.metadata?.chatId === chatId);
  await until(() => traceFor(privId).length >= TURNS && traceFor(normId).length >= TURNS, 20_000);
  const allLf = JSON.stringify(langfuse.raw.map((r) => r.body));
  check("A2.trace: Langfuse sink received ingestion traffic (non-vacuous)", langfuse.events.length > 0, `${langfuse.events.length} events`);
  check("A2.trace: no ingestion body contains ANY private canary", found(allLf, PRIVATE_CANARIES).length === 0, found(allLf, PRIVATE_CANARIES).join());
  const pTraces = traceFor(privId);
  check(`A2.trace: a chat_reply generation arrived for every private turn (${pTraces.length}/${TURNS}+)`, pTraces.length >= TURNS);
  const p0 = pTraces[0]?.body;
  check("A2.trace: private generation input is the redaction marker [private]", typeof p0?.input === "string" && p0.input.includes("[private]"), String(p0?.input).slice(0, 80));
  check("A2.trace: private generation output is the redaction marker [private]", typeof p0?.output === "string" && p0.output.includes("[private]"), String(p0?.output).slice(0, 80));
  check("A2.trace: cost, model and timing survive redaction", (p0?.costDetails?.total ?? 0) > 0 && !!p0?.model && !Number.isNaN(Date.parse(p0?.startTime)) && !Number.isNaN(Date.parse(p0?.endTime)) && p0?.metadata && "ttftMs" in p0.metadata, JSON.stringify({ cost: p0?.costDetails, model: p0?.model, s: p0?.startTime, e: p0?.endTime }));
  const extrFor = (chatId) =>
    langfuse.events.filter((e) => e.type === "generation-create" && e.body?.name === "entity_extraction" && e.body?.metadata?.chatId === chatId);
  await until(() => extrFor(normId).length >= 1, 20_000);
  check("A2.trace: NO entity_extraction trace exists for the private chat (extraction never ran)", extrFor(privId).length === 0, `${extrFor(privId).length} traces`);
  check("B.trace: an entity_extraction trace DOES exist for the normal chat (extraction ran — so the private absence proves something)", extrFor(normId).length >= 1, `${extrFor(normId).length} traces`);
  const sumFor = (chatId) =>
    langfuse.events.filter((e) => e.type === "generation-create" && e.body?.name !== "chat_reply" && e.body?.name !== "entity_extraction" && JSON.stringify(e.body?.metadata ?? {}).includes(chatId));
  info(`non-reply/extraction generations traced: normal ${sumFor(normId).length}, private ${sumFor(privId).length}`);
  check("A2.trace: NO other server-side generation (summary, …) was traced for the private chat", sumFor(privId).length === 0, sumFor(privId).map((e) => e.body?.name).join());
  // B. control
  const n0 = traceFor(normId)[0]?.body;
  check("B.trace: the NORMAL turn's generation input carries the user canary", typeof n0?.input === "string" && n0.input.includes(CANARY_NORMAL), String(n0?.input).slice(0, 80));
  check("B.trace: the NORMAL turn's generation output carries the reply canary", typeof n0?.output === "string" && n0.output.includes(CANARY_NORMAL_REPLY), String(n0?.output).slice(0, 80));


  // ── A3. Sentry + logs ──────────────────────────────────────────────────────
  console.log("\nA3. Sentry sink and server stdout/stderr");
  check("A3.sentry: the sink captured the boot probe (non-vacuous capture)", sentry.bodies.some((b) => b.body.includes("boot-observability-probe")), `${sentry.bodies.length} bodies`);
  check("A3.logs: stdout/stderr capture is live (non-vacuous)", SERVER_LOG.includes("[observability-gate]") && SERVER_LOG.includes("FAKE INFERENCE"), `${SERVER_LOG.length}b`);
  check("A3.failing-write: the failed sealed-reply append reached the server log (so the log scan below saw the failure path)", /privleak injected failure/.test(SERVER_LOG), "the injected failure's error text never reached the log");
  const sentryKinds = sentry.bodies.map((b) => (b.body.match(/"message":"([^"]{0,60})/) ?? b.body.match(/"type":"(\w+)"/) ?? [])[1]).filter(Boolean);
  info(`Sentry sink saw ${sentry.bodies.length} envelopes: ${[...new Set(sentryKinds)].slice(0, 6).join(" | ")}`);
  check("A3.sentry: no private canary in any envelope before the search probes (incl. the failing write)", found(sentryBeforeProbes, PRIVATE_CANARIES).length === 0, found(sentryBeforeProbes, PRIVATE_CANARIES).join());
  check("A3.logs: no private canary in stdout/stderr before the search probes (incl. the failing write)", found(logBeforeProbes, PRIVATE_CANARIES).length === 0, found(logBeforeProbes, PRIVATE_CANARIES).join());
  const sentryFinal = sentryNow();
  const logFinal = scrubAccessLog(SERVER_LOG);
  check("A3.sentry: no private canary in any envelope at the end of the run", found(sentryFinal, PRIVATE_CANARIES).length === 0, found(sentryFinal, PRIVATE_CANARIES).join());
  check("A3.logs: no private canary in stdout/stderr at the end (Next access-log lines excluded)", found(logFinal, PRIVATE_CANARIES).length === 0, found(logFinal, PRIVATE_CANARIES).join());
  const ctxLine = (text, c) => {
    const i = text.toLowerCase().indexOf(c.toLowerCase());
    return i < 0 ? "" : text.slice(Math.max(0, i - 160), i + 120).replace(/\s+/g, " ");
  };
  for (const c of found(logBeforeProbes, PRIVATE_CANARIES)) info(`LOG LEAK context: …${ctxLine(logBeforeProbes, c)}…`);
  for (const c of found(sentryBeforeProbes, PRIVATE_CANARIES)) info(`SENTRY LEAK context: …${ctxLine(sentryBeforeProbes, c)}…`);


  // ── A6 (cont.). Ineligible model ───────────────────────────────────────────
  console.log("\nA6. Ineligible model (CHAR_FAKE_ZDR_INELIGIBLE)");
  const picker = await jsonOf(await A.fetch("/api/connection/models?source=char"));
  const mOk = picker.body?.models?.find((m) => m.id === MODEL);
  const mBad = picker.body?.models?.find((m) => m.id === INELIGIBLE_MODEL);
  check(`A6.picker: ${INELIGIBLE_MODEL} reports privateEligibility "ineligible"`, mBad?.privateEligibility === "ineligible", JSON.stringify(mBad));
  check(`A6.picker: ${MODEL} reports privateEligibility "eligible" (control)`, mOk?.privateEligibility === "eligible", JSON.stringify(mOk));
  const sw = await A.fetch("/api/settings", send("PUT", { connection: { source: "char", model: INELIGIBLE_MODEL, maxTokens: 0 } }));
  check(`A6.refusal: user switched to ${INELIGIBLE_MODEL}`, sw.ok);
  // The browser stores the user's message first (mode "reply" presumes it), THEN asks for the reply.
  const refusedStore = await storeMessages(A, P, [{ role: "user", text: `${CANARY_PRIVATE_REFUSED} refused before any hold or call` }]);
  check("A6.refusal: the browser stored the user message (sealed)", refusedStore.status === 201);
  const msgsBefore = await msgCount(privId);
  const resBefore = await reserveCount();
  const refused = await privTurn(A, P, "irrelevant");
  let refusedBody = null;
  try {
    refusedBody = JSON.parse(refused.text);
  } catch {
    /* stays null */
  }
  check("A6.refusal: a private turn on an ineligible model → 409 model_unavailable_private", refused.status === 409 && refusedBody?.code === "model_unavailable_private", `${refused.status} ${refused.text.slice(0, 120)}`);
  check("A6.refusal: the refusal wrote nothing (row count unchanged; the browser-stored message stays so a retry answers it)", (await msgCount(privId)) === msgsBefore);
  check("A6.refusal: NO wallet_reserve row was written", (await reserveCount()) === resBefore);
  const ctrl = await turn(A, normRef, `${CANARY_NORMAL} on the ineligible model`, `${CANARY_NORMAL_REPLY} still fine`);
  check("A6.refusal: a NORMAL chat on the same model still runs (gate is private-only)", ctrl.ok, `${ctrl.status} ${ctrl.text.slice(0, 100)}`);
  await A.fetch("/api/settings", send("PUT", { connection: { source: "char", model: MODEL, maxTokens: 0 } }));

  // ── A6 (cont.). BYOK ───────────────────────────────────────────────────────
  // NOT DRIVABLE on this instance: `managedInferenceEnabled` forces every
  // connection onto the catalog when settings are read (settings.ts:170), so a
  // BYOK connection saved here still runs as a managed turn. Probed once, so
  // the day the seam can do it the header comment gets updated; no assertion.
  console.log("\nA6. BYOK probe (informational)");
  await A.fetch("/api/settings", send("PUT", { connection: { source: "openrouter", model: "leak/byok-model", maxTokens: 0 } }));
  const byEx = await privExchange(P, `${CANARY_PRIVATE} on a BYOK connection`, `${CANARY_PRIVATE_REPLY} byok reply`);
  const byBlock = byEx.pr.headers.get("x-char-fake-provider-block");
  info(`BYOK probe: status ${byEx.pr.status}, provider block ${byBlock ? "PRESENT → the instance forced it onto the managed catalog (BYOK not drivable)" : "absent → the turn really ran BYOK"}`);
  await A.fetch("/api/settings", send("PUT", { connection: { source: "char", model: MODEL, maxTokens: 0 } }));

  // ── R. Recoverable: the promise's other half ───────────────────────────────
  console.log("\nR. Recoverable with the passphrase / recovery key (a FRESH unlock, not the enrol-time key objects)");
  const sealedHere = PRIVATE_SEALED.filter((c) => c !== CANARY_PRIVATE_MOVE);
  const flat = (o) => [...o.messages.flatMap((m) => [m.text, ...(m.swipes ?? [])]), o.title, o.note].join("\n");
  const open1 = await readAndOpen(A, P.ref, { passphrase: PASS_A }).catch((e) => ({ error: e }));
  check("R.open: GET /api/privacy/crypto → unlockWithPassphrase → openChatKey(GET chat.wrappedDek) → openText on every message/swipe/title/note", !open1.error, String(open1.error));
  if (!open1.error) {
    const all = flat(open1);
    for (const c of sealedHere) check(`R.recover: <${c.slice(0, 16)}…> is recovered from the stored ciphertext`, all.includes(c));
    check("R.recover: the opened message list equals what the browser stored (ids, roles, texts, in order)", JSON.stringify(open1.messages.map((m) => [m.id, m.role, m.text])) === JSON.stringify(P.convo.map((m) => [m.id, m.role, m.text])), `${open1.messages.length} opened vs ${P.convo.length} stored`);
    check("R.recover: the never-stored canaries are NOT recoverable (they were never sent for storage)", found(all, PRIVATE_NEVER_STORED).length === 0, found(all, PRIVATE_NEVER_STORED).join());
    const wires = [...open1.messages.flatMap((m) => [m.rawContent, ...(m.rawSwipes ?? [])]), open1.wire.title, open1.wire.authorsNote].filter((s) => s);
    check(`R.wire: every stored message / swipe / title / note read back over HTTP is a well-formed envelope (${wires.length} values)`, wires.length > TURNS && wires.every((w) => isEnvelope(w)));
  }
  const open2 = await readAndOpen(A, P.ref, { recoveryKey: cryptA.recoveryKey }).catch((e) => ({ error: e }));
  check("R.recovery-key: unlockWithRecoveryKey(record, the displayed recovery key) opens the same chat", !open2.error && !open1.error && flat(open2) === flat(open1), String(open2.error));

  // ── X. Crypto behaviour over HTTP ──────────────────────────────────────────
  console.log("\nX. Crypto behaviour over HTTP");
  const recNow = await fetchRecord(A);
  const wrongPw = await pc.unlockWithPassphrase(recNow, `${PASS_A} wrong`).then(() => null, (e) => e);
  check("X.wrong-passphrase: the stored record rejects a wrong passphrase with WrongSecretError", wrongPw?.name === "WrongSecretError", `${wrongPw?.name}`);
  const otherRk = (await pc.enrol("some other passphrase")).recoveryKey;
  const wrongRk = await pc.unlockWithRecoveryKey(recNow, otherRk).then(() => null, (e) => e);
  check("X.wrong-recovery-key: a well-formed recovery key of another account → WrongSecretError", wrongRk?.name === "WrongSecretError", `${wrongRk?.name}`);
  const openWire = async (chat, messageId) => {
    const g = (await jsonOf(await A.fetch(`/api/chats/${enc(chat.ref)}`))).body?.chat;
    const m = g?.messages?.find((x) => x.id === messageId);
    return pc.openText(chat.dek, msgBinding(chat, messageId), m?.content ?? "").then((t) => t, (e) => e);
  };
  // (a) a stored envelope moved to ANOTHER MESSAGE of the same chat (direct SQL, restored).
  const [m1, m2] = await q(`SELECT id, content FROM chat_message WHERE chat_id = $1 AND role = 'user' ORDER BY seq LIMIT 2`, [privId]);
  const m2Before = await openWire(P, m2.id);
  await q(`UPDATE chat_message SET content = $1 WHERE id = $2`, [m1.content, m2.id]);
  let swapped;
  try {
    swapped = await openWire(P, m2.id);
  } finally {
    await q(`UPDATE chat_message SET content = $1 WHERE id = $2`, [m2.content, m2.id]);
  }
  check("X.swap-in-chat: message 1's envelope written into message 2's row fails to open (AAD binds the message id)", swapped?.name === "DecryptError", `${swapped?.name ?? String(swapped).slice(0, 40)}`);
  check("X.swap-in-chat: …and after the restore message 2 opens to its own text again", typeof m2Before === "string" && (await openWire(P, m2.id)) === m2Before);
  // (b) moved to ANOTHER CHAT — a second chat that SHARES the same chat key, so only the chatRef in the AAD differs.
  const P2 = await createPrivateChat(A, charP, cryptA.masterKey, {}, { wrappedDek: P.wrappedDek, dek: P.dek });
  check("X.move-chat: a second private chat sharing the same chat key is created", P2.res.status === 201 && !!P2.ref, `${P2.res.status} ${P2.res.text.slice(0, 100)}`);
  const p2Store = await storeMessages(A, P2, [{ role: "user", text: `${CANARY_PRIVATE_MOVE} the second chat's own message` }]);
  check("X.move-chat: …and takes a sealed message", p2Store.status === 201);
  const p2Msg = P2.convo[0];
  check("X.move-chat (control): the original envelope of message 1 opens under chat P's own binding with that same key — so a failure below is the chatRef alone", (await pc.openText(P.dek, msgBinding(P, m1.id), m1.content).then((t) => t, (e) => e)) === (await openWire(P, m1.id)));
  // Move the ROW itself — same message id, same key, new chat — so the ONLY
  // thing that differs when the browser opens it is the chatRef in the AAD.
  // (Writing P's envelope into one of P2's own rows would also change the
  // message id, and then the message binding alone rejects it: that version of
  // this check stayed green with the chat dropped from the binding.)
  const [p2Chat] = await q(`SELECT id FROM chat WHERE short_id = $1`, [P2.ref]);
  const [m1Row] = await q(`SELECT chat_id, seq FROM chat_message WHERE id = $1`, [m1.id]);
  const [{ free }] = await q(`SELECT COALESCE(MAX(seq), 0) + 1000 AS free FROM chat_message WHERE chat_id = $1`, [p2Chat.id]);
  await q(`UPDATE chat_message SET chat_id = $1, seq = $2 WHERE id = $3`, [p2Chat.id, free, m1.id]);
  let moved;
  try {
    moved = await openWire(P2, m1.id);
  } finally {
    await q(`UPDATE chat_message SET chat_id = $1, seq = $2 WHERE id = $3`, [m1Row.chat_id, m1Row.seq, m1.id]);
  }
  check("X.move-chat: message 1's ROW moved into chat P2 (same message id, same key) fails to open — the AAD binds the chat", moved?.name === "DecryptError", `${moved?.name ?? String(moved).slice(0, 40)}`);
  check("X.move-chat: …and back in chat P it opens again", (await openWire(P, m1.id)) === (await pc.openText(P.dek, msgBinding(P, m1.id), m1.content)));
  check("X.move-chat: …and after the restore P2's message opens to its own text", String(await openWire(P2, p2Msg.id)).includes(CANARY_PRIVATE_MOVE));

  // The passphrase change: EXACTLY one row in the whole database is rewritten.
  const s0 = await snapshotRows(pool);
  const s1 = await snapshotRows(pool);
  const noise = diffSnapshots(s0, s1);
  info(`background churn between two idle snapshots: ${JSON.stringify(noise)}`);
  const userRowsBefore = new Map((await q(`SELECT id, to_jsonb(u) AS j FROM "user" u WHERE id = ANY($1::text[])`, [[ids.a, ids.b, ids.admin]])).map((r) => [r.id, r.j]));
  const recBefore = await fetchRecord(A); // version 1
  const [ucBefore] = await q(`SELECT * FROM user_crypto WHERE user_id = $1`, [ids.a]);
  const rowHash = () => hashOf(`SELECT * FROM user_crypto WHERE user_id = $1`, [ids.a]);
  const rw = await pc.rewrapMasterKey(recBefore, { passphrase: PASS_A }, PASS_A2);
  // Refusals first — each must leave the row byte-identical and send no mail.
  const h0 = await rowHash();
  const randomProof = crypto.randomBytes(32).toString("base64");
  const badProof = await patchRecord(A, { ...rw.rewrap, currentProof: randomProof });
  check("X.proof: PATCH with a valid version but a RANDOM currentProof → 403 proof_mismatch", badProof.status === 403 && badProof.body?.code === "proof_mismatch", `${badProof.status} ${badProof.text.slice(0, 100)}`);
  const newAsCurrent = await patchRecord(A, { ...rw.rewrap, currentProof: rw.rewrap.authProof });
  check("X.proof: …the NEW passphrase's proof offered as the CURRENT proof → 403 proof_mismatch", newAsCurrent.status === 403 && newAsCurrent.body?.code === "proof_mismatch", `${newAsCurrent.status} ${newAsCurrent.text.slice(0, 100)}`);
  const patchExtra = await patchRecord(A, { ...rw.rewrap, passphrase: PASS_A2 });
  check("X.extra-field: PATCH with an extra passphrase field → 400 (strict), nothing stored", patchExtra.status === 400, `${patchExtra.status} ${patchExtra.text.slice(0, 100)}`);
  const patchUnknown = await patchRecord(A, { ...rw.rewrap, favouriteColour: "teal" });
  check("X.extra-field: PATCH with any other unknown field → 400", patchUnknown.status === 400, `${patchUnknown.status}`);
  const noCurrent = await patchRecord(A, Object.fromEntries(Object.entries(rw.rewrap).filter(([k]) => k !== "currentProof")));
  check("X.proof: PATCH WITHOUT a currentProof → 400", noCurrent.status === 400, `${noCurrent.status}`);
  check("X.proof: …the user_crypto row is byte-identical after all five refusals", (await rowHash()) === h0);
  // The passphrase path: the correct proof of the CURRENT passphrase.
  const patched = await patchRecord(A, rw.rewrap);
  check("X.rewrap: PATCH the re-wrapped record with the proof of the current PASSPHRASE → 200, version bumped to 2", patched.status === 200 && patched.body?.version === 2, `${patched.status} ${patched.text.slice(0, 120)}`);
  check("X.rewrap: …and the response carries no proof and no hash of one", !patched.text.includes(rw.rewrap.authProof) && !patched.text.includes(rw.rewrap.currentProof) && !/auth_?proof/i.test(patched.text));
  const s2 = await snapshotRows(pool);
  const delta = diffSnapshots(s1, s2);
  const userColsChanged = new Set();
  for (const r of await q(`SELECT id, to_jsonb(u) AS j FROM "user" u WHERE id = ANY($1::text[])`, [[ids.a, ids.b, ids.admin]])) {
    const was = userRowsBefore.get(r.id);
    const cols = Object.keys(r.j).filter((k) => JSON.stringify(r.j[k]) !== JSON.stringify(was?.[k]));
    cols.forEach((k) => userColsChanged.add(k));
    if (cols.length) info(`"user" row ${r.id === ids.a ? "A" : r.id === ids.b ? "B" : "admin"} changed columns: ${cols.join(", ")}`);
  }
  // Every authenticated request stamps `user.lastActiveAt` (the activity touch) — the
  // user row may differ in that ONE column and nothing else.
  const userTouchOnly = "user" in delta && [...userColsChanged].every((k) => k === "lastActiveAt");
  // The new limiter counts every PUT/PATCH attempt (refused ones too) in chat_rate_hit — one row each,
  // add-only. Six PATCH attempts ran in this window (5 refusals + the success).
  const rateRowsOnly = "chat_rate_hit" in delta && delta.chat_rate_hit.removed === 0 && delta.chat_rate_hit.added === 6;
  const touched = Object.keys(delta).filter((t) => !(t in noise) && !(t === "user" && userTouchOnly) && !(t === "chat_rate_hit" && rateRowsOnly));
  check("X.rewrap: the WHOLE database changed in exactly one DATA row — user_crypto (one old row removed, one new row added); the only other writes are the rate limiter's 6 add-only chat_rate_hit counters and user.lastActiveAt", touched.length === 1 && touched[0] === "user_crypto" && delta.user_crypto.added === 1 && delta.user_crypto.removed === 1, JSON.stringify(delta));
  const [ucAfter] = await q(`SELECT * FROM user_crypto WHERE user_id = $1`, [ids.a]);
  const colsChanged = Object.keys(ucAfter).filter((k) => JSON.stringify(ucAfter[k]) !== JSON.stringify(ucBefore[k])).sort();
  check("X.rewrap: …and within it the passphrase wrap, salt, its proof hash, version and updated_at changed — the recovery wrap and recovery proof hash did NOT", colsChanged.includes("wrapped_master_key") && colsChanged.includes("salt") && colsChanged.includes("version") && !colsChanged.includes("recovery_wrapped_master_key") && !colsChanged.some((c) => /^recovery.*proof/.test(c)), colsChanged.join());
  check("X.rewrap: no chat row was touched (every wrapped_dek is as it was)", !("chat" in delta) || "chat" in noise, JSON.stringify(delta.chat));
  const recMid = await fetchRecord(A);
  const oldPw = await pc.unlockWithPassphrase(recMid, PASS_A).then(() => null, (e) => e);
  check("X.rewrap: the OLD passphrase no longer opens the record (WrongSecretError)", oldPw?.name === "WrongSecretError", `${oldPw?.name}`);
  const open3 = await readAndOpen(A, P.ref, { passphrase: PASS_A2 }).catch((e) => ({ error: e }));
  check("X.rewrap: with the NEW passphrase the OLD messages still open, unchanged (no chat key or message was re-encrypted)", !open3.error && !open1.error && flat(open3) === flat(open1), String(open3.error));
  // A stale version: computed against version 1, proven with the RECOVERY key (still valid).
  const staleRw = await pc.rewrapMasterKey(recBefore, { recoveryKey: cryptA.recoveryKey }, `${PASS_A2} stale`);
  const ucPreStale = await rowHash();
  const stale = await patchRecord(A, staleRw.rewrap);
  check("X.stale-version: a re-wrap computed against version 1 (now stale), with a VALID recovery proof → 409 stale_version", stale.status === 409 && stale.body?.code === "stale_version", `${stale.status} ${stale.text.slice(0, 100)}`);
  check("X.stale-version: …and the row is unchanged by it", ucPreStale === (await rowHash()) && (await q(`SELECT version FROM user_crypto WHERE user_id = $1`, [ids.a]))[0].version === 2);
  // The recovery-key path: a correct proof of the CURRENT RECOVERY KEY changes the passphrase too.
  const rw2 = await pc.rewrapMasterKey(recMid, { recoveryKey: cryptA.recoveryKey }, PASS_A3);
  const patched2 = await patchRecord(A, rw2.rewrap);
  check("X.rewrap: PATCH with the proof of the current RECOVERY KEY (a forgotten passphrase) → 200, version 3", patched2.status === 200 && patched2.body?.version === 3, `${patched2.status} ${patched2.text.slice(0, 120)}`);
  const recAfter = await fetchRecord(A);
  const open3b = await readAndOpen(A, P.ref, { passphrase: PASS_A3 }).catch((e) => ({ error: e }));
  check("X.rewrap: after the recovery-key change the third passphrase opens every message", !open3b.error && !open1.error && flat(open3b) === flat(open1), String(open3b.error));
  const oldPw2 = await pc.unlockWithPassphrase(recAfter, PASS_A2).then(() => null, (e) => e);
  check("X.rewrap: …and the second passphrase no longer does", oldPw2?.name === "WrongSecretError", `${oldPw2?.name}`);
  const open4 = await readAndOpen(A, P.ref, { recoveryKey: cryptA.recoveryKey }).catch((e) => ({ error: e }));
  check("X.rewrap: the RECOVERY key still opens them after both passphrase changes", !open4.error && !open1.error && flat(open4) === flat(open1), String(open4.error));
  const proofsSeen = [cryptA.record.authProof, cryptA.record.recoveryAuthProof, cryptB.record.authProof, cryptB.record.recoveryAuthProof, rw.rewrap.authProof, rw.rewrap.currentProof, rw2.rewrap.authProof, rw2.rewrap.currentProof, randomProof].filter(Boolean);
  const lastProofHash = proofOf(rw2.rewrap.authProof);

  // ── C. Isolation ───────────────────────────────────────────────────────────
  console.log("\nC. Isolation (user B)");
  const bGet = await B.fetch(`/api/chats/${enc(privRef)}`);
  check("C.isolation: B GET /api/chats/{A's private ref} → 404", bGet.status === 404, `status ${bGet.status}`);
  const bTurn = await B.fetch(`/api/chats/${enc(privRef)}/messages`, post({ message: "hi" }));
  check("C.isolation: B POST …/messages {message} on A's private chat → 404", bTurn.status === 404, `status ${bTurn.status}`);
  const bTurnT = await B.fetch(`/api/chats/${enc(privRef)}/messages`, post({ transcript: [{ role: "user", content: "hi" }], mode: "reply" }));
  check("C.isolation: B POST …/messages {transcript} on A's private chat → 404", bTurnT.status === 404, `status ${bTurnT.status}`);
  const bMem = await B.fetch(`/api/chats/${enc(privRef)}/memory`);
  check("C.isolation: B GET …/memory on A's private chat → 404", bMem.status === 404, `status ${bMem.status}`);
  const bExp = await B.fetch(`/api/chats/${enc(privRef)}/export`);
  check("C.isolation: B GET …/export on A's private chat → 404 (not the 409 that would confirm it exists)", bExp.status === 404, `status ${bExp.status}`);
  const bBudget = await B.fetch(`/api/chats/${enc(privRef)}/private/budget`);
  check("C.isolation: B GET …/private/budget on A's private chat → 404", bBudget.status === 404, `status ${bBudget.status}`);
  const bAppend = await jsonOf(await B.fetch(`/api/chats/${enc(privRef)}/private/messages`, post({ messages: [await (async () => {
    const id = crypto.randomUUID();
    return { id, role: "user", content: await pc.sealText((await pc.createChatKey(cryptB.masterKey)).dek, { chatRef: privRef, kind: "message", messageId: id }, "intruder") };
  })()] })));
  check("C.isolation: B POST …/private/messages on A's private chat → 404", bAppend.status === 404, `${bAppend.status} ${bAppend.text.slice(0, 100)}`);
  const bPatch = await patchChat(B, privRef, { title: titleEnv });
  check("C.isolation: B PATCH A's private chat with a valid envelope → 404", bPatch.status === 404, `${bPatch.status}`);
  const [aTitleNow] = await q(`SELECT title FROM chat WHERE id = $1`, [privId]);
  check("C.isolation: …A's title is unchanged", aTitleNow?.title === titleStored && aTitleNow?.title !== titleEnv);
  const bRecord = await getRecord(B);
  check("C.crypto: B GET /api/privacy/crypto returns B's OWN record (B's wraps and salt)", bRecord.body?.enrolled === true && bRecord.body?.wrappedMasterKey === cryptB.record.wrappedMasterKey && bRecord.body?.salt === cryptB.record.salt, bRecord.text.slice(0, 100));
  const aWraps = [recAfter.wrappedMasterKey, recAfter.recoveryWrappedMasterKey, recAfter.salt, cryptA.record.wrappedMasterKey, cryptA.record.salt, P.wrappedDek];
  check("C.crypto: …and its body carries none of A's wraps, salt or chat key", aWraps.every((w) => !bRecord.text.includes(w)));
  const bList = await jsonOf(await B.fetch("/api/chats"));
  check("C.isolation: A's private chat (ref, wrappedDek, encrypted title) never appears in B's list", Array.isArray(bList.body?.items) && !bList.text.includes(privRef) && !bList.text.includes(P.wrappedDek) && !bList.text.includes(titleEnv), bList.text.slice(0, 120));
  const bSearch = await jsonOf(await B.fetch(`/api/chats?q=${enc("private chat")}`));
  check("C.isolation: …nor in B's search for the fixed title", Array.isArray(bSearch.body?.items) && !bSearch.text.includes(privRef));
  // A message-id collision: B owns a private chat and tries to append A's id.
  const bChar = await mkChar(B, `LeakB ${RUN}`);
  // B's chat is created by the SHIPPED createPrivateChat (create + sealed opener).
  let bKey = null;
  const bCreated = await shippedCreatePrivateChat(
    {
      send: jarSend(B),
      newId: () => crypto.randomUUID(),
      newWrappedDek: async () => {
        bKey = await pc.createChatKey(cryptB.masterKey);
        return bKey.wrappedDek;
      },
      sealerFor: async (_ref, wrapped) => {
        const dek = await pc.openChatKey(cryptB.masterKey, wrapped);
        return (binding, text) => pc.sealText(dek, binding, text);
      },
    },
    { characterRef: bChar },
  ).catch((e) => ({ error: e }));
  const BP = { ref: bCreated.chatRef, dek: bKey?.dek, wrappedDek: bKey?.wrappedDek, convo: [] };
  check("C.collision: setup — B owns a private chat, created and its opener sealed through the shipped createPrivateChat", !bCreated.error && !!BP.ref && bCreated.openerStored === true, String(bCreated.error));
  const bOpen = !bCreated.error ? await readAndOpen(B, BP.ref, { passphrase: PASS_B }).catch((e) => ({ error: e })) : { error: "no chat" };
  check("C.collision: …and a fresh unlock opens that opener (the card's first message)", !bOpen.error && bOpen.messages.length === 1 && bOpen.messages[0].text.length > 0, String(bOpen.error));
  const aMsgId = P.convo[1].id;
  const aRowHash = await hashOf(`SELECT * FROM chat_message WHERE id = $1`, [aMsgId]);
  const aSwipeHash = await hashOf(`SELECT coalesce(string_agg(s::text, '|'), '') AS h FROM message_swipe s WHERE message_id = $1`, [aMsgId]);
  const collide = await storeMessages(B, BP, [{ id: aMsgId, role: "user", text: `${CANARY_PRIVATE} collision attempt` }]);
  check("C.collision: B appends a message whose id is one of A's rows → 409 message_id_conflict (one answer whoever owns it)", collide.status === 409 && collide.body?.code === "message_id_conflict", `${collide.status} ${collide.text.slice(0, 100)}`);
  check("C.collision: …A's row is untouched", (await hashOf(`SELECT * FROM chat_message WHERE id = $1`, [aMsgId])) === aRowHash && (await hashOf(`SELECT coalesce(string_agg(s::text, '|'), '') AS h FROM message_swipe s WHERE message_id = $1`, [aMsgId])) === aSwipeHash);
  const [bChatRow] = await q(`SELECT id FROM chat WHERE short_id = $1 AND user_id = $2`, [BP.ref, ids.b]);
  check("C.collision: …and nothing was written to B's chat either (only its sealed opener is there — the batch rolled back)", (await msgCount(bChatRow.id)) === 1);
  const selfDup = await storeMessages(A, P, [{ id: aMsgId, role: "user", text: "duplicate id in my own chat" }]);
  check("C.collision: A re-using one of its own message ids → 409 message_id_conflict, row untouched", selfDup.status === 409 && selfDup.body?.code === "message_id_conflict" && (await hashOf(`SELECT * FROM chat_message WHERE id = $1`, [aMsgId])) === aRowHash, `${selfDup.status}`);
  const bStore = await storeMessages(B, BP, [{ role: "user", text: "B's own message" }]);
  check("C.collision (control): B appends a fresh id to its OWN private chat → 201", bStore.status === 201, `${bStore.status}`);

  // ── M. Emails ──────────────────────────────────────────────────────────────
  console.log("\nM. Security emails (CHAR_FAKE_EMAIL_LOG)");
  const mails = () => {
    try {
      return readFileSync(EMAIL_LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  const countMail = (to, subject) => mails().filter((m) => m.to === to && m.subject === subject).length;
  await until(() => countMail(EMAIL_A, SUBJECT_CHANGED) >= 2 && countMail(EMAIL_B, SUBJECT_ENROLLED) >= 1, 15_000);
  check("M.enrol: exactly one 'Private chats are on' mail to A (the 409 second enrol sent none)", countMail(EMAIL_A, SUBJECT_ENROLLED) === 1, String(countMail(EMAIL_A, SUBJECT_ENROLLED)));
  check("M.passphrase-change: exactly TWO 'passphrase was changed' mails to A — one per successful change (passphrase path, recovery path); the 403 / 400 / 409 refusals sent none", countMail(EMAIL_A, SUBJECT_CHANGED) === 2, String(countMail(EMAIL_A, SUBJECT_CHANGED)));
  check("M.enrol: exactly one 'Private chats are on' mail to B and none about a passphrase change (refused PUTs sent none)", countMail(EMAIL_B, SUBJECT_ENROLLED) === 1 && countMail(EMAIL_B, SUBJECT_CHANGED) === 0, `${countMail(EMAIL_B, SUBJECT_ENROLLED)} / ${countMail(EMAIL_B, SUBJECT_CHANGED)}`);
  check("M.routing: no private-chat key mail went to any other address", mails().filter((m) => [SUBJECT_ENROLLED, SUBJECT_CHANGED].includes(m.subject)).every((m) => [EMAIL_A, EMAIL_B].includes(m.to)));
  const mailRaw = (() => {
    try {
      return readFileSync(EMAIL_LOG, "utf8");
    } catch {
      return "";
    }
  })();
  const secrets = [PASS_A, PASS_A2, PASS_A3, PASS_B, cryptA.recoveryKey, cryptA.recoveryKey.replace(/-/g, ""), cryptB.recoveryKey, `LeakP ${RUN}`, `LeakN ${RUN}`, `LeakC ${RUN}`, `LeakB ${RUN}`, P.ref, P.wrappedDek];
  check("M.content: no mail line carries a canary, a passphrase, a recovery key, a chat ref / key, or a character name", mailRaw.length > 0 && found(mailRaw, [...PRIVATE_CANARIES, ...secrets]).length === 0, found(mailRaw, [...PRIVATE_CANARIES, ...secrets]).join());

  // ── L. Library layer, in-process ───────────────────────────────────────────
  // The HTTP routes guard first, which MASKS the library-level guards: remove a
  // library guard and every HTTP check above stays green. These call the product
  // functions directly on the PRIVATE chat (and, where cheap, the same function
  // on the NORMAL chat to show it does write).
  console.log("\nL. Library layer (in-process)");
  const lib = {
    chats: await import("../src/lib/chat/chats.ts"),
    settings: await import("../src/lib/settings/settings.ts"),
    catalog: await import("../src/lib/billing/char-catalog.ts"),
    summ: await import("../src/lib/memory/chat-summarisation.ts"),
    recall: await import("../src/lib/memory/chat-memory.ts"),
    extract: await import("../src/lib/entity-extraction/index.ts"),
    jobs: await import("../src/lib/memory/memory-jobs.ts"),
    vec: await import("../src/lib/memory/vector-memory.ts"),
    ent: await import("../src/lib/memory/chat-memory-entities.ts"),
  };
  const derived = async (chatId) => ({
    entities: await countOf(`SELECT count(*) AS n FROM chat_memory_entity WHERE chat_id = $1`, [chatId]),
    scenes: await countOf(`SELECT count(*) AS n FROM chat_scene_state WHERE chat_id = $1`, [chatId]),
    vectors: await countOf(`SELECT count(*) AS n FROM vector_memory WHERE collection_id LIKE $1`, [`%${chatId}%`]),
    jobs: await countOf(`SELECT count(*) AS n FROM chat_memory_job WHERE chat_id = $1`, [chatId]),
  });
  const pointers = async (chatId) => (await q(`SELECT summary, summarised_through AS s, extracted_through AS e, vector_indexed_through AS v FROM chat WHERE id = $1`, [chatId]))[0];
  const sameCounts = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const base = await lib.settings.readEffectiveSettings(ids.a);
  // Low thresholds so the functions WOULD act on this history if they could.
  const settings = { ...base, summaryEnabled: true, summaryThreshold: 4, summaryKeepRecent: 2, memoryEnabled: true, vectorMemoryEnabled: true, vectorProtectRecent: 2, memoryExtractionEveryNTurns: 1 };
  const charModel = await lib.catalog.resolveCatalogModel(MODEL);
  check(`lib: setup — catalog model ${MODEL} resolves in-process`, !!charModel);
  const libArgs = (session, extra = {}) => ({ userId: ids.a, chat: session, history: session.messages, settings, characterName: "LeakP", characterId: session.characterId, userName: "you", charModel, dryRun: false, summaryModel: null, extractionModel: null, ...extra });
  const nonReplyGenerations = (chatId) => langfuse.events.filter((e) => e.type === "generation-create" && e.body?.name !== "chat_reply" && JSON.stringify(e.body?.metadata ?? {}).includes(chatId)).length;

  const privSession = await lib.chats.readChatById(ids.a, privId);
  check("lib: setup — the private session is private with a long history", privSession?.private === true && privSession.messages.length > 8, `${privSession?.messages?.length} messages`);
  const dBefore = await derived(privId);
  const pBefore = await pointers(privId);
  const genBefore = nonReplyGenerations(privId);

  await lib.summ.maybeSummarise(libArgs(privSession));
  const pAfterSum = await pointers(privId);
  check("lib: maybeSummarise(private chat) writes no summary (object and DB) and leaves the pointer at 0", privSession.summary === "" && privSession.summarisedThrough === 0 && (pAfterSum.summary ?? "") === "" && Number(pAfterSum.s) === 0, JSON.stringify({ obj: privSession.summary.slice(0, 40), through: privSession.summarisedThrough, db: pAfterSum }));

  const recalled = await lib.recall.recallMemories({ userId: ids.a, chat: privSession, history: privSession.messages, settings, characterName: "LeakP", userName: "you", dryRun: false });
  const pAfterRecall = await pointers(privId);
  check("lib: recallMemories(private chat) returns [] and embeds/indexes nothing (no vector rows, pointer at 0)", Array.isArray(recalled) && recalled.length === 0 && (await derived(privId)).vectors === 0 && Number(pAfterRecall.v) === 0, JSON.stringify({ recalled: recalled?.length, pointer: pAfterRecall.v }));
  // The belt-and-braces layer beneath it: even a session that LIES about being
  // private (guard above bypassed) cannot get its text into the vector store.
  const spoof = { ...privSession, private: false };
  await lib.recall.recallMemories({ userId: ids.a, chat: spoof, history: spoof.messages, settings, characterName: "LeakP", userName: "you", dryRun: false });
  check("lib: …and with the top guard bypassed (session claims private:false) insertMessages still writes no vector row", (await derived(privId)).vectors === 0);

  const extracted = await lib.extract.maybeExtractEntities(libArgs(privSession, { manual: true }));
  const pAfterExtr = await pointers(privId);
  const dAfterExtr = await derived(privId);
  check("lib: maybeExtractEntities(private chat, manual:true) writes no entity/scene row and never advances extracted_through", dAfterExtr.entities === 0 && dAfterExtr.scenes === 0 && Number(pAfterExtr.e) === 0, JSON.stringify({ d: dAfterExtr, e: pAfterExtr.e, outcome: extracted?.outcome ?? extracted }));

  await lib.jobs.enqueueMemoryJob(ids.a, privId, "vector_backfill");
  await lib.jobs.enqueueMemoryJob(ids.a, privId, "memory_backfill");
  check("lib: enqueueMemoryJob(private chat, both kinds) inserts no chat_memory_job row", (await derived(privId)).jobs === 0);

  const vecPriv = await lib.vec.insertMessages(ids.a, privId, [{ index: 9001, text: `${CANARY_PRIVATE_LIB} vector text` }]);
  check("lib: insertMessages(private chat) returns false and inserts no vector_memory row", vecPriv === false && (await derived(privId)).vectors === 0, `returned ${vecPriv}`);

  let entErr = null;
  try {
    await lib.ent.createEntity(ids.a, privId, { type: "fact", name: `${CANARY_PRIVATE_LIB} entity`, description: "d" });
  } catch (e) {
    entErr = e;
  }
  check("lib: createEntity(private chat) throws MemoryError 409 and inserts nothing", entErr?.status === 409 && (await derived(privId)).entities === 0, `${entErr?.name} ${entErr?.status} ${entErr?.message}`);
  let sceneErr = null;
  try {
    await lib.ent.appendSceneSnapshot(ids.a, privId, { location: `${CANARY_PRIVATE_LIB} place`, present: [] }, 3, "user");
  } catch (e) {
    sceneErr = e;
  }
  check("lib: appendSceneSnapshot(private chat) throws MemoryError 409 and inserts nothing", sceneErr?.status === 409 && (await derived(privId)).scenes === 0, `${sceneErr?.name} ${sceneErr?.status} ${sceneErr?.message}`);

  check("lib: after every call above the private chat still has ZERO derived rows (entities, scenes, vectors, jobs)", sameCounts(await derived(privId), dBefore) && dBefore.entities + dBefore.scenes + dBefore.vectors + dBefore.jobs === 0, JSON.stringify(await derived(privId)));
  check("lib: …and the private chat's summary/pointers are exactly as before", sameCounts(await pointers(privId), pBefore), JSON.stringify(await pointers(privId)));
  await sleep(2500);
  check("lib: …and none of those calls traced a generation (summary/extraction) for the private chat", nonReplyGenerations(privId) === genBefore, `${nonReplyGenerations(privId) - genBefore} new`);

  // Controls: the SAME functions DO write on the normal chat.
  const normSession = await lib.chats.readChatById(ids.a, normId);
  const dNormBefore = await derived(normId);
  const jobsRows = async () => countOf(`SELECT count(*) AS n FROM chat_memory_job WHERE chat_id = $1`, [normId]);
  await lib.jobs.enqueueMemoryJob(ids.a, normId, "vector_backfill");
  check("lib: control — enqueueMemoryJob(normal chat) DOES insert a chat_memory_job row", (await jobsRows()) > 0);
  await q(`DELETE FROM chat_memory_job WHERE chat_id = $1`, [normId]); // so the server's job runner never bills for it
  // (No in-process insertMessages control on the normal chat: it would load the ONNX
  // embedder into THIS process, whose teardown aborts the process at exit —
  // `mutex lock failed` — turning a green run into exit 134. B.vector proves
  // vector writes happen on a normal chat, in the booted server.)
  const entNorm = await lib.ent.createEntity(ids.a, normId, { type: "fact", name: `${CANARY_NORMAL_LIB} entity`, description: "d" }).catch((e) => e);
  check("lib: control — createEntity(normal chat) DOES insert an entity row", !!entNorm?.id && (await derived(normId)).entities > dNormBefore.entities, String(entNorm?.message ?? ""));
  const sceneNorm = await lib.ent.appendSceneSnapshot(ids.a, normId, { location: `${CANARY_NORMAL_LIB} place`, present: [] }, 3, "user").catch((e) => e);
  check("lib: control — appendSceneSnapshot(normal chat) DOES insert a scene row", !sceneNorm?.message && (await derived(normId)).scenes > dNormBefore.scenes, String(sceneNorm?.message ?? ""));
  normSession.summary = "";
  normSession.summarisedThrough = 0;
  await lib.summ.maybeSummarise(libArgs(normSession));
  check("lib: control — maybeSummarise(normal chat, same settings) DOES write a summary", normSession.summary.length > 0 && normSession.summarisedThrough > 0, JSON.stringify({ len: normSession.summary.length, through: normSession.summarisedThrough }));
  const extrBefore = langfuse.events.filter((e) => e.body?.name === "entity_extraction" && e.body?.metadata?.chatId === normId).length;
  // A NEW message first: the pass's wallet/trace key is `<chat>:<window end>`, and
  // the HTTP turns already extracted up to the current end (a manual pass over
  // the same end is an idempotent replay that bills and traces nothing).
  const normForExtract = await lib.chats.appendMessage(ids.a, normId, { role: "user", content: `${CANARY_NORMAL_LIB} one more line for the extractor` });
  // Re-open the window (object AND the DB pointer: the commit is a compare-and-set on it).
  normForExtract.extractedThrough = 0;
  await q(`UPDATE chat SET extracted_through = 0 WHERE id = $1`, [normId]);
  const extrOutcome = await lib.extract.maybeExtractEntities(libArgs(normForExtract, { manual: true }));
  await until(() => langfuse.events.filter((e) => e.body?.name === "entity_extraction" && e.body?.metadata?.chatId === normId).length > extrBefore, 15_000);
  check("lib: control — maybeExtractEntities(normal chat, manual:true) DOES run (a new entity_extraction trace)", langfuse.events.filter((e) => e.body?.name === "entity_extraction" && e.body?.metadata?.chatId === normId).length > extrBefore, JSON.stringify(extrOutcome)?.slice(0, 200));


  // L (cont.). The store-level PLAINTEXT backstop: the routes refuse first, so
  // only a direct call proves the store would refuse a future caller too.
  const refusedBy = async (f) => f().then(() => null, (e) => e);
  const libBefore = JSON.stringify(await tState());
  const eAppend = await refusedBy(() => lib.chats.appendMessage(ids.a, privId, { role: "user", content: `${CANARY_PRIVATE_LIB_PT} direct append` }));
  const eEdit = await refusedBy(() => lib.chats.editMessage(ids.a, privId, 1, `${CANARY_PRIVATE_LIB_PT} direct edit`, P.convo[1].id));
  const eSwipe = await refusedBy(() => lib.chats.addSwipe(ids.a, privId, lastCharIdx, `${CANARY_PRIVATE_LIB_PT} direct swipe`, P.convo[lastCharIdx].id));
  const eSet = await refusedBy(() => lib.chats.setSwipes(ids.a, privId, lastCharIdx, [`${CANARY_PRIVATE_LIB_PT} direct set`], 0, P.convo[lastCharIdx].id));
  const eTitle = await refusedBy(() => lib.chats.renameChat(ids.a, privId, `${CANARY_PRIVATE_LIB_PT} direct title`));
  const eNote = await refusedBy(() => lib.chats.setAuthorsNote(ids.a, privId, `${CANARY_PRIVATE_LIB_PT} direct note`));
  const ePriv = await refusedBy(() => lib.chats.appendPrivateMessages(ids.a, privId, [{ id: crypto.randomUUID(), role: "user", content: `${CANARY_PRIVATE_LIB_PT} direct private append` }]));
  for (const [name, e] of [["appendMessage", eAppend], ["editMessage", eEdit], ["addSwipe", eSwipe], ["setSwipes", eSet], ["renameChat", eTitle], ["setAuthorsNote", eNote], ["appendPrivateMessages", ePriv]]) {
    check(`lib: ${name}(private chat, plaintext) throws PlaintextRefused`, e?.name === "PlaintextRefused", `${e?.name} ${e?.message}`);
  }
  // The message-address backstop in the store: an index-addressed write to a private chat names its message.
  const idSealed = await sealFor(P, P.convo[1].id, "sealed for the address probe");
  const eNoId = await refusedBy(() => lib.chats.editMessage(ids.a, privId, 1, idSealed));
  const eMoved = await refusedBy(() => lib.chats.editMessage(ids.a, privId, 1, idSealed, P.convo[2].id));
  check("lib: editMessage(private chat) WITHOUT an expectedId → MessageAddressError 'missing'", eNoId?.name === "MessageAddressError" && eNoId.reason === "missing", `${eNoId?.name} ${eNoId?.reason}`);
  check("lib: editMessage(private chat) with the id of a DIFFERENT message → MessageAddressError 'moved'", eMoved?.name === "MessageAddressError" && eMoved.reason === "moved", `${eMoved?.name} ${eMoved?.reason}`);
  check("lib: …and the private chat is byte-identical after all seven direct plaintext writes and the two address probes", JSON.stringify(await tState()) === libBefore);

  // ── A9. Creation gates (store + route) ─────────────────────────────────────
  console.log("\nA9. Creation gates");
  const C = client();
  await C.fetch("/api/auth/sign-up/email", post({ email: EMAIL_C, password: PASSWORD, name: EMAIL_C }));
  const csi = await C.fetch("/api/auth/sign-in/email", post({ email: EMAIL_C, password: PASSWORD }));
  check("A9.setup: throwaway user C signs in", csi.ok, `status ${csi.status}`);
  const [cu] = await q(`SELECT id FROM "user" WHERE email = $1`, [EMAIL_C]);
  ids.c = cu?.id;
  if (ids.c) ctx.userIds.push(ids.c);
  if (ids.c) await grantPass(ids.c);
  const cform = new FormData();
  cform.append("payload", JSON.stringify({ name: `LeakC ${RUN}`, description: "A patient listener who answers in full sentences.", firstMessage: "Hello there." }));
  const cChar = (await jsonOf(await C.fetch("/api/characters", { method: "POST", body: cform }))).body?.ref;
  const [cLin] = await q(`SELECT id, current_card_id FROM character_lineage WHERE user_id = $1`, [ids.c]);
  check("A9.setup: user C owns one character", !!(cChar && cLin?.id), `${cChar} ${cLin?.id}`);
  const startPrivate = (userId) => lib.chats.startNewChat(userId, cLin.id, cLin.current_card_id, { private: true, wrappedDek: P.wrappedDek, seedFirstMessage: "Hello there.", seedGreetings: [] }).then(() => null, (e) => e);
  const cChats = () => countOf(`SELECT count(*) AS n FROM chat WHERE user_id = $1`, [ids.c]);
  const { PRIVATE_CHAT_CEILING } = await import("../src/lib/chat/private-chat.ts");

  const savedSwitch = process.env.CHAR_PRIVATE_CHATS;
  delete process.env.CHAR_PRIVATE_CHATS;
  const offErr = await startPrivate(ids.c);
  process.env.CHAR_PRIVATE_CHATS = savedSwitch ?? "on";
  check("A9.store: switch OFF → startNewChat({private:true}) throws PrivateChatRefused reason 'unavailable'", offErr?.name === "PrivateChatRefused" && offErr.reason === "unavailable", `${offErr?.name} ${offErr?.reason} ${offErr?.message}`);
  check("A9.store: …and inserted no chat row", (await cChats()) === 0);

  await q(
    `WITH g AS (SELECT gen_random_uuid()::text AS id FROM generate_series(1, $5::int))
     INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, created_at, updated_at, private, wrapped_dek)
     SELECT id, substr(translate(md5(id), '0123456789abcdef', 'abcdefghijkmnpqr'), 1, 12), $1, $2, $3, '', $4::bigint, $4::bigint, true, $6 FROM g`,
    [ids.c, cLin.current_card_id, cLin.id, Date.now(), PRIVATE_CHAT_CEILING, P.wrappedDek],
  );
  check(`A9.store: seeded exactly ${PRIVATE_CHAT_CEILING} private chats for user C`, (await cChats()) === PRIVATE_CHAT_CEILING);
  const limErr = await startPrivate(ids.c);
  check("A9.store: at the ceiling → startNewChat({private:true}) throws PrivateChatRefused reason 'limit'", limErr?.name === "PrivateChatRefused" && limErr.reason === "limit", `${limErr?.name} ${limErr?.reason} ${limErr?.message}`);
  check("A9.store: …and inserted no chat row", (await cChats()) === PRIVATE_CHAT_CEILING);
  const httpLim = await jsonOf(await C.fetch(`/api/characters/${enc(cChar)}/chats`, post({ action: "new", private: true, wrappedDek: P.wrappedDek })));
  check("A9.http: at the ceiling POST {action:new,private:true} → 409 private_chat_limit", httpLim.status === 409 && httpLim.body?.code === "private_chat_limit", `${httpLim.status} ${httpLim.text.slice(0, 120)}`);
  check("A9.http: …and still no new chat row", (await cChats()) === PRIVATE_CHAT_CEILING);
  const httpNormal = await jsonOf(await C.fetch(`/api/characters/${enc(cChar)}/chats`, post({ action: "new" })));
  check("A9.http: a NORMAL {action:new} at the ceiling is unaffected (201, not private)", httpNormal.status === 201 && httpNormal.body?.chat?.private === false, `${httpNormal.status} ${httpNormal.text.slice(0, 100)}`);
  await q(`INSERT INTO chat_deleted (user_id, item_id, added_at) SELECT $1, id, $2 FROM chat WHERE user_id = $1 AND private LIMIT 1`, [ids.c, Date.now()]);
  const afterSoft = await lib.chats.startNewChat(ids.c, cLin.id, cLin.current_card_id, { private: true, wrappedDek: P.wrappedDek, seedFirstMessage: "Hello there.", seedGreetings: [] }).catch((e) => e);
  check("A9.store: a SOFT-DELETED private chat does not count toward the ceiling (creation succeeds, private)", afterSoft?.private === true && !afterSoft?.message, `${afterSoft?.name} ${afterSoft?.reason ?? afterSoft?.message}`);
  const liveRows = await countOf(`SELECT count(*) AS n FROM chat c WHERE c.user_id = $1 AND c.private AND NOT EXISTS (SELECT 1 FROM chat_deleted d WHERE d.item_id = c.id AND d.user_id = $1)`, [ids.c]);
  check(`A9.store: …leaving exactly ${PRIVATE_CHAT_CEILING} LIVE private chats`, liveRows === PRIVATE_CHAT_CEILING, `${liveRows}`);

  const noKeyStore = await lib.chats.startNewChat(ids.c, cLin.id, cLin.current_card_id, { private: true, seedFirstMessage: "Hello there.", seedGreetings: [] }).then(() => null, (e) => e);
  check("A9.store: a private chat without a wrappedDek → PrivateChatRefused reason 'key_required' (the DB check backs it)", noKeyStore?.name === "PrivateChatRefused" && noKeyStore.reason === "key_required", `${noKeyStore?.name} ${noKeyStore?.reason} ${noKeyStore?.message}`);
  const cPatch = await patchRecord(C, (await pc.rewrapMasterKey({ ...cryptA.record, version: 1 }, { passphrase: PASS_A }, PASS_A2)).rewrap);
  check("A9.crypto: PATCH /api/privacy/crypto by a user who never enrolled → 404 not_enrolled, and no row appears", cPatch.status === 404 && cPatch.body?.code === "not_enrolled" && (await countOf(`SELECT count(*) AS n FROM user_crypto WHERE user_id = $1`, [ids.c])) === 0, `${cPatch.status} ${cPatch.text.slice(0, 100)}`);
  // The limiter (5 writes / user / minute, counted before validation): a burst of PATCHes by a
  // user who never enrolled answers 404 until the 6th, then 429 with a Retry-After.
  const burst = [];
  for (let i = 0; i < 7; i++) burst.push(await patchRecord(C, (await pc.rewrapMasterKey({ ...cryptA.record, version: 1 }, { passphrase: PASS_A }, PASS_A2)).rewrap, { paced: false }));
  const limited = burst.find((r) => r.status === 429);
  check("A9.crypto: a burst of PATCH /api/privacy/crypto writes is rate limited → 429 rate_limited (the first five answer 404, no row appears)", !!limited && limited.body?.code === "rate_limited" && burst.filter((r) => r.status === 404).length === 4 && (await countOf(`SELECT count(*) AS n FROM user_crypto WHERE user_id = $1`, [ids.c])) === 0, burst.map((r) => r.status).join());


  // ── A1. Database sweep (last: every canary-bearing action has happened) ────
  console.log("\nA1. Database sweep");
  await sleep(2000);
  const cols = await textColumns();
  check(`A1.db-sweep: discovered text-like columns dynamically (${cols.length} across ${new Set(cols.map((c) => c.t)).size} tables)`, cols.length > 100);
  check("A1.db-sweep: ALLOWED_PLAINTEXT_COLUMNS is EMPTY (slice 2) — a private canary may appear in no column of any table", ALLOWED_PLAINTEXT_COLUMNS.size === 0);
  const hits = await sweep(PRIVATE_CANARIES.flatMap(canaryForms).map((f) => f.value), cols);
  check("A1.db-sweep: NO private canary (sealed or refused; plain, hex and base64 at 3 alignments) appears in ANY column of ANY table", hits.size === 0, [...hits].map(([k, v]) => `${k}(${v})`).join(", "));
  // Per canary, so a leak is attributable.
  // Per canary, so a leak is attributable — the combined scan is the fast path;
  // a hit re-scans per canary (one 150 MB jsonb::text pass each is too slow to do blindly).
  for (const c of PRIVATE_CANARIES) {
    const h = hits.size === 0 ? new Map() : await sweep([c], cols);
    check(`A1.db-sweep: <${c.slice(0, 16)}…> is in NO column`, h.size === 0, [...h.keys()].join(", "));
  }
  const zero = async (label, sql, params) => check(label, (await countOf(sql, params)) === 0, `rows: ${await countOf(sql, params)}`);
  await zero("A1.memory-entities: zero chat_memory_entity rows for the private chat", `SELECT count(*) AS n FROM chat_memory_entity WHERE chat_id = $1`, [privId]);
  await zero("A1.scene-state: zero chat_scene_state rows for the private chat", `SELECT count(*) AS n FROM chat_scene_state WHERE chat_id = $1`, [privId]);
  await zero("A1.vector-memory: zero vector_memory rows for the private chat", `SELECT count(*) AS n FROM vector_memory WHERE collection_id LIKE $1`, [`%${privId}%`]);
  await zero("A1.memory-jobs: zero chat_memory_job rows for the private chat", `SELECT count(*) AS n FROM chat_memory_job WHERE chat_id = $1`, [privId]);
  const [pc2] = await q(`SELECT title, summary, summarised_through, extracted_through, vector_indexed_through FROM chat WHERE id = $1`, [privId]);
  check("A1.chat-summary: chat.summary is empty for the private chat", (pc2?.summary ?? "") === "", JSON.stringify(pc2?.summary)?.slice(0, 80));
  check("A1.chat-pointers: summarised/extracted/vector pointers never advanced", Number(pc2?.summarised_through) === 0 && Number(pc2?.extracted_through) === 0 && Number(pc2?.vector_indexed_through) === 0, JSON.stringify(pc2));
  // Structure: every text a private chat stores is a well-formed envelope.
  const privIds = (await q(`SELECT id FROM chat WHERE private AND user_id = ANY($1::text[])`, [[ids.a, ids.b]])).map((r) => r.id);
  const msgRows = await q(`SELECT content FROM chat_message WHERE chat_id = ANY($1::text[])`, [privIds]);
  const swipeRows = await q(`SELECT content FROM message_swipe WHERE message_id IN (SELECT id FROM chat_message WHERE chat_id = ANY($1::text[]))`, [privIds]);
  const chatTexts = await q(`SELECT title, authors_note, wrapped_dek FROM chat WHERE id = ANY($1::text[])`, [privIds]);
  check(`A1.envelopes: every chat_message.content of every private chat is a well-formed envelope (${msgRows.length} rows)`, msgRows.length > TURNS * 2 && msgRows.every((r) => isEnvelope(r.content)));
  check(`A1.envelopes: every message_swipe.content is a well-formed envelope (${swipeRows.length} rows)`, swipeRows.length >= 2 && swipeRows.every((r) => isEnvelope(r.content)));
  check("A1.envelopes: every private chat's title / authors_note is an envelope or empty, and its wrapped_dek an envelope", chatTexts.every((r) => (r.title === "" || isEnvelope(r.title)) && (r.authors_note === "" || isEnvelope(r.authors_note)) && isEnvelope(r.wrapped_dek)));
  const userCryptoRows = await q(`SELECT * FROM user_crypto WHERE user_id = ANY($1::text[])`, [[ids.a, ids.b]]);
  check("A1.envelopes: user_crypto holds only envelopes + salt + KDF params for both users", userCryptoRows.length === 2 && userCryptoRows.every((r) => isEnvelope(r.wrapped_master_key) && isEnvelope(r.recovery_wrapped_master_key)));
  check("A1.sweep-sees-ciphertext (non-vacuous): the sweep finds enc:v2: values in chat_message.content, so 'no canary' is not 'no data'", (await countOf(`SELECT count(*) AS n FROM chat_message WHERE content LIKE 'enc:v2:%'`)) >= TURNS * 2);

  // ── B. Control: the normal chat's derived data DID get written ─────────────
  console.log("\nB. Control — the normal chat");
  const normHits = await sweep([CANARY_NORMAL, CANARY_NORMAL_REPLY, CANARY_NORMAL_TITLE, CANARY_NORMAL_NOTE, CANARY_NORMAL_SCENE], cols);
  info(`normal canaries found in: ${[...normHits].map(([k, v]) => `${k}(${v})`).join(", ")}`);
  const [nc] = await q(`SELECT summary FROM chat WHERE id = $1`, [normId]);
  const nVec = await countOf(`SELECT count(*) AS n FROM vector_memory WHERE collection_id LIKE $1`, [`%${normId}%`]);
  const nVecHit = await countOf(`SELECT count(*) AS n FROM vector_memory WHERE collection_id LIKE $1 AND (content ILIKE $2 OR content ILIKE $3)`, [`%${normId}%`, `%${CANARY_NORMAL}%`, `%${CANARY_NORMAL_REPLY}%`]);
  info(`normal chat: summary ${nc?.summary ? `${nc.summary.length} chars` : "empty"}, vector rows ${nVec} (canary rows ${nVecHit}), derived-wait result ${normDerived ? "seen" : "timed out"}`);
  check("B.db: the sweep FINDS the normal canary in chat_message.content", (normHits.get("chat_message.content") ?? 0) >= TURNS);
  check("B.db: …and in chat.title / chat.authors_note of the normal chat", (normHits.get("chat.title") ?? 0) >= 1 && (normHits.get("chat.authors_note") ?? 0) >= 1, JSON.stringify([...normHits]));
  // Two SEPARATE controls — summary and vector each proves its own absence-check.
  check("B.summary: the NORMAL chat's chat.summary carries the (fake-summariser) canary — so 'private summary is empty' can fail", (nc?.summary ?? "").includes(CANARY_NORMAL_REPLY), `summary=${nc?.summary ? nc.summary.slice(0, 60) : "empty"}`);
  check("B.vector: the NORMAL chat's vector_memory.content carries its message canary — so 'zero private vector rows' can fail", nVecHit > 0, `vector rows=${nVec}, canary rows=${nVecHit}`);
  // Extraction: a valid fake extraction result makes the extractor write rows.
  const nEnt = await countOf(`SELECT count(*) AS n FROM chat_memory_entity WHERE chat_id = $1 AND origin = 'extracted' AND (name ILIKE $2 OR description ILIKE $2)`, [normId, `%${CANARY_NORMAL_REPLY}%`]);
  const nScn = await countOf(`SELECT count(*) AS n FROM chat_scene_state WHERE chat_id = $1 AND origin = 'extracted' AND scene::text ILIKE $2`, [normId, `%${CANARY_NORMAL_REPLY}%`]);
  check("B.extraction: the NORMAL chat has an EXTRACTED entity row carrying the canary — so 'zero private entities' can fail", nEnt > 0, `${nEnt} rows`);
  check("B.extraction: the NORMAL chat has an EXTRACTED scene-state row carrying the canary — so 'zero private scenes' can fail", nScn > 0, `${nScn} rows`);

  // ── K + A1 (dump). Key material, and the second, independent DB method ────
  console.log("\nK. Key material + full pg_dump byte search");
  const wrappedDeks = [P.wrappedDek];
  const rawA = deriveRawKeys({ record: cryptA.record, passphrase: PASS_A, recoveryKey: cryptA.recoveryKey, wrappedDeks });
  const recFinal = await fetchRecord(A);
  const rawA2 = deriveRawKeys({ record: recFinal, passphrase: PASS_A3, recoveryKey: cryptA.recoveryKey, wrappedDeks });
  const rawB = deriveRawKeys({ record: cryptB.record, passphrase: PASS_B, recoveryKey: cryptB.recoveryKey, wrappedDeks: [BP.wrappedDek] });
  check("K.derive: the test's own node:crypto derivation opens the stored wraps (raw master key via passphrase == via recovery key; chat key unwraps) — so the raw-key needles are the REAL keys", rawA.master.equals(rawA.masterViaRecovery) && rawA.master.length === 32 && rawA.deks[0]?.length === 32 && rawB.master.equals(rawB.masterViaRecovery) && rawA2.master.equals(rawA.master));
  const keyStrings = [
    ["passphrase A", PASS_A], ["passphrase A (changed)", PASS_A2], ["passphrase A (changed again)", PASS_A3], ["passphrase B", PASS_B], ...proofsSeen.map((pr, i) => [`proof #${i}`, pr]),
    ["recovery key A", cryptA.recoveryKey], ["recovery key A (no dashes)", cryptA.recoveryKey.replace(/-/g, "")], ["recovery key A (lower)", cryptA.recoveryKey.toLowerCase()],
    ["recovery key B", cryptB.recoveryKey], ["recovery key B (no dashes)", cryptB.recoveryKey.replace(/-/g, "")], ["recovery key B (lower)", cryptB.recoveryKey.toLowerCase()],
  ].map(([label, value]) => ({ label: `key:${label}`, value }));
  const keyBytes = [];
  for (const [who, r] of [["A", rawA], ["A2", rawA2], ["B", rawB]]) {
    for (const k of ["stretched", "kek", "rkek", "rbytes", "master"]) keyBytes.push(...needlesForBytes(`${who}.${k}`, r[k]));
    r.deks.forEach((d, i) => keyBytes.push(...needlesForBytes(`${who}.dek${i}`, d)));
  }
  const keyNeedles = [...keyStrings, ...keyBytes];
  const canaryNeedles = PRIVATE_CANARIES.flatMap(canaryForms);
  const controls = [
    { label: "control:normal canary", value: CANARY_NORMAL },
    { label: "control:normal reply canary", value: CANARY_NORMAL_REPLY },
    { label: "control:A wrappedMasterKey", value: recFinal.wrappedMasterKey },
    { label: "control:A recoveryWrappedMasterKey", value: cryptA.record.recoveryWrappedMasterKey },
    { label: "control:P wrappedDek", value: P.wrappedDek },
    { label: "control:A authProof SHA-256 (what the server stores instead of the proof)", value: lastProofHash },
  ];
  info(`dump method: ${dumper ? dumper.method : "NO pg_dump available — falling back to a row-by-row JSON dump of every table"}`);
  const dumpRes = await dumpFind([...canaryNeedles, ...keyNeedles, ...controls]).catch((e) => ({ error: e }));
  check(`A1.dump: the full dump was produced and searched (${dumpRes.error ? String(dumpRes.error).slice(0, 80) : `${Math.round((dumpRes.bytes ?? 0) / 1e6)} MB`})`, !dumpRes.error && (dumpRes.bytes ?? 0) > 1_000_000);
  if (!dumpRes.error) {
    const hitCanaries = [...dumpRes.found].filter((l) => /^(canary|canaryhex|b64@\d):/.test(l));
    check("A1.dump: NO private canary (utf8, hex, or base64 at all three byte alignments; sealed or refused) occurs anywhere in the full database dump", hitCanaries.length === 0, hitCanaries.join(", "));
    check("A1.dump (control): the dump FINDS the normal chat's user and reply canaries — the search can see plaintext when it is there", dumpRes.found.has("control:normal canary") && dumpRes.found.has("control:normal reply canary"));
    check("A1.dump (control): the dump FINDS A's CURRENT wrapped master key (post passphrase change), recovery wrap and the chat's wrapped DEK — user_crypto / chat are in the dump", dumpRes.found.has("control:A wrappedMasterKey") && dumpRes.found.has("control:A recoveryWrappedMasterKey") && dumpRes.found.has("control:P wrappedDek"));
    const hitKeys = [...dumpRes.found].filter((l) => l.startsWith("key:") || /^(A|A2|B)\./.test(l));
    check("K.dump: no passphrase, recovery key (dashed / undashed / lower-case) or raw key bytes (base64 / base64url / hex: stretched, KEK, recovery KEK, recovery bytes, master key, chat key) anywhere in the dump", hitKeys.length === 0, hitKeys.join(", "));
  }
  // ILIKE ANY is O(patterns) per row over 150 MB of jsonb::text, so this method takes the
  // strings plus the base64 / hex of the keys that matter most (KEK, master, chat key); the
  // dump above already searched every form of every key.
  const keyColHits = await sweep([...keyStrings.map((k) => k.value), ...keyBytes.filter((k) => /\.(kek|master|dek\d+):(base64|hex)$/.test(k.label)).map((k) => k.value)], cols);
  check("K.db-sweep: none of those secrets is in any text column either (second method, ILIKE over every column)", keyColHits.size === 0, [...keyColHits.keys()].join(", "));
  const lfAll = JSON.stringify(langfuse.raw.map((r) => r.body));
  const sinkText = { "Langfuse ingestion": lfAll, "Sentry envelopes": sentryNow(), "server stdout/stderr (unfiltered)": SERVER_LOG, "admin responses": adminBodies.join("\n"), "mail log": mailRaw };
  for (const [name, text] of Object.entries(sinkText)) {
    const leaked = keyNeedles.filter((n) => text.includes(n.value)).map((n) => n.label);
    check(`K.sinks: no passphrase / recovery key / raw key in the ${name}`, leaked.length === 0, leaked.join(", "));
  }

  // ── End of run: re-scan every external sink once more (the lib calls and the
  // creation gates ran in-process, after the first scans) ──────────────────────
  console.log("\nEnd of run");
  const lfFinal = JSON.stringify(langfuse.raw.map((r) => r.body));
  check("A2.trace(final): no private canary in any Langfuse ingestion body, including the in-process library calls", found(lfFinal, PRIVATE_CANARIES).length === 0, found(lfFinal, PRIVATE_CANARIES).join());
  check("A3.sentry(final): no private canary in any Sentry envelope", found(sentryNow(), PRIVATE_CANARIES).length === 0, found(sentryNow(), PRIVATE_CANARIES).join());
  check("A3.logs(final): no private canary in stdout/stderr (access-log lines excluded)", found(scrubAccessLog(SERVER_LOG), PRIVATE_CANARIES).length === 0, found(scrubAccessLog(SERVER_LOG), PRIVATE_CANARIES).join());
  check("K.sinks(final): no passphrase / recovery key / raw key in the server logs, Sentry or Langfuse at the end of the run", keyNeedles.every((n) => !SERVER_LOG.includes(n.value) && !sentryNow().includes(n.value) && !lfFinal.includes(n.value)));
}


// ═════════════════════════════════════════════════════════════════════════════
loadEnvLocal();
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required (set it in .env.local).");
  process.exit(2);
}
const ctx = { userIds: [], triggerDrop: null };
let child = null;
let sentry = null;
let langfuse = null;
pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });

async function cleanup() {
  try {
    if (ctx.triggerDrop) await ctx.triggerDrop();
  } catch (e) {
    console.log(`cleanup: trigger drop failed: ${e.message}`);
  }
  try {
    await wipeTestFootprint(pool, { emailLike: EMAIL_LIKE, ids: ctx.userIds });
  } catch (e) {
    console.log(`cleanup: wipeTestFootprint threw: ${e.message}`);
  }
  // The shared wipe removes character_card rows only by an id PREFIX, and card
  // ids are generated — so the two cards this run created (named per RUN) are
  // removed here by name. Best-effort: a card row holds no chat text.
  try {
    const { rows } = await pool.query(`SELECT card_id FROM character_card WHERE card->>'name' IN ($1, $2, $3)`, [`LeakP ${RUN}`, `LeakN ${RUN}`, `LeakC ${RUN}`]);
    const cardIds = rows.map((r) => r.card_id);
    if (cardIds.length) {
      await pool.query(`DELETE FROM character_card_label WHERE card_id = ANY($1::text[])`, [cardIds]);
      await pool.query(`DELETE FROM character_card WHERE card_id = ANY($1::text[])`, [cardIds]);
    }
  } catch (e) {
    console.log(`cleanup: card removal failed: ${e.message}`);
  }
  await pool.end().catch(() => {});
  try {
    unlinkSync(EMAIL_LOG);
  } catch {
    /* never written */
  }
  if (child) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
  for (const s of [sentry, langfuse]) s?.server.close();
}
process.on("SIGINT", async () => {
  await cleanup();
  process.exit(130);
});

const started = Date.now();
try {
  if (await portInUse()) throw new Error(`something already answers on :${PORT} — refusing to run against a foreign server`);
  sentry = await startSentrySink();
  langfuse = await startLangfuseSink();
  // The suite also calls product code IN-PROCESS (section L / A9): give this
  // process the same posture as the server, pointed at the same sinks, so it can
  // never write to the developer's real GlitchTip/Langfuse.
  Object.assign(process.env, {
    CHAR_PRIVATE_CHATS: "on",
    CHAR_FAKE_INFERENCE: `reply=${FAKE_REPLY_ENV}`,
    CHAR_FAKE_ZDR_HOSTS: FAKE_STRICT_HOSTS.join(","),
    SENTRY_DSN: `http://leakkey0123456789@127.0.0.1:${sentry.port}/1`,
    CHAR_PROMPT_PLATFORM: "langfuse",
    LANGFUSE_HOST: `http://127.0.0.1:${langfuse.port}`,
    LANGFUSE_PUBLIC_KEY: "pk-lf-privleak",
    LANGFUSE_SECRET_KEY: "sk-lf-privleak",
  });
  child = bootServer(sentry.port, langfuse.port);
  if (!(await waitForServer())) throw new Error(`server never became ready\n${SERVER_LOG.slice(-3000)}`);
  ctx.sentry = sentry;
  ctx.langfuse = langfuse;
  await run(ctx);
} catch (e) {
  fail++;
  console.error("\x1b[31m✗ suite aborted:\x1b[0m", e?.stack || e);
} finally {
  await cleanup();
}
console.log(`\n${pass} passed, ${fail} failed  (${Math.round((Date.now() - started) / 1000)}s)`);
process.exit(fail ? 1 : 0);
