// The private-chat LEAK TEST (docs/roadmap/engineering/private-encrypted-chats.md
// §5.3 + §7.2) over the REAL stack: an isolated `next dev`, real Postgres, a
// real Sentry-protocol sink and a real Langfuse-protocol sink (both tiny HTTP
// servers inside this process), and the server's stdout/stderr captured whole.
//
//   npm run test:private-chat-leak
//
// SLICE 1 ("no-plaintext posture"): a private chat's message rows are STILL
// plaintext in chat_message.content / message_swipe.content (client-side
// encryption is slice 2). EVERYTHING ELSE must be dark. The one list of
// places the canary may live is ALLOWED_PLAINTEXT_COLUMNS below — slice 2
// empties it (a one-line change) and this suite then proves the DB holds no
// plaintext at all. A future sink that forgets `isPrivateChat` turns a label
// red here, not in review.
//
// Two unique canaries per run per chat, because the NORMAL chat is the control
// that proves every "absent" check could have seen the text:
//   private: user message, model reply (+ a failing-write turn, + a refused turn)
//   normal : user message, model reply
//
// Sections (labels are stable — `A1.…` is "private, absent from X"):
//   A1  database sweep of EVERY text-like column + explicit zero-row tables
//   A2  trace sink (Langfuse): no canary; a redacted trace DID arrive
//   A3  Sentry sink + server stdout/stderr, incl. an injected FAILING WRITE
//       (a Postgres trigger raises on the character-message insert; Drizzle's
//       error text carries the query params, i.e. the reply)
//   A4  admin (2FA-enrolled): chat list ± ?q=, transcript, whole-account export
//   A5  owner sinks: list/preview/search, export, token counter, image anchor,
//       publish, every memory route, Discover "Jump back in" HTML
//   A6  routing: provider block `zdr:true` on a private turn; an ineligible
//       model → 409 model_unavailable_private: the user message is stored (so
//       "Generate reply" can retry, like the 402) but no hold and no call
//   A7  creation: {action:"new",private:true} is private and never reuses a
//       normal draft
//   B   control: the SAME checks FIND the normal canary where a normal chat
//       legitimately exposes text (a control that is not found fails the suite)
//   C   isolation: user B gets 404 on user A's private chat everywhere
//   D   cleanup (wipeTestFootprint, trigger dropped, sinks + server stopped)
//
//   A8  edit / add-swipe / swipe turn / continue turn on a private chat (each
//       with its own canary, covered by every scan), rename + author's note
//       (409, columns stay empty; control: the normal chat's columns hold the
//       canary), the scene task (409 / 404, no llm_task_run row)
//   A9  creation gates in the STORE (PrivateChatRefused unavailable / limit,
//       soft-deleted chats do not count) and over HTTP at the ceiling
//   L   LIBRARY layer, in-process: maybeSummarise, recallMemories (+ the
//       insertMessages layer beneath it), maybeExtractEntities, enqueueMemoryJob,
//       insertMessages, createEntity, appendSceneSnapshot on the private chat
//       write nothing — each with a normal-chat control that DOES write. The
//       routes guard first, so only a direct call proves the library guard.
//
// NOT COVERED:
//  - the 403 `private_unavailable` over HTTP when CHAR_PRIVATE_CHATS is off
//    (needs a second boot; the store half is A9.store);
//  - a BYOK private turn: this instance runs with `managedInferenceEnabled`,
//    which forces every connection onto the catalog at read time, so BYOK
//    cannot be driven (the A6 probe prints what happened, asserts nothing);
//  - the picker's `privateEligibility` being ABSENT with the switch off (second boot);
//  - publishing a NORMAL chat as a control (it would publish publicly);
//  - client-side decrypt (slice 2).
//
// A note on the log scan: Next's dev access log prints the full URL of every
// request, and this suite's own `?q=<canary>` probes are requests. So the logs
// are scanned twice — once UNFILTERED before any canary-bearing URL is sent,
// and once at the end with Next's `METHOD /path 200 in Nms` access lines removed.
//
// Boots its own server on :3187 (NEXT_DIST_DIR=.next-private-leak). REQUIRES
// DATABASE_URL. Run via the npm script (it needs the TS loader for wallet.ts).

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import http from "node:http";
import zlib from "node:zlib";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { FINAL_MARKER, ERROR_MARKER } from "../src/lib/inference/protocol.ts";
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

/** The MANAGED catalog model the turns run on (32k window → history ages out
 *  fast enough to trigger summarisation) and one forced ZDR-ineligible. */
const MODEL = "char-rp";
const INELIGIBLE_MODEL = "char-flash";

// ── Canaries: lowercase alphanumeric only, so no normaliser can mangle one ──
const tag = () => crypto.randomBytes(6).toString("hex");
const CANARY_PRIVATE = `privcanaryusr${tag()}`;
const CANARY_PRIVATE_REPLY = `privcanaryrpl${tag()}`;
const CANARY_PRIVATE_FAIL_USER = `privcanaryfu${tag()}`;
const CANARY_PRIVATE_FAIL_REPLY = `privcanaryfr${tag()}`;
const CANARY_PRIVATE_EDIT = `privcanaryedt${tag()}`;
const CANARY_PRIVATE_ADDSWIPE = `privcanaryasw${tag()}`;
const CANARY_PRIVATE_SWIPE = `privcanaryswp${tag()}`;
const CANARY_PRIVATE_CONT = `privcanarycnt${tag()}`;
// Canaries of requests the server must REFUSE — they may live in NO column.
const CANARY_PRIVATE_REFUSED = `privcanaryref${tag()}`;
const CANARY_PRIVATE_TITLE = `privcanaryttl${tag()}`;
const CANARY_PRIVATE_NOTE = `privcanarynot${tag()}`;
const CANARY_PRIVATE_SCENE = `privcanaryscn${tag()}`;
const CANARY_PRIVATE_LIB = `privcanarylib${tag()}`;
const CANARY_NORMAL = `normcanaryusr${tag()}`;
const CANARY_NORMAL_REPLY = `normcanaryrpl${tag()}`;
const CANARY_NORMAL_TITLE = `normcanaryttl${tag()}`;
const CANARY_NORMAL_NOTE = `normcanarynot${tag()}`;
const CANARY_NORMAL_SCENE = `normcanaryscn${tag()}`;
const CANARY_NORMAL_LIB = `normcanarylib${tag()}`;
/** Persisted TODAY, in the allowed columns (chat_message / message_swipe). */
const PRIVATE_CANARIES_PERSISTED_TODAY = [
  CANARY_PRIVATE,
  CANARY_PRIVATE_REPLY,
  CANARY_PRIVATE_FAIL_USER,
  CANARY_PRIVATE_FAIL_REPLY,
  CANARY_PRIVATE_EDIT,
  CANARY_PRIVATE_ADDSWIPE,
  CANARY_PRIVATE_SWIPE,
  CANARY_PRIVATE_CONT,
  // Refused for an ineligible model AFTER the append: stored, never sent.
  CANARY_PRIVATE_REFUSED,
];
/** Never stored anywhere, not even in an allowed column. */
const PRIVATE_CANARIES_REFUSED = [
  CANARY_PRIVATE_TITLE,
  CANARY_PRIVATE_NOTE,
  CANARY_PRIVATE_SCENE,
  CANARY_PRIVATE_LIB,
];
const PRIVATE_CANARIES = [...PRIVATE_CANARIES_PERSISTED_TODAY, ...PRIVATE_CANARIES_REFUSED];

/** The env reply every NON-chat fake call echoes (summary, extraction, tasks).
 *  It is a VALID extraction result (one entity + a scene, both carrying the
 *  normal canary), so the extractor writes real entity/scene rows for the
 *  control chat, and the summariser stores the same text as `chat.summary`. */
const FAKE_REPLY_ENV = `{"status":"ok","entities":[{"type":"fact","name":"${CANARY_NORMAL_REPLY} fact","description":"${CANARY_NORMAL_REPLY} noted"}],"scene":{"location":"${CANARY_NORMAL_REPLY} harbour"}}`;
/** CHAR_FAKE_ZDR_HOSTS: the strict set. A multi-host model must be narrowed to it. */
const FAKE_STRICT_HOSTS = ["aion-labs", "wafer"];
const SECOND_MODEL = "char-deep-0813"; // pins 5 hosts, 1 of them strict here

/**
 * THE slice-1 → slice-2 switch. Columns where a private chat's plaintext may
 * live. Slice 2 (client-side encryption) makes this `new Set()`, and the sweep
 * then demands the canary appear NOWHERE. Everything outside it is a leak.
 */
const ALLOWED_PLAINTEXT_COLUMNS = new Set(["chat_message.content", "message_swipe.content"]);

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
  const res = await c.fetch(`/api/chats/${enc(chatRef)}/messages`, post(body));
  const text = await res.text();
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

  // Two characters: P holds the private chat, N the normal one (Discover's
  // resume card is per character).
  const mkChar = async (name) => {
    const form = new FormData();
    form.append("payload", JSON.stringify({ name, description: "A patient listener who answers in full sentences.", firstMessage: "Hello there." }));
    return (await jsonOf(await A.fetch("/api/characters", { method: "POST", body: form }))).body?.ref;
  };
  const charP = await mkChar(`LeakP ${RUN}`);
  const charN = await mkChar(`LeakN ${RUN}`);
  check("setup: both characters created", !!(charP && charN), `${charP} ${charN}`);

  // ── A7. Creation gates ─────────────────────────────────────────────────────
  console.log("\nA7. Creation");
  const draft = (await jsonOf(await A.fetch(`/api/characters/${enc(charP)}/chats`, post({ action: "new" })))).body?.chat;
  check("A7.creation: a normal {action:new} draft is not private", draft?.private === false, JSON.stringify(draft?.private));
  const privRes = await jsonOf(await A.fetch(`/api/characters/${enc(charP)}/chats`, post({ action: "new", private: true })));
  const privChat = privRes.body?.chat;
  check("A7.creation: {action:new,private:true} → 201 and chat.private === true", privChat?.private === true, privRes.text.slice(0, 160));
  check("A7.creation: a private request is NEVER handed the normal empty draft back", !!privChat?.id && privChat.id !== draft?.id, `${privChat?.id} vs ${draft?.id}`);
  const privRef = privChat?.id;
  const [privRow] = await q(`SELECT id, private, wrapped_dek FROM chat WHERE short_id = $1 AND user_id = $2`, [privRef, ids.a]);
  check("A7.creation: the DB row is private=true", privRow?.private === true);
  const privId = privRow?.id;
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
  for (let i = 0; i < TURNS; i++) {
    const pr = await turn(A, privRef, `${CANARY_PRIVATE} private turn ${i} ${filler(i)}`, `${CANARY_PRIVATE_REPLY} private reply ${i} ${filler(100 + i)}`);
    if (pr.ok && pr.text.includes(CANARY_PRIVATE_REPLY)) privOk++;
    else info(`private turn ${i}: status ${pr.status} ${pr.text.slice(0, 120)}`);
    if (i === 0) privBlockHeader = pr.headers.get("x-char-fake-provider-block");
    const nr = await turn(A, normRef, `${CANARY_NORMAL} normal turn ${i} ${filler(200 + i)}`, `${CANARY_NORMAL_REPLY} normal reply ${i} ${filler(300 + i)}`);
    if (nr.ok && nr.text.includes(CANARY_NORMAL_REPLY)) normOk++;
    else info(`normal turn ${i}: status ${nr.status} ${nr.text.slice(0, 120)}`);
    if (i === 0) normBlockHeader = nr.headers.get("x-char-fake-provider-block");
  }
  check(`turns: every private turn streamed 200 + its reply (${privOk}/${TURNS})`, privOk === TURNS);
  check(`turns: every normal turn streamed 200 + its reply (${normOk}/${TURNS})`, normOk === TURNS);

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
  let privBlock = null;
  try {
    privBlock = privBlockHeader ? JSON.parse(privBlockHeader) : null;
  } catch {
    /* stays null */
  }
  check("A6.routing: private managed turn carries a provider block with zdr === true", privBlock?.zdr === true, String(privBlockHeader));
  let normBlock = null;
  try {
    normBlock = normBlockHeader ? JSON.parse(normBlockHeader) : null;
  } catch {
    /* stays null */
  }
  check("A6.routing: the NORMAL chat's provider block has no zdr:true (control)", normBlock?.zdr !== true, String(normBlockHeader));
  info(`normal block: ${normBlockHeader ?? "(absent)"}`);
  check("A6.routing: private block's `only` is a non-empty array of strict-ZDR hosts only", inStrictSet(privBlock?.only), String(privBlockHeader));

  // A model that pins SEVERAL hosts: narrowing to the strict set must be visible
  // (char-rp pins exactly one host, so on it narrowing cannot be told apart).
  const swDeep = await A.fetch("/api/settings", send("PUT", { connection: { source: "char", model: SECOND_MODEL, maxTokens: 0 } }));
  check(`A6.routing: user switched to ${SECOND_MODEL}`, swDeep.ok, `status ${swDeep.status}`);
  const deepP = await turn(A, privRef, `${CANARY_PRIVATE} on ${SECOND_MODEL}`, `${CANARY_PRIVATE_REPLY} deep reply`);
  const deepN = await turn(A, normRef, `${CANARY_NORMAL} on ${SECOND_MODEL}`, `${CANARY_NORMAL_REPLY} deep reply`);
  check(`A6.routing: private turn on ${SECOND_MODEL} streamed`, deepP.ok, `${deepP.status} ${deepP.text.slice(0, 120)}`);
  check(`A6.routing: normal turn on ${SECOND_MODEL} streamed`, deepN.ok, `${deepN.status} ${deepN.text.slice(0, 120)}`);
  const deepPB = parseBlock(deepP.headers.get("x-char-fake-provider-block"));
  const deepNB = parseBlock(deepN.headers.get("x-char-fake-provider-block"));
  check(`A6.routing: on a multi-host model the private block's \`only\` is NARROWED to the strict set (${FAKE_STRICT_HOSTS.join(",")})`, deepPB?.zdr === true && inStrictSet(deepPB?.only), JSON.stringify(deepPB));
  check("A6.routing: …while the NORMAL chat's block on that model keeps hosts outside the strict set (control)", Array.isArray(deepNB?.only) && deepNB.only.some((h) => !FAKE_STRICT_HOSTS.includes(h)) && deepNB?.zdr !== true, JSON.stringify(deepNB));
  await A.fetch("/api/settings", send("PUT", { connection: { source: "char", model: MODEL, maxTokens: 0 } }));

  // ── A8. Edit / add-swipe / swipe / continue / rename / author's note / task ─
  console.log("\nA8. Edit, swipes, continue, rename, author's note, scene task (private)");
  const patchChat = async (ref, body) => jsonOf(await A.fetch(`/api/chats/${enc(ref)}`, send("PATCH", body)));
  const edit = await patchChat(privRef, { editIndex: 1, editContent: `${CANARY_PRIVATE_EDIT} edited message` });
  check("A8.edit: PATCH editIndex/editContent on a private chat → 200 (plaintext column today), never a 5xx", edit.status === 200, `${edit.status} ${edit.text.slice(0, 120)}`);
  const privMsgs = (await jsonOf(await A.fetch(`/api/chats/${enc(privRef)}`))).body?.chat?.messages ?? [];
  const lastCharIdx = privMsgs.map((m) => m.role).lastIndexOf("character");
  const addSw = await patchChat(privRef, { addSwipe: { index: lastCharIdx, content: `${CANARY_PRIVATE_ADDSWIPE} added swipe` } });
  check("A8.add-swipe: PATCH addSwipe on a private chat → 200, never a 5xx", addSw.status === 200, `${addSw.status} ${addSw.text.slice(0, 120)}`);
  const swipeTurn = await turnRaw(A, privRef, { swipe: true, fakeInference: { reply: `${CANARY_PRIVATE_SWIPE} regenerated reply` } });
  check("A8.swipe: a {swipe:true} regenerate turn on a private chat streams 200", swipeTurn.ok && swipeTurn.text.includes(CANARY_PRIVATE_SWIPE), `${swipeTurn.status} ${swipeTurn.text.slice(0, 120)}`);
  const contTurn = await turnRaw(A, privRef, { continue: true, fakeInference: { reply: `${CANARY_PRIVATE_CONT} continued text` } });
  check("A8.continue: a {continue:true} turn on a private chat streams 200", contTurn.ok && contTurn.text.includes(CANARY_PRIVATE_CONT), `${contTurn.status} ${contTurn.text.slice(0, 120)}`);

  const rn = await patchChat(privRef, { title: `${CANARY_PRIVATE_TITLE} renamed` });
  check("A8.rename: PATCH title on a private chat → 409 private_chat", rn.status === 409 && rn.body?.code === "private_chat", `${rn.status} ${rn.text.slice(0, 100)}`);
  const nt = await patchChat(privRef, { authorsNote: `${CANARY_PRIVATE_NOTE} note` });
  check("A8.authors-note: PATCH authorsNote on a private chat → 409 private_chat", nt.status === 409 && nt.body?.code === "private_chat", `${nt.status} ${nt.text.slice(0, 100)}`);
  const both = await patchChat(privRef, { replyTokens: 300, title: `${CANARY_PRIVATE_TITLE} combined`, authorsNote: `${CANARY_PRIVATE_NOTE} combined` });
  check("A8.rename: a COMBINED body (replyTokens + title + authorsNote) cannot slip past the gate → 409", both.status === 409 && both.body?.code === "private_chat", `${both.status} ${both.text.slice(0, 100)}`);
  const [pcol] = await q(`SELECT title, authors_note FROM chat WHERE id = $1`, [privId]);
  check("A8.rename: chat.title stays empty in the DB for the private chat", (pcol?.title ?? "") === "", JSON.stringify(pcol?.title));
  check("A8.authors-note: chat.authors_note stays empty in the DB for the private chat", (pcol?.authors_note ?? "") === "", JSON.stringify(pcol?.authors_note));
  // B. control: the same PATCHes on the NORMAL chat succeed and land in the columns.
  const nrn = await patchChat(normRef, { title: `${CANARY_NORMAL_TITLE} renamed` });
  const nnt = await patchChat(normRef, { authorsNote: `${CANARY_NORMAL_NOTE} note` });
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

  // ── A3. Injected failing write (trigger on the character-message insert) ───
  console.log("\nA3. Injected failing write");
  const fn = `privleak_fail_${RUN}`;
  ctx.triggerDrop = async () => {
    await q(`DROP TRIGGER IF EXISTS ${fn}_trg ON chat_message`).catch(() => {});
    await q(`DROP FUNCTION IF EXISTS ${fn}()`).catch(() => {});
  };
  const failTurn = async (chatId, chatRef, userCanary, replyCanary) => {
    await q(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$
      BEGIN
        IF NEW.role = 'character' AND NEW.chat_id = '${chatId}' THEN
          RAISE EXCEPTION 'privleak injected failure';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await q(`CREATE TRIGGER ${fn}_trg BEFORE INSERT ON chat_message FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
    try {
      return await turn(A, chatRef, `${userCanary} failing-write turn`, `${replyCanary} reply that cannot be stored`);
    } finally {
      await ctx.triggerDrop();
    }
  };
  const failed = await failTurn(privId, privRef, CANARY_PRIVATE_FAIL_USER, CANARY_PRIVATE_FAIL_REPLY);
  info(`failing private turn → status ${failed.status}, stream ${failed.text.length}b`);
  check("A3.failing-write: the injected trigger really broke the character insert (no such reply row)", (await countOf(`SELECT count(*) AS n FROM chat_message WHERE chat_id = $1 AND content ILIKE $2`, [privId, `%${CANARY_PRIVATE_FAIL_REPLY}%`])) === 0);
  // Control for the log/Sentry scan: the SAME failure on the normal chat. Not
  // asserted (the scrubbed normal path may legitimately print nothing), but
  // reported — if the control canary shows up, the scan demonstrably sees it.
  const NORMAL_FAIL_REPLY = `normcanaryfr${tag()}`;
  await failTurn(normId, normRef, `${CANARY_NORMAL} failing-write`, NORMAL_FAIL_REPLY);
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

  // ── A5. Owner-facing sinks ─────────────────────────────────────────────────
  console.log("\nA5. Owner sinks");
  const list = await jsonOf(await A.fetch("/api/chats"));
  const rowP = list.body?.items?.find((r) => r.chatRef === privRef);
  const rowN = list.body?.items?.find((r) => r.chatRef === normRef);
  check('A5.list: private row is {private:true, title:"Private chat", preview:""}', rowP?.private === true && rowP.title === "Private chat" && rowP.preview === "", JSON.stringify(rowP));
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
  check("A5.publish: POST /api/community/chats on a private chat → 409 private_chat", pub.status === 409 && pub.body?.code === "private_chat", `${pub.status} ${pub.text.slice(0, 120)}`);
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
  check("A3.failing-write: the persist-failure path ran and logged (so the log scan below saw it)", /Failed to persist assistant turn|private turn failed/.test(SERVER_LOG), "no persist-failure log line found");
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
  const msgsBefore = await countOf(`SELECT count(*) AS n FROM chat_message WHERE chat_id = $1`, [privId]);
  const resBefore = await countOf(`SELECT count(*) AS n FROM wallet_reserve WHERE user_id = $1`, [ids.a]);
  const refused = await turn(A, privRef, `${CANARY_PRIVATE_REFUSED} refused before any hold or call`, "irrelevant");
  let refusedBody = null;
  try {
    refusedBody = JSON.parse(refused.text);
  } catch {
    /* stays null */
  }
  check("A6.refusal: a private turn on an ineligible model → 409 model_unavailable_private", refused.status === 409 && refusedBody?.code === "model_unavailable_private", `${refused.status} ${refused.text.slice(0, 120)}`);
  // The gate sits AFTER the user-turn append on purpose (prepare-chat-turn.ts):
  // the room keeps the bubble and "Generate reply" regenerates off stored history.
  check(
    "A6.refusal: the user message IS stored (exactly one new row) so a retry answers it",
    (await countOf(`SELECT count(*) AS n FROM chat_message WHERE chat_id = $1`, [privId])) === msgsBefore + 1 &&
      (await countOf(`SELECT count(*) AS n FROM chat_message WHERE chat_id = $1 AND role = 'user' AND content ILIKE $2`, [privId, `%${CANARY_PRIVATE_REFUSED}%`])) === 1,
  );
  check("A6.refusal: NO wallet_reserve row was written", (await countOf(`SELECT count(*) AS n FROM wallet_reserve WHERE user_id = $1`, [ids.a])) === resBefore);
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
  const byProbe = await turn(A, privRef, `${CANARY_PRIVATE} on a BYOK connection`, `${CANARY_PRIVATE_REPLY} byok reply`);
  const byBlock = byProbe.headers.get("x-char-fake-provider-block");
  info(`BYOK probe: status ${byProbe.status}, provider block ${byBlock ? "PRESENT → the instance forced it onto the managed catalog (BYOK not drivable)" : "absent → the turn really ran BYOK"}`);
  await A.fetch("/api/settings", send("PUT", { connection: { source: "char", model: MODEL, maxTokens: 0 } }));

  // ── C. Isolation ───────────────────────────────────────────────────────────
  console.log("\nC. Isolation (user B)");
  const bGet = await B.fetch(`/api/chats/${enc(privRef)}`);
  check("C.isolation: B GET /api/chats/{A's private ref} → 404", bGet.status === 404, `status ${bGet.status}`);
  const bTurn = await B.fetch(`/api/chats/${enc(privRef)}/messages`, post({ message: "hi" }));
  check("C.isolation: B POST …/messages on A's private chat → 404", bTurn.status === 404, `status ${bTurn.status}`);
  const bMem = await B.fetch(`/api/chats/${enc(privRef)}/memory`);
  check("C.isolation: B GET …/memory on A's private chat → 404", bMem.status === 404, `status ${bMem.status}`);
  const bExp = await B.fetch(`/api/chats/${enc(privRef)}/export`);
  check("C.isolation: B GET …/export on A's private chat → 404 (not the 409 that would confirm it exists)", bExp.status === 404, `status ${bExp.status}`);
  const bList = await jsonOf(await B.fetch("/api/chats"));
  check("C.isolation: A's private chat never appears in B's list", Array.isArray(bList.body?.items) && !bList.text.includes(privRef), bList.text.slice(0, 120));
  const bSearch = await jsonOf(await B.fetch(`/api/chats?q=${enc("private chat")}`));
  check("C.isolation: …nor in B's search for the fixed title", Array.isArray(bSearch.body?.items) && !bSearch.text.includes(privRef));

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

  // ── A9. Creation gates (store + route) ─────────────────────────────────────
  console.log("\nA9. Creation gates");
  const C = client();
  await C.fetch("/api/auth/sign-up/email", post({ email: EMAIL_C, password: PASSWORD, name: EMAIL_C }));
  const csi = await C.fetch("/api/auth/sign-in/email", post({ email: EMAIL_C, password: PASSWORD }));
  check("A9.setup: throwaway user C signs in", csi.ok, `status ${csi.status}`);
  const [cu] = await q(`SELECT id FROM "user" WHERE email = $1`, [EMAIL_C]);
  ids.c = cu?.id;
  if (ids.c) ctx.userIds.push(ids.c);
  const cform = new FormData();
  cform.append("payload", JSON.stringify({ name: `LeakC ${RUN}`, description: "A patient listener who answers in full sentences.", firstMessage: "Hello there." }));
  const cChar = (await jsonOf(await C.fetch("/api/characters", { method: "POST", body: cform }))).body?.ref;
  const [cLin] = await q(`SELECT id, current_card_id FROM character_lineage WHERE user_id = $1`, [ids.c]);
  check("A9.setup: user C owns one character", !!(cChar && cLin?.id), `${cChar} ${cLin?.id}`);
  const startPrivate = (userId) => lib.chats.startNewChat(userId, cLin.id, cLin.current_card_id, { private: true, seedFirstMessage: "Hello there.", seedGreetings: [] }).then(() => null, (e) => e);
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
     INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, created_at, updated_at, private)
     SELECT id, substr(translate(md5(id), '0123456789abcdef', 'abcdefghijkmnpqr'), 1, 12), $1, $2, $3, '', $4::bigint, $4::bigint, true FROM g`,
    [ids.c, cLin.current_card_id, cLin.id, Date.now(), PRIVATE_CHAT_CEILING],
  );
  check(`A9.store: seeded exactly ${PRIVATE_CHAT_CEILING} private chats for user C`, (await cChats()) === PRIVATE_CHAT_CEILING);
  const limErr = await startPrivate(ids.c);
  check("A9.store: at the ceiling → startNewChat({private:true}) throws PrivateChatRefused reason 'limit'", limErr?.name === "PrivateChatRefused" && limErr.reason === "limit", `${limErr?.name} ${limErr?.reason} ${limErr?.message}`);
  check("A9.store: …and inserted no chat row", (await cChats()) === PRIVATE_CHAT_CEILING);
  const httpLim = await jsonOf(await C.fetch(`/api/characters/${enc(cChar)}/chats`, post({ action: "new", private: true })));
  check("A9.http: at the ceiling POST {action:new,private:true} → 409 private_chat_limit", httpLim.status === 409 && httpLim.body?.code === "private_chat_limit", `${httpLim.status} ${httpLim.text.slice(0, 120)}`);
  check("A9.http: …and still no new chat row", (await cChats()) === PRIVATE_CHAT_CEILING);
  const httpNormal = await jsonOf(await C.fetch(`/api/characters/${enc(cChar)}/chats`, post({ action: "new" })));
  check("A9.http: a NORMAL {action:new} at the ceiling is unaffected (201, not private)", httpNormal.status === 201 && httpNormal.body?.chat?.private === false, `${httpNormal.status} ${httpNormal.text.slice(0, 100)}`);
  await q(`INSERT INTO chat_deleted (user_id, item_id, added_at) SELECT $1, id, $2 FROM chat WHERE user_id = $1 AND private LIMIT 1`, [ids.c, Date.now()]);
  const afterSoft = await lib.chats.startNewChat(ids.c, cLin.id, cLin.current_card_id, { private: true, seedFirstMessage: "Hello there.", seedGreetings: [] }).catch((e) => e);
  check("A9.store: a SOFT-DELETED private chat does not count toward the ceiling (creation succeeds, private)", afterSoft?.private === true && !afterSoft?.message, `${afterSoft?.name} ${afterSoft?.reason ?? afterSoft?.message}`);
  const liveRows = await countOf(`SELECT count(*) AS n FROM chat c WHERE c.user_id = $1 AND c.private AND NOT EXISTS (SELECT 1 FROM chat_deleted d WHERE d.item_id = c.id AND d.user_id = $1)`, [ids.c]);
  check(`A9.store: …leaving exactly ${PRIVATE_CHAT_CEILING} LIVE private chats`, liveRows === PRIVATE_CHAT_CEILING, `${liveRows}`);

  // ── A1. Database sweep (last: every canary-bearing action has happened) ────
  console.log("\nA1. Database sweep");
  await sleep(2000);
  const cols = await textColumns();
  check(`A1.db-sweep: discovered text-like columns dynamically (${cols.length} across ${new Set(cols.map((c) => c.t)).size} tables)`, cols.length > 100);
  check("A1.db-sweep: the allow-list names columns that exist", [...ALLOWED_PLAINTEXT_COLUMNS].every((a) => cols.some((c) => `${c.t}.${c.col}` === a)), [...ALLOWED_PLAINTEXT_COLUMNS].join());
  const hits = await sweep(PRIVATE_CANARIES_PERSISTED_TODAY, cols);
  const leaks = [...hits.keys()].filter((k) => !ALLOWED_PLAINTEXT_COLUMNS.has(k));
  check("A1.db-sweep: private canaries appear ONLY in ALLOWED_PLAINTEXT_COLUMNS", leaks.length === 0, leaks.map((k) => `${k}(${hits.get(k)})`).join(", "));
  // Per-canary, so a leak is attributable.
  for (const c of PRIVATE_CANARIES_PERSISTED_TODAY) {
    const h = await sweep([c], cols);
    const bad = [...h.keys()].filter((k) => !ALLOWED_PLAINTEXT_COLUMNS.has(k));
    check(`A1.db-sweep: <${c.slice(0, 16)}…> outside the allow-list`, bad.length === 0, bad.join(", "));
  }
  for (const [c, what] of [
    [CANARY_PRIVATE_TITLE, "refused rename"],
    [CANARY_PRIVATE_NOTE, "refused author's note"],
    [CANARY_PRIVATE_SCENE, "refused scene task"],
    [CANARY_PRIVATE_LIB, "library-level attempts"],
  ]) {
    const h = await sweep([c], cols);
    check(`A1.db-sweep: the ${what}'s canary is in NO column at all`, h.size === 0, [...h.keys()].join(", "));
  }
  // Non-vacuity: the sweep sees data where plaintext legitimately lives today.
  for (const allowed of ALLOWED_PLAINTEXT_COLUMNS) {
    // intentionally per allowed column: if slice 2 empties the set this loop is a no-op.
    const [t, col] = allowed.split(".");
    const n = await countOf(`SELECT count(*) AS n FROM "${t}" WHERE "${col}"::text ILIKE ANY($1::text[])`, [PRIVATE_CANARIES_PERSISTED_TODAY.map((c) => `%${c}%`)]);
    info(`${allowed} holds ${n} private-canary rows`);
  }
  if (ALLOWED_PLAINTEXT_COLUMNS.has("chat_message.content")) {
    check("A1.db-sweep: the sweep SEES the private user canary in chat_message.content (non-vacuous)", (hits.get("chat_message.content") ?? 0) >= TURNS - 2);
    check("A1.db-sweep: the sweep SEES the private reply canary in chat_message.content (non-vacuous)", (await sweep([CANARY_PRIVATE_REPLY], cols)).get("chat_message.content") >= TURNS - 2);
    for (const [c, what] of [[CANARY_PRIVATE_EDIT, "edit"], [CANARY_PRIVATE_ADDSWIPE, "add-swipe"], [CANARY_PRIVATE_SWIPE, "swipe turn"], [CANARY_PRIVATE_CONT, "continue turn"]]) {
      const h = await sweep([c], cols);
      check(`A1.db-sweep: the sweep SEES the ${what} canary in an allowed column (non-vacuous)`, [...h.keys()].some((k) => ALLOWED_PLAINTEXT_COLUMNS.has(k)), JSON.stringify([...h]));
    }
  }
  const zero = async (label, sql, params) => check(label, (await countOf(sql, params)) === 0, `rows: ${await countOf(sql, params)}`);
  await zero("A1.memory-entities: zero chat_memory_entity rows for the private chat", `SELECT count(*) AS n FROM chat_memory_entity WHERE chat_id = $1`, [privId]);
  await zero("A1.scene-state: zero chat_scene_state rows for the private chat", `SELECT count(*) AS n FROM chat_scene_state WHERE chat_id = $1`, [privId]);
  await zero("A1.vector-memory: zero vector_memory rows for the private chat", `SELECT count(*) AS n FROM vector_memory WHERE collection_id LIKE $1`, [`%${privId}%`]);
  await zero("A1.memory-jobs: zero chat_memory_job rows for the private chat", `SELECT count(*) AS n FROM chat_memory_job WHERE chat_id = $1`, [privId]);
  const [pc] = await q(`SELECT title, summary, summarised_through, extracted_through, vector_indexed_through FROM chat WHERE id = $1`, [privId]);
  check("A1.chat-title: chat.title is empty for the private chat", (pc?.title ?? "") === "", JSON.stringify(pc?.title));
  check("A1.chat-summary: chat.summary is empty for the private chat", (pc?.summary ?? "") === "", JSON.stringify(pc?.summary)?.slice(0, 80));
  check("A1.chat-pointers: summarised/extracted/vector pointers never advanced", Number(pc?.summarised_through) === 0 && Number(pc?.extracted_through) === 0 && Number(pc?.vector_indexed_through) === 0, JSON.stringify(pc));

  // ── B. Control: the normal chat's derived data DID get written ─────────────
  console.log("\nB. Control — the normal chat");
  const normHits = await sweep([CANARY_NORMAL, CANARY_NORMAL_REPLY, CANARY_NORMAL_TITLE, CANARY_NORMAL_NOTE, CANARY_NORMAL_SCENE], cols);
  info(`normal canaries found in: ${[...normHits].map(([k, v]) => `${k}(${v})`).join(", ")}`);
  const [nc] = await q(`SELECT summary FROM chat WHERE id = $1`, [normId]);
  const nVec = await countOf(`SELECT count(*) AS n FROM vector_memory WHERE collection_id LIKE $1`, [`%${normId}%`]);
  const nVecHit = await countOf(`SELECT count(*) AS n FROM vector_memory WHERE collection_id LIKE $1 AND (content ILIKE $2 OR content ILIKE $3)`, [`%${normId}%`, `%${CANARY_NORMAL}%`, `%${CANARY_NORMAL_REPLY}%`]);
  info(`normal chat: summary ${nc?.summary ? `${nc.summary.length} chars` : "empty"}, vector rows ${nVec} (canary rows ${nVecHit}), derived-wait result ${normDerived ? "seen" : "timed out"}`);
  check("B.db: the sweep FINDS the normal canary in chat_message.content", (normHits.get("chat_message.content") ?? 0) >= TURNS);
  // Two SEPARATE controls — summary and vector each proves its own absence-check.
  check("B.summary: the NORMAL chat's chat.summary carries the (fake-summariser) canary — so 'private summary is empty' can fail", (nc?.summary ?? "").includes(CANARY_NORMAL_REPLY), `summary=${nc?.summary ? nc.summary.slice(0, 60) : "empty"}`);
  check("B.vector: the NORMAL chat's vector_memory.content carries its message canary — so 'zero private vector rows' can fail", nVecHit > 0, `vector rows=${nVec}, canary rows=${nVecHit}`);
  // Extraction: a valid fake extraction result makes the extractor write rows.
  const nEnt = await countOf(`SELECT count(*) AS n FROM chat_memory_entity WHERE chat_id = $1 AND origin = 'extracted' AND (name ILIKE $2 OR description ILIKE $2)`, [normId, `%${CANARY_NORMAL_REPLY}%`]);
  const nScn = await countOf(`SELECT count(*) AS n FROM chat_scene_state WHERE chat_id = $1 AND origin = 'extracted' AND scene::text ILIKE $2`, [normId, `%${CANARY_NORMAL_REPLY}%`]);
  check("B.extraction: the NORMAL chat has an EXTRACTED entity row carrying the canary — so 'zero private entities' can fail", nEnt > 0, `${nEnt} rows`);
  check("B.extraction: the NORMAL chat has an EXTRACTED scene-state row carrying the canary — so 'zero private scenes' can fail", nScn > 0, `${nScn} rows`);

  // ── End of run: re-scan every external sink once more (the lib calls and the
  // creation gates ran in-process, after the first scans) ──────────────────────
  console.log("\nEnd of run");
  const lfFinal = JSON.stringify(langfuse.raw.map((r) => r.body));
  check("A2.trace(final): no private canary in any Langfuse ingestion body, including the in-process library calls", found(lfFinal, PRIVATE_CANARIES).length === 0, found(lfFinal, PRIVATE_CANARIES).join());
  check("A3.sentry(final): no private canary in any Sentry envelope", found(sentryNow(), PRIVATE_CANARIES).length === 0, found(sentryNow(), PRIVATE_CANARIES).join());
  check("A3.logs(final): no private canary in stdout/stderr (access-log lines excluded)", found(scrubAccessLog(SERVER_LOG), PRIVATE_CANARIES).length === 0, found(scrubAccessLog(SERVER_LOG), PRIVATE_CANARIES).join());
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
