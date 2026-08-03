// Regression tests for FAVORITES + VIEW COUNTING (community slice 6a, Epics G
// and the §4 counter) over the real HTTP stack:
//
//   - the favorite route's gates: 401 no-cookie, 400 for a non-favoritable
//     kind, 404 for an unknown / tombstoned target — and the ONE deliberate
//     omission, that an UNVERIFIED account CAN favorite (§9 exempts it, unlike
//     every other community mutation);
//   - favorite PRIVACY, which is the whole feature: the API shape carries no
//     count, the rendered star carries no number, the creator's own page gains
//     nothing when a reader saves their work, the favoriter's public profile
//     says nothing about it, and toggling writes no reaction/report/notification
//     row anywhere;
//   - cross-user isolation: B cannot read, list or un-save A's favorites;
//   - `/favorites` requires a session (logged-out → /login), tabs are scoped per
//     kind, a tombstoned target silently leaves the list, and the empty state
//     teaches the star;
//   - the §4 view definition, clause by clause: one per (viewer, target) per
//     24 h, the AUTHOR's own views excluded, the logged-out salted-IP path
//     (two IPs = two views, one IP twice = one), announced bots not counted,
//     and the window expiring letting the same viewer count again;
//   - the counters actually reaching the UI: the character page's stats row and
//     the "Most viewed" chip, both of which have rendered 0 since slice 4.
//
//   npm run test:community-favorites
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR. Set CHAR_BASE=<url>
// to run against a running server. REQUIRES DATABASE_URL (seeding + assertions).

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";

// 3187: below community-images' 3188 (3189 character-remix, 3190 character-publish,
// 3191 chat-fork, 3192 chat-publish, 3193 social, 3194 persona, 3195 chat-import,
// 3196 onboarding, 3197 profile/billing, 3198 images/2FA, 3199 e2e). A foreign
// server on the port would "pass" waitForServer with the wrong env — the pre-boot
// guard below aborts loudly.
const PORT = Number(process.env.CHARFAV_PORT ?? 3187);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";
const BLOB_DIR = path.join(process.cwd(), "data", "blobs");

const CREATOR_EMAIL = `charfav-${RUN}-creator@local.dev`;
const READER_EMAIL = `charfav-${RUN}-reader@local.dev`;
const OTHER_EMAIL = `charfav-${RUN}-other@local.dev`;
const UNVERIFIED_EMAIL = `charfav-${RUN}-unverified@local.dev`;
const CREATOR_HANDLE = `cf${RUN}c`;
const READER_HANDLE = `cf${RUN}r`;
const OTHER_HANDLE = `cf${RUN}o`;
const UNVERIFIED_HANDLE = `cf${RUN}u`;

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

/**
 * `extra` rides every request — this suite's whole logged-out view story is
 * X-Forwarded-For, which is what `clientIp()` reads (rightmost-trusted; with one
 * hop, a single-entry header IS the peer, exactly as nginx would produce).
 */
function client(extra = {}) {
  let cookie = "";
  const self = {
    async fetch(p, opts = {}) {
      const headers = { ...extra, ...(opts.headers ?? {}), Cookie: cookie };
      if (opts.method && opts.method !== "GET") headers.Origin = BASE;
      const res = await fetch(`${BASE}${p}`, { ...opts, redirect: "manual", headers });
      cookie = cookiesFrom(res, cookie);
      return res;
    },
    /** A PAGE fetch that follows redirects (the `/c/[id]` slug 308 in particular). */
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
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-charfav)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-charfav",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_INFERENCE: "prompt=1;completion=1;cost=0;reply=test",
      // This suite toggles faster than any human; the 429 path is asserted at
      // the shared-limiter level (rate-limit tests), not over HTTP.
      CHAR_FAVORITE_RATE_PER_MIN: "1000",
      CHAR_FAVORITE_RATE_PER_DAY: "10000",
      CHAR_CHARACTER_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHARACTER_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_IMAGE_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_IMAGE_PUBLISH_RATE_PER_DAY: "10000",
      // One trusted proxy hop: a single-entry X-Forwarded-For is the peer.
      CHAR_TRUST_PROXY_HOPS: "1",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

const HASH_PREFIX = crypto.createHash("sha256").update(`charfav-${RUN}`).digest("hex").slice(0, 16);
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
    const users = await pool.query(`SELECT id FROM "user" WHERE email LIKE $1`, [
      `charfav-${RUN}%@local.dev`,
    ]);
    const ids = users.rows.map((r) => r.id);
    const del = (sql, params) => pool.query(sql, params).catch(() => {});
    if (ids.length) {
      await del(`DELETE FROM favorite WHERE user_id = ANY($1::text[])`, [ids]);
      await del(`DELETE FROM published_image WHERE publisher_user_id = ANY($1::text[])`, [ids]);
      await del(
        `DELETE FROM published_chat_message WHERE published_chat_id IN
           (SELECT public_id FROM published_chat WHERE publisher_user_id = ANY($1::text[]))`,
        [ids],
      );
      await del(`DELETE FROM published_chat WHERE publisher_user_id = ANY($1::text[])`, [ids]);
      await del(
        `DELETE FROM published_character_version WHERE public_id IN
           (SELECT public_id FROM published_character WHERE source_user_id = ANY($1::text[]))`,
        [ids],
      );
      await del(`DELETE FROM published_character WHERE source_user_id = ANY($1::text[])`, [ids]);
      await del(
        `DELETE FROM character_lineage_history WHERE lineage_id IN
           (SELECT id FROM character_lineage WHERE user_id = ANY($1::text[]))`,
        [ids],
      );
      for (const t of [
        "generated_image",
        "reaction",
        "content_report",
        "comment",
        "analytics_event",
        "chat",
        "character_lineage",
        "character_pointer",
        "persona_pref",
        "persona",
      ]) {
        const col = t === "content_report" ? "reporter_user_id" : "user_id";
        await del(`DELETE FROM ${t} WHERE ${col} = ANY($1::text[])`, [ids]);
      }
    }
    await del(`DELETE FROM entity_view WHERE target_id = ANY($1::text[])`, [SEEDED_PUBLIC_IDS]);
    await del(`DELETE FROM character_card WHERE card_id LIKE $1`, [`charfav${RUN}%`]);
    await del(`DELETE FROM character_avatar WHERE hash LIKE $1`, [`${HASH_PREFIX}%`]);
    await del(`DELETE FROM "user" WHERE email LIKE $1`, [`charfav-${RUN}%@local.dev`]);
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

async function seedCharacter(pool, uid, { tag, name, avatar }) {
  const cardId = `charfav${RUN}${tag}`;
  const now = Date.now();
  await pool.query(
    `INSERT INTO character_avatar (hash, bytes, created_at) VALUES ($1, $2, $3)
       ON CONFLICT (hash) DO NOTHING`,
    [avatar, Buffer.from(`fake-png-${tag}`), now],
  );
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
  const lineageId = `charfav-${RUN}-lin-${tag}`;
  await pool.query(
    `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, tags_override, added_at)
     VALUES ($1, substr(md5($1),1,12), $2, $3, 'created', NULL, $4)`,
    [lineageId, uid, cardId, now],
  );
  await pool.query(
    `INSERT INTO character_pointer (user_id, card_id, source, tags_override, added_at)
     VALUES ($1, $2, 'created', NULL, $3) ON CONFLICT DO NOTHING`,
    [uid, cardId, now],
  );
  await pool.query(
    `INSERT INTO character_lineage_history (lineage_id, card_id, seq, at) VALUES ($1, $2, 1, $3)`,
    [lineageId, cardId, now],
  );
  return { lineageId, cardId };
}

async function seedImage(pool, uid, lineageId, tag) {
  const hash = hashFor(tag);
  const id = `charfav-${RUN}-img-${tag}`;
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

/**
 * A published story, seeded directly. The publish FLOW is slice 4a's suite —
 * what 6a needs is a live `published_chat` row to favorite and count views on,
 * and driving the whole gate chain (persona publish + screen + freeze) here
 * would test 4a again, slowly.
 */
const PUBLIC_ID_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
/** A §7.1-shaped public id — 12 chars of the unambiguous alphabet. Anything else
 *  is rejected by `isPublicId` before a query runs, which is exactly right and
 *  makes a hand-rolled "charfav-…-chat-a" invisible to every resolver. */
function seedPublicId() {
  let id = "";
  for (let i = 0; i < 12; i++) {
    id += PUBLIC_ID_ALPHABET[crypto.randomInt(PUBLIC_ID_ALPHABET.length)];
  }
  return id;
}

const SEEDED_PUBLIC_IDS = [];

async function seedPublishedChat(pool, publisherId, characterPublicId, cardId, tag, title) {
  const publicId = seedPublicId();
  SEEDED_PUBLIC_IDS.push(publicId);
  const now = Date.now();
  await pool.query(
    `INSERT INTO published_chat
       (public_id, source_chat_id, publisher_user_id, anonymous, title, description,
        character_public_id, character_card_id, character_name, persona_public_id,
        persona_version_seq, message_count, screen_verdict, view_count, fork_count, published_at)
     VALUES ($1, $2, $3, false, $4, '', $5, $6, 'Seed', $7, 1, 1, 'allow', 0, 0, $8)`,
    [publicId, `${publicId}-src`, publisherId, title, characterPublicId, cardId, `${publicId}-p`, now],
  );
  await pool.query(
    `INSERT INTO published_chat_message (published_chat_id, seq, role, content)
     VALUES ($1, 1, 'character', 'A seeded line.')`,
    [publicId],
  );
  return publicId;
}

const favorite = async (c, targetKind, targetId) => {
  const res = await c.fetch("/api/community/favorites", json({ targetKind, targetId }));
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

const viewCount = async (pool, table, id) => {
  const col = table === "published_character" ? "public_id" : "public_id";
  const r = await pool.query(`SELECT view_count FROM ${table} WHERE ${col} = $1`, [id]);
  return r.rows[0]?.view_count ?? null;
};

const text = async (res) => await res.text().catch(() => "");

async function run(pool) {
  console.log("\n=== Community slice 6a — favorites + view counting ===\n");

  const creator = await makeUser(pool, CREATOR_EMAIL, "Creator", { handle: CREATOR_HANDLE });
  const reader = await makeUser(pool, READER_EMAIL, "Reader", { handle: READER_HANDLE });
  const other = await makeUser(pool, OTHER_EMAIL, "Other", { handle: OTHER_HANDLE });
  const unverified = await makeUser(pool, UNVERIFIED_EMAIL, "Unverified", {
    handle: UNVERIFIED_HANDLE,
    verified: false,
  });
  const creatorId = await userId(pool, CREATOR_EMAIL);
  const readerId = await userId(pool, READER_EMAIL);
  const otherId = await userId(pool, OTHER_EMAIL);

  const avatarHash = hashFor("avatar");
  const hero = await seedCharacter(pool, creatorId, {
    tag: "hero",
    name: `Vesper ${RUN}`,
    avatar: avatarHash,
  });
  await seedImage(pool, creatorId, hero.lineageId, "avatar");
  const pubRes = await creator.fetch(
    `/api/community/characters/${encodeURIComponent(hero.lineageId)}/publish`,
    json({}),
  );
  const pubBody = await pubRes.json().catch(() => ({}));
  check("character publishes (setup)", pubRes.status === 200, JSON.stringify(pubBody));
  const charId = pubBody.publicId;
  SEEDED_PUBLIC_IDS.push(charId);

  const gallery = await seedImage(pool, creatorId, hero.lineageId, "gallery");
  const imgRes = await creator.fetch("/api/community/images", json({ imageId: gallery.id }));
  const imgBody = await imgRes.json().catch(() => ({}));
  check("image publishes (setup)", imgRes.status === 200, JSON.stringify(imgBody));
  const imageId = imgBody.publicId;
  SEEDED_PUBLIC_IDS.push(imageId);

  const chatA = await seedPublishedChat(pool, creatorId, charId, hero.cardId, "a", `Story A ${RUN}`);
  const chatB = await seedPublishedChat(pool, creatorId, charId, hero.cardId, "b", `Story B ${RUN}`);

  // ── the favorite route's gates ─────────────────────────────────────────────
  console.log("\n— favorite gates —");
  {
    const anon = client();
    const res = await anon.fetch("/api/community/favorites", json({ targetKind: "character", targetId: charId }));
    check("401 without a session", res.status === 401, `got ${res.status}`);
  }
  {
    // `persona` is a REACTION target, not a favorite one — the derived subset
    // union is what rejects it, at the zod boundary.
    const r = await favorite(reader, "persona", charId);
    check("400 for a kind outside FAVORITE_TARGET_KINDS", r.status === 400, `got ${r.status}`);
  }
  {
    const r = await favorite(reader, "character", `charfav-${RUN}-nope`);
    check("404 for an unknown target id", r.status === 404, `got ${r.status}`);
  }
  {
    const r = await favorite(unverified, "character", charId);
    check(
      "an UNVERIFIED account CAN favorite (§9 exempts it, unlike every other mutation)",
      r.status === 200 && r.body.favorited === true,
      `${r.status} ${JSON.stringify(r.body)}`,
    );
  }

  // ── toggling, all three kinds ──────────────────────────────────────────────
  console.log("\n— toggle —");
  for (const [kind, id] of [
    ["character", charId],
    ["chat", chatA],
    ["image", imageId],
  ]) {
    const on = await favorite(reader, kind, id);
    check(`${kind}: saves`, on.status === 200 && on.body.favorited === true, JSON.stringify(on.body));
  }
  {
    const off = await favorite(reader, "chat", chatA);
    check("second tap un-saves", off.status === 200 && off.body.favorited === false);
    const back = await favorite(reader, "chat", chatA);
    check("third tap saves again", back.status === 200 && back.body.favorited === true);
    const rows = await pool.query(
      `SELECT count(*)::int AS n FROM favorite WHERE user_id = $1 AND target_kind = 'chat' AND target_id = $2`,
      [readerId, chatA],
    );
    check("toggling never duplicates the row (the PK is the rule)", rows.rows[0].n === 1);
  }

  // ── PRIVACY — the whole point of Epic G ────────────────────────────────────
  console.log("\n— privacy —");
  {
    const r = await favorite(other, "character", charId);
    check(
      "the API shape carries a boolean and NOTHING else (no count to render)",
      r.status === 200 && Object.keys(r.body).join(",") === "favorited",
      JSON.stringify(r.body),
    );
  }
  {
    // Three accounts have now saved the character. The creator's own page must
    // not have learned a thing.
    const html = await text(await creator.page(`/c/${charId}`));
    const stars = html.match(/aria-label="Save[^"]*"|aria-label="Saved[^"]*"/g) ?? [];
    check("the star renders on the character page", stars.length > 0);
    check(
      "no star label carries a number (there is no count to leak)",
      stars.every((s) => !/\d/.test(s)),
      stars.join(" | "),
    );
    check(
      "the creator's page never says 'favorite' as a public stat",
      !/\d+\s*favorite/i.test(html),
    );
  }
  {
    const rows = await pool.query(
      `SELECT (SELECT count(*)::int FROM reaction WHERE user_id = $1) AS reactions,
              (SELECT count(*)::int FROM content_report WHERE reporter_user_id = $1) AS reports,
              (SELECT count(*)::int FROM comment WHERE user_id = $1) AS comments`,
      [readerId],
    );
    const r = rows.rows[0];
    check(
      "favoriting writes NOTHING else — no reaction, report, comment (nor any notification: §4 says favorites notify nobody)",
      r.reactions === 0 && r.reports === 0 && r.comments === 0,
      JSON.stringify(r),
    );
  }
  {
    const html = await text(await client().page(`/u/${READER_HANDLE}`));
    check(
      "the favoriter's public profile shows no favorites tab or count",
      !/favorite/i.test(html),
    );
  }

  // ── isolation ──────────────────────────────────────────────────────────────
  console.log("\n— isolation —");
  {
    // `other` saved only the character; the reader saved character + chat + image.
    const html = await text(await other.page("/favorites?tab=chat"));
    check(
      "B's favorites page does not list A's saved story",
      !html.includes(chatA),
      "leaked another user's favorite",
    );
    const own = await text(await other.page("/favorites?tab=character"));
    check("B's own save IS listed", own.includes(charId));
  }
  {
    // A "toggle" from B can only ever touch B's own row.
    await favorite(other, "character", charId); // B un-saves their own
    const rows = await pool.query(
      `SELECT count(*)::int AS n FROM favorite WHERE user_id = $1 AND target_kind='character' AND target_id=$2`,
      [readerId, charId],
    );
    check("B un-saving cannot remove A's row", rows.rows[0].n === 1);
  }

  // ── /favorites page ────────────────────────────────────────────────────────
  console.log("\n— /favorites —");
  {
    const res = await client().fetch("/favorites");
    const loc = res.headers.get("location") ?? "";
    check(
      "logged-out is redirected to /login",
      res.status >= 300 && res.status < 400 && loc.includes("/login"),
      `${res.status} → ${loc}`,
    );
  }
  {
    const html = await text(await reader.page("/favorites?tab=character"));
    check("the character tab lists the saved character", html.includes(charId));
    check("and its title", html.includes(`Vesper ${RUN}`));
    const chats = await text(await reader.page("/favorites?tab=chat"));
    check("the chat tab lists the saved story", chats.includes(`Story A ${RUN}`));
    check("tabs are scoped — the character isn't in the chat tab", !chats.includes(`Vesper ${RUN}`));
    const images = await text(await reader.page("/favorites?tab=image"));
    check("the image tab lists the saved image", images.includes(imageId));
  }
  {
    const html = await text(await reader.page("/favorites?tab=nonsense"));
    check("a junk ?tab falls back to Characters rather than 404ing", html.includes(charId));
  }
  {
    const html = await text(await unverified.page("/favorites?tab=chat"));
    check(
      "the teaching empty state names the star and the privacy promise",
      html.includes("Nothing saved yet") && /No one is notified/i.test(html),
    );
  }
  {
    // §5: a tombstoned target leaves every list without a cascade.
    await pool.query(
      `UPDATE published_chat SET removed_at = $1, removed_kind = 'author' WHERE public_id = $2`,
      [Date.now(), chatA],
    );
    const html = await text(await reader.page("/favorites?tab=chat"));
    check("a tombstoned story silently drops out of the list", !html.includes(`Story A ${RUN}`));
    const row = await pool.query(
      `SELECT count(*)::int AS n FROM favorite WHERE user_id=$1 AND target_id=$2`,
      [readerId, chatA],
    );
    check("…while its favorite row is retained, not cascaded (§5)", row.rows[0].n === 1);
    await pool.query(
      `UPDATE published_chat SET removed_at = NULL, removed_kind = NULL WHERE public_id = $1`,
      [chatA],
    );
  }
  {
    const r = await favorite(other, "chat", chatB);
    check("a live story can be favorited", r.status === 200 && r.body.favorited === true);
    await pool.query(
      `UPDATE published_chat SET removed_at = $1, removed_kind = 'author' WHERE public_id = $2`,
      [Date.now(), chatB],
    );
    const dead = await favorite(reader, "chat", chatB);
    check("404 for a TOMBSTONED target (nothing left to save)", dead.status === 404, `got ${dead.status}`);
    await pool.query(
      `UPDATE published_chat SET removed_at = NULL, removed_kind = NULL WHERE public_id = $1`,
      [chatB],
    );
  }

  // ── view counting (§4) ─────────────────────────────────────────────────────
  console.log("\n— view counting —");
  const IP1 = "203.0.113.10";
  const IP2 = "203.0.113.11";
  {
    await pool.query(`UPDATE published_character SET view_count = 0 WHERE public_id = $1`, [charId]);
    await pool.query(`DELETE FROM entity_view WHERE target_id = $1`, [charId]);

    await reader.page(`/c/${charId}`);
    check("a signed-in view counts", (await viewCount(pool, "published_character", charId)) === 1);

    await reader.page(`/c/${charId}`);
    check(
      "the SAME viewer inside 24 h counts once (the dedupe row)",
      (await viewCount(pool, "published_character", charId)) === 1,
    );

    await creator.page(`/c/${charId}`);
    check(
      "the AUTHOR's own view is excluded",
      (await viewCount(pool, "published_character", charId)) === 1,
    );

    await other.page(`/c/${charId}`);
    check(
      "a different signed-in viewer counts",
      (await viewCount(pool, "published_character", charId)) === 2,
    );

    const anon1 = client({ "X-Forwarded-For": IP1 });
    await anon1.page(`/c/${charId}`);
    check(
      "a logged-out visitor counts, keyed by the salted IP hash",
      (await viewCount(pool, "published_character", charId)) === 3,
    );
    await client({ "X-Forwarded-For": IP1 }).page(`/c/${charId}`);
    check(
      "the same IP again inside 24 h does not",
      (await viewCount(pool, "published_character", charId)) === 3,
    );
    await client({ "X-Forwarded-For": IP2 }).page(`/c/${charId}`);
    check(
      "a different IP does",
      (await viewCount(pool, "published_character", charId)) === 4,
    );

    const hashes = await pool.query(
      `SELECT viewer_hash FROM entity_view WHERE target_id = $1 AND viewer_hash LIKE 'ip:%'`,
      [charId],
    );
    check(
      "the stored viewer hash is a HASH, never the raw IP",
      hashes.rows.length === 2 && hashes.rows.every((r) => !r.viewer_hash.includes(IP1) && !r.viewer_hash.includes(IP2)),
      JSON.stringify(hashes.rows),
    );

    await client({ "X-Forwarded-For": "203.0.113.99", "User-Agent": "Mozilla/5.0 (compatible; Googlebot/2.1)" }).page(
      `/c/${charId}`,
    );
    check(
      "an announced crawler reads the page but does not feed the counter",
      (await viewCount(pool, "published_character", charId)) === 4,
    );

    // Expire the reader's dedupe row: the same viewer counts again next day.
    await pool.query(
      `UPDATE entity_view SET at = at - $1 WHERE target_id = $2 AND viewer_hash = $3`,
      [25 * 60 * 60 * 1000, charId, `u:${readerId}`],
    );
    await reader.page(`/c/${charId}`);
    check(
      "once the 24 h window expires the same viewer counts again",
      (await viewCount(pool, "published_character", charId)) === 5,
    );
  }
  {
    await reader.page(`/s/${chatB}`);
    check("a published story counts views", (await viewCount(pool, "published_chat", chatB)) === 1);
    await reader.page(`/s/${chatB}`);
    check("…deduped the same way", (await viewCount(pool, "published_chat", chatB)) === 1);
    await creator.page(`/s/${chatB}`);
    check(
      "…and the publisher's own view is excluded",
      (await viewCount(pool, "published_chat", chatB)) === 1,
    );
  }
  {
    await reader.page(`/c/${charId}?img=${imageId}`);
    check("the image lightbox counts views", (await viewCount(pool, "published_image", imageId)) === 1);
    await creator.page(`/c/${charId}?img=${imageId}`);
    check(
      "…and the image publisher's own view is excluded",
      (await viewCount(pool, "published_image", imageId)) === 1,
    );
  }

  // ── the counters reaching the UI ───────────────────────────────────────────
  console.log("\n— counters in the UI —");
  {
    const html = await text(await reader.page(`/c/${charId}`));
    check("the character page's stats row shows real views", /\bviews\b/.test(html));
  }
  {
    // chatB has views, chatA has none — "Most viewed" must order by the counter.
    await pool.query(`UPDATE published_chat SET view_count = 0 WHERE public_id = $1`, [chatA]);
    const html = await text(await reader.page(`/c/${charId}?t=viewed`));
    const posA = html.indexOf(`Story A ${RUN}`);
    const posB = html.indexOf(`Story B ${RUN}`);
    check(
      "the 'Most viewed' chip ranks by the real counter",
      posA >= 0 && posB >= 0 && posB < posA,
      `A@${posA} B@${posB}`,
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
          `(fake inference + raised knobs). Stop it, or set CHARFAV_PORT.`,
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
