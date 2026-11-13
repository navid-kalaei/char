// A stand-in BROWSER for the private-chat suites (private-chat-leak-tests.mjs):
// it imports the REAL `src/lib/private-chat/crypto.ts` (pure WebCrypto, runs
// under Node) and does what the chat room does — enrol, wrap a chat key, seal
// every text before it is sent, open it after it is read — over the REAL HTTP
// API. Also: the key-material derivations a test needs to search sinks for raw
// secrets, a streaming byte search, a full-database dump and a row-hash
// snapshot. Run under `--import ./scripts/ts-register.mjs` (the TS loader).
//
// Nothing here is product code: a mistake in it can only make the suite
// wrong, never the product. It deliberately re-derives keys a SECOND way with
// node:crypto (not the module under test) so the key-material sweep has real
// raw bytes to look for.

import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import * as pc from "../../src/lib/private-chat/crypto.ts";
import { isEnvelope } from "../../src/lib/private-chat/envelope.ts";
import { parseRecoveryKey } from "../../src/lib/private-chat/recovery-key.ts";

export { pc, isEnvelope };

const jsonInit = (method, body) => ({
  method,
  headers: { "Content-Type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
async function jsonOf(res) {
  const text = await res.text();
  try {
    return { status: res.status, text, body: JSON.parse(text) };
  } catch {
    return { status: res.status, text, body: null };
  }
}
const enc = encodeURIComponent;
export const PRIVACY_CRYPTO = "/api/privacy/crypto";
const messagesApi = (ref) => `/api/chats/${enc(ref)}/private/messages`;

// ── the user record ─────────────────────────────────────────────────────────
export const getRecord = async (c) => jsonOf(await c.fetch(PRIVACY_CRYPTO));
// PUT / PATCH /api/privacy/crypto are limited to 5 per user per minute (and 30 per day),
// counted BEFORE validation — a refused body costs a slot too. Every write goes through
// this pacer (a sliding 61 s window per client) so a suite can make its many refusals
// without tripping the limiter; `paced:false` is for the one test that WANTS the 429.
const WRITE_LOG = new WeakMap();
const CRYPTO_WRITES_PER_MIN = 5;
async function pacedWrite(c, doIt, paced) {
  const now = () => Date.now();
  const log = (WRITE_LOG.get(c) ?? []).filter((t) => now() - t < 61_000);
  if (paced && log.length >= CRYPTO_WRITES_PER_MIN) await new Promise((r) => setTimeout(r, 61_000 - (now() - log[0]) + 500));
  const fresh = (WRITE_LOG.get(c) ?? []).filter((t) => now() - t < 61_000);
  fresh.push(now());
  WRITE_LOG.set(c, fresh);
  return doIt();
}
export const putRecord = (c, record, { paced = true } = {}) => pacedWrite(c, async () => jsonOf(await c.fetch(PRIVACY_CRYPTO, jsonInit("PUT", record))), paced);
export const patchRecord = (c, rewrap, { paced = true } = {}) => pacedWrite(c, async () => jsonOf(await c.fetch(PRIVACY_CRYPTO, jsonInit("PATCH", rewrap))), paced);

/** Enrol as the browser would: generate everything locally, PUT the record. */
export async function enrolBrowser(c, passphrase) {
  const e = await pc.enrol(passphrase);
  const res = await putRecord(c, e.record);
  return { record: e.record, recoveryKey: e.recoveryKey, masterKey: e.masterKey, passphrase, res };
}
/** What the server holds for this user, as the unlock screen would fetch it. */
export async function fetchRecord(c) {
  const r = await getRecord(c);
  if (!r.body?.enrolled) throw new Error(`fetchRecord: not enrolled (${r.status} ${r.text.slice(0, 80)})`);
  const { enrolled: _e, ...record } = r.body;
  return record;
}

// ── chats ───────────────────────────────────────────────────────────────────
/** POST {action:"new", private:true, wrappedDek} as the browser does. */
export async function createPrivateChat(c, charRef, masterKey, extra = {}, reuseKey = null) {
  // `reuseKey` ({ wrappedDek, dek }) makes a second chat that SHARES a chat key —
  // only for the AAD test (a ciphertext moved between chats must fail on the
  // chatRef alone, not on a different key).
  const { wrappedDek, dek } = reuseKey ?? (await pc.createChatKey(masterKey));
  const res = await jsonOf(await c.fetch(`/api/characters/${enc(charRef)}/chats`, jsonInit("POST", { action: "new", private: true, wrappedDek, ...extra })));
  const ref = res.body?.chat?.id;
  return { res, ref, dek, wrappedDek, seed: res.body?.seed, masterKey, convo: [] };
}
export const msgBinding = (chat, messageId) => ({ chatRef: chat.ref, kind: "message", messageId });
export const titleBinding = (chat) => ({ chatRef: chat.ref, kind: "title" });
export const noteBinding = (chat) => ({ chatRef: chat.ref, kind: "note" });

/**
 * Seal + store messages. Each `m` is `{ role, text, swipes?: string[], swipeId?, id? }`.
 * On a 201 the plaintext is appended to `chat.convo` (the browser's own copy,
 * which a later turn sends as the transcript). Returns the HTTP result.
 */
export async function storeMessages(c, chat, msgs) {
  const out = [];
  for (const m of msgs) {
    const id = m.id ?? crypto.randomUUID();
    const content = await pc.sealText(chat.dek, msgBinding(chat, id), m.text);
    const o = { id, role: m.role, content };
    if (m.swipes) {
      o.swipes = await Promise.all(m.swipes.map((s) => pc.sealText(chat.dek, msgBinding(chat, id), s)));
      o.swipeId = m.swipeId ?? 0;
      o.content = o.swipes[o.swipeId];
    }
    out.push({ plain: m, wire: o });
  }
  const res = await jsonOf(await c.fetch(messagesApi(chat.ref), jsonInit("POST", { messages: out.map((o) => o.wire) })));
  if (res.status === 201) {
    for (const o of out) chat.convo.push({ id: o.wire.id, role: o.plain.role, text: o.plain.text, swipes: o.plain.swipes, swipeId: o.plain.swipeId });
  }
  return res;
}
/** Seal one text bound to an existing message id (edits, swipes). */
export const sealFor = (chat, messageId, text) => pc.sealText(chat.dek, msgBinding(chat, messageId), text);

/** Fresh-key read of a chat as the unlock screen would: record → passphrase →
 *  master key → chat key → every text opened. Throws on any failure. */
export async function readAndOpen(c, chatRef, passphraseOrKey) {
  const record = await fetchRecord(c);
  const master =
    "recoveryKey" in passphraseOrKey ? await pc.unlockWithRecoveryKey(record, passphraseOrKey.recoveryKey) : await pc.unlockWithPassphrase(record, passphraseOrKey.passphrase);
  const got = await jsonOf(await c.fetch(`/api/chats/${enc(chatRef)}`));
  const wire = got.body?.chat;
  if (!wire?.wrappedDek) throw new Error(`readAndOpen: no wrappedDek (${got.status})`);
  const chat = { ref: chatRef };
  const dek = await pc.openChatKey(master, wire.wrappedDek);
  const messages = [];
  for (const m of wire.messages) {
    const b = msgBinding(chat, m.id);
    const text = await pc.openText(dek, b, m.content);
    const swipes = m.swipes ? await Promise.all(m.swipes.map((s) => pc.openText(dek, b, s))) : undefined;
    messages.push({ id: m.id, role: m.role, text, swipes, swipeId: m.swipe_id, rawContent: m.content, rawSwipes: m.swipes });
  }
  const title = wire.title ? await pc.openText(dek, titleBinding(chat), wire.title) : "";
  const note = wire.authorsNote ? await pc.openText(dek, noteBinding(chat), wire.authorsNote) : "";
  return { wire, messages, title, note, dek, master };
}

// ── raw key material, derived a SECOND way with node:crypto ─────────────────
const b64 = (b) => Buffer.from(b).toString("base64");
const ENV_PREFIX = "enc:v2:";
function parts(env) {
  const b = Buffer.from(env.slice(ENV_PREFIX.length), "base64");
  return { iv: b.subarray(1, 13), tag: b.subarray(13, 29), ct: b.subarray(29) };
}
/** AES-256-GCM open of an `enc:v2:` envelope with a raw key + AAD parts. */
function openRaw(key, env, aadParts) {
  const { iv, tag, ct } = parts(env);
  const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
  d.setAAD(Buffer.from(pc.encodeParts(aadParts)));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}
const hkdf = (ikm, info) => Buffer.from(crypto.hkdfSync("sha256", ikm, Buffer.alloc(0), info, 32));
/** Every raw secret a record + passphrase + recovery key imply. */
export function deriveRawKeys({ record, passphrase, recoveryKey, wrappedDeks = [] }) {
  const stretched = crypto.pbkdf2Sync(Buffer.from(passphrase.normalize("NFC")), Buffer.from(record.salt, "base64"), record.kdfParams.iterations, 32, "sha256");
  const kek = hkdf(stretched, "char/kek/v1");
  const rbytes = Buffer.from(parseRecoveryKey(recoveryKey));
  const rkek = hkdf(rbytes, "char/recovery-kek/v1");
  const master = openRaw(kek, record.wrappedMasterKey, ["char/wrap/master-key/v1"]);
  const masterViaRecovery = openRaw(rkek, record.recoveryWrappedMasterKey, ["char/wrap/master-key/v1"]);
  const deks = wrappedDeks.map((w) => openRaw(master, w, ["char/wrap/chat-key/v1"]));
  return { stretched, kek, rbytes, rkek, master, masterViaRecovery, deks };
}
/** Search needles for one raw key: base64, base64url, hex (what a bytea dump shows). */
export function needlesForBytes(label, buf) {
  return [
    { label: `${label}:base64`, value: b64(buf) },
    { label: `${label}:base64url`, value: b64(buf).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") },
    { label: `${label}:hex`, value: Buffer.from(buf).toString("hex") },
  ];
}

// ── streaming byte search ───────────────────────────────────────────────────
/** Which needle labels occur in an async iterable of Buffers (overlap-safe). */
export async function searchStream(iter, needles) {
  const bufs = needles.map((n) => ({ label: n.label, buf: Buffer.from(n.value) }));
  const keep = Math.max(1, ...bufs.map((n) => n.buf.length)) - 1;
  const found = new Set();
  let tail = Buffer.alloc(0);
  let bytes = 0;
  for await (const chunk of iter) {
    const hay = Buffer.concat([tail, chunk]);
    bytes += chunk.length;
    for (const n of bufs) if (!found.has(n.label) && hay.includes(n.buf)) found.add(n.label);
    tail = hay.subarray(Math.max(0, hay.length - keep));
  }
  return { found, bytes };
}

// ── whole-database dump ─────────────────────────────────────────────────────
function dbParts(url) {
  const u = new URL(url);
  return { user: decodeURIComponent(u.username), db: u.pathname.slice(1), host: u.hostname, port: u.port || "5432" };
}
/** Which dump tool is usable: pg_dump on PATH, or `docker exec char-postgres`. */
export function pickDumper(databaseUrl, container = process.env.PRIVLEAK_PG_CONTAINER ?? "char-postgres") {
  const { user, db } = dbParts(databaseUrl);
  if (spawnSync("pg_dump", ["--version"]).status === 0) {
    return { method: "pg_dump (PATH)", run: () => spawn("pg_dump", ["--data-only", databaseUrl], { stdio: ["ignore", "pipe", "pipe"] }) };
  }
  if (spawnSync("docker", ["exec", container, "pg_dump", "--version"]).status === 0) {
    return { method: `docker exec ${container} pg_dump --data-only`, run: () => spawn("docker", ["exec", container, "pg_dump", "-U", user, "-d", db, "--data-only"], { stdio: ["ignore", "pipe", "pipe"] }) };
  }
  return null;
}
/** Stream a `pg_dump --data-only` and search it. Throws if pg_dump exits non-zero. */
export async function searchPgDump(dumper, needles) {
  const child = dumper.run();
  let err = "";
  child.stderr.on("data", (b) => (err += b));
  const exit = new Promise((resolve) => child.on("close", resolve));
  const r = await searchStream(child.stdout, needles);
  const code = await exit;
  if (code !== 0) throw new Error(`pg_dump exited ${code}: ${err.slice(0, 300)}`);
  return r;
}
/** Fallback when no pg_dump exists: every row of every base table as JSON
 *  (bytea comes out as `\x…` hex, jsonb/arrays as text), paged. */
export async function searchRowsAsJson(pool, needles) {
  const tables = (await pool.query(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1`)).rows.map((r) => r.t);
  async function* gen() {
    for (const t of tables) {
      for (let off = 0; ; off += 2000) {
        const { rows } = await pool.query(`SELECT row_to_json(x)::text AS j FROM (SELECT * FROM "${t}" ORDER BY ctid LIMIT 2000 OFFSET $1) x`, [off]);
        if (!rows.length) break;
        yield Buffer.from(rows.map((r) => r.j).join("\n"));
      }
    }
  }
  return { ...(await searchStream(gen(), needles)), tables: tables.length };
}

// ── row-hash snapshot (which rows of which tables changed) ──────────────────
/** table → (md5 of the row's text → multiplicity). */
export async function snapshotRows(pool) {
  const tables = (await pool.query(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1`)).rows.map((r) => r.t);
  const snap = new Map();
  for (const t of tables) {
    const { rows } = await pool.query(`SELECT md5(x::text) AS h, count(*)::int AS n FROM "${t}" x GROUP BY 1`);
    snap.set(t, new Map(rows.map((r) => [r.h, r.n])));
  }
  return snap;
}
/** Per table: { added, removed } row counts between two snapshots. Only tables that differ. */
export function diffSnapshots(a, b) {
  const out = {};
  for (const t of new Set([...a.keys(), ...b.keys()])) {
    const ma = a.get(t) ?? new Map();
    const mb = b.get(t) ?? new Map();
    let added = 0;
    let removed = 0;
    for (const [h, n] of mb) added += Math.max(0, n - (ma.get(h) ?? 0));
    for (const [h, n] of ma) removed += Math.max(0, n - (mb.get(h) ?? 0));
    if (added || removed) out[t] = { added, removed };
  }
  return out;
}
