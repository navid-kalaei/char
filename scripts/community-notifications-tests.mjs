// Regression tests for the NOTIFICATION INBOX (community slice 6b, Epic E)
// over the real HTTP stack:
//
//   - AGGREGATION, which is the whole data model: three reactions on one target
//     are ONE open row with count 3 (the partial unique index is the rule), and
//     reading closes that row so the next event opens a fresh one;
//   - decision 17 end to end: a `reacted` row stores NO actor id, whatever the
//     call site passes, and the rendered sentence counts EVENTS ("3 new
//     reactions"), never people;
//   - one write per source action, driven through the REAL flows (react,
//     comment, fork, publish-a-fork, remix, publish-a-remix, publish a new
//     version) — the retro-wiring slices 3–5 deliberately deferred;
//   - the two silences: FAVORITING notifies nobody (Epic G), and no action
//     notifies its own actor (react/comment/fork/publish on your own work);
//   - anonymity: a fork published anonymously reaches the source author WITHOUT
//     naming the publisher (ToS §5 — anonymous to the public, and the source
//     author is the public);
//   - §10.4 fan-out: publishing a new character version notifies the HOLDERS of
//     an older published version, and nobody else — while touching no chat;
//   - isolation: one user's inbox is invisible to another, and `/inbox`
//     requires a session;
//   - the page + chrome: unread badge in the sidebar, unread rows, entries that
//     link to their target, the `content_removed` render (slice 7's write path),
//     and the empty state.
//
//   npm run test:community-notifications
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR. Set CHAR_BASE=<url>
// to run against a running server. REQUIRES DATABASE_URL (seeding + assertions).

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { seedLineage, shortIdOf, shortIdSql } from "./lib/test-ids.mjs";

// 3186: below community-favorites' 3187 (3188 community-images, 3189 character-remix,
// 3190 character-publish, 3191 chat-fork, 3192 chat-publish, 3193 social, 3194 persona,
// 3195 chat-import, 3196 onboarding, 3197 profile/billing, 3198 images/2FA, 3199 e2e).
// A foreign server on the port would "pass" waitForServer with the wrong env — the
// pre-boot guard below aborts loudly.
const PORT = Number(process.env.CHARNOTIF_PORT ?? 3186);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";
const BLOB_DIR = path.join(process.cwd(), "data", "blobs");

const AUTHOR_EMAIL = `charnotif-${RUN}-author@local.dev`;
const ACTOR_EMAIL = `charnotif-${RUN}-actor@local.dev`;
const HOLDER_EMAIL = `charnotif-${RUN}-holder@local.dev`;
const AUTHOR_HANDLE = `cn${RUN}a`;
const ACTOR_HANDLE = `cn${RUN}b`;
const HOLDER_HANDLE = `cn${RUN}h`;
const BYSTANDER_EMAIL = `charnotif-${RUN}-bystander@local.dev`;
const BYSTANDER_HANDLE = `cn${RUN}z`;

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

function client() {
  let cookie = "";
  const self = {
    async fetch(p, opts = {}) {
      const headers = { ...(opts.headers ?? {}), Cookie: cookie };
      if (opts.method && opts.method !== "GET") headers.Origin = BASE;
      const res = await fetch(`${BASE}${p}`, { ...opts, redirect: "manual", headers });
      cookie = cookiesFrom(res, cookie);
      return res;
    },
    /** A PAGE fetch that follows redirects (slug 308s in particular). */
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
    async html(p) {
      return (await self.page(p)).text().catch(() => "");
    },
  };
  return self;
}

const json = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** PATCH twin of json() — the character API's narrow edits (rename, archive)
 *  are a PATCH on the resource since §10 A5 retired the `/rename` verb route. */
const patchJson = (body) => ({
  method: "PATCH",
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
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-charnotif)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-charnotif",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_INFERENCE: "prompt=1;completion=1;cost=0;reply=test",
      // This suite acts faster than any human; every 429 path is asserted at the
      // shared-limiter level (rate-limit tests), not over HTTP.
      CHAR_REACT_RATE_PER_MIN: "1000",
      CHAR_REACT_RATE_PER_DAY: "10000",
      CHAR_COMMENT_RATE_PER_MIN: "1000",
      CHAR_COMMENT_RATE_PER_DAY: "10000",
      CHAR_FORK_RATE_PER_MIN: "1000",
      CHAR_FORK_RATE_PER_DAY: "10000",
      CHAR_FAVORITE_RATE_PER_MIN: "1000",
      CHAR_FAVORITE_RATE_PER_DAY: "10000",
      CHAR_CHAT_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHAT_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_PERSONA_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_PERSONA_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_CHARACTER_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHARACTER_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_CHARACTER_REMIX_RATE_PER_MIN: "1000",
      CHAR_CHARACTER_REMIX_RATE_PER_DAY: "10000",
      CHAR_IMAGE_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_IMAGE_PUBLISH_RATE_PER_DAY: "10000",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

const HASH_PREFIX = crypto.createHash("sha256").update(`charnotif-${RUN}`).digest("hex").slice(0, 16);
const hashFor = (tag) =>
  (HASH_PREFIX + crypto.createHash("sha256").update(tag).digest("hex")).slice(0, 64);
const BLOB_TAGS = ["avatar", "gallery"];

function writeBlob(hash) {
  mkdirSync(BLOB_DIR, { recursive: true });
  writeFileSync(path.join(BLOB_DIR, hash), Buffer.from(`fake-png-${hash.slice(0, 8)}`));
}

async function cleanup() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs) — covers the
    // side-effect tables (notifications by recipient/actor, views, rate hits,
    // usage events) the old hand-rolled list missed.
    await wipeTestFootprint(pool, {
      emailLike: `charnotif-${RUN}%@local.dev`,
      cardIdLike: `charnotif${RUN}%`,
      avatarHashLike: `${HASH_PREFIX}%`,
    });
    if (existsSync(BLOB_DIR)) {
      for (const tag of BLOB_TAGS) rmSync(path.join(BLOB_DIR, hashFor(tag)), { force: true });
    }
  } finally {
    await pool.end().catch(() => {});
  }
}

async function makeUser(pool, email, name, { handle = null } = {}) {
  const c = client();
  const su = await c.fetch("/api/auth/sign-up/email", json({ email, password: PASSWORD, name }));
  if (su.status !== 200) throw new Error(`sign-up failed for ${email}: ${su.status}`);
  const ob = await c.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "female" }));
  if (ob.status >= 300) throw new Error(`onboarding failed for ${email}: ${ob.status}`);
  if (handle) {
    const cl = await c.fetch("/api/community/handle", json({ handle }));
    if (cl.status !== 200) throw new Error(`handle claim failed for ${email}: ${cl.status}`);
  }
  await pool.query(`UPDATE "user" SET "emailVerified" = true WHERE email = $1`, [email]);
  return c;
}

const idOf = async (pool, email) =>
  (await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email])).rows[0]?.id ?? null;

/** A card + a lineage the owner can publish (the publish core reads both). */
async function seedCharacter(pool, uid, { tag, name, avatar = null, lineageId = null }) {
  const cardId = `charnotif${RUN}${tag}`;
  const now = Date.now();
  if (avatar) {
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
      cardId,
      JSON.stringify({ name, spec: "chara_card_v3", description: `${name} description` }),
      avatar,
      now,
    ],
  );
  const lid = lineageId ?? `charnotif-${RUN}-lin-${tag}`;
  await pool.query(
    `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, tags_override, added_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, 'created', NULL, $4) ON CONFLICT (id) DO NOTHING`,
    [lid, uid, cardId, now],
  );
  await pool.query(
    `INSERT INTO character_pointer (user_id, card_id, source, tags_override, added_at)
     VALUES ($1, $2, 'created', NULL, $3) ON CONFLICT DO NOTHING`,
    [uid, cardId, now],
  );
  await pool.query(
    `INSERT INTO character_lineage_history (lineage_id, card_id, seq, at)
     VALUES ($1, $2, 1, $3) ON CONFLICT DO NOTHING`,
    [lid, cardId, now],
  );
  return { lineageId: lid, cardId };
}

/** A generated image the publish gates accept as provenance (§10.2). */
async function seedImage(pool, uid, lineageId, tag) {
  const hash = hashFor(tag);
  const id = `charnotif-${RUN}-img-${tag}`;
  writeBlob(hash);
  await pool.query(
    `INSERT INTO generated_image
       (id, short_id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, negative,
        params, explicit, screen_verdict, screen_reason, created_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, NULL, $4, 'realistic', 'seeded', NULL, '{}'::jsonb, false, 'allow', NULL, $5)`,
    [id, uid, lineageId, hash, Date.now()],
  );
  // §10 A2: the images API names a row by its humane SHORT ref.
  const ref = await shortIdOf(pool, "generated_image", id);
  return { id, ref, hash };
}

async function seedChat(pool, userId, cardId, title) {
  const chatId = crypto.randomUUID();
  const now = Date.now();
  // `lineage_id` is NOT NULL since 0061 and FK-backed since 0065, so the
  // synthetic identity has to be a real lineage row. Per (user, card) so two
  // users chatting the same published card don't share one.
  const lineageId = await seedLineage(pool, userId, `lin-${userId}-${cardId}`, cardId);
  await pool.query(
    `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, created_at, updated_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, $4, $5, $6, $6)`,
    [chatId, userId, cardId, lineageId, title, now],
  );
  const lines = [
    ["character", `Opening line ${RUN}`],
    ["user", `A reply ${RUN}`],
    ["character", `A closing line ${RUN}`],
  ];
  for (let seq = 0; seq < lines.length; seq++) {
    await pool.query(
      `INSERT INTO chat_message (id, chat_id, seq, role, content, at, hidden, swipe_id)
       VALUES ($1, $2, $3, $4, $5, $6, false, NULL)`,
      [crypto.randomUUID(), chatId, seq, lines[seq][0], lines[seq][1], now + seq],
    );
  }
  return chatId;
}

async function createPersona(c, name) {
  const res = await c.fetch("/api/personas", json({ name, description: `${name} description` }));
  const body = await res.json().catch(() => ({}));
  if (!body.persona?.id) throw new Error(`persona create failed: ${res.status}`);
  const pub = await c.fetch("/api/community/personas", json({ personaRef: body.persona.id }));
  if (pub.status !== 200) throw new Error(`persona publish failed: ${pub.status}`);
  return body.persona;
}

// ── notification assertions read the table directly ──────────────────────────

const rowsFor = async (pool, uid, kind = null) => {
  const q = kind
    ? await pool.query(
        `SELECT * FROM notification WHERE user_id = $1 AND kind = $2 ORDER BY last_actor_at`,
        [uid, kind],
      )
    : await pool.query(`SELECT * FROM notification WHERE user_id = $1 ORDER BY last_actor_at`, [uid]);
  return q.rows;
};
const countFor = async (pool, uid) => (await rowsFor(pool, uid)).length;

async function run(pool) {
  console.log(`\nNotification inbox (slice 6b) → ${BASE}\n`);

  // ── Accounts + fixtures ────────────────────────────────────────────────────
  const author = await makeUser(pool, AUTHOR_EMAIL, "Ayla Author", { handle: AUTHOR_HANDLE });
  const actor = await makeUser(pool, ACTOR_EMAIL, "Bo Actor", { handle: ACTOR_HANDLE });
  const holder = await makeUser(pool, HOLDER_EMAIL, "Hana Holder", { handle: HOLDER_HANDLE });
  // Acts on nothing and owns nothing — the empty state's subject.
  const bystander = await makeUser(pool, BYSTANDER_EMAIL, "Zed Bystander", {
    handle: BYSTANDER_HANDLE,
  });
  const authorId = await idOf(pool, AUTHOR_EMAIL);
  const actorId = await idOf(pool, ACTOR_EMAIL);
  const holderId = await idOf(pool, HOLDER_EMAIL);
  if (!authorId || !actorId || !holderId) throw new Error("seeded users not found");

  await createPersona(author, `Author persona ${RUN}`);
  await createPersona(actor, `Actor persona ${RUN}`);

  const avatarHash = hashFor("avatar");
  const hero = await seedCharacter(pool, authorId, {
    tag: "hero",
    name: `Vesper ${RUN}`,
    avatar: avatarHash,
  });
  await seedImage(pool, authorId, hero.lineageId, "avatar");
  const pubChar = await author.fetch(
    "/api/community/characters",
    json({ characterRef: (await shortIdOf(pool, "character_lineage", hero.lineageId)) ?? hero.lineageId }),
  );
  const pubCharBody = await pubChar.json().catch(() => ({}));
  if (pubChar.status !== 200) throw new Error(`character publish failed: ${JSON.stringify(pubCharBody)}`);
  const charId = pubCharBody.publicId;

  const chatId = await seedChat(pool, authorId, hero.cardId, `Story ${RUN}`);
  const pubChat = await author.fetch(
    "/api/community/chats",
    json({ chatId, title: `Detention again ${RUN}`, description: "", anonymous: false }),
  );
  const pubChatBody = await pubChat.json().catch(() => ({}));
  if (pubChat.status !== 200) throw new Error(`chat publish failed: ${JSON.stringify(pubChatBody)}`);
  const storyId = pubChatBody.publicId;

  const gallery = await seedImage(pool, authorId, hero.lineageId, "gallery");
  const pubImg = await author.fetch("/api/community/images", json({ imageRef: gallery.ref }));
  const pubImgBody = await pubImg.json().catch(() => ({}));
  if (pubImg.status !== 200) throw new Error(`image publish failed: ${JSON.stringify(pubImgBody)}`);
  const imageId = pubImgBody.publicId;

  check("fixture: character, story and image published by the author", true);
  check(
    "publishing your own work notifies nobody",
    (await countFor(pool, authorId)) === 0,
    JSON.stringify(await rowsFor(pool, authorId)),
  );

  // ── reacted: aggregation + decision 17 ─────────────────────────────────────
  console.log("\n— reacted (aggregation, no actor ids) —");
  for (const emoji of ["❤️", "😂", "😮"]) {
    const res = await actor.fetch(
      "/api/community/reactions",
      json({ targetKind: "character", targetId: charId, emoji }),
    );
    if (res.status !== 200) throw new Error(`react failed: ${res.status}`);
  }
  {
    const rows = await rowsFor(pool, authorId, "reacted");
    check(
      "3 reactions = ONE open row with count 3 (the partial unique index IS the rule)",
      rows.length === 1 && rows[0].count === 3,
      JSON.stringify(rows.map((r) => [r.target_id, r.count])),
    );
    check(
      "no actor id is stored on a `reacted` row (decision 17)",
      rows[0]?.last_actor_user_id === null,
      String(rows[0]?.last_actor_user_id),
    );
    check("it points at the reacted character", rows[0]?.target_id === charId);
  }
  {
    // Un-reacting is not an event: no new row, and the count never decrements.
    await actor.fetch(
      "/api/community/reactions",
      json({ targetKind: "character", targetId: charId, emoji: "😮" }),
    );
    const rows = await rowsFor(pool, authorId, "reacted");
    check(
      "un-reacting writes nothing and never decrements",
      rows.length === 1 && rows[0].count === 3,
      JSON.stringify(rows.map((r) => r.count)),
    );
  }
  {
    const before = await countFor(pool, authorId);
    await author.fetch(
      "/api/community/reactions",
      json({ targetKind: "character", targetId: charId, emoji: "😢" }),
    );
    check(
      "reacting to your OWN character notifies nobody",
      (await countFor(pool, authorId)) === before,
    );
  }
  {
    // The composite `publishedChatId:seq` target resolves to the STORY's author.
    const res = await actor.fetch(
      "/api/community/reactions",
      json({ targetKind: "chat_message", targetId: `${storyId}:1`, emoji: "😶" }),
    );
    check("reacting to a published message is accepted", res.status === 200, `got ${res.status}`);
    const rows = await rowsFor(pool, authorId, "reacted");
    check(
      "a chat_message reaction notifies the STORY's publisher",
      rows.some((r) => r.target_kind === "chat_message" && r.target_id === `${storyId}:1`),
      JSON.stringify(rows.map((r) => [r.target_kind, r.target_id])),
    );
  }
  {
    // A negative (story-only) is a reaction to the STORY, not a message to its
    // author: it is accepted and counted, but never reaches the inbox.
    const target = `${storyId}:1`;
    const before = (await rowsFor(pool, authorId, "reacted")).find((r) => r.target_id === target)?.count;
    const res = await actor.fetch(
      "/api/community/reactions",
      json({ targetKind: "chat_message", targetId: target, emoji: "🤬" }),
    );
    const body = await res.json().catch(() => ({}));
    check(
      "a negative on a published message is accepted AND kept",
      res.status === 200 && body.counts?.["🤬"] === 1 && body.mine?.includes("🤬"),
      `got ${res.status} ${JSON.stringify(body)}`,
    );
    const after = (await rowsFor(pool, authorId, "reacted")).find((r) => r.target_id === target)?.count;
    check("…but a negative never notifies (no new event on the row)", after === before, `${before} → ${after}`);
  }
  {
    const res = await actor.fetch(
      "/api/community/reactions",
      json({ targetKind: "image", targetId: imageId, emoji: "😂" }),
    );
    check("reacting to a published image is accepted", res.status === 200, `got ${res.status}`);
    const rows = await rowsFor(pool, authorId, "reacted");
    check(
      "an image reaction notifies its publisher",
      rows.some((r) => r.target_kind === "image" && r.target_id === imageId),
    );
  }

  // ── favorites are silent (Epic G) ──────────────────────────────────────────
  console.log("\n— the two silences —");
  {
    const before = await countFor(pool, authorId);
    const res = await actor.fetch(
      "/api/community/favorites",
      json({ targetKind: "character", targetId: charId }),
    );
    check("favoriting succeeds", res.status === 200, `got ${res.status}`);
    check(
      "favoriting notifies NOBODY (Epic G: no count, no notification)",
      (await countFor(pool, authorId)) === before,
    );
  }

  // ── commented ──────────────────────────────────────────────────────────────
  console.log("\n— commented —");
  {
    const res = await actor.fetch(
      "/api/community/comments",
      json({ targetKind: "character", targetId: charId, body: `This greeting is perfect ${RUN}` }),
    );
    check("comment posts", res.status === 200, `got ${res.status}`);
    const rows = await rowsFor(pool, authorId, "commented");
    check(
      "the character's creator is notified, and the ACTOR is named",
      rows.length === 1 && rows[0].last_actor_user_id === actorId && rows[0].target_id === charId,
      JSON.stringify(rows.map((r) => [r.target_id, r.last_actor_user_id])),
    );
  }
  {
    const before = await countFor(pool, authorId);
    const res = await author.fetch(
      "/api/community/comments",
      json({ targetKind: "character", targetId: charId, body: `Thanks! ${RUN}` }),
    );
    check("the author can comment on their own character", res.status === 200);
    check(
      "commenting on your OWN character notifies nobody",
      (await countFor(pool, authorId)) === before,
    );
  }
  {
    const res = await holder.fetch(
      "/api/community/comments",
      json({ targetKind: "character", targetId: charId, body: `Nice one ${RUN}` }),
    );
    check("a second commenter posts", res.status === 200);
    const rows = await rowsFor(pool, authorId, "commented");
    check(
      "a second comment AGGREGATES into the open row (count 2, newest actor)",
      rows.length === 1 && rows[0].count === 2 && rows[0].last_actor_user_id === holderId,
      JSON.stringify(rows.map((r) => [r.count, r.last_actor_user_id])),
    );
  }

  // ── forked + fork_published ────────────────────────────────────────────────
  console.log("\n— forked / fork_published —");
  let forkChatId = null;
  {
    const res = await actor.fetch(`/api/community/chats/${storyId}/fork`, json({}));
    const body = await res.json().catch(() => ({}));
    check("fork succeeds", res.status === 200, JSON.stringify(body));
    forkChatId = body.chatId;
    const rows = await rowsFor(pool, authorId, "forked");
    check(
      "the story's author is notified of the (private) fork",
      rows.length === 1 && rows[0].target_id === storyId && rows[0].last_actor_user_id === actorId,
      JSON.stringify(rows.map((r) => [r.target_id, r.last_actor_user_id])),
    );
  }
  {
    const before = await countFor(pool, authorId);
    const res = await author.fetch(`/api/community/chats/${storyId}/fork`, json({}));
    check("forking your own story is allowed (4b)", res.status === 200, `got ${res.status}`);
    check("…and notifies nobody", (await countFor(pool, authorId)) === before);
  }
  let forkPublicId = null;
  {
    const res = await actor.fetch(
      "/api/community/chats",
      json({ chatId: forkChatId, title: `A continuation ${RUN}`, description: "", anonymous: false }),
    );
    const body = await res.json().catch(() => ({}));
    check("the fork publishes", res.status === 200, JSON.stringify(body));
    forkPublicId = body.publicId;
    const rows = await rowsFor(pool, authorId, "fork_published");
    check(
      "the ORIGINAL's author is notified, and the entry points at the NEW publication",
      rows.length === 1 && rows[0].target_id === forkPublicId && rows[0].last_actor_user_id === actorId,
      JSON.stringify(rows.map((r) => [r.target_id, r.last_actor_user_id])),
    );
  }
  {
    // Anonymity: a second fork, published anonymously, must reach the author
    // WITHOUT naming who published it.
    const f = await holder.fetch(`/api/community/chats/${storyId}/fork`, json({}));
    const fb = await f.json().catch(() => ({}));
    check("a second account forks", f.status === 200, JSON.stringify(fb));
    await createPersona(holder, `Holder persona ${RUN}`);
    const res = await holder.fetch(
      "/api/community/chats",
      json({ chatId: fb.chatId, title: `Anon continuation ${RUN}`, description: "", anonymous: true }),
    );
    const body = await res.json().catch(() => ({}));
    check("the anonymous fork publishes", res.status === 200, JSON.stringify(body));
    const rows = await rowsFor(pool, authorId, "fork_published");
    const anon = rows.find((r) => r.target_id === body.publicId);
    check(
      "an ANONYMOUS fork publish notifies the author but stores NO actor id (ToS §5)",
      anon !== undefined && anon.last_actor_user_id === null,
      JSON.stringify(rows.map((r) => [r.target_id, r.last_actor_user_id])),
    );
  }

  // ── remixed + remix_published ──────────────────────────────────────────────
  console.log("\n— remixed / remix_published —");
  let remixLineage = null;
  let remixRef = null;
  {
    const res = await actor.fetch(`/api/community/characters/${encodeURIComponent(charId)}/remix`, json({}));
    const body = await res.json().catch(() => ({}));
    check("remix succeeds", res.status === 200, JSON.stringify(body));
    remixLineage = body.lineageId;
    remixRef = body.lineageRef;
    const rows = await rowsFor(pool, authorId, "remixed");
    check(
      "the original's creator is notified, pointing at THEIR character",
      rows.length === 1 && rows[0].target_id === charId && rows[0].last_actor_user_id === actorId,
      JSON.stringify(rows.map((r) => [r.target_id, r.last_actor_user_id])),
    );
  }
  {
    // H2: a remix must have DIVERGED (content or portrait — not just the name)
    // before it can publish. Move the remix lineage onto an edited card.
    const editedCard = `charnotif${RUN}remixedit`;
    await pool.query(
      `INSERT INTO character_card (card_id, card, avatar_hash, created_at)
       SELECT $2, card || '{"description":"remixed: a different take"}'::jsonb, avatar_hash, $3
       FROM character_card WHERE card_id = $1 ON CONFLICT (card_id) DO NOTHING`,
      [hero.cardId, editedCard, Date.now()],
    );
    await pool.query(
      `INSERT INTO character_pointer (user_id, card_id, source, tags_override, added_at)
       VALUES ($1, $2, 'public', NULL, $3) ON CONFLICT DO NOTHING`,
      [actorId, editedCard, Date.now()],
    );
    await pool.query(`UPDATE character_lineage SET current_card_id = $2 WHERE id = $1`, [
      remixLineage,
      editedCard,
    ]);
    check("the remix is edited (H2)", true);
    const res = await actor.fetch(
      "/api/community/characters",
      json({ characterRef: await shortIdOf(pool, "character_lineage", remixLineage) }),
    );
    const body = await res.json().catch(() => ({}));
    check("the remix publishes", res.status === 200, JSON.stringify(body));
    const rows = await rowsFor(pool, authorId, "remix_published");
    check(
      "the original's creator hears about it, pointing at the REMIX's page",
      rows.length === 1 && rows[0].target_id === body.publicId,
      JSON.stringify(rows.map((r) => r.target_id)),
    );
  }

  // ── character_updated: the §10.4 fan-out ───────────────────────────────────
  console.log("\n— character_updated (§10.4 fan-out) —");
  {
    // The holder holds an UNEDITED clone of v1 — exactly what
    // `upstreamCharacterUpdate` recognises per chat.
    await pool.query(
      `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, tags_override, added_at)
       VALUES ($1, ${shortIdSql()}, $2, $3, 'public', NULL, $4)`,
      [`charnotif-${RUN}-lin-held`, holderId, hero.cardId, Date.now()],
    );
    // v2: the author's lineage moves to new bytes, then republishes.
    const v2 = `charnotif${RUN}herov2`;
    await pool.query(
      `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1, $2, $3, $4)`,
      [
        v2,
        JSON.stringify({
          name: `Vesper ${RUN}`,
          spec: "chara_card_v3",
          description: `Vesper ${RUN} description, revised`,
        }),
        avatarHash,
        Date.now(),
      ],
    );
    await pool.query(`UPDATE character_lineage SET current_card_id = $1 WHERE id = $2`, [
      v2,
      hero.lineageId,
    ]);
    await pool.query(
      `INSERT INTO character_pointer (user_id, card_id, source, tags_override, added_at)
       VALUES ($1, $2, 'created', NULL, $3) ON CONFLICT DO NOTHING`,
      [authorId, v2, Date.now()],
    );
    const chatsBefore = await pool.query(`SELECT character_id FROM chat WHERE user_id = $1`, [holderId]);
    const res = await author.fetch(
      "/api/community/characters",
      json({ characterRef: (await shortIdOf(pool, "character_lineage", hero.lineageId)) ?? hero.lineageId }),
    );
    const body = await res.json().catch(() => ({}));
    check("a second version publishes", res.status === 200 && body.seq === 2, JSON.stringify(body));

    const held = await rowsFor(pool, holderId, "character_updated");
    check(
      "the HOLDER of the old version is notified, pointing at the character",
      held.length === 1 && held[0].target_id === charId && held[0].last_actor_user_id === authorId,
      JSON.stringify(held.map((r) => [r.target_id, r.last_actor_user_id])),
    );
    check(
      "the publisher does not notify themselves",
      (await rowsFor(pool, authorId, "character_updated")).length === 0,
    );
    const chatsAfter = await pool.query(`SELECT character_id FROM chat WHERE user_id = $1`, [holderId]);
    check(
      "§10.4 offer-never-push: not one of the holder's chats was rewritten",
      JSON.stringify(chatsBefore.rows) === JSON.stringify(chatsAfter.rows),
    );
  }

  // ── story_published: the holder fan-out on chat publish ────────────────────
  console.log("\n— story_published (holder fan-out) —");
  {
    // The fork publishes above already exercised it: the author (a holder of
    // their own character) heard about the actor's continuation and then the
    // anonymous one — ONE row aggregated on the CHARACTER, count 2, and the
    // anonymous publish left the newest actor NULL.
    const authors = await rowsFor(pool, authorId, "story_published");
    check(
      "story publishes aggregate on the CHARACTER (count 2, anonymous actor unstored)",
      authors.length === 1 &&
        authors[0].target_id === charId &&
        authors[0].count === 2 &&
        authors[0].last_actor_user_id === null,
      JSON.stringify(authors.map((r) => [r.target_id, r.count, r.last_actor_user_id])),
    );
    // A fresh publish by the author reaches the other holders, never themselves.
    const chat2 = await seedChat(pool, authorId, hero.cardId, `Second story ${RUN}`);
    const res = await author.fetch(
      "/api/community/chats",
      json({ chatId: chat2, title: `Second story ${RUN}`, description: "", anonymous: false }),
    );
    check("the author publishes another story", res.status === 200, `got ${res.status}`);
    const held = await rowsFor(pool, holderId, "story_published");
    check(
      "the HOLDER is notified, pointing at the character, naming the publisher",
      held.length === 1 && held[0].target_id === charId && held[0].last_actor_user_id === authorId,
      JSON.stringify(held.map((r) => [r.target_id, r.last_actor_user_id])),
    );
    const authorsAfter = await rowsFor(pool, authorId, "story_published");
    check(
      "the publisher does not notify themselves",
      authorsAfter.length === 1 && authorsAfter[0].count === 2,
      JSON.stringify(authorsAfter.map((r) => [r.count])),
    );
  }

  // ── isolation + the page ───────────────────────────────────────────────────
  console.log("\n— /inbox —");
  {
    const anon = client();
    const res = await anon.fetch("/inbox");
    check(
      "/inbox requires a session (307 → /login)",
      res.status === 307 && (res.headers.get("location") ?? "").includes("/login"),
      `${res.status} ${res.headers.get("location")}`,
    );
  }
  let authorHtml = "";
  {
    // The badge first — the chrome is what makes the inbox discoverable.
    const shell = await author.html("/characters");
    const unread = await pool.query(
      `SELECT count(*)::int AS n FROM notification WHERE user_id = $1 AND read_at IS NULL`,
      [authorId],
    );
    check(
      `the sidebar bell shows the unread count (${unread.rows[0].n})`,
      shell.includes(`Notifications, ${unread.rows[0].n} unread`),
      "badge aria-label missing",
    );

    authorHtml = await author.html("/inbox");
    check("the author's inbox renders", authorHtml.includes("Notifications"));
    check(
      "aggregated reactions are counted as EVENTS, never people",
      authorHtml.includes("3 new reactions") && !authorHtml.includes("3 people"),
    );
    check(
      "an AGGREGATED comment entry counts rather than naming one of several actors",
      authorHtml.includes("2 new comments"),
    );
    check(
      "the fork entry names the forker",
      authorHtml.includes(`@${ACTOR_HANDLE}`) && authorHtml.includes("forked"),
    );
    check(
      "an anonymous publisher is NOT named — the entry reads “Someone”",
      authorHtml.includes("Someone"),
    );
    check(
      "every entry links to its target (character, story and image URLs present)",
      authorHtml.includes(`/c/${charId}`) &&
        authorHtml.includes(`/s/${forkPublicId}`) &&
        authorHtml.includes(`/i/${imageId}`),
      "target links missing",
    );
  }
  {
    // Isolation: the actor's inbox is their own. Everything they DID is the
    // author's news, never theirs.
    const html = await actor.html("/inbox");
    check(
      "cross-user isolation: the actor sees NONE of the author's entries",
      !html.includes("3 new reactions") &&
        !html.includes("forked your story") &&
        !html.includes("commented on your character"),
    );
    const mine = await rowsFor(pool, actorId);
    check(
      // The rows they legitimately have: forking gave them an unedited clone
      // of v1, which makes them a HOLDER under §10.4 — version updates and new
      // stories for what they hold. Nothing they did to the author's work is
      // in here.
      "the DB agrees: the actor's only rows are §10.4 holder fan-outs for what they hold",
      mine.every((r) => r.kind === "character_updated" || r.kind === "story_published"),
      JSON.stringify(mine.map((r) => r.kind)),
    );
    const fresh = await bystander.html("/inbox");
    check(
      "an account with no activity gets the empty state",
      fresh.includes("caught up") && !fresh.includes("new reactions"),
    );
    check("…and has no rows at all", (await countFor(pool, await idOf(pool, BYSTANDER_EMAIL))) === 0);
  }

  // ── read clears, and aggregation restarts ──────────────────────────────────
  console.log("\n— read clears —");
  {
    const open = await pool.query(
      `SELECT count(*)::int AS n FROM notification WHERE user_id = $1 AND read_at IS NULL`,
      [authorId],
    );
    check("opening /inbox marked every row read", open.rows[0].n === 0, `still ${open.rows[0].n} open`);
    const shell = await author.html("/characters");
    check(
      "the bell badge is gone",
      !shell.includes("unread") || shell.includes('aria-label="Notifications"'),
    );
    const second = await author.html("/inbox");
    check("a second visit shows no “unread” header", !/\d+ unread/.test(second));
  }
  {
    // A read row is out of the partial unique index, so the next reaction opens
    // a FRESH row rather than bumping the closed one to count 4.
    await actor.fetch(
      "/api/community/reactions",
      json({ targetKind: "character", targetId: charId, emoji: "😢" }),
    );
    const rows = (await rowsFor(pool, authorId, "reacted")).filter((r) => r.target_id === charId);
    check(
      "a new event after reading opens a FRESH row (count 1), never re-opening the old one",
      rows.length === 2 && rows.some((r) => r.read_at === null && r.count === 1),
      JSON.stringify(rows.map((r) => [r.count, r.read_at === null])),
    );
  }

  // ── content_removed: slice 7's write path, rendered today ──────────────────
  console.log("\n— content_removed (slice 7 write path) —");
  {
    await pool.query(
      `INSERT INTO notification
         (id, user_id, kind, target_kind, target_id, count, last_actor_user_id, last_actor_at, created_at, read_at)
       VALUES ($1, $2, 'content_removed', 'image', $3, 1, NULL, $4, $4, NULL)`,
      [crypto.randomUUID(), authorId, imageId, Date.now()],
    );
    const html = await author.html("/inbox");
    check(
      "a moderation removal renders with its own sentence + the content-rules link",
      html.includes("was removed by moderation") && html.includes("/terms"),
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
          `(fake inference + raised knobs). Stop it, or set CHARNOTIF_PORT.`,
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

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
let code = 0;
try {
  await run(pool);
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
