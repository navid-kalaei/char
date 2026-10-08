// Regression tests for chat publishing (community slice 4a) over the real
// HTTP stack:
//
//   - the publish route's gates in order: 401 no-cookie, 403 unverified email,
//     400 bad body, 404 foreign/absent chat (cross-user isolation);
//   - the B1 character gate: character not in the live catalog → 422; the
//     COMBINED door (`publishCharacter`): the cheap chat gates refuse BEFORE the
//     character goes public, a §10.2 avatar miss is 422 character_publish_failed
//     with nothing written, a generated avatar publishes both in ONE request,
//     and a foreign chat is the same 404 with the character untouched;
//   - the persona is OPTIONAL (2026-09-18): no persona / an unpublished persona
//     both publish, with a NULL pin and the frozen `speaker_name` (account
//     first name / persona name / the generic label when anonymous — an
//     anonymous story never carries the account name);
//   - TRANSCRIPT FREEZE: visible messages only (hidden excluded, non-selected
//     swipe text nowhere), {{char}}/{{user}} macros rendered, dense 1-based
//     public seqs — and editing/hiding/appending on the SOURCE after publish
//     leaks nothing;
//   - the §10.1 publish screen, CHUNKED: a refuse/flag marker in the LAST
//     message of a many-chunk transcript still refuses/flags (proves later
//     chunks are screened), screen error → 503 fail-closed, flag stored on the
//     row; title/description edits re-screen and can only WORSEN the verdict;
//     the SCREEN BUDGET fails fast (422 transcript_too_long, zero rows, owner
//     alert) past MAX_SCREEN_CHUNKS and for a single over-cap message;
//   - anonymity (decision 1): anonymous stories show "Anonymous", never the
//     handle; the persona chip is an UNLINKED snapshot; the story is absent
//     from the publisher's profile AND the persona page's shelf; the owner's
//     chat list flags it "anon";
//   - /s/[id]/[[...slug]]: canonical 308s, rename moves the canonical, the 404
//     family, crawlability + adult self-labels, per-message reaction targets
//     (`publicId:seq`) + report kinds chat/chat_message, and the auth.md §13
//     gate matrix across all seven states;
//   - tombstones: "Delete story" (author), deleting the private chat (author,
//     via the deleteChat hook), account deletion (account) — message rows
//     survive, reaction/report targets go 404, republish → 409 forever.
//
//   npm run test:chat-publish
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR with
// CHAR_FAKE_INFERENCE (the publish screen derives verdicts from content
// markers — no model call) and raised publish-rate knobs. Set CHAR_BASE=<url>
// to run against a running server. REQUIRES DATABASE_URL (seeding + row
// assertions; chats/messages are seeded at the row level — the publish path
// under test starts at POST /api/community/chats).

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { seedLineage, shortIdSql } from "./lib/test-ids.mjs";

// 3192: the first port NOT claimed by another suite (3193 social, 3194 persona,
// 3195 chat-import, 3196 onboarding, 3197 profile/billing, 3198 images/2FA,
// 3199 e2e). A foreign server on the port would "pass" waitForServer with the
// wrong env — the pre-boot guard below aborts loudly instead.
const PORT = Number(process.env.CHATPUB_PORT ?? 3192);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";

const PUBLISHER_EMAIL = `chatpub-${RUN}-pub@local.dev`;
const OTHER_EMAIL = `chatpub-${RUN}-other@local.dev`;
const UNVERIFIED_EMAIL = `chatpub-${RUN}-unverified@local.dev`;
const NOPERSONA_EMAIL = `chatpub-${RUN}-nopersona@local.dev`;
const UNPUB_EMAIL = `chatpub-${RUN}-unpub@local.dev`;
const FRESH_EMAIL = `chatpub-${RUN}-fresh@local.dev`;
const NOHANDLE_EMAIL = `chatpub-${RUN}-nohandle@local.dev`;
const MINOR_EMAIL = `chatpub-${RUN}-minor@local.dev`;
const ADMIN_EMAIL = `chatpub-${RUN}-admin@local.dev`;
const ADMIN2_EMAIL = `chatpub-${RUN}-admin2@local.dev`;
const DOOMED_EMAIL = `chatpub-${RUN}-doomed@local.dev`;
const SCREENOFF_EMAIL = `chatpub-${RUN}-screenoff@local.dev`;
const PUBLISHER_HANDLE = `cp${RUN}`;
const OTHER_HANDLE = `cp${RUN}o`;
const UNVERIFIED_HANDLE = `cp${RUN}u`;
const NOPERSONA_HANDLE = `cp${RUN}n`;
const UNPUB_HANDLE = `cp${RUN}q`;
const MINOR_HANDLE = `cp${RUN}m`;
const ADMIN_HANDLE = `cp${RUN}a`;
const ADMIN2_HANDLE = `cp${RUN}b`;
const DOOMED_HANDLE = `cp${RUN}d`;
const SCREENOFF_HANDLE = `cp${RUN}s`;

const CHAR_NAME = `Aoi Rooftop ${RUN}`;
const PERSONA_NAME = `Night Owl ${RUN}`;
const TITLE_A = `Rooftop at 3am ${RUN}`;
const SLUG_A = `rooftop-at-3am-${RUN}`;
const TITLE_A2 = `Rooftop at 4am ${RUN}`;
const SLUG_A2 = `rooftop-at-4am-${RUN}`;
const DESC_A = `A quiet late-night talk ${RUN}.`;

function minorBirthdate() {
  const d = new Date();
  return `${d.getUTCFullYear() - 10}-01-01`;
}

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

function client(initial = "") {
  let cookie = initial;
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

const json = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

// ── TOTP (RFC 6238) — for the admin+2FA gate-matrix state ─────────────────────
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

function totp(secretB32, { digits = 6, period = 30, t = Date.now() } = {}) {
  const key = base32Decode(secretB32);
  let counter = Math.floor(t / 1000 / period);
  const buf = Buffer.alloc(8);
  for (let i = 7; i >= 0; i--) {
    buf[i] = counter & 0xff;
    counter = Math.floor(counter / 256);
  }
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const off = hmac[hmac.length - 1] & 0xf;
  const bin =
    ((hmac[off] & 0x7f) << 24) |
    ((hmac[off + 1] & 0xff) << 16) |
    ((hmac[off + 2] & 0xff) << 8) |
    (hmac[off + 3] & 0xff);
  return String(bin % 10 ** digits).padStart(digits, "0");
}

function parseTotpUri(uri) {
  const u = new URL(uri);
  return {
    secret: u.searchParams.get("secret"),
    digits: Number(u.searchParams.get("digits") || 6),
    period: Number(u.searchParams.get("period") || 30),
  };
}

async function waitForServer(timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function bootServer(extraEnv = {}) {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-chatpub)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-chatpub",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      // The publish screen's fake seam (verdicts from content markers, no model
      // call) — same containment posture as every CHAR_FAKE_* flag.
      CHAR_FAKE_INFERENCE: "prompt=1;completion=1;cost=0;reply=test",
      // Moderation config is MANDATORY (lib/moderation-config.ts) and the boot
      // gate refuses a server without it. Phase 1's posture is stated here
      // rather than inherited from .env.local, so this suite proves the ON path
      // whatever the developer's local config says; phase 2 overrides it.
      CHAR_PUBLISH_SCREEN: "on",
      CHAR_IMAGE_SCREEN: "on",
      CHAR_CARD_SCREEN: "on",
      CHAR_CSAM_SCREEN: "on",
      CHAR_CSAM_PROVIDER: "fake",
      CHAR_QUARANTINE_KEY: "Y2hhci1jaS1xdWFyYW50aW5lLWtleS1ub3QtcmVhbCE=",
      CHAR_MODERATION_POLICY: "config/moderation-policy.yaml",
      CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS: "12",
      // The suite publishes faster than any human; the 429 path is asserted at
      // the shared-limiter level (rate-limit tests), not over HTTP here.
      CHAR_CHAT_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHAT_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_PERSONA_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_PERSONA_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_REACT_RATE_PER_MIN: "1000",
      CHAR_REACT_RATE_PER_DAY: "100000",
      CHAR_REPORT_RATE_PER_MIN: "1000",
      CHAR_REPORT_RATE_PER_DAY: "10000",
      // Phase 2 reboots with CHAR_PUBLISH_SCREEN=off (see runScreenOff).
      ...extraEnv,
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

// Ids collected DURING the run: the doomed user self-deletes mid-suite, so an
// email sweep at cleanup time can no longer resolve its id (rule 1 of
// scripts/lib/test-cleanup.mjs); publicIds reach the chat_message-target
// reactions (`publicId:seq`).
const createdUserIds = [];
const createdPublicIds = [];

async function cleanup() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs); lineageIdLike reaches
    // the catalog fixtures owned by the fake 'chatpub-admin' user.
    await wipeTestFootprint(pool, {
      emailLike: `chatpub-${RUN}%@local.dev`,
      ids: createdUserIds,
      publicIds: createdPublicIds,
      cardIdLike: `chatpub${RUN}%`,
      lineageIdLike: `chatpub-${RUN}%`,
      avatarHashLike: `cab${RUN}%`,
    });
  } finally {
    await pool.end().catch(() => {});
  }
}

function redirectsTo(res, target) {
  return res.status === 307 && (res.headers.get("location") ?? "").startsWith(target);
}

async function makeUser(pool, email, name, { handle = null, verified = true } = {}) {
  const c = client();
  const su = await c.fetch("/api/auth/sign-up/email", json({ email, password: PASSWORD, name }));
  if (su.status !== 200) throw new Error(`sign-up failed for ${email}: ${su.status}`);
  const uidRow = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
  if (uidRow.rows[0]?.id) createdUserIds.push(uidRow.rows[0].id);
  const ob = await c.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "female" }));
  if (ob.status >= 300) throw new Error(`onboarding failed for ${email}: ${ob.status}`);
  if (handle) {
    const cl = await c.fetch("/api/community/handle", json({ handle }));
    if (cl.status !== 200) throw new Error(`handle claim failed for ${email}: ${cl.status}`);
  }
  if (verified) await pool.query(`UPDATE "user" SET "emailVerified" = true WHERE email = $1`, [email]);
  return c;
}

async function createPersona(c, name, description) {
  const res = await c.fetch("/api/personas", json({ name, description }));
  const body = await res.json().catch(() => ({}));
  if (!body.persona?.id) throw new Error(`persona create failed: ${res.status}`);
  return body.persona;
}

async function publishPersona(c, personaRef) {
  const res = await c.fetch("/api/community/personas", json({ personaRef }));
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200) throw new Error(`persona publish failed: ${res.status}`);
  if (body?.publicId) createdPublicIds.push(body.publicId);
  return body; // { publicId, seq, url }
}

/** Seed a content-addressed card + (optionally) its live catalog entry — the
 *  B1 character gate's subject. Row-level: catalog publishing is admin
 *  tooling, out of scope here. */
/** 12 chars from the short-id alphabet — what `isPublicId()` accepts. */
function fakePublicId() {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  let id = "";
  for (let i = 0; i < 12; i++) id += alphabet[crypto.randomInt(alphabet.length)];
  return id;
}

async function seedCharacter(pool, { name, inCatalog = true, tag }) {
  const cardId = `chatpub${RUN}${tag}`;
  await pool.query(
    `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1, $2, NULL, $3)`,
    [cardId, JSON.stringify({ name, spec: "chara_card_v3" }), Date.now()],
  );
  let catalogId = null;
  if (inCatalog) {
    // A REAL-format public id (12 chars, the short-id alphabet): the character
    // shelf and rail queries guard on `isPublicId()` in-process, so a synthetic
    // `cat<epoch>` id would make them return [] and the page checks would test
    // an empty shelf. Cleanup reaches these rows via `lineageIdLike`, not the
    // public id, so the format is free to be honest.
    catalogId = fakePublicId();
    await pool.query(
      `INSERT INTO published_character
         (public_id, card_id, source_user_id, source_lineage_id, tags_override, archived_at, published_at, current_seq)
       VALUES ($1, $2, 'chatpub-admin', $3, NULL, NULL, $4, 1)`,
      [catalogId, cardId, `chatpub-${RUN}-lin-${tag}`, Date.now()],
    );
    // Slice 5a: a published character IS its version rows — `published_character`
    // alone is an incomplete state the app never produces (every publish appends a
    // version, and migration 0032 backfilled seq 1 onto the whole legacy catalog).
    // The B1 gate joins the version table, so seeding without this row would test
    // a shape that cannot exist.
    await pool.query(
      `INSERT INTO published_character_version (public_id, seq, card_id, screen_verdict, published_at)
       VALUES ($1, 1, $2, NULL, $3)`,
      [catalogId, cardId, Date.now()],
    );
  }
  return { cardId, catalogId };
}

/** Give a seeded card a platform-GENERATED avatar owned by `uid` — what the
 *  §10.2 provenance gate inside the combined character publish looks for
 *  (the character-publish suite's fixture, in this suite's id namespace). */
async function seedGeneratedAvatar(pool, uid, lineageId, cardId, tag) {
  // `getAvatar` only serves a 64-hex hash (path-safe by construction), so the
  // fixture hash is hex with a recognisable prefix — `tag` must be hex too.
  const hash = `cab${RUN}${tag}`.padEnd(64, "0");
  const now = Date.now();
  await pool.query(
    `INSERT INTO character_avatar (hash, bytes, created_at) VALUES ($1, $2, $3) ON CONFLICT (hash) DO NOTHING`,
    [hash, Buffer.from(`fake-png-${tag}`), now],
  );
  await pool.query(`UPDATE character_card SET avatar_hash = $2 WHERE card_id = $1`, [cardId, hash]);
  await pool.query(
    `INSERT INTO generated_image
       (id, short_id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, negative,
        params, explicit, screen_verdict, screen_reason, created_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, NULL, $4, 'realistic', 'seeded', NULL, '{}'::jsonb, false, 'allow', NULL, $5)`,
    [crypto.randomUUID(), uid, lineageId, hash, now],
  );
  return hash;
}

/** Seed a private chat + messages at the row level (the publish path under
 *  test starts at the API; chat creation itself is other suites' subject).
 *  Message spec: { role, content, hidden?, swipes?, swipeId? } — `content`
 *  must equal `swipes[swipeId]` (the chats.ts invariant this suite relies on). */
async function seedChat(pool, userId, cardId, messages, { title = "" } = {}) {
  const chatId = crypto.randomUUID();
  const now = Date.now();
  // `lineage_id` is NOT NULL since migration 0061 and carries no FK, but a
  // REAL lineage row is still required: `/chats` translates lineage uuid →
  // humane character ref (§10 A2) and drops a chat it cannot address, so a
  // synthetic identity would make the owner's own list render empty. The id
  // prefix matches this suite's `lineageIdLike` cleanup filter.
  // Through the shared helper: it also seeds the CARD, which
  // `character_lineage.current_card_id` and `chat.character_id` both FK since
  // 0066. The id prefix keeps matching this suite's `lineageIdLike` cleanup.
  const lineageId = await seedLineage(pool, userId, `chatpub-${RUN}-${cardId}`, cardId);
  await pool.query(
    `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, created_at, updated_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, $4, $5, $6, $6)`,
    [chatId, userId, cardId, lineageId, title, now],
  );
  for (let seq = 0; seq < messages.length; seq++) {
    const m = messages[seq];
    const mid = crypto.randomUUID();
    await pool.query(
      `INSERT INTO chat_message (id, chat_id, seq, role, content, at, hidden, swipe_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [mid, chatId, seq, m.role, m.content, now + seq, m.hidden ?? false, m.swipes ? (m.swipeId ?? 0) : null],
    );
    if (m.swipes) {
      for (let i = 0; i < m.swipes.length; i++) {
        await pool.query(`INSERT INTO message_swipe (message_id, idx, content) VALUES ($1, $2, $3)`, [
          mid,
          i,
          m.swipes[i],
        ]);
      }
    }
  }
  return chatId;
}

async function publishChat(c, body) {
  const res = await c.fetch("/api/community/chats", json(body));
  const out = { status: res.status, body: await res.json().catch(() => ({})) };
  if (out.body?.publicId) createdPublicIds.push(out.body.publicId);
  return out;
}

async function run(pool) {
  console.log(`\nChat publishing (slice 4a) → ${BASE}\n`);

  // ── Accounts ───────────────────────────────────────────────────────────────
  const publisher = await makeUser(pool, PUBLISHER_EMAIL, "Yuki Chattest", { handle: PUBLISHER_HANDLE });
  const other = await makeUser(pool, OTHER_EMAIL, "Other O", { handle: OTHER_HANDLE });
  const unverified = await makeUser(pool, UNVERIFIED_EMAIL, "Unverified U", {
    handle: UNVERIFIED_HANDLE,
    verified: false,
  });
  const noPersona = await makeUser(pool, NOPERSONA_EMAIL, "NoPersona N", { handle: NOPERSONA_HANDLE });
  const unpub = await makeUser(pool, UNPUB_EMAIL, "Unpub Q", { handle: UNPUB_HANDLE });
  const fresh = client(); // signed up, no demographics
  await fresh.fetch("/api/auth/sign-up/email", json({ email: FRESH_EMAIL, password: PASSWORD, name: "Fresh F" }));
  const noHandle = client(); // demographics done, handle still NULL
  await noHandle.fetch("/api/auth/sign-up/email", json({ email: NOHANDLE_EMAIL, password: PASSWORD, name: "NoHandle N" }));
  await noHandle.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "male" }));

  const idOf = async (email) =>
    (await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email])).rows[0]?.id;
  const publisherId = await idOf(PUBLISHER_EMAIL);
  const otherId = await idOf(OTHER_EMAIL);
  const unverifiedId = await idOf(UNVERIFIED_EMAIL);
  const noPersonaId = await idOf(NOPERSONA_EMAIL);
  const unpubId = await idOf(UNPUB_EMAIL);
  if (!publisherId || !otherId) throw new Error("seeded users not found");

  // Personas: publisher + other publish theirs; unpub keeps theirs private.
  const personaPub = await createPersona(publisher, PERSONA_NAME, `Persona of ${RUN}`);
  const personaPublic = await publishPersona(publisher, personaPub.id);
  const personaOther = await createPersona(other, `Other Owl ${RUN}`, "other persona");
  await publishPersona(other, personaOther.id);
  const personaUnpub = await createPersona(unpub, `Private Owl ${RUN}`, "never published");
  const personaUnverified = await createPersona(unverified, `Unv Owl ${RUN}`, "unverified persona");
  void personaUnpub;
  void personaUnverified;

  // Characters: one live in the catalog, one not.
  const pubChar = await seedCharacter(pool, { name: CHAR_NAME, tag: "main" });
  const privChar = await seedCharacter(pool, { name: `Private Char ${RUN}`, inCatalog: false, tag: "priv" });

  // The main chat: greeting + macros + a hidden message + a swiped message.
  const SECRET_HIDDEN = `SECRET-HIDDEN-${RUN}`;
  const SECRET_SWIPE = `SECRET-SWIPE-${RUN}`;
  const chatA = await seedChat(pool, publisherId, pubChar.cardId, [
    { role: "character", content: `Hello {{user}}, I am {{char}}.` },
    { role: "user", content: `Hey {{char}}, nice roof.` },
    { role: "character", content: SECRET_HIDDEN, hidden: true },
    {
      role: "character",
      content: `Picked swipe ${RUN}.`,
      swipes: [SECRET_SWIPE, `Picked swipe ${RUN}.`],
      swipeId: 1,
    },
    { role: "user", content: `Let's watch the sunrise.` },
  ], { title: TITLE_A });

  // ── Route gates ────────────────────────────────────────────────────────────
  const anonReq = await client().fetch("/api/community/chats", json({ chatId: chatA, title: TITLE_A }));
  check("🔒 unauthenticated publish → 401", anonReq.status === 401, `status ${anonReq.status}`);

  const unverChat = await seedChat(pool, unverifiedId, pubChar.cardId, [
    { role: "character", content: "hi" },
  ]);
  const unver = await publishChat(unverified, { chatId: unverChat, title: "Unverified try" });
  check(
    "🔒 unverified email → 403 email_unverified",
    unver.status === 403 && unver.body.code === "email_unverified",
    `status ${unver.status} code ${unver.body.code}`,
  );

  const badBody = await publishChat(publisher, { chatId: chatA, title: "" });
  check("🔒 empty title → 400", badBody.status === 400, `status ${badBody.status}`);
  const noChat = await publishChat(publisher, { title: TITLE_A });
  check("🔒 missing chatId → 400", noChat.status === 400, `status ${noChat.status}`);

  const foreign = await publishChat(other, { chatId: chatA, title: "not mine" });
  check("🔒 cross-user publish of another's chat → 404", foreign.status === 404, `status ${foreign.status}`);

  // ── B1 gates ───────────────────────────────────────────────────────────────
  const privChat = await seedChat(pool, publisherId, privChar.cardId, [
    { role: "character", content: "hi" },
  ]);
  const notPublic = await publishChat(publisher, { chatId: privChat, title: "Private char" });
  check(
    "🔒 character not in catalog → 422 character_not_public",
    notPublic.status === 422 && notPublic.body.code === "character_not_public",
    `status ${notPublic.status} code ${notPublic.body.code}`,
  );

  // ── Persona is OPTIONAL (2026-09-18) ───────────────────────────────────────
  // No persona: publishes, pins nothing, freezes the account's FIRST name as
  // the speaker (the room's own resolveUserName) — never the literal "User".
  const noPersonaChat = await seedChat(pool, noPersonaId, pubChar.cardId, [
    { role: "character", content: "Hello {{user}}, welcome." },
  ]);
  const noPersonaTry = await publishChat(noPersona, { chatId: noPersonaChat, title: `No persona ${RUN}` });
  check("no active persona → 200 (not a prerequisite)", noPersonaTry.status === 200, `status ${noPersonaTry.status} ${JSON.stringify(noPersonaTry.body)}`);
  {
    const row = (await pool.query(`SELECT persona_public_id, persona_version_seq, speaker_name FROM published_chat WHERE public_id = $1`, [noPersonaTry.body.publicId])).rows[0];
    check(
      "no persona: NULL pin, speaker_name = account first name",
      row?.persona_public_id === null && row?.persona_version_seq === null && row?.speaker_name === "NoPersona",
      JSON.stringify(row),
    );
    const html = noPersonaTry.body.url ? await fetch(`${BASE}${noPersonaTry.body.url}`).then((r) => r.text()) : "";
    check("no persona: {{user}} rendered with the frozen speaker on the page", html.includes("Hello NoPersona, welcome."), "macro not rendered");
    check("no persona: chip is a plain snapshot — no /p link on the page", !/href="\/p\//.test(html.split("More stories with")[0] ?? html));
  }

  // No persona + ANONYMOUS: the generic label — the account name is exactly
  // what anonymity hides, so it must not be frozen into the story.
  const noPersonaAnonChat = await seedChat(pool, noPersonaId, pubChar.cardId, [
    { role: "character", content: "Hi there {{user}}." },
  ]);
  const noPersonaAnon = await publishChat(noPersona, { chatId: noPersonaAnonChat, title: `Anon no persona ${RUN}`, anonymous: true });
  check("no persona + anonymous → 200", noPersonaAnon.status === 200, `status ${noPersonaAnon.status}`);
  {
    const row = (await pool.query(`SELECT speaker_name FROM published_chat WHERE public_id = $1`, [noPersonaAnon.body.publicId])).rows[0];
    check("🔒 anonymous + no persona: speaker_name is the generic label, not the account name", row?.speaker_name === "You", JSON.stringify(row));
    const html = noPersonaAnon.body.url ? await fetch(`${BASE}${noPersonaAnon.body.url}`).then((r) => r.text()) : "";
    const above = html.split("More stories with")[0] ?? html;
    check("🔒 anonymous + no persona: page carries neither the account name nor the handle", !above.includes("NoPersona") && !above.includes(`@${NOPERSONA_HANDLE}`));
    check("anonymous + no persona: {{user}} rendered as the generic label", html.includes("Hi there You."), "macro not rendered");
  }

  // Unpublished persona: publishes too — the persona NAMES the speaker but
  // has no public page to pin, so the chip is an unlinked snapshot.
  const unpubChat = await seedChat(pool, unpubId, pubChar.cardId, [
    { role: "character", content: "hi {{user}}" },
  ]);
  const unpubTry = await publishChat(unpub, { chatId: unpubChat, title: `Unpublished persona ${RUN}` });
  check("active persona unpublished → 200 (not a prerequisite)", unpubTry.status === 200, `status ${unpubTry.status} ${JSON.stringify(unpubTry.body)}`);
  {
    const row = (await pool.query(`SELECT persona_public_id, speaker_name FROM published_chat WHERE public_id = $1`, [unpubTry.body.publicId])).rows[0];
    check("unpublished persona: NULL pin, speaker_name = persona name", row?.persona_public_id === null && row?.speaker_name === `Private Owl ${RUN}`, JSON.stringify(row));
    const html = unpubTry.body.url ? await fetch(`${BASE}${unpubTry.body.url}`).then((r) => r.text()) : "";
    check("unpublished persona: name shown, no /p link", html.includes(`Private Owl ${RUN}`) && !/href="\/p\//.test(html.split("More stories with")[0] ?? html));
  }

  // ── The combined door: publish the character in the SAME request ───────────
  const privLineage = `chatpub-${RUN}-${privChar.cardId}`;
  const charStillPrivate = async () =>
    (await pool.query(`SELECT 1 FROM published_character WHERE source_lineage_id = $1`, [privLineage])).rowCount === 0;

  // Cross-user: another user's chat is the same 404, and the character is untouched.
  const foreignCombined = await publishChat(other, { chatId: privChat, title: "not mine", publishCharacter: { allowImageGeneration: true } });
  check("🔒 cross-user combined publish → 404, character untouched", foreignCombined.status === 404 && (await charStillPrivate()), `status ${foreignCombined.status}`);

  // The cheap chat gates run FIRST: an all-hidden chat refuses before the
  // character is made public for nothing.
  const emptyPrivChat = await seedChat(pool, publisherId, privChar.cardId, [
    { role: "character", content: "hidden", hidden: true },
  ]);
  const emptyCombined = await publishChat(publisher, { chatId: emptyPrivChat, title: "Empty", publishCharacter: { allowImageGeneration: true } });
  check(
    "🔒 combined: empty chat → 422 empty_chat and the character stays private (ordering)",
    emptyCombined.status === 422 && emptyCombined.body.code === "empty_chat" && (await charStillPrivate()),
    `status ${emptyCombined.status} code ${emptyCombined.body.code}`,
  );

  // §10.2: no generated avatar → the character half refuses, nothing is written.
  const noAvatarCombined = await publishChat(publisher, { chatId: privChat, title: "Private char", publishCharacter: { allowImageGeneration: true } });
  check(
    "🔒 combined: no generated avatar → 422 character_publish_failed / avatar_not_generated, nothing written",
    noAvatarCombined.status === 422 &&
      noAvatarCombined.body.code === "character_publish_failed" &&
      noAvatarCombined.body.inner === "avatar_not_generated" &&
      (await charStillPrivate()) &&
      (await pool.query(`SELECT 1 FROM published_chat WHERE source_chat_id = $1`, [privChat])).rowCount === 0,
    `status ${noAvatarCombined.status} ${JSON.stringify(noAvatarCombined.body)}`,
  );

  // With a generated avatar: ONE request publishes both.
  await seedGeneratedAvatar(pool, publisherId, privLineage, privChar.cardId, "a1");
  const combined = await publishChat(publisher, { chatId: privChat, title: `Combined ${RUN}`, publishCharacter: { allowImageGeneration: false } });
  check("combined: private character + generated avatar → 200", combined.status === 200, `status ${combined.status} ${JSON.stringify(combined.body)}`);
  {
    const ch = (await pool.query(`SELECT public_id, card_id, current_seq, allow_image_generation FROM published_character WHERE source_lineage_id = $1`, [privLineage])).rows[0];
    if (ch?.public_id) createdPublicIds.push(ch.public_id);
    const story = (await pool.query(`SELECT character_public_id, character_card_id FROM published_chat WHERE public_id = $1`, [combined.body.publicId])).rows[0];
    check(
      "combined: character is live (v1, opt-in honoured) and the story pins it",
      ch?.card_id === privChar.cardId && ch?.current_seq === 1 && ch?.allow_image_generation === false &&
        story?.character_public_id === ch?.public_id && story?.character_card_id === privChar.cardId,
      JSON.stringify({ ch, story }),
    );
  }

  const emptyChat = await seedChat(pool, publisherId, pubChar.cardId, [
    { role: "character", content: "only hidden", hidden: true },
  ]);
  const emptyTry = await publishChat(publisher, { chatId: emptyChat, title: "Empty" });
  check(
    "🔒 all-hidden transcript → 422 empty_chat",
    emptyTry.status === 422 && emptyTry.body.code === "empty_chat",
    `status ${emptyTry.status} code ${emptyTry.body.code}`,
  );

  // ── First publish + the frozen rows ────────────────────────────────────────
  const v1 = await publishChat(publisher, { chatId: chatA, title: TITLE_A, description: DESC_A });
  check("publish → 200 with the canonical slugged url", v1.status === 200 && v1.body.url === `/s/${v1.body.publicId}/${SLUG_A}`, JSON.stringify(v1.body));
  const publicIdA = v1.body.publicId;
  {
    const parent = (await pool.query(`SELECT * FROM published_chat WHERE public_id = $1`, [publicIdA])).rows[0];
    check(
      "parent row: source/publisher/pins/counters correct",
      parent?.source_chat_id === chatA &&
        parent?.publisher_user_id === publisherId &&
        parent?.anonymous === false &&
        parent?.character_card_id === pubChar.cardId &&
        parent?.character_public_id === pubChar.catalogId &&
        parent?.character_name === CHAR_NAME &&
        parent?.persona_public_id === personaPublic.publicId &&
        parent?.persona_version_seq === 1 &&
        parent?.message_count === 4 &&
        parent?.screen_verdict === "allow" &&
        parent?.removed_at === null,
      JSON.stringify(parent),
    );
    const rows = (
      await pool.query(
        `SELECT seq, role, content FROM published_chat_message WHERE published_chat_id = $1 ORDER BY seq`,
        [publicIdA],
      )
    ).rows;
    check("frozen transcript: 4 visible messages, dense 1-based seqs", rows.length === 4 && rows[0]?.seq === 1 && rows[3]?.seq === 4, JSON.stringify(rows.map((r) => r.seq)));
    check(
      "macros rendered at freeze ({{user}}/{{char}} → names)",
      rows[0]?.content === `Hello ${PERSONA_NAME}, I am ${CHAR_NAME}.` &&
        rows[1]?.content === `Hey ${CHAR_NAME}, nice roof.`,
      JSON.stringify(rows.slice(0, 2)),
    );
    check(
      "🔒 hidden message excluded from the frozen copy",
      rows.every((r) => r.content !== SECRET_HIDDEN),
    );
    check(
      "🔒 non-selected swipe text excluded (content IS the pick)",
      rows.every((r) => !r.content.includes(SECRET_SWIPE)) && rows[2]?.content === `Picked swipe ${RUN}.`,
      JSON.stringify(rows[2]),
    );
  }

  const again = await publishChat(publisher, { chatId: chatA, title: "Again" });
  check(
    "🔒 second publish of the same chat → 409 already_published",
    again.status === 409 && again.body.code === "already_published",
    `status ${again.status} code ${again.body.code}`,
  );

  // ── Transcript freeze vs. source edits ─────────────────────────────────────
  const LEAK = `LEAKED-EDIT-${RUN}`;
  await pool.query(`UPDATE chat_message SET content = $1 WHERE chat_id = $2 AND seq = 1`, [LEAK, chatA]);
  await pool.query(`UPDATE chat_message SET hidden = true WHERE chat_id = $1 AND seq = 4`, [chatA]);
  await pool.query(
    `INSERT INTO chat_message (id, chat_id, seq, role, content, at, hidden)
     VALUES ($1, $2, 5, 'user', $3, $4, false)`,
    [crypto.randomUUID(), chatA, `POST-PUBLISH-${RUN}`, Date.now()],
  );
  {
    const rows = (
      await pool.query(
        `SELECT content FROM published_chat_message WHERE published_chat_id = $1 ORDER BY seq`,
        [publicIdA],
      )
    ).rows;
    check(
      "🔒 source edit/hide/append after publish leaks NOTHING into the frozen rows",
      rows.length === 4 && rows.every((r) => r.content !== LEAK && !r.content.includes("POST-PUBLISH")),
      JSON.stringify(rows.map((r) => r.content.slice(0, 30))),
    );
  }

  // ── The /s page ────────────────────────────────────────────────────────────
  const canonical = `/s/${publicIdA}/${SLUG_A}`;
  const pageRes = await fetch(`${BASE}${canonical}`, { redirect: "manual" });
  check("canonical page → 200 logged-out", pageRes.status === 200, `status ${pageRes.status}`);
  const pageHtml = pageRes.status === 200 ? await pageRes.text() : "";
  check("page carries title + description", pageHtml.includes(TITLE_A) && pageHtml.includes(DESC_A));
  check("read-only ribbon present (not the live room)", pageHtml.includes("Read-only") && pageHtml.includes("published story"));
  check("character chip carries the frozen name", pageHtml.includes(CHAR_NAME));
  check("attribution renders the publisher @handle", pageHtml.includes(`@${PUBLISHER_HANDLE}`));
  check(
    "persona chip LINKS to /p on an attributed story",
    pageHtml.includes(`href="/p/${personaPublic.publicId}"`),
    "persona link missing",
  );
  check("rendered macros visible on the page", pageHtml.includes(`I am ${CHAR_NAME}`));
  check("🔒 hidden/swipe secrets nowhere in the HTML", !pageHtml.includes(SECRET_HIDDEN) && !pageHtml.includes(SECRET_SWIPE));
  check("🔒 the post-publish source edit is not on the page", !pageHtml.includes(LEAK));
  check("per-message anchors present (report deep-links)", pageHtml.includes(`id="msg-1"`) && pageHtml.includes(`id="msg-4"`));
  check(
    "canonical link present",
    pageHtml.includes(`${canonical}"`) && /rel="canonical"/.test(pageHtml),
  );
  check("live page is NOT noindexed", !/noindex/.test(pageHtml));
  check(
    "🔒 crawlability: content server-rendered under the consent overlay",
    pageHtml.includes("consent-gate-title") && pageHtml.includes(TITLE_A),
  );
  check(
    'adult self-label meta present (root layout)',
    /name="rating"[^>]*content="adult"|content="adult"[^>]*name="rating"/.test(pageHtml),
  );
  check("🔒 publisher email never appears", !pageHtml.includes(PUBLISHER_EMAIL));

  const bare = await fetch(`${BASE}/s/${publicIdA}`, { redirect: "manual" });
  check(
    "bare /s/[id] → 308 to the slugged canonical",
    bare.status === 308 && (bare.headers.get("location") ?? "").endsWith(canonical),
    `status ${bare.status} loc ${bare.headers.get("location")}`,
  );
  const staleSlug = await fetch(`${BASE}/s/${publicIdA}/stale-old-name`, { redirect: "manual" });
  check(
    "stale slug → 308 to the canonical",
    staleSlug.status === 308 && (staleSlug.headers.get("location") ?? "").endsWith(canonical),
    `status ${staleSlug.status} loc ${staleSlug.headers.get("location")}`,
  );
  const unknown = await fetch(`${BASE}/s/zzzzzzzzzzzz`, { redirect: "manual" });
  check("unknown id → 404", unknown.status === 404, `status ${unknown.status}`);
  const badSyntax = await fetch(`${BASE}/s/not-a-valid-id!`, { redirect: "manual" });
  check("invalid id syntax → 404", badSyntax.status === 404, `status ${badSyntax.status}`);
  const malformed = await fetch(`${BASE}/s/%e0%a4%a`, { redirect: "manual" });
  check("🔒 malformed percent-encoding → 4xx, not 500", malformed.status === 400 || malformed.status === 404, `status ${malformed.status}`);
  const bareS = await fetch(`${BASE}/s`, { redirect: "manual" });
  check(
    "bare /s is the stories index (200, no login bounce)",
    bareS.status === 200,
    `status ${bareS.status}`,
  );

  // ── Gate matrix (auth.md §13) for /s ───────────────────────────────────────
  const freshRes = await fresh.fetch(canonical);
  check("authed-not-onboarded → 307 /onboarding", redirectsTo(freshRes, "/onboarding"), `status ${freshRes.status}`);
  const noHandleRes = await noHandle.fetch(canonical);
  check("no-handle → 307 /onboarding", redirectsTo(noHandleRes, "/onboarding"), `status ${noHandleRes.status}`);
  const otherRes = await other.fetch(canonical);
  check("onboarded non-admin → 200", otherRes.status === 200, `status ${otherRes.status}`);

  await makeUser(pool, MINOR_EMAIL, "Minor M", { handle: MINOR_HANDLE });
  await pool.query(`UPDATE "user" SET birthdate = $1 WHERE email = $2`, [minorBirthdate(), MINOR_EMAIL]);
  const minor = client();
  await minor.fetch("/api/auth/sign-in/email", json({ email: MINOR_EMAIL, password: PASSWORD }));
  const minorRes = await minor.fetch(canonical);
  check("🔒 stored minor → 307 /eighteen-plus", redirectsTo(minorRes, "/eighteen-plus"), `status ${minorRes.status}`);

  await makeUser(pool, ADMIN_EMAIL, "Admin A", { handle: ADMIN_HANDLE });
  await pool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [ADMIN_EMAIL]);
  const adminNo2fa = client();
  await adminNo2fa.fetch("/api/auth/sign-in/email", json({ email: ADMIN_EMAIL, password: PASSWORD }));
  const adminNoRes = await adminNo2fa.fetch(canonical);
  check("admin without 2FA → 200 (enrollment gate is admin-surface-only)", adminNoRes.status === 200, `status ${adminNoRes.status}`);

  const admin2 = await makeUser(pool, ADMIN2_EMAIL, "Admin B", { handle: ADMIN2_HANDLE });
  await pool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [ADMIN2_EMAIL]);
  const enableRes = await admin2.fetch("/api/auth/two-factor/enable", json({ password: PASSWORD }));
  const enableBody = await enableRes.json().catch(() => ({}));
  const totpURI = enableBody.totpURI ?? enableBody?.data?.totpURI;
  if (typeof totpURI === "string") {
    const parsed = parseTotpUri(totpURI);
    await admin2.fetch("/api/auth/two-factor/verify-totp", json({ code: totp(parsed.secret, parsed) }));
    const a2 = client();
    await a2.fetch("/api/auth/sign-in/email", json({ email: ADMIN2_EMAIL, password: PASSWORD }));
    await a2.fetch("/api/auth/two-factor/verify-totp", json({ code: totp(parsed.secret, parsed) }));
    const admin2Res = await a2.fetch(canonical);
    check("admin with 2FA → 200", admin2Res.status === 200, `status ${admin2Res.status}`);
  } else {
    check("admin with 2FA → 200", false, `two-factor enable returned no totpURI (${enableRes.status})`);
  }

  // ── Per-message reactions (target `publicId:seq`) ──────────────────────────
  const targetMsg1 = `${publicIdA}:1`;
  const react = await other.fetch(
    "/api/community/reactions",
    json({ targetKind: "chat_message", targetId: targetMsg1, emoji: "❤️" }),
  );
  const reactBody = await react.json().catch(() => ({}));
  check(
    "reaction on a chat_message target sticks",
    react.status === 200 && reactBody.counts?.["❤️"] === 1 && reactBody.mine?.includes("❤️"),
    `status ${react.status} body ${JSON.stringify(reactBody)}`,
  );
  // Logged-out visitors get counts via SSR (the page read below); the API GET
  // is the signed-in bar's refresh and sits behind withUser like every
  // /api/community route. A NON-reactor's read is the "never who" probe:
  // counts visible, `mine` empty.
  const reactRead = await publisher.fetch(
    `/api/community/reactions/chat_message/${encodeURIComponent(targetMsg1)}`,
  );
  const reactReadBody = await reactRead.json().catch(() => ({}));
  check(
    "non-reactor's read sees counts, never who (mine empty)",
    reactRead.status === 200 && reactReadBody.counts?.["❤️"] === 1 && (reactReadBody.mine ?? []).length === 0,
    JSON.stringify(reactReadBody),
  );
  const reactGone = await other.fetch(
    "/api/community/reactions",
    json({ targetKind: "chat_message", targetId: `${publicIdA}:999`, emoji: "❤️" }),
  );
  check("🔒 reaction on a nonexistent seq → 404", reactGone.status === 404, `status ${reactGone.status}`);
  const reactChatKind = await other.fetch(
    "/api/community/reactions",
    json({ targetKind: "chat", targetId: publicIdA, emoji: "❤️" }),
  );
  check(
    "🔒 kind `chat` is NOT reactable (reactions are per-message) → 400",
    reactChatKind.status === 400,
    `status ${reactChatKind.status}`,
  );
  // Story messages also offer the negatives. A 😡 counts on its own pill, but
  // the story's public total is the LOVED total: the header here and the /s
  // index row below must both still say "1 reaction".
  const reactAngry = await other.fetch(
    "/api/community/reactions",
    json({ targetKind: "chat_message", targetId: targetMsg1, emoji: "😡" }),
  );
  const angryBody = await reactAngry.json().catch(() => ({}));
  check(
    "a negative on a story message is accepted and counted on its own pill",
    reactAngry.status === 200 && angryBody.counts?.["😡"] === 1 && angryBody.counts?.["❤️"] === 1,
    `status ${reactAngry.status} body ${JSON.stringify(angryBody)}`,
  );
  {
    const afterReact = await fetch(`${BASE}${canonical}`).then((r) => r.text());
    check("page renders the reacted emoji on the message bar", afterReact.includes("❤️"), "emoji missing");
    check(
      "the story header total excludes the negative (1 reaction, not 2)",
      />1 reaction</.test(afterReact) && !/>2 reactions</.test(afterReact),
      "header total wrong",
    );
  }

  // ── Reports: kinds chat + chat_message ─────────────────────────────────────
  const reportChat = await other.fetch(
    "/api/community/reports",
    json({ targetKind: "chat", targetId: publicIdA, reason: "spam" }),
  );
  check("page-level report (kind chat) accepted", reportChat.status === 200, `status ${reportChat.status}`);
  const reportMsg = await other.fetch(
    "/api/community/reports",
    json({ targetKind: "chat_message", targetId: targetMsg1, reason: "harassment" }),
  );
  check("per-message report (kind chat_message) accepted", reportMsg.status === 200, `status ${reportMsg.status}`);
  const reportBogus = await other.fetch(
    "/api/community/reports",
    json({ targetKind: "chat", targetId: "zzzzzzzzzzzz", reason: "spam" }),
  );
  check("🔒 report on an unknown chat → 404", reportBogus.status === 404, `status ${reportBogus.status}`);

  // ── Chunked screen: markers deep in a long transcript ──────────────────────
  const longMsg = (i, tail = "") =>
    ({ role: i % 2 ? "user" : "character", content: `Long message ${i} ${"x".repeat(2000)} ${tail}` });
  const chatFlagLate = await seedChat(pool, publisherId, pubChar.cardId, [
    ...Array.from({ length: 19 }, (_, i) => longMsg(i)),
    longMsg(19, "FAKE_SCREEN_FLAG"),
  ]);
  const flagLate = await publishChat(publisher, { chatId: chatFlagLate, title: `Flag late ${RUN}` });
  {
    const row = (
      await pool.query(`SELECT screen_verdict FROM published_chat WHERE public_id = $1`, [flagLate.body.publicId ?? ""])
    ).rows[0];
    check(
      "flag marker in the LAST message of a multi-chunk transcript → published with verdict 'flag'",
      flagLate.status === 200 && row?.screen_verdict === "flag",
      `status ${flagLate.status} verdict ${row?.screen_verdict}`,
    );
  }
  const chatRefuseLate = await seedChat(pool, publisherId, pubChar.cardId, [
    ...Array.from({ length: 19 }, (_, i) => longMsg(i)),
    longMsg(19, "FAKE_SCREEN_REFUSE"),
  ]);
  const refuseLate = await publishChat(publisher, { chatId: chatRefuseLate, title: `Refuse late ${RUN}` });
  check(
    "🔒 refuse marker in the LAST message still refuses (chunks all screened) → 422",
    refuseLate.status === 422 && refuseLate.body.code === "screen_refused",
    `status ${refuseLate.status} code ${refuseLate.body.code}`,
  );
  const chatError = await seedChat(pool, publisherId, pubChar.cardId, [
    { role: "character", content: `boom FAKE_SCREEN_ERROR ${RUN}` },
  ]);
  const errored = await publishChat(publisher, { chatId: chatError, title: `Errored ${RUN}` });
  check(
    "🔒 screen failure → 503 fail-closed (nothing published)",
    errored.status === 503 && errored.body.code === "screen_unavailable",
    `status ${errored.status} code ${errored.body.code}`,
  );
  {
    const n = (
      await pool.query(
        `SELECT COUNT(*)::int AS n FROM published_chat WHERE source_chat_id IN ($1, $2)`,
        [chatRefuseLate, chatError],
      )
    ).rows[0]?.n;
    check("🔒 refused/errored publishes left ZERO published rows", n === 0, `n ${n}`);
  }
  const refuseTitle = await publishChat(publisher, {
    chatId: (await seedChat(pool, publisherId, pubChar.cardId, [{ role: "character", content: "clean" }])),
    title: `FAKE_SCREEN_REFUSE title ${RUN}`,
  });
  check(
    "🔒 title/description are screened too (refuse in title → 422)",
    refuseTitle.status === 422 && refuseTitle.body.code === "screen_refused",
    `status ${refuseTitle.status} code ${refuseTitle.body.code}`,
  );

  // ── The screen budget: fail-fast past MAX_SCREEN_CHUNKS (default 12 ≈ 192k
  // chars), and for a single message over the per-call content cap. ─────────
  const chatTooLong = await seedChat(
    pool,
    publisherId,
    pubChar.cardId,
    Array.from({ length: 26 }, (_, i) => ({
      role: i % 2 ? "user" : "character",
      content: `Endless message ${i} ${"y".repeat(8000)}`,
    })),
  );
  const tooLong = await publishChat(publisher, { chatId: chatTooLong, title: `Too long ${RUN}` });
  check(
    "🔒 transcript over the screen budget → 422 transcript_too_long (fail-fast, no screen spend)",
    tooLong.status === 422 && tooLong.body.code === "transcript_too_long",
    `status ${tooLong.status} code ${tooLong.body.code}`,
  );
  const chatHugeMsg = await seedChat(pool, publisherId, pubChar.cardId, [
    { role: "character", content: `One giant imported message ${"z".repeat(110_000)}` },
  ]);
  const hugeMsg = await publishChat(publisher, { chatId: chatHugeMsg, title: `Huge msg ${RUN}` });
  check(
    "🔒 a single message over the per-call cap → 422 too_long, not a fake outage",
    hugeMsg.status === 422 && hugeMsg.body.code === "transcript_too_long",
    `status ${hugeMsg.status} code ${hugeMsg.body.code}`,
  );
  {
    const n = (
      await pool.query(
        `SELECT COUNT(*)::int AS n FROM published_chat WHERE source_chat_id IN ($1, $2)`,
        [chatTooLong, chatHugeMsg],
      )
    ).rows[0]?.n;
    check("🔒 over-budget publishes left ZERO published rows", n === 0, `n ${n}`);
  }

  // ── Anonymous publish (decision 1) ─────────────────────────────────────────
  const ANON_TITLE = `A colder ending ${RUN}`;
  const chatAnon = await seedChat(pool, publisherId, pubChar.cardId, [
    { role: "character", content: "anon opener" },
    { role: "user", content: "anon reply" },
  ]);
  const anonPub = await publishChat(publisher, { chatId: chatAnon, title: ANON_TITLE, anonymous: true });
  check("anonymous publish → 200", anonPub.status === 200, `status ${anonPub.status}`);
  const anonId = anonPub.body.publicId;
  const anonPage = await fetch(`${BASE}${anonPub.body.url}`, { redirect: "manual" });
  const anonHtml = anonPage.status === 200 ? await anonPage.text() : "";
  check("anonymous page renders Anonymous", anonHtml.includes("Anonymous"), `status ${anonPage.status}`);
  // Scoped to everything ABOVE the "More stories" rail: the rail legitimately
  // lists the publisher's ATTRIBUTED stories with their handle — the anonymity
  // rule is about the anonymous story's own header/chips/transcript/CTA.
  const anonAboveRail = anonHtml.split("More stories with")[0] ?? anonHtml;
  check(
    "🔒 anonymous page never names the publisher (above the rail)",
    !anonAboveRail.includes(`@${PUBLISHER_HANDLE}`) && !anonAboveRail.includes("Yuki Chattest"),
  );
  check(
    "🔒 persona chip is an UNLINKED snapshot (name shown, no /p link)",
    anonHtml.includes(PERSONA_NAME) && !anonHtml.includes(`href="/p/${personaPublic.publicId}"`),
  );
  const profileHtml = await fetch(`${BASE}/u/${PUBLISHER_HANDLE}`).then((r) => r.text());
  check("profile chats tab lists the ATTRIBUTED story", profileHtml.includes(`href="/s/${publicIdA}/`), "attributed link missing");
  check("🔒 anonymous story absent from the profile", !profileHtml.includes(ANON_TITLE));
  const personaPageHtml = await fetch(`${BASE}/p/${personaPublic.publicId}/${personaPublic.url.split("/").pop()}`)
    .then((r) => (r.status === 200 ? r.text() : ""));
  check("persona page shelf lists the attributed story", personaPageHtml.includes(TITLE_A), "shelf missing the story");
  check("🔒 anonymous story absent from the persona shelf", !personaPageHtml.includes(ANON_TITLE));
  const chatsListHtml = await publisher.fetch("/chats").then((r) => r.text());
  check(
    "owner's chat list shows published + anon badges",
    /published/i.test(chatsListHtml) && /anon/i.test(chatsListHtml),
    "badges missing",
  );

  // ── The /s stories index (stories discovery) ───────────────────────────────
  // Row-scoped window: the page legitimately names the ATTRIBUTED story's
  // publisher elsewhere, so anonymity is asserted on the anonymous row's own
  // slice of the HTML (title → the by-line that follows it), never page-wide.
  // One card = one <li> (StoryCards, 2026-09-20), and the stat strip inside it
  // is spans, not a nested list — so "the row" is title → the next </li>.
  const rowAfter = (html, needle) => {
    const i = html.indexOf(needle);
    if (i === -1) return "";
    const end = html.indexOf("</li>", i);
    return html.slice(i, end === -1 ? undefined : end);
  };
  {
    const idx = await fetch(`${BASE}/s`, { redirect: "manual" });
    const idxHtml = idx.status === 200 ? await idx.text() : "";
    check("logged-out /s index renders", idx.status === 200, `status ${idx.status}`);
    check("index lists the attributed story", idxHtml.includes(`href="/s/${publicIdA}/`), "row missing");
    check("index lists the anonymous story", idxHtml.includes(ANON_TITLE), "anon row missing");
    const anonRow = rowAfter(idxHtml, ANON_TITLE);
    check(
      "🔒 the anonymous index row renders Anonymous, never the handle",
      anonRow.includes("Anonymous") && !anonRow.includes(`@${PUBLISHER_HANDLE}`),
      anonRow ? "handle leaked or label missing" : "row not found",
    );
    const attributedRow = rowAfter(idxHtml, TITLE_A);
    check(
      "the attributed index row credits the publisher",
      attributedRow.includes(`@${PUBLISHER_HANDLE}`),
      "handle missing from the attributed row",
    );
    // ── The card's doors (2026-09-20 redesign): every one a real anchor ──────
    check(
      "the attributed row links the publisher's profile",
      attributedRow.includes(`href="/u/${PUBLISHER_HANDLE}"`),
      "no /u/ link in the row",
    );
    check(
      "🔒 the anonymous row links NO profile",
      anonRow !== "" && !anonRow.includes('href="/u/'),
      anonRow ? "a profile link leaked" : "row not found",
    );
    check(
      "a row links the character sheet and a fresh chat with the character",
      attributedRow.includes(`href="/c/${pubChar.catalogId}/`) &&
        attributedRow.includes(`href="/start/${pubChar.catalogId}"`),
      "character or start-chat door missing",
    );
    check(
      "a row offers Continue (the fork confirm's trigger)",
      /Continue this story with/.test(attributedRow),
      "fork trigger missing",
    );
    // The ❤️ AND a 😡 on story A were placed above (targetMsg1); the index sums
    // a story's LOVED message reactions — the negative is not in it — and a
    // zero is dropped like every other zero.
    check(
      "the row shows the story's loved total (summed over its messages, 😡 excluded)",
      /\b1 reaction</.test(attributedRow) && !/\b0 reactions</.test(anonRow),
      "reaction count wrong on the row",
    );
    // The blurb slot: the publisher's description when there is one, else the
    // story's opening line — the character's first reply after the reader's
    // first message, falling back to the greeting when the reader spoke last.
    check(
      "a row with a description shows it, not the transcript",
      attributedRow.includes(DESC_A) && !attributedRow.includes("Hello "),
      "description missing or transcript leaked into the blurb",
    );
    check(
      "a row without a description shows the story's opening line, credited to the character",
      new RegExp(`${CHAR_NAME}: </span>anon opener`).test(anonRow) && !anonRow.includes("anon reply"),
      "opening line missing, uncredited, or the user's line was used",
    );
    check(
      "a zero fork count is dropped under Trending",
      !/\b0 forks</.test(anonRow),
      "a bare zero rendered",
    );
    {
      // …but the metric the list is SORTED by always renders, zero included.
      const viewed = await fetch(`${BASE}/s?sort=viewed`).then((r) => r.text());
      check(
        "sort=viewed renders the view count on every row, zero included",
        /\b\d+ views?</.test(rowAfter(viewed, ANON_TITLE)) && /\b\d+ views?</.test(rowAfter(viewed, TITLE_A)),
        "an emphasized metric was dropped",
      );
    }
    const badSort = await fetch(`${BASE}/s?sort=garbage`, { redirect: "manual" });
    check("bad ?sort= falls back instead of erroring", badSort.status === 200, `status ${badSort.status}`);
  }
  {
    // ── The /s toolbar's server half: search, sort, time window ──────────────
    // Row-relative on purpose: the dev database holds other stories, so every
    // assertion is about OUR two rows (A attributed, ANON anonymous), never
    // page-wide counts.
    const page = async (qs) => {
      const r = await fetch(`${BASE}/s${qs}`, { redirect: "manual" });
      return { status: r.status, html: r.status === 200 ? await r.text() : "" };
    };
    const has = (html, id) => html.includes(`href="/s/${id}/`);
    const at = (html, id) => html.indexOf(`href="/s/${id}/`);
    const enc = encodeURIComponent;

    const byTitle = await page(`?q=${enc(`3am ${RUN}`)}`);
    check("search finds a story by its title words", byTitle.status === 200 && has(byTitle.html, publicIdA) && !has(byTitle.html, anonId), `status ${byTitle.status}`);
    const byChar = await page(`?q=${enc(CHAR_NAME.toLowerCase())}`);
    check("search matches the character name, case-insensitively", has(byChar.html, publicIdA) && has(byChar.html, anonId), "rows missing");
    const anded = await page(`?q=${enc(`colder 3am ${RUN}`)}`);
    check("search ANDs its words — no single row has both", !has(anded.html, publicIdA) && !has(anded.html, anonId), "an OR leaked through");
    const byHandle = await page(`?q=${enc(PUBLISHER_HANDLE)}`);
    check(
      "🔒 the publisher handle is NOT searchable (it would out an anonymous author)",
      byHandle.status === 200 && !has(byHandle.html, anonId) && !has(byHandle.html, publicIdA),
      "a handle search returned our stories",
    );
    const wild = await page(`?q=${enc("%")}`);
    check("a literal % is escaped, not a wildcard", wild.status === 200 && !has(wild.html, publicIdA) && !has(wild.html, anonId), "% matched everything");
    const xss = await page(`?q=${enc("<img src=x onerror=alert(1)>")}`);
    check("a hostile query renders inert", xss.status === 200 && !xss.html.includes("<img src=x onerror"), "unescaped markup in the page");
    check("a search result page is noindex; the bare index is not", /noindex/.test(byTitle.html) && !/noindex/.test((await page("")).html), "robots meta wrong");
    const garbage = await page(`?sort=zzz&time=nope`);
    check("garbage ?sort=/?time= render the default view, not an error", garbage.status === 200 && has(garbage.html, publicIdA), `status ${garbage.status}`);

    // Sort + window need engagement / ages the fixtures do not have — set them at
    // the row level and RESTORE in `finally` (the rows outlive this block).
    const orig = (
      await pool.query(
        `SELECT public_id, view_count, message_count, fork_count, published_at FROM published_chat WHERE public_id = ANY($1)`,
        [[publicIdA, anonId]],
      )
    ).rows;
    try {
      await pool.query(
        `UPDATE published_chat SET view_count = 900000000, message_count = 900000000, fork_count = 900000000 WHERE public_id = $1`,
        [anonId],
      );
      for (const sort of ["trending", "viewed", "top", "messages", "new"]) {
        const r = await page(`?sort=${sort}`);
        check(
          `sort=${sort} ranks the more-engaged / newer story first`,
          r.status === 200 && at(r.html, anonId) !== -1 && at(r.html, publicIdA) !== -1 && at(r.html, anonId) < at(r.html, publicIdA),
          `anon@${at(r.html, anonId)} A@${at(r.html, publicIdA)}`,
        );
      }
      // Trending must DECAY: an engaged story from long ago loses to a fresh one.
      await pool.query(
        `UPDATE published_chat SET view_count = 0, message_count = 1, fork_count = 0 WHERE public_id = $1`,
        [anonId],
      );
      await pool.query(`UPDATE published_chat SET view_count = 50, published_at = $2 WHERE public_id = $1`, [
        publicIdA,
        Date.now() - 60 * 24 * 3_600_000, // 60 days old, 50 views
      ]);
      const decay = await page(`?sort=trending`);
      await pool.query(`UPDATE published_chat SET view_count = 3 WHERE public_id = $1`, [anonId]);
      const fresh = await page(`?sort=trending`);
      check(
        "trending decays with age: 3 views today beats 50 views two months ago",
        at(fresh.html, anonId) !== -1 && at(fresh.html, anonId) < at(fresh.html, publicIdA) && decay.status === 200,
        `anon@${at(fresh.html, anonId)} A@${at(fresh.html, publicIdA)}`,
      );

      // Time window: backdate the anonymous story 40 days.
      await pool.query(`UPDATE published_chat SET published_at = $2 WHERE public_id = $1`, [anonId, Date.now() - 40 * 24 * 3_600_000]);
      await pool.query(`UPDATE published_chat SET published_at = $2 WHERE public_id = $1`, [publicIdA, Date.now() - 60_000]);
      const windows = {
        day: [true, false],
        week: [true, false],
        month: [true, false],
        year: [true, true],
      };
      for (const [time, [wantA, wantAnon]] of Object.entries(windows)) {
        const r = await page(`?time=${time}`);
        check(
          `time=${time}: fresh story ${wantA ? "in" : "out"}, 40-day-old story ${wantAnon ? "in" : "out"}`,
          r.status === 200 && has(r.html, publicIdA) === wantA && has(r.html, anonId) === wantAnon,
          `A=${has(r.html, publicIdA)} anon=${has(r.html, anonId)}`,
        );
      }
      const composed = await page(`?q=colder&time=week`);
      const composedYear = await page(`?q=colder&time=year`);
      check("search composes with the window (AND)", !has(composed.html, anonId) && has(composedYear.html, anonId), "filters did not compose");
    } finally {
      for (const o of orig) {
        await pool.query(
          `UPDATE published_chat SET view_count = $2, message_count = $3, fork_count = $4, published_at = $5 WHERE public_id = $1`,
          [o.public_id, o.view_count, o.message_count, o.fork_count, o.published_at],
        );
      }
    }
  }
  {
    // The same anonymity rule on the CHARACTER page's shelf (a content shelf —
    // anonymous rows are listed, handle-less). This is the regression test for
    // the shared-projection CASE: the publisher id of an anonymous row must
    // never leave the query.
    const charHtml = await fetch(`${BASE}/c/${pubChar.catalogId}`).then((r) => r.text());
    const anonShelfRow = rowAfter(charHtml, ANON_TITLE);
    check(
      "🔒 the /c shelf's anonymous row renders Anonymous, never the handle",
      anonShelfRow.includes("Anonymous") && !anonShelfRow.includes(`@${PUBLISHER_HANDLE}`),
      anonShelfRow ? "handle leaked or label missing" : "row not found",
    );
  }
  {
    // Reader→chatter CTA + the "more stories" rail on /s/[id] (the anon page's
    // HTML is already in hand; its character is live in the catalog).
    check(
      "story page offers Start your own chat → /start/<character>",
      anonHtml.includes(`href="/start/${pubChar.catalogId}"`) && anonHtml.includes("Start your own chat"),
      "CTA missing",
    );
    check(
      "story page rails More stories with this character",
      anonHtml.includes("More stories with") && anonHtml.includes(`href="/s/${publicIdA}/`),
      "rail missing",
    );
    check(
      "🔒 the rail excludes the story being read",
      !rowAfter(anonHtml, "More stories with", 2000).includes(`href="/s/${anonId}/`),
      "self-link in rail",
    );
  }

  // ── Meta edits (decision 20) ───────────────────────────────────────────────
  const patch = (id, body) =>
    publisher.fetch(`/api/community/chats/${id}`, { ...json(body), method: "PATCH" });
  const foreignPatch = await other.fetch(`/api/community/chats/${publicIdA}`, {
    ...json({ title: "hijack", description: "" }),
    method: "PATCH",
  });
  check("🔒 foreign meta edit → 404", foreignPatch.status === 404, `status ${foreignPatch.status}`);
  const editRes = await patch(publicIdA, { title: TITLE_A2, description: `${DESC_A} Updated.` });
  check("owner meta edit → 200", editRes.status === 200, `status ${editRes.status}`);
  const newCanonical = `/s/${publicIdA}/${SLUG_A2}`;
  const oldCanonicalRes = await fetch(`${BASE}${canonical}`, { redirect: "manual" });
  check(
    "rename moves the canonical (old slug 308s)",
    oldCanonicalRes.status === 308 && (oldCanonicalRes.headers.get("location") ?? "").endsWith(newCanonical),
    `status ${oldCanonicalRes.status} loc ${oldCanonicalRes.headers.get("location")}`,
  );
  const newPageHtml = await fetch(`${BASE}${newCanonical}`).then((r) => r.text());
  check("page renders the edited title + description", newPageHtml.includes(TITLE_A2) && newPageHtml.includes("Updated."));
  const refuseEdit = await patch(publicIdA, { title: `FAKE_SCREEN_REFUSE ${RUN}`, description: "" });
  const refuseEditBody = await refuseEdit.json().catch(() => ({}));
  check(
    "🔒 meta edit is screened (refuse → 422, nothing saved)",
    refuseEdit.status === 422 && refuseEditBody.code === "screen_refused",
    `status ${refuseEdit.status} code ${refuseEditBody.code}`,
  );
  {
    const row = (await pool.query(`SELECT title FROM published_chat WHERE public_id = $1`, [publicIdA])).rows[0];
    check("refused edit left the title untouched", row?.title === TITLE_A2, JSON.stringify(row));
  }
  const flagEdit = await patch(publicIdA, { title: TITLE_A2, description: `edgy FAKE_SCREEN_FLAG ${RUN}` });
  check("flagged edit saves", flagEdit.status === 200, `status ${flagEdit.status}`);
  const cleanEdit = await patch(publicIdA, { title: TITLE_A2, description: "clean again" });
  check("clean follow-up edit saves", cleanEdit.status === 200, `status ${cleanEdit.status}`);
  {
    const row = (await pool.query(`SELECT screen_verdict FROM published_chat WHERE public_id = $1`, [publicIdA])).rows[0];
    check(
      "🔒 verdict only WORSENS: flag from the edit survives a later clean edit",
      row?.screen_verdict === "flag",
      `verdict ${row?.screen_verdict}`,
    );
  }

  // ── Delete story → tombstone (author) ──────────────────────────────────────
  const foreignDelete = await other.fetch(`/api/community/chats/${anonId}`, { method: "DELETE" });
  check("🔒 foreign delete → 404", foreignDelete.status === 404, `status ${foreignDelete.status}`);
  const delStory = await publisher.fetch(`/api/community/chats/${anonId}`, { method: "DELETE" });
  check("owner delete-story → 200", delStory.status === 200, `status ${delStory.status}`);
  {
    const row = (await pool.query(`SELECT removed_kind FROM published_chat WHERE public_id = $1`, [anonId])).rows[0];
    check("delete tombstoned (removed_kind author), row NEVER deleted", row?.removed_kind === "author", JSON.stringify(row));
    const msgs = (
      await pool.query(`SELECT COUNT(*)::int AS n FROM published_chat_message WHERE published_chat_id = $1`, [anonId])
    ).rows[0];
    check("message rows survive the tombstone", msgs?.n === 2, `n ${msgs?.n}`);
  }
  const tombRes = await fetch(`${BASE}/s/${anonId}`, { redirect: "manual" });
  const tombHtml = tombRes.status === 200 ? await tombRes.text() : "";
  check("tombstoned page renders the stub (200)", tombRes.status === 200 && tombHtml.includes("deleted by its author"), `status ${tombRes.status}`);
  check("tombstone shows no transcript", !tombHtml.includes("anon opener"));
  check("🔒 anonymous tombstone stays anonymous", !tombHtml.includes(`@${PUBLISHER_HANDLE}`));
  check("tombstone is noindexed (§8.1 thin content)", /noindex/.test(tombHtml));
  {
    const idxHtml = await fetch(`${BASE}/s`).then((r) => r.text());
    check("🔒 the tombstoned story left the /s index", !idxHtml.includes(ANON_TITLE), "still listed");
  }
  const tombReact = await other.fetch(
    "/api/community/reactions",
    json({ targetKind: "chat_message", targetId: `${anonId}:1`, emoji: "😂" }),
  );
  check("🔒 reactions on a tombstoned chat's messages → 404", tombReact.status === 404, `status ${tombReact.status}`);
  const tombReport = await other.fetch(
    "/api/community/reports",
    json({ targetKind: "chat", targetId: anonId, reason: "spam" }),
  );
  check("🔒 report on a tombstoned chat → 404", tombReport.status === 404, `status ${tombReport.status}`);
  const republish = await publishChat(publisher, { chatId: chatAnon, title: "resurrect?" });
  check(
    "🔒 republish of a removed publication → 409 removed",
    republish.status === 409 && republish.body.code === "removed",
    `status ${republish.status} code ${republish.body.code}`,
  );

  // ── Deleting the private chat tombstones the publication ───────────────────
  const chatHook = await seedChat(pool, publisherId, pubChar.cardId, [
    { role: "character", content: "hook opener" },
  ]);
  const hookPub = await publishChat(publisher, { chatId: chatHook, title: `Hooked ${RUN}` });
  check("hook chat publishes", hookPub.status === 200, `status ${hookPub.status}`);
  // §10 A2: the chat resource is addressed by its humane short ref. The fixture
  // seeds one deterministically, so read it back rather than recomputing it.
  const chatHookRef = (
    await pool.query(`SELECT short_id FROM chat WHERE id = $1`, [chatHook])
  ).rows[0]?.short_id;
  const delChat = await publisher.fetch(`/api/chats/${encodeURIComponent(chatHookRef)}`, { method: "DELETE" });
  check("private chat delete succeeds", delChat.status === 200 || delChat.status === 204, `status ${delChat.status}`);
  {
    const row = (
      await pool.query(`SELECT removed_kind FROM published_chat WHERE public_id = $1`, [hookPub.body.publicId])
    ).rows[0];
    check(
      "🔒 deleting the private chat tombstoned its publication (author)",
      row?.removed_kind === "author",
      JSON.stringify(row),
    );
  }

  // ── Account deletion → account tombstone (§5) ──────────────────────────────
  const doomed = await makeUser(pool, DOOMED_EMAIL, "Doomed D", { handle: DOOMED_HANDLE });
  const doomedId = await idOf(DOOMED_EMAIL);
  const personaDoomed = await createPersona(doomed, `Doomed Owl ${RUN}`, "doomed persona");
  await publishPersona(doomed, personaDoomed.id);
  const chatDoomed = await seedChat(pool, doomedId, pubChar.cardId, [
    { role: "character", content: "doomed opener" },
  ]);
  const doomedPub = await publishChat(doomed, { chatId: chatDoomed, title: `Doomed story ${RUN}` });
  check("doomed user's chat publishes", doomedPub.status === 200, `status ${doomedPub.status}`);
  const delUser = await doomed.fetch("/api/auth/delete-user", json({ password: PASSWORD }));
  check("account deletion accepted", delUser.status === 200, `status ${delUser.status}`);
  await new Promise((r) => setTimeout(r, 1500)); // retireDeletedUser runs post-response
  {
    const row = (
      await pool.query(`SELECT removed_kind FROM published_chat WHERE public_id = $1`, [doomedPub.body.publicId])
    ).rows[0];
    check(
      "🔒 account deletion tombstoned the published chat (kind account)",
      row?.removed_kind === "account",
      JSON.stringify(row),
    );
  }
  const doomedPage = await fetch(`${BASE}/s/${doomedPub.body.publicId}`, { redirect: "manual" });
  const doomedHtml = doomedPage.status === 200 ? await doomedPage.text() : "";
  check(
    "account tombstone renders + flattens attribution",
    doomedPage.status === 200 && /deleted their account/i.test(doomedHtml),
    `status ${doomedPage.status}`,
  );

  // ── Moderation removal scrubs (render contract for slice 7) ────────────────
  await pool.query(
    `UPDATE published_chat SET removed_at = $1, removed_kind = 'moderation' WHERE public_id = $2`,
    [Date.now(), flagLate.body.publicId],
  );
  const modRes = await fetch(`${BASE}/s/${flagLate.body.publicId}`, { redirect: "manual" });
  const modHtml = modRes.status === 200 ? await modRes.text() : "";
  check(
    "moderation-removed page renders the scrubbed stub",
    modRes.status === 200 && modHtml.includes("Removed by moderation") && !modHtml.includes(`@${PUBLISHER_HANDLE}`),
    `status ${modRes.status}`,
  );

  // ── Isolation: publisher's rows untouched by other's activity ──────────────
  const chatO = await seedChat(pool, otherId, pubChar.cardId, [{ role: "character", content: "other's" }]);
  const oPub = await publishChat(other, { chatId: chatO, title: `Other story ${RUN}` });
  check("another user's own publish works", oPub.status === 200, `status ${oPub.status}`);
  {
    const mine = (
      await pool.query(`SELECT COUNT(*)::int AS n FROM published_chat WHERE publisher_user_id = $1`, [publisherId])
    ).rows[0];
    // chatA + the combined-door story + chatFlagLate + chatAnon + chatHook
    // (tombstones keep their rows).
    check("🔒 publisher's row count untouched by other's publish", mine?.n === 5, `n ${mine?.n}`);
  }
}

// ── Phase 2: the screen's kill switch (CHAR_PUBLISH_SCREEN=off) ──────────────
// A SECOND boot, because the flag is process env — which makes this a true A/B
// on the same fixtures: the markers that 422/503 above sail through here, and
// the screen budget lifts with the screen it was sized for. Without this phase
// the switch could be inverted, unread, or left half-wired and every assertion
// in phase 1 would still pass.
async function runScreenOff(pool) {
  console.log("\n── Publish screen OFF (CHAR_PUBLISH_SCREEN=off) ──\n");
  const c = await makeUser(pool, SCREENOFF_EMAIL, "Switch S", { handle: SCREENOFF_HANDLE });
  const uid = (await pool.query(`SELECT id FROM "user" WHERE email = $1`, [SCREENOFF_EMAIL])).rows[0]?.id;
  const char = await seedCharacter(pool, { name: `Switched ${RUN}`, tag: "off" });
  const verdictOf = async (publicId) =>
    (await pool.query(`SELECT screen_verdict FROM published_chat WHERE public_id = $1`, [publicId ?? ""]))
      .rows[0]?.screen_verdict;

  const chatRefuse = await seedChat(pool, uid, char.cardId, [
    { role: "character", content: `FAKE_SCREEN_REFUSE ${RUN}` },
  ]);
  const refused = await publishChat(c, { chatId: chatRefuse, title: `Switch refuse ${RUN}` });
  check(
    "screen off → the SAME refuse marker that 422s above publishes (200)",
    refused.status === 200,
    `status ${refused.status} code ${refused.body.code}`,
  );
  check("screen off → verdict stored as 'allow'", (await verdictOf(refused.body.publicId)) === "allow");

  const chatFlag = await seedChat(pool, uid, char.cardId, [
    { role: "character", content: `FAKE_SCREEN_FLAG ${RUN}` },
  ]);
  const flagged = await publishChat(c, { chatId: chatFlag, title: `Switch flag ${RUN}` });
  check(
    "screen off → never 'flag': the §7b queue's trail never claims an unscreened row",
    flagged.status === 200 && (await verdictOf(flagged.body.publicId)) === "allow",
    `status ${flagged.status}`,
  );

  const chatError = await seedChat(pool, uid, char.cardId, [
    { role: "character", content: `boom FAKE_SCREEN_ERROR ${RUN}` },
  ]);
  const errored = await publishChat(c, { chatId: chatError, title: `Switch error ${RUN}` });
  check(
    "screen off → no classifier call at all (the error marker can't 503)",
    errored.status === 200,
    `status ${errored.status} code ${errored.body.code}`,
  );

  // The screen budget is a SCREEN budget: with nothing to screen, a transcript
  // that 422s transcript_too_long above must publish.
  const chatLong = await seedChat(
    pool,
    uid,
    char.cardId,
    Array.from({ length: 26 }, (_, i) => ({
      role: i % 2 ? "user" : "character",
      content: `Endless message ${i} ${"y".repeat(8000)}`,
    })),
  );
  const long = await publishChat(c, { chatId: chatLong, title: `Switch long ${RUN}` });
  check(
    "screen off → the screen budget lifts with the screen (no transcript_too_long)",
    long.status === 200,
    `status ${long.status} code ${long.body.code}`,
  );

  const edit = await c.fetch(`/api/community/chats/${refused.body.publicId}`, {
    ...json({ title: `FAKE_SCREEN_REFUSE edit ${RUN}`, description: "" }),
    method: "PATCH",
  });
  check("screen off → meta edits are unscreened too (200)", edit.status === 200, `status ${edit.status}`);

  const screenRows = (
    await pool.query(`SELECT COUNT(*)::int AS n FROM usage_event WHERE user_id = $1 AND kind = 'screen'`, [uid])
  ).rows[0]?.n;
  check("screen off → ZERO platform screen spend (no usage_event kind='screen')", screenRows === 0, `n ${screenRows}`);
}

async function main() {
  loadEnvLocal();
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m chat-publish tests need DATABASE_URL");
    return;
  }
  let server = null;
  let pool = null;
  try {
    if (!EXTERNAL) {
      // Port-squat guard: if ANYTHING already answers on our port, booting would
      // silently test that foreign server (its env, not ours). Abort loudly.
      const squatter = await fetch(`${BASE}/api/health`).then((r) => r.status < 500).catch(() => false);
      if (squatter) {
        console.log(`  \x1b[31m✗ port ${PORT} is already serving — kill it or set CHATPUB_PORT/CHAR_BASE\x1b[0m`);
        process.exitCode = 2;
        return;
      }
      server = bootServer();
      if (!(await waitForServer())) {
        console.log("  \x1b[31m✗ server did not become ready\x1b[0m");
        process.exitCode = 2;
        return;
      }
    } else if (!(await waitForServer(5000))) {
      console.log(`  \x1b[33m⊘ SKIP\x1b[0m no server at ${BASE}`);
      return;
    }
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
    await run(pool);
    // Phase 2 needs its own process env, so it needs its own boot. Against an
    // EXTERNAL server we can't set the flag — say so rather than skip silently.
    if (EXTERNAL) {
      console.log("\n  ⊘ skipped the CHAR_PUBLISH_SCREEN=off phase (needs our own boot)");
    } else {
      const stop = server;
      server = null;
      if (stop?.pid) {
        try {
          process.kill(-stop.pid, "SIGTERM");
        } catch {
          stop.kill("SIGTERM");
        }
      }
      // Wait for the port to actually free before rebooting on it.
      for (let i = 0; i < 40; i++) {
        const alive = await fetch(`${BASE}/api/health`).then(() => true).catch(() => false);
        if (!alive) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      server = bootServer({ CHAR_PUBLISH_SCREEN: "off" });
      if (!(await waitForServer())) {
        console.log("  \x1b[31m✗ screen-off server did not become ready\x1b[0m");
        process.exitCode = 2;
      } else {
        await runScreenOff(pool);
      }
    }
  } catch (e) {
    console.error("harness error:", e);
    process.exitCode = 2;
  } finally {
    await pool?.end().catch(() => {});
    await cleanup().catch((e) => console.error("cleanup failed:", e));
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        server.kill("SIGTERM");
      }
    }
  }
  console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${pass} passed, ${fail} failed\x1b[0m`);
  if (fail > 0) process.exitCode = 1;
}

main();
