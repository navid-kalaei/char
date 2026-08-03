// Regression tests for the §5 REMOVAL CASCADE ENGINE (community slice 7a,
// Epic J3 — `src/lib/community/removal.ts`), one test block per matrix row:
//
//   - image:   removed alone; its reactions/comments RETAINED but unreachable;
//              CDN purge receipt for exactly its /img/[hash] URL;
//   - chat:    removed alone; message highlights vanish BY QUERY from the
//              character page; published forks auto-flagged "parent removed"
//              into content_report (never removed); private forks untouched;
//   - character: full cascade — its published images AND featuring published
//              chats removed together; published remixes auto-flagged;
//   - persona scrub-only: page dies, the chip in featuring chats flattens to
//              neutral "User", the chats STAND; the version avatar 404s;
//   - persona scrub+cascade: featuring chats removed too;
//   - account deletion (over the real /api/auth/delete-user): tombstone ALL,
//              kind `account`, transitively through the character cascade into
//              OTHER users' featuring stories; no audit row, no notification;
//              inbox actor attribution flattens to "Someone";
//   - ban:     account treatment + lock (banned flag, sessions dead, sign-in
//              refused, profile 404) + ONE `moderation_action` audit row whose
//              `cascade` lists everything.
//
// Plus, for every moderation removal: ONE audit row with the exact cascade id
// list + purge receipts, and ONE `content_removed` notification to the root
// target's author carrying the §5 reason category.
//
//   npm run test:community-removal
//
// Runs under scripts/ts-register.mjs so it can drive removal.ts DIRECTLY —
// slice 7a is headless (the queue UI is 7b), so there is no HTTP door to the
// moderation actions yet. Boots its own `next dev` on an isolated port +
// NEXT_DIST_DIR for the page/API assertions. REQUIRES DATABASE_URL.

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";

// 3184: below community-browse's 3185 (3186 notifications, 3187 favorites,
// 3188 images, 3189 remix, 3190 character-publish, 3191 chat-fork, 3192
// chat-publish, 3193 social, 3194 persona, …). A foreign server on the port
// would "pass" waitForServer with the wrong env — the pre-boot guard aborts.
const PORT = Number(process.env.CHARRM_PORT ?? 3184);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";
const BLOB_DIR = path.join(process.cwd(), "data", "blobs");

const CREATOR_EMAIL = `charrm-${RUN}-creator@local.dev`; // owns C1..C3, S1..S3, P1
const PUBLISHER_EMAIL = `charrm-${RUN}-publisher@local.dev`; // publishes I1, I2
const FORKER_EMAIL = `charrm-${RUN}-forker@local.dev`; // fork F1/F2, remix R1
const READER_EMAIL = `charrm-${RUN}-reader@local.dev`; // reacts/comments, S7
const SCRUB_EMAIL = `charrm-${RUN}-scrub@local.dev`; // P2 + S4 (scrub-only)
const CASCADE_EMAIL = `charrm-${RUN}-cascade@local.dev`; // P3 + S5 (scrub+cascade)
const DOOMED_EMAIL = `charrm-${RUN}-doomed@local.dev`; // account deletion (C4, S6, I3, P4)
const BANNED_EMAIL = `charrm-${RUN}-banned@local.dev`; // ban (P5, I4)
const ADMIN_EMAIL = `charrm-${RUN}-admin@local.dev`; // the acting moderator

const H = (t) => `cr${RUN % 1_000_000}${t}`; // handles: ≤20 chars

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
  const self = {
    async fetch(p, opts = {}) {
      const headers = { ...(opts.headers ?? {}), Cookie: cookie };
      if (opts.method && opts.method !== "GET") headers.Origin = BASE;
      const res = await fetch(`${BASE}${p}`, { ...opts, redirect: "manual", headers });
      cookie = cookiesFrom(res, cookie);
      return res;
    },
    /** PAGE fetch following redirects (slug 308s) with the cookie jar. */
    async page(p, hops = 5) {
      let url = p;
      for (let i = 0; i < hops; i++) {
        const res = await self.fetch(url);
        if (res.status < 300 || res.status >= 400) return res;
        const loc = res.headers.get("location");
        if (!loc) return res;
        url = loc.startsWith("http") ? loc.slice(BASE.length) : loc;
      }
      throw new Error(`too many redirects from ${p}`);
    },
  };
  return self;
}

const json = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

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

function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-charrm)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-charrm",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_INFERENCE: "prompt=1;completion=1;cost=0;reply=test",
      CHAR_GALLERY: "on",
      // This suite publishes faster than any human; 429 paths are asserted at
      // the shared-limiter level elsewhere, not over HTTP.
      CHAR_CHARACTER_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHARACTER_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_PERSONA_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_PERSONA_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_CHAT_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHAT_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_IMAGE_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_IMAGE_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_FORK_RATE_PER_MIN: "1000",
      CHAR_COMMENT_RATE_PER_MIN: "1000",
      CHAR_REACT_RATE_PER_MIN: "1000",
      CHAR_REMIX_RATE_PER_MIN: "1000",
      CHAR_REMIX_RATE_PER_DAY: "10000",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  // Server logs land in a file — a 500 from a booted server is undebuggable
  // without them, and they are noise on the suite's own stdout. Inside the
  // dist dir, so the /.next-*/ gitignore glob covers it.
  mkdirSync(path.join(process.cwd(), ".next-charrm"), { recursive: true });
  const log = path.join(process.cwd(), ".next-charrm", "server.log");
  const sink = (chunk) => {
    try {
      writeFileSync(log, chunk, { flag: "a" });
    } catch {
      /* best-effort */
    }
  };
  child.stdout.on("data", sink);
  child.stderr.on("data", sink);
  return child;
}

// ── Fixtures (row-level seeding, API-level publishing) ───────────────────────

const HASH_PREFIX = crypto.createHash("sha256").update(`charrm-${RUN}`).digest("hex").slice(0, 16);
const hashFor = (tag) =>
  (HASH_PREFIX + crypto.createHash("sha256").update(tag).digest("hex")).slice(0, 64);

/** Every blob tag the suite writes — cleanup removes exactly these. */
const BLOB_TAGS = ["av-a", "av-b", "av-c", "av-f", "i1", "i2", "i3", "i4"];

function writeBlob(hash) {
  mkdirSync(BLOB_DIR, { recursive: true });
  writeFileSync(path.join(BLOB_DIR, hash), Buffer.from(`fake-png-${hash.slice(0, 8)}`));
}

async function cleanup() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    const users = await pool.query(`SELECT id FROM "user" WHERE email LIKE $1`, [
      `charrm-${RUN}%@local.dev`,
    ]);
    const ids = users.rows.map((r) => r.id);
    const del = (sql, params) => pool.query(sql, params).catch(() => {});
    if (ids.length) {
      await del(`DELETE FROM moderation_action WHERE admin_user_id = ANY($1::text[])`, [ids]);
      await del(`DELETE FROM notification WHERE user_id = ANY($1::text[])`, [ids]);
      await del(`DELETE FROM content_report WHERE reporter_user_id = ANY($1::text[])`, [ids]);
      await del(`DELETE FROM published_image WHERE publisher_user_id = ANY($1::text[])`, [ids]);
      await del(
        `DELETE FROM published_chat_message WHERE published_chat_id IN
           (SELECT public_id FROM published_chat WHERE publisher_user_id = ANY($1::text[]))`,
        [ids],
      );
      await del(`DELETE FROM published_chat WHERE publisher_user_id = ANY($1::text[])`, [ids]);
      await del(
        `DELETE FROM published_persona_version WHERE public_id IN
           (SELECT public_id FROM published_persona WHERE source_user_id = ANY($1::text[]))`,
        [ids],
      );
      await del(`DELETE FROM published_persona WHERE source_user_id = ANY($1::text[])`, [ids]);
      await del(
        `DELETE FROM published_character_version WHERE public_id IN
           (SELECT public_id FROM published_character WHERE source_user_id = ANY($1::text[]))`,
        [ids],
      );
      await del(`DELETE FROM character_remix WHERE lineage_id IN
           (SELECT id FROM character_lineage WHERE user_id = ANY($1::text[]))`, [ids]);
      await del(`DELETE FROM published_character WHERE source_user_id = ANY($1::text[])`, [ids]);
      await del(
        `DELETE FROM character_lineage_history WHERE lineage_id IN
           (SELECT id FROM character_lineage WHERE user_id = ANY($1::text[]))`,
        [ids],
      );
      await del(`DELETE FROM comment WHERE user_id = ANY($1::text[])`, [ids]);
      for (const t of [
        "generated_image",
        "reaction",
        "content_report",
        "analytics_event",
        "chat_message",
        "chat",
        "character_lineage",
        "character_pointer",
        "persona_pref",
        "persona",
      ]) {
        const col =
          t === "content_report" ? "reporter_user_id" : t === "chat_message" ? null : "user_id";
        if (col === null) {
          await del(
            `DELETE FROM chat_message WHERE chat_id IN (SELECT id FROM chat WHERE user_id = ANY($1::text[]))`,
            [ids],
          );
        } else {
          await del(`DELETE FROM ${t} WHERE ${col} = ANY($1::text[])`, [ids]);
        }
      }
      await del(`DELETE FROM deleted_account_audit WHERE id = ANY($1::text[])`, [ids]);
    }
    await del(`DELETE FROM character_card WHERE card_id LIKE $1`, [`charrm${RUN}%`]);
    await del(`DELETE FROM character_avatar WHERE hash LIKE $1`, [`${HASH_PREFIX}%`]);
    if (existsSync(BLOB_DIR)) {
      for (const tag of BLOB_TAGS) rmSync(path.join(BLOB_DIR, hashFor(tag)), { force: true });
    }
  } finally {
    await pool.end().catch(() => {});
  }
}

async function makeUser(pool, email, name, { handle = null, verified = true } = {}) {
  const c = client();
  const su = await c.fetch("/api/auth/sign-up/email", json({ email, password: PASSWORD, name }));
  if (su.status !== 200) throw new Error(`sign-up failed for ${email}: ${su.status}`);
  const ob = await c.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "female" }));
  if (ob.status >= 300) throw new Error(`onboarding failed for ${email}: ${ob.status}`);
  if (handle) {
    const cl = await c.fetch("/api/community/handle", json({ handle }));
    if (cl.status !== 200) throw new Error(`handle claim failed for ${email}: ${cl.status}`);
  }
  if (verified) {
    await pool.query(`UPDATE "user" SET "emailVerified" = true WHERE email = $1`, [email]);
  }
  return c;
}

async function userId(pool, email) {
  const r = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
  return r.rows[0]?.id ?? null;
}

/** A content-addressed card + owned lineage. `avatar` (blob-tag) also registers
 *  §10.2 provenance (a `generated_image` row for `uid`), so the USER publish
 *  door passes its avatar gate. */
async function seedCharacter(pool, uid, { tag, name, avatarTag = null, cardId = null }) {
  const id = cardId ?? `charrm${RUN}${tag}`;
  const now = Date.now();
  let avatar = null;
  if (avatarTag) {
    avatar = hashFor(avatarTag);
    writeBlob(avatar);
    await pool.query(
      `INSERT INTO character_avatar (hash, bytes, created_at) VALUES ($1, $2, $3)
         ON CONFLICT (hash) DO NOTHING`,
      [avatar, Buffer.from(`fake-png-${tag}`), now],
    );
  }
  await pool.query(
    `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (card_id) DO NOTHING`,
    [
      id,
      JSON.stringify({ name, spec: "chara_card_v3", description: `${name} description` }),
      avatar,
      now,
    ],
  );
  const lineageId = `charrm-${RUN}-lin-${tag}`;
  await pool.query(
    `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, tags_override, added_at)
     VALUES ($1, substr(md5($1),1,12), $2, $3, 'created', NULL, $4)`,
    [lineageId, uid, id, now],
  );
  await pool.query(
    `INSERT INTO character_pointer (user_id, card_id, source, tags_override, added_at)
     VALUES ($1, $2, 'created', NULL, $3) ON CONFLICT DO NOTHING`,
    [uid, id, now],
  );
  await pool.query(
    `INSERT INTO character_lineage_history (lineage_id, card_id, seq, at) VALUES ($1, $2, 1, $3)`,
    [lineageId, id, now],
  );
  if (avatarTag) {
    await pool.query(
      `INSERT INTO generated_image
         (id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, negative,
          params, explicit, screen_verdict, screen_reason, created_at)
       VALUES ($1, $2, $3, NULL, $4, 'realistic', 'seeded avatar', NULL, '{}'::jsonb, false, 'allow', NULL, $5)`,
      [`charrm-${RUN}-gen-${tag}`, uid, lineageId, avatar, now],
    );
  }
  return { lineageId, cardId: id };
}

/** The §10.2 provenance registry entry + its blob, for image publishing. */
async function seedImage(pool, uid, lineageId, tag) {
  const hash = hashFor(tag);
  const id = `charrm-${RUN}-img-${tag}`;
  writeBlob(hash);
  await pool.query(
    `INSERT INTO generated_image
       (id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, negative,
        params, explicit, screen_verdict, screen_reason, created_at)
     VALUES ($1, $2, $3, NULL, $4, 'realistic', 'seeded', NULL, '{}'::jsonb, false, 'allow', NULL, $5)`,
    [id, uid, lineageId, hash, Date.now()],
  );
  return { id, hash };
}

/** A private chat + messages at the row level (chat creation is other suites'
 *  subject; the flows under test start at publishing). */
async function seedChat(pool, uid, cardId, messages, { title = "" } = {}) {
  const chatId = crypto.randomUUID();
  const now = Date.now();
  await pool.query(
    `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, created_at, updated_at)
     VALUES ($1, substr(md5($1),1,12), $2, $3, NULL, $4, $5, $5)`,
    [chatId, uid, cardId, title, now],
  );
  for (let seq = 0; seq < messages.length; seq++) {
    const m = messages[seq];
    await pool.query(
      `INSERT INTO chat_message (id, chat_id, seq, role, content, at, hidden, swipe_id)
       VALUES ($1, $2, $3, $4, $5, $6, false, NULL)`,
      [crypto.randomUUID(), chatId, seq, m.role, m.content, now + seq],
    );
  }
  return chatId;
}

async function createPersona(c, name, description) {
  const res = await c.fetch("/api/personas", json({ name, description }));
  const body = await res.json().catch(() => ({}));
  if (!body.persona?.id) throw new Error(`persona create failed: ${res.status}`);
  return body.persona;
}

async function publishPersona(c, personaId) {
  const res = await c.fetch(`/api/community/personas/${personaId}/publish`, json({}));
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200) throw new Error(`persona publish failed: ${res.status}`);
  return body; // { publicId, ... }
}

async function publishCharacter(c, lineageId) {
  const res = await c.fetch(
    `/api/community/characters/${encodeURIComponent(lineageId)}/publish`,
    json({}),
  );
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200 || !body.publicId) {
    throw new Error(`character publish failed: ${res.status} ${JSON.stringify(body)}`);
  }
  return body; // { publicId, ... }
}

async function publishChat(c, chatId, title) {
  const res = await c.fetch(
    "/api/community/chats",
    json({ chatId, title, description: "", anonymous: false }),
  );
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200 || !body.publicId) {
    throw new Error(`chat publish failed: ${res.status} ${JSON.stringify(body)}`);
  }
  return body.publicId;
}

async function publishImage(c, imageId) {
  const res = await c.fetch("/api/community/images", json({ imageId }));
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200 || !body.publicId) {
    throw new Error(`image publish failed: ${res.status} ${JSON.stringify(body)}`);
  }
  return body; // { publicId, characterPublicId, url }
}

async function react(c, targetKind, targetId, emoji = "♥") {
  const res = await c.fetch("/api/community/reactions", json({ targetKind, targetId, emoji }));
  return res.status;
}

async function comment(c, targetKind, targetId, body) {
  const res = await c.fetch("/api/community/comments", json({ targetKind, targetId, body }));
  const out = await res.json().catch(() => ({}));
  return { status: res.status, id: out.id ?? null };
}

// ── SQL assertion helpers ────────────────────────────────────────────────────

async function removedKindOf(pool, table, idCol, id) {
  const r = await pool.query(`SELECT removed_kind FROM ${table} WHERE ${idCol} = $1`, [id]);
  return r.rows[0] ? (r.rows[0].removed_kind ?? "live") : "missing";
}

/** Compare a cascade section against an expected set (order-insensitive). */
function sameSet(items, expected) {
  const a = new Set(items.map((i) => `${i.kind}:${i.id}`));
  const b = new Set(expected.map((i) => `${i.kind}:${i.id}`));
  return a.size === b.size && [...a].every((x) => b.has(x));
}

// ── The suite ────────────────────────────────────────────────────────────────

async function run(pool, removal) {
  console.log(`\nRemoval cascades (slice 7a) → ${BASE}\n`);

  // ── Accounts ───────────────────────────────────────────────────────────────
  const creator = await makeUser(pool, CREATOR_EMAIL, "Rin Creator", { handle: H("cre") });
  const publisher = await makeUser(pool, PUBLISHER_EMAIL, "Mika Publisher", { handle: H("pub") });
  const forker = await makeUser(pool, FORKER_EMAIL, "Lio Forker", { handle: H("frk") });
  const reader = await makeUser(pool, READER_EMAIL, "Aya Reader", { handle: H("rdr") });
  const scrubUser = await makeUser(pool, SCRUB_EMAIL, "Scrub S", { handle: H("scr") });
  const cascadeUser = await makeUser(pool, CASCADE_EMAIL, "Cascade C", { handle: H("cas") });
  const doomed = await makeUser(pool, DOOMED_EMAIL, "Doomed D", { handle: H("doo") });
  const banned = await makeUser(pool, BANNED_EMAIL, "Banned B", { handle: H("ban") });
  await makeUser(pool, ADMIN_EMAIL, "Admin M", {});

  const creatorId = await userId(pool, CREATOR_EMAIL);
  const publisherId = await userId(pool, PUBLISHER_EMAIL);
  const forkerId = await userId(pool, FORKER_EMAIL);
  const readerId = await userId(pool, READER_EMAIL);
  const scrubId = await userId(pool, SCRUB_EMAIL);
  const cascadeId = await userId(pool, CASCADE_EMAIL);
  const doomedId = await userId(pool, DOOMED_EMAIL);
  const bannedId = await userId(pool, BANNED_EMAIL);
  const adminId = await userId(pool, ADMIN_EMAIL);
  await pool.query(`UPDATE "user" SET role = 'admin' WHERE id = $1`, [adminId]);

  // ── Content fixtures ───────────────────────────────────────────────────────
  // Personas (each publisher of a chat needs a published ACTIVE persona — B1).
  const personas = {};
  for (const [key, c, name] of [
    ["creator", creator, `Craft Persona ${RUN}`],
    ["reader", reader, `Read Persona ${RUN}`],
    ["scrub", scrubUser, `ScrubChip Persona ${RUN}`],
    ["cascade", cascadeUser, `CascadePin Persona ${RUN}`],
    ["doomed", doomed, `Doom Persona ${RUN}`],
    ["banned", banned, `Ban Persona ${RUN}`],
    ["forker", forker, `Fork Persona ${RUN}`],
  ]) {
    const p = await createPersona(c, name, `persona of ${name}`);
    personas[key] = { id: p.id, name, publicId: (await publishPersona(c, p.id)).publicId };
  }

  // Characters. C1 stays LIVE for the whole suite (the page other rows publish
  // onto); C2 hosts the chat row; C3 the character row; C4 belongs to the
  // account-deletion user.
  const c1 = await seedCharacter(pool, creatorId, { tag: "a", name: `Rm Anchor ${RUN}`, avatarTag: "av-a" });
  const c2 = await seedCharacter(pool, creatorId, { tag: "b", name: `Rm Story Host ${RUN}`, avatarTag: "av-b" });
  const c3 = await seedCharacter(pool, creatorId, { tag: "c", name: `Rm Origin ${RUN}`, avatarTag: "av-c" });
  const c4 = await seedCharacter(pool, doomedId, { tag: "f", name: `Rm Doomed Char ${RUN}`, avatarTag: "av-f" });
  const C1 = (await publishCharacter(creator, c1.lineageId)).publicId;
  const C2 = (await publishCharacter(creator, c2.lineageId)).publicId;
  const C3 = (await publishCharacter(creator, c3.lineageId)).publicId;
  const C4 = (await publishCharacter(doomed, c4.lineageId)).publicId;

  // Holder lineages so other users can publish images onto these pages
  // (publicCharacterForLineage resolves an unedited clone's card).
  const pubHold1 = await seedCharacter(pool, publisherId, { tag: "h1", cardId: c1.cardId, name: "x" });
  const pubHold3 = await seedCharacter(pool, publisherId, { tag: "h3", cardId: c3.cardId, name: "x" });
  const dooHold1 = await seedCharacter(pool, doomedId, { tag: "h4", cardId: c1.cardId, name: "x" });
  const banHold1 = await seedCharacter(pool, bannedId, { tag: "h5", cardId: c1.cardId, name: "x" });

  // Published images: I1 on C1 (the image row), I2 on C3 (the character
  // cascade), I3/I4 on C1 (account deletion / ban sweeps).
  const i1 = await seedImage(pool, publisherId, pubHold1.lineageId, "i1");
  const i2 = await seedImage(pool, publisherId, pubHold3.lineageId, "i2");
  const i3 = await seedImage(pool, doomedId, dooHold1.lineageId, "i3");
  const i4 = await seedImage(pool, bannedId, banHold1.lineageId, "i4");
  const I1 = (await publishImage(publisher, i1.id)).publicId;
  const I2 = (await publishImage(publisher, i2.id)).publicId;
  const I3 = (await publishImage(doomed, i3.id)).publicId;
  const I4 = (await publishImage(banned, i4.id)).publicId;

  // Published chats. Distinctive message content drives the highlight check.
  const HIGHLIGHT_MSG = `The moonlit oath of run ${RUN}`;
  const s1Chat = await seedChat(pool, creatorId, c2.cardId, [
    { role: "user", content: "hello there" },
    { role: "character", content: HIGHLIGHT_MSG },
  ]);
  const S1 = await publishChat(creator, s1Chat, `Story One ${RUN}`);
  const s2Chat = await seedChat(pool, creatorId, c3.cardId, [
    { role: "user", content: "origin tale" },
    { role: "character", content: "so it begins" },
  ]);
  const S2 = await publishChat(creator, s2Chat, `Origin Story ${RUN}`);
  const s4Chat = await seedChat(pool, scrubId, c1.cardId, [
    { role: "user", content: "scrub my chip" },
    { role: "character", content: "chip stays neutral" },
  ]);
  const S4 = await publishChat(scrubUser, s4Chat, `Scrub Story ${RUN}`);
  const s5Chat = await seedChat(pool, cascadeId, c1.cardId, [
    { role: "user", content: "cascade me" },
    { role: "character", content: "gone with the persona" },
  ]);
  const S5 = await publishChat(cascadeUser, s5Chat, `Cascade Story ${RUN}`);
  const s6Chat = await seedChat(pool, doomedId, c4.cardId, [
    { role: "user", content: "doomed story" },
    { role: "character", content: "the end" },
  ]);
  const S6 = await publishChat(doomed, s6Chat, `Doomed Story ${RUN}`);
  const s7Chat = await seedChat(pool, readerId, c4.cardId, [
    { role: "user", content: "reader on doomed char" },
    { role: "character", content: "still here?" },
  ]);
  const S7 = await publishChat(reader, s7Chat, `Reader Story ${RUN}`);

  // Forks of S1: F1 published, F2 private.
  const f1 = await forker.fetch(`/api/community/chats/${S1}/fork`, json({}));
  const f1Body = await f1.json().catch(() => ({}));
  if (f1.status !== 200 || !f1Body.chatId) throw new Error(`fork failed: ${f1.status}`);
  const F1 = await publishChat(forker, f1Body.chatId, `Fork One ${RUN}`);
  const f2 = await forker.fetch(`/api/community/chats/${S1}/fork`, json({}));
  const f2Body = await f2.json().catch(() => ({}));
  if (f2.status !== 200 || !f2Body.chatId) throw new Error(`private fork failed: ${f2.status}`);
  const F2_CHAT = f2Body.chatId;

  // Remix of C3, renamed (H2) and published.
  const rmx = await forker.fetch("/api/community/remix", json({ publicId: C3 }));
  const rmxBody = await rmx.json().catch(() => ({}));
  if (rmx.status !== 200 || !rmxBody.lineageId) throw new Error(`remix failed: ${rmx.status}`);
  const rn = await forker.fetch(
    `/api/characters/${encodeURIComponent(rmxBody.lineageId)}/rename`,
    json({ name: `Rm Origin Redux ${RUN}` }),
  );
  if (rn.status !== 200) throw new Error(`rename failed: ${rn.status}`);
  const R1 = (await publishCharacter(forker, rmxBody.lineageId)).publicId;

  // Social rows on I1 (must survive its removal, unreachable).
  check("reader reacts to I1", (await react(reader, "image", I1)) === 200);
  const i1Comment = await comment(reader, "image", I1, "lovely image");
  check("reader comments on I1", i1Comment.status === 200);
  // An OPEN report on I1 — the removal must close it (J2: "which reports it
  // resolved").
  check(
    "reader reports I1",
    (await reader.fetch("/api/community/reports", json({ targetKind: "image", targetId: I1, reason: "spam" }))).status === 200,
  );
  // A reaction on S1's second message → a highlight on C2's page.
  check(
    "reader reacts to a message of S1 (highlight fuel)",
    (await react(reader, "chat_message", `${S1}:2`)) === 200,
  );

  // Give the persona version rows avatar bytes so the scrub's avatar-404 is
  // provable over HTTP (published avatar-less by default — the route would 404
  // for the wrong reason).
  await pool.query(
    `UPDATE published_persona_version SET avatar_blob = $1 WHERE public_id = $2`,
    [Buffer.from("fake-persona-avatar"), personas.scrub.publicId],
  );

  // Pre-removal sanity (what the assertions below flip).
  {
    const c2Page = await client().page(`/c/${C2}`);
    const html = await c2Page.text();
    check("pre: C2's page shows the S1 highlight", html.includes(HIGHLIGHT_MSG));
    const gallery = await client().page("/gallery");
    const ghtml = await gallery.text();
    check("pre: /gallery shows I1", ghtml.includes(I1));
    const avatar = await client().fetch(
      `/api/public-avatar/persona/${personas.scrub.publicId}/1`,
    );
    check("pre: scrub persona version avatar serves", avatar.status === 200, `status ${avatar.status}`);
  }

  // ═══ §5 row: IMAGE ═══════════════════════════════════════════════════════
  console.log("\n§5 row — image:");
  const imgRes = await removal.moderationRemove({
    adminUserId: adminId,
    targetKind: "image",
    targetId: I1,
    reason: "harassment",
  });
  check("moderationRemove(image) ok", imgRes.ok === true);
  check("image tombstoned `moderation`", (await removedKindOf(pool, "published_image", "public_id", I1)) === "moderation");
  check(
    "cascade.removed is exactly the image",
    imgRes.ok && sameSet(imgRes.cascade.removed, [{ kind: "image", id: I1 }]),
    JSON.stringify(imgRes.ok ? imgRes.cascade.removed : null),
  );
  check("cascade flags nothing, scrubs nothing", imgRes.ok && imgRes.cascade.flagged.length === 0 && imgRes.cascade.scrubbed.length === 0);
  check(
    "purge receipt is exactly I1's /img URL",
    imgRes.ok && imgRes.cascade.purgedUrls.length === 1 && imgRes.cascade.purgedUrls[0].endsWith(`/img/${i1.hash}`),
    JSON.stringify(imgRes.ok ? imgRes.cascade.purgedUrls : null),
  );
  {
    const audit = await pool.query(
      `SELECT admin_user_id, action, reason, cascade FROM moderation_action WHERE target_kind = 'image' AND target_id = $1`,
      [I1],
    );
    check("ONE audit row for the cascade", audit.rows.length === 1);
    const row = audit.rows[0];
    check(
      "audit row: admin + action + reason",
      row && row.admin_user_id === adminId && row.action === "remove" && row.reason === "harassment",
    );
    // jsonb reorders object keys — compare section by section, not by string.
    check(
      "audit cascade jsonb matches the returned cascade",
      row &&
        imgRes.ok &&
        sameSet(row.cascade.removed, imgRes.cascade.removed) &&
        sameSet(row.cascade.flagged, imgRes.cascade.flagged) &&
        sameSet(row.cascade.scrubbed, imgRes.cascade.scrubbed) &&
        JSON.stringify(row.cascade.purgedUrls) === JSON.stringify(imgRes.cascade.purgedUrls) &&
        JSON.stringify(row.cascade.resolvedReports) === JSON.stringify(imgRes.cascade.resolvedReports),
    );
    const rep = await pool.query(
      `SELECT id, resolved_by, resolution FROM content_report WHERE target_kind = 'image' AND target_id = $1`,
      [I1],
    );
    check(
      "the open report on I1 resolved `removed` by the admin",
      rep.rows.length === 1 && rep.rows[0].resolved_by === adminId && rep.rows[0].resolution === "removed",
      JSON.stringify(rep.rows),
    );
    check(
      "…and its id is in cascade.resolvedReports",
      imgRes.ok && rep.rows[0] && imgRes.cascade.resolvedReports.includes(rep.rows[0].id),
    );
    const note = await pool.query(
      `SELECT user_id, reason FROM notification WHERE kind = 'content_removed' AND target_kind = 'image' AND target_id = $1`,
      [I1],
    );
    check(
      "content_removed notification to the PUBLISHER with the reason category",
      note.rows.length === 1 && note.rows[0].user_id === publisherId && note.rows[0].reason === "harassment",
      JSON.stringify(note.rows),
    );
    check(
      "the notification names no actor (moderator identity never stored)",
      (await pool.query(
        `SELECT last_actor_user_id FROM notification WHERE kind = 'content_removed' AND target_id = $1`,
        [I1],
      )).rows[0]?.last_actor_user_id === null,
    );
    const inbox = await publisher.page("/inbox");
    const ihtml = await inbox.text();
    check(
      "/inbox renders the removal with its reason label",
      inbox.status === 200 && /removed by moderation/i.test(ihtml) && ihtml.includes("Harassment or hate"),
    );
  }
  {
    const reactions = await pool.query(
      `SELECT count(*)::int AS n FROM reaction WHERE target_kind = 'image' AND target_id = $1`,
      [I1],
    );
    const comments = await pool.query(
      `SELECT count(*)::int AS n, bool_and(removed_at IS NULL) AS live FROM comment WHERE target_kind = 'image' AND target_id = $1`,
      [I1],
    );
    check("I1's reaction row RETAINED", reactions.rows[0].n === 1);
    check("I1's comment row RETAINED (not tombstoned)", comments.rows[0].n === 1 && comments.rows[0].live === true);
    check("…but a new reaction on I1 is refused (unreachable)", (await react(reader, "image", I1, "✦")) === 404);
    check(
      "…and a new report on I1 is refused",
      (await reader.fetch("/api/community/reports", json({ targetKind: "image", targetId: I1, reason: "spam" }))).status === 404,
    );
    const gallery = await client().page("/gallery");
    check("/gallery no longer lists I1", !(await gallery.text()).includes(I1));
    const c1Page = await client().page(`/c/${C1}`);
    check("C1's gallery grid no longer lists I1", !(await c1Page.text()).includes(I1));
  }

  // ═══ §5 row: CHAT ════════════════════════════════════════════════════════
  console.log("\n§5 row — chat:");
  const chatRes = await removal.moderationRemove({
    adminUserId: adminId,
    targetKind: "chat",
    targetId: S1,
    reason: "nonconsensual",
  });
  check("moderationRemove(chat) ok", chatRes.ok === true);
  check("S1 tombstoned `moderation`", (await removedKindOf(pool, "published_chat", "public_id", S1)) === "moderation");
  check(
    "cascade.removed is exactly the chat (highlights are derived, forks stay)",
    chatRes.ok && sameSet(chatRes.cascade.removed, [{ kind: "chat", id: S1 }]),
    JSON.stringify(chatRes.ok ? chatRes.cascade.removed : null),
  );
  check("published fork F1 still LIVE", (await removedKindOf(pool, "published_chat", "public_id", F1)) === "live");
  check(
    "F1 auto-flagged in the cascade audit",
    chatRes.ok && sameSet(chatRes.cascade.flagged, [{ kind: "chat", id: F1 }]),
  );
  {
    const flag = await pool.query(
      `SELECT reporter_user_id, reason, note FROM content_report WHERE target_kind = 'chat' AND target_id = $1`,
      [F1],
    );
    check(
      "content_report row: reason `other`, note `parent removed`, filed by the admin",
      flag.rows.length === 1 && flag.rows[0].reason === "other" && flag.rows[0].note === "parent removed" && flag.rows[0].reporter_user_id === adminId,
      JSON.stringify(flag.rows),
    );
    const priv = await pool.query(`SELECT id FROM chat WHERE id = $1`, [F2_CHAT]);
    check("private fork untouched", priv.rows.length === 1);
    const stub = await client().page(`/s/${S1}`);
    const shtml = await stub.text();
    check(
      "/s/S1 renders the moderation stub (200 + noindex, no transcript)",
      stub.status === 200 && /Removed by moderation/i.test(shtml) && /noindex/i.test(shtml) && !shtml.includes(HIGHLIGHT_MSG),
    );
    const forkPage = await client().page(`/s/${F1}`);
    check("F1's own page still renders (a fork outlives its source)", forkPage.status === 200);
    // The chain ROW (§1.3): the private room's "Forked from" banner is the
    // chat chain's surface, and it must keep resolving to the tombstoned
    // source rather than dropping the provenance silently.
    const chain = await forks.forkProvenanceForChat(forkerId, F2_CHAT);
    check(
      "the fork's chain row still resolves, marked removed",
      chain !== null && chain.publicId === S1 && chain.removed === true,
      JSON.stringify(chain),
    );
    const c2Page = await client().page(`/c/${C2}`);
    check("S1's highlight VANISHED from C2's page (by query)", !(await c2Page.text()).includes(HIGHLIGHT_MSG));
    const note = await pool.query(
      `SELECT user_id, reason FROM notification WHERE kind = 'content_removed' AND target_kind = 'chat' AND target_id = $1`,
      [S1],
    );
    check(
      "content_removed notification to the author, reason `nonconsensual`",
      note.rows.length === 1 && note.rows[0].user_id === creatorId && note.rows[0].reason === "nonconsensual",
    );
  }

  // ═══ §5 row: CHARACTER ═══════════════════════════════════════════════════
  console.log("\n§5 row — character:");
  const charRes = await removal.moderationRemove({
    adminUserId: adminId,
    targetKind: "character",
    targetId: C3,
    reason: "underage",
  });
  check("moderationRemove(character) ok", charRes.ok === true);
  check("C3 tombstoned `moderation`", (await removedKindOf(pool, "published_character", "public_id", C3)) === "moderation");
  check("its published image I2 removed WITH it", (await removedKindOf(pool, "published_image", "public_id", I2)) === "moderation");
  check("its featuring chat S2 removed WITH it", (await removedKindOf(pool, "published_chat", "public_id", S2)) === "moderation");
  check(
    "cascade.removed is exactly {character, image, chat}",
    charRes.ok &&
      sameSet(charRes.cascade.removed, [
        { kind: "character", id: C3 },
        { kind: "image", id: I2 },
        { kind: "chat", id: S2 },
      ]),
    JSON.stringify(charRes.ok ? charRes.cascade.removed : null),
  );
  check("remix R1 still LIVE (flagged, never blind-removed)", (await removedKindOf(pool, "published_character", "public_id", R1)) === "live");
  check(
    "R1 auto-flagged in the cascade audit",
    charRes.ok && sameSet(charRes.cascade.flagged, [{ kind: "character", id: R1 }]),
  );
  check(
    "purge receipt covers exactly I2's bytes",
    charRes.ok && charRes.cascade.purgedUrls.length === 1 && charRes.cascade.purgedUrls[0].endsWith(`/img/${i2.hash}`),
  );
  {
    const flag = await pool.query(
      `SELECT note FROM content_report WHERE target_kind = 'character' AND target_id = $1`,
      [R1],
    );
    check("content_report row for R1 (`parent removed`)", flag.rows.length === 1 && flag.rows[0].note === "parent removed");
    const stub = await client().page(`/c/${C3}`);
    check("/c/C3 renders the moderation stub", stub.status === 200 && /Removed by moderation/i.test(await stub.text()));
    const remixPage = await client().page(`/c/${R1}`);
    const rhtml = await remixPage.text();
    check(
      "R1's lineage chain still names the removed parent (chain rows survive)",
      remixPage.status === 200 && rhtml.includes(`Rm Origin ${RUN}`),
    );
    const note = await pool.query(
      `SELECT user_id, reason FROM notification WHERE kind = 'content_removed' AND target_kind = 'character' AND target_id = $1`,
      [C3],
    );
    check(
      "ONE notification per cascade — to the character's creator only",
      note.rows.length === 1 && note.rows[0].user_id === creatorId && note.rows[0].reason === "underage",
    );
    const collateral = await pool.query(
      `SELECT count(*)::int AS n FROM notification WHERE kind = 'content_removed' AND target_id = ANY($1::text[])`,
      [[I2, S2]],
    );
    check("cascaded children notify nobody (one per cascade)", collateral.rows[0].n === 0);
  }

  // ═══ §5 row: PERSONA (scrub-only) ════════════════════════════════════════
  console.log("\n§5 row — persona, scrub-only:");
  const scrubRes = await removal.moderationRemove({
    adminUserId: adminId,
    targetKind: "persona",
    targetId: personas.scrub.publicId,
    reason: "harassment",
    depth: "scrub",
  });
  check("moderationRemove(persona, scrub) ok", scrubRes.ok === true);
  check(
    "persona tombstoned `moderation`",
    (await removedKindOf(pool, "published_persona", "public_id", personas.scrub.publicId)) === "moderation",
  );
  check(
    "cascade: removed = {persona}, scrubbed = {persona}, nothing else",
    scrubRes.ok &&
      sameSet(scrubRes.cascade.removed, [{ kind: "persona", id: personas.scrub.publicId }]) &&
      sameSet(scrubRes.cascade.scrubbed, [{ kind: "persona", id: personas.scrub.publicId }]),
  );
  check("featuring chat S4 STANDS", (await removedKindOf(pool, "published_chat", "public_id", S4)) === "live");
  {
    const story = await client().page(`/s/${S4}`);
    const html = await story.text();
    check(
      "S4's persona chip flattened to neutral \"User\" (name gone, story live)",
      story.status === 200 && !html.includes(personas.scrub.name) && /chip stays neutral/.test(html),
    );
    const avatar = await client().fetch(`/api/public-avatar/persona/${personas.scrub.publicId}/1`);
    check("the scrubbed persona's version avatar 404s", avatar.status === 404, `status ${avatar.status}`);
    const stub = await client().page(`/p/${personas.scrub.publicId}`);
    check("/p renders the moderation stub", stub.status === 200 && /Removed by moderation/i.test(await stub.text()));
  }

  // ═══ §5 row: PERSONA (scrub + cascade) ═══════════════════════════════════
  console.log("\n§5 row — persona, scrub+cascade:");
  const cascRes = await removal.moderationRemove({
    adminUserId: adminId,
    targetKind: "persona",
    targetId: personas.cascade.publicId,
    reason: "spam",
    depth: "cascade",
  });
  check("moderationRemove(persona, cascade) ok", cascRes.ok === true);
  check(
    "cascade.removed = {persona, featuring chat}",
    cascRes.ok &&
      sameSet(cascRes.cascade.removed, [
        { kind: "persona", id: personas.cascade.publicId },
        { kind: "chat", id: S5 },
      ]),
    JSON.stringify(cascRes.ok ? cascRes.cascade.removed : null),
  );
  check("S5 tombstoned `moderation`", (await removedKindOf(pool, "published_chat", "public_id", S5)) === "moderation");
  {
    const stub = await client().page(`/s/${S5}`);
    check("/s/S5 renders the moderation stub", stub.status === 200 && /Removed by moderation/i.test(await stub.text()));
    const note = await pool.query(
      `SELECT user_id, reason FROM notification WHERE kind = 'content_removed' AND target_kind = 'persona' AND target_id = $1`,
      [personas.cascade.publicId],
    );
    check(
      "notification to the persona's owner, reason `spam`",
      note.rows.length === 1 && note.rows[0].user_id === cascadeId && note.rows[0].reason === "spam",
    );
  }

  // ═══ Idempotence / miss family ═══════════════════════════════════════════
  console.log("\nmiss family:");
  {
    const again = await removal.moderationRemove({
      adminUserId: adminId,
      targetKind: "image",
      targetId: I1,
      reason: "spam",
    });
    check("re-removing a tombstone → already_removed", !again.ok && again.code === "already_removed");
    const audits = await pool.query(
      `SELECT count(*)::int AS n FROM moderation_action WHERE target_id = $1`,
      [I1],
    );
    check("…and writes NO second audit row", audits.rows[0].n === 1);
    const ghost = await removal.moderationRemove({
      adminUserId: adminId,
      targetKind: "chat",
      targetId: "nonexistent000",
      reason: "spam",
    });
    check("unknown target → not_found", !ghost.ok && ghost.code === "not_found");
  }

  // ═══ dismiss (J2: content stands, reports close, audit row lands) ════════
  console.log("\ndismiss:");
  {
    check(
      "reader reports C1",
      (await reader.fetch("/api/community/reports", json({ targetKind: "character", targetId: C1, reason: "spam" }))).status === 200,
    );
    const dis = await removal.moderationDismiss({
      adminUserId: adminId,
      targetKind: "character",
      targetId: C1,
      reason: "spam",
    });
    check("moderationDismiss ok, one report resolved", dis.ok && dis.resolvedReports.length === 1);
    const rep = await pool.query(
      `SELECT resolved_by, resolution FROM content_report WHERE target_kind = 'character' AND target_id = $1`,
      [C1],
    );
    check(
      "the report is closed `dismissed` by the admin",
      rep.rows.length === 1 && rep.rows[0].resolved_by === adminId && rep.rows[0].resolution === "dismissed",
    );
    check("C1 UNTOUCHED (dismiss removes nothing)", (await removedKindOf(pool, "published_character", "public_id", C1)) === "live");
    const audit = await pool.query(
      `SELECT action FROM moderation_action WHERE target_kind = 'character' AND target_id = $1`,
      [C1],
    );
    check("audit row action = `dismiss`", audit.rows.length === 1 && audit.rows[0].action === "dismiss");
    const note = await pool.query(
      `SELECT count(*)::int AS n FROM notification WHERE kind = 'content_removed' AND target_id = $1`,
      [C1],
    );
    check("a dismiss notifies nobody", note.rows[0].n === 0);
  }

  // ═══ moderation remove: COMMENT (no matrix cascade — the slot survives) ══
  console.log("\nmoderation remove — comment:");
  {
    const c = await comment(reader, "character", C1, `An offending remark ${RUN}`);
    check("reader comments on C1", c.status === 200 && c.id !== null);
    const res = await removal.moderationRemove({
      adminUserId: adminId,
      targetKind: "comment",
      targetId: c.id,
      reason: "harassment",
    });
    check(
      "moderationRemove(comment): removed = {comment}, nothing else",
      res.ok && sameSet(res.cascade.removed, [{ kind: "comment", id: c.id }]) && res.cascade.purgedUrls.length === 0,
    );
    const row = await pool.query(`SELECT removed_kind, body FROM comment WHERE id = $1`, [c.id]);
    check("comment tombstoned `moderation`, body retained in row", row.rows[0]?.removed_kind === "moderation" && row.rows[0]?.body.length > 0);
    const page = await client().page(`/c/${C1}`);
    const html = await page.text();
    check(
      "C1's thread shows the moderation placeholder, never the body",
      /Comment removed by moderation/i.test(html) && !html.includes(`An offending remark ${RUN}`),
    );
    const note = await pool.query(
      `SELECT user_id, reason FROM notification WHERE kind = 'content_removed' AND target_kind = 'comment' AND target_id = $1`,
      [c.id],
    );
    check(
      "author notified with the reason",
      note.rows.length === 1 && note.rows[0].user_id === readerId && note.rows[0].reason === "harassment",
    );
  }

  // ═══ moderation remove: BIO (a scrub — the columns clear, no tombstone) ══
  console.log("\nmoderation remove — bio:");
  {
    const set = await reader.fetch("/api/community/profile", json({ bio: `Violating bio ${RUN}`, bioLink: "" }));
    check("reader sets a bio", set.status === 200, `status ${set.status}`);
    const res = await removal.moderationRemove({
      adminUserId: adminId,
      targetKind: "bio",
      targetId: readerId,
      reason: "spam",
    });
    check(
      "moderationRemove(bio): scrubbed = {bio}, removed empty",
      res.ok && sameSet(res.cascade.scrubbed, [{ kind: "bio", id: readerId }]) && res.cascade.removed.length === 0,
    );
    const row = await pool.query(`SELECT bio, bio_link FROM "user" WHERE id = $1`, [readerId]);
    check("bio columns cleared", row.rows[0]?.bio === null && row.rows[0]?.bio_link === null);
    const note = await pool.query(
      `SELECT count(*)::int AS n FROM notification WHERE kind = 'content_removed' AND target_kind = 'bio' AND target_id = $1`,
      [readerId],
    );
    check("author notified", note.rows[0].n === 1);
    const again = await removal.moderationRemove({
      adminUserId: adminId,
      targetKind: "bio",
      targetId: readerId,
      reason: "spam",
    });
    check("re-removing an empty bio → already_removed", !again.ok && again.code === "already_removed");
  }

  // ═══ moderation remove: CHAT_MESSAGE (resolves to its story) ═════════════
  console.log("\nmoderation remove — chat_message:");
  {
    const s8Chat = await seedChat(pool, readerId, c1.cardId, [
      { role: "user", content: "fine opener" },
      { role: "character", content: `the offending line ${RUN}` },
    ]);
    const S8 = await publishChat(reader, s8Chat, `Message Story ${RUN}`);
    check(
      "publisher reports message S8:1",
      (await publisher.fetch("/api/community/reports", json({ targetKind: "chat_message", targetId: `${S8}:1`, reason: "harassment" }))).status === 200,
    );
    const res = await removal.moderationRemove({
      adminUserId: adminId,
      targetKind: "chat_message",
      targetId: `${S8}:2`,
      reason: "harassment",
    });
    check(
      "moderationRemove(chat_message) removes the STORY",
      res.ok && sameSet(res.cascade.removed, [{ kind: "chat", id: S8 }]),
    );
    check("S8 tombstoned `moderation`", (await removedKindOf(pool, "published_chat", "public_id", S8)) === "moderation");
    const audit = await pool.query(
      `SELECT action FROM moderation_action WHERE target_kind = 'chat_message' AND target_id = $1`,
      [`${S8}:2`],
    );
    check("audit row keeps the MESSAGE-level target", audit.rows.length === 1 && audit.rows[0].action === "remove");
    const rep = await pool.query(
      `SELECT resolution FROM content_report WHERE target_kind = 'chat_message' AND target_id = $1`,
      [`${S8}:1`],
    );
    check(
      "the sibling message report resolved with the story",
      rep.rows.length === 1 && rep.rows[0].resolution === "removed",
    );
    const note = await pool.query(
      `SELECT user_id, reason FROM notification WHERE kind = 'content_removed' AND target_kind = 'chat_message' AND target_id = $1`,
      [`${S8}:2`],
    );
    check(
      "author notified at the message-level target",
      note.rows.length === 1 && note.rows[0].user_id === readerId && note.rows[0].reason === "harassment",
    );
  }

  // ═══ §5 row: ACCOUNT DELETION (over the real HTTP flow) ══════════════════
  console.log("\n§5 row — account deletion:");
  // The flatten probe: doomed comments on the reader's story BEFORE deleting,
  // so the reader's inbox names @doo… now and "Someone" after.
  check("doomed comments on S7 (flatten probe)", (await comment(doomed, "chat", S7, "was here")).status === 200);
  {
    const inbox = await reader.page("/inbox");
    check("pre: reader's inbox names the doomed actor", (await inbox.text()).includes(`@${H("doo")}`));
  }
  const del = await doomed.fetch("/api/auth/delete-user", json({ password: PASSWORD }));
  check("account deletion accepted", del.status === 200, `status ${del.status}`);
  await new Promise((r) => setTimeout(r, 1500)); // afterDelete hook is async
  check("doomed persona → `account`", (await removedKindOf(pool, "published_persona", "public_id", personas.doomed.publicId)) === "account");
  check("doomed character C4 → `account`", (await removedKindOf(pool, "published_character", "public_id", C4)) === "account");
  check("doomed story S6 → `account`", (await removedKindOf(pool, "published_chat", "public_id", S6)) === "account");
  check("doomed image I3 (on ANOTHER page) → `account`", (await removedKindOf(pool, "published_image", "public_id", I3)) === "account");
  check(
    "READER's story featuring C4 removed transitively, kind `account`",
    (await removedKindOf(pool, "published_chat", "public_id", S7)) === "account",
  );
  {
    const cmt = await pool.query(
      `SELECT removed_kind FROM comment WHERE user_id = $1 AND target_id = $2`,
      [doomedId, S7],
    );
    check("doomed's comment tombstoned `account`", cmt.rows[0]?.removed_kind === "account");
    const audits = await pool.query(
      `SELECT count(*)::int AS n FROM moderation_action WHERE target_id = ANY($1::text[])`,
      [[C4, S6, S7, I3, personas.doomed.publicId, doomedId]],
    );
    check("account deletion writes NO moderation_action row", audits.rows[0].n === 0);
    const notes = await pool.query(
      `SELECT count(*)::int AS n FROM notification WHERE kind = 'content_removed' AND target_id = ANY($1::text[])`,
      [[C4, S6, S7, I3, personas.doomed.publicId]],
    );
    check("account deletion sends NO content_removed notifications", notes.rows[0].n === 0);
    const stub = await client().page(`/c/${C4}`);
    const shtml = await stub.text();
    check("/c/C4 renders the account stub (200 + noindex)", stub.status === 200 && /noindex/i.test(shtml) && /deleted/i.test(shtml));
    const inbox = await reader.page("/inbox");
    const ihtml = await inbox.text();
    check("reader's inbox actor flattened to \"Someone\"", !ihtml.includes(`@${H("doo")}`));
  }

  // ═══ §5 row: BAN ═════════════════════════════════════════════════════════
  console.log("\n§5 row — ban:");
  check(
    "publisher reports I4 (a ban must close it)",
    (await publisher.fetch("/api/community/reports", json({ targetKind: "image", targetId: I4, reason: "spam" }))).status === 200,
  );
  const banRes = await removal.banUser({ adminUserId: adminId, userId: bannedId, reason: "spam" });
  check("banUser ok", banRes.ok === true);
  {
    const row = await pool.query(`SELECT banned, "banReason" FROM "user" WHERE id = $1`, [bannedId]);
    check("user locked (banned + reason)", row.rows[0]?.banned === true && row.rows[0]?.banReason === "spam");
    const sessions = await pool.query(`SELECT count(*)::int AS n FROM session WHERE "userId" = $1`, [bannedId]);
    check("sessions revoked", sessions.rows[0].n === 0);
    // IMMEDIATELY — with the signed session-data cookie still in the jar. The
    // getSession ban gate re-reads `user.banned` from the database on every
    // resolution, so Better Auth's ≤5-min cookie cache cannot keep a banned
    // account signed in.
    const authed = await banned.fetch("/api/personas");
    check(
      "the open session is dead IMMEDIATELY (cookie cache still warm)",
      authed.status !== 200,
      `status ${authed.status}`,
    );
    const signin = await client().fetch(
      "/api/auth/sign-in/email",
      json({ email: BANNED_EMAIL, password: PASSWORD }),
    );
    check("sign-in refused", signin.status !== 200, `status ${signin.status}`);
    check("banned persona → `account`", (await removedKindOf(pool, "published_persona", "public_id", personas.banned.publicId)) === "account");
    check("banned image I4 → `account`", (await removedKindOf(pool, "published_image", "public_id", I4)) === "account");
    const audit = await pool.query(
      `SELECT action, target_kind, target_id, reason, cascade FROM moderation_action WHERE action = 'ban' AND target_id = $1`,
      [bannedId],
    );
    check(
      "ONE ban audit row: target_kind `account`, reason recorded",
      audit.rows.length === 1 && audit.rows[0].target_kind === "account" && audit.rows[0].reason === "spam",
    );
    const cascade = audit.rows[0]?.cascade;
    check(
      "ban cascade lists everything tombstoned",
      cascade && sameSet(cascade.removed, [
        { kind: "persona", id: personas.banned.publicId },
        { kind: "image", id: I4 },
      ]),
      JSON.stringify(cascade?.removed),
    );
    check(
      "ban cascade purge receipt covers I4",
      cascade && cascade.purgedUrls.length === 1 && cascade.purgedUrls[0].endsWith(`/img/${i4.hash}`),
    );
    const rep = await pool.query(
      `SELECT id, resolution FROM content_report WHERE target_kind = 'image' AND target_id = $1`,
      [I4],
    );
    check(
      "the open report on I4 resolved by the ban",
      rep.rows.length === 1 && rep.rows[0].resolution === "removed" &&
        banRes.ok && banRes.cascade.resolvedReports.includes(rep.rows[0].id),
    );
    const profile = await client().page(`/u/${H("ban")}`);
    check("banned profile 404s", profile.status === 404, `status ${profile.status}`);
    const reban = await removal.banUser({ adminUserId: adminId, userId: bannedId, reason: "spam" });
    check("re-ban → already_banned", !reban.ok && reban.code === "already_banned");
    const ghostBan = await removal.banUser({ adminUserId: adminId, userId: "no-such-user", reason: "spam" });
    check("banning an unknown id → not_found", !ghostBan.ok && ghostBan.code === "not_found");
  }

  // ═══ Browse queries stay clean across the board ══════════════════════════
  console.log("\nbrowse hygiene:");
  {
    const gallery = await client().page("/gallery");
    const ghtml = await gallery.text();
    check("/gallery lists none of the removed images", ![I1, I2, I3, I4].some((id) => ghtml.includes(id)));
    const profile = await client().page(`/u/${H("cre")}`);
    const phtml = await profile.text();
    check(
      "creator's profile shows neither the removed story nor the removed character",
      profile.status === 200 && !phtml.includes(`Story One ${RUN}`) && !phtml.includes(`Rm Origin ${RUN}`),
    );
    const c1Page = await client().page(`/c/${C1}`);
    const chtml = await c1Page.text();
    check(
      "C1's shelf keeps the SCRUB-only story (chats stand) but not the cascaded one",
      c1Page.status === 200 && chtml.includes(`Scrub Story ${RUN}`) && !chtml.includes(`Cascade Story ${RUN}`),
    );
  }

  console.log(`\n${pass} passed, ${fail} failed\n`);
}

// ── main ─────────────────────────────────────────────────────────────────────
loadEnvLocal();
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required (row-level seeding + assertions).");
  process.exit(2);
}

let server = null;
if (!EXTERNAL) {
  try {
    const probe = await fetch(`${BASE}/api/health`);
    if (probe.status < 500) {
      console.error(
        `Something is already listening on :${PORT}. This suite needs its OWN server ` +
          `(fake inference + raised publish knobs). Stop it, or set CHARRM_PORT.`,
      );
      process.exit(2);
    }
  } catch {
    /* nothing there — good */
  }
  server = bootServer();
  if (!(await waitForServer())) {
    console.error("server did not come up");
    try {
      process.kill(-server.pid);
    } catch {
      /* already gone */
    }
    process.exit(1);
  }
}

// The engine under test, imported AFTER env load (its db client reads
// DATABASE_URL at module init). ts-register resolves the `@/` alias + .ts.
// `forks` rides along for the chain-row assertion (the private "Forked from"
// banner is a userId-scoped read with no public HTTP surface).
const removal = await import("@/lib/community/removal");
const forks = await import("@/lib/community/forks");

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
let code = 0;
try {
  await run(pool, removal);
  code = fail > 0 ? 1 : 0;
} catch (err) {
  console.error("\nsuite crashed:", err);
  code = 1;
} finally {
  await pool.end().catch(() => {});
  await cleanup();
  if (server) {
    try {
      process.kill(-server.pid);
    } catch {
      /* already gone */
    }
  }
}
process.exit(code);
