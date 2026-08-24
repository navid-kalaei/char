// Regression tests for NAV, SHARE and OG (community slice 8 — cross-cutting 6,
// architecture §7.1 + §8):
//
//   - the OG card route `/og/[kind]/[id]`: one card per public surface, PUBLIC
//     (a cookie-less scraper must REACH it, not get 307'd to /login), and the
//     decision-16 blur — a flagged image renders the blurred variant, a safe one
//     the real art. The blur DECISION is asserted at the seam that owns it
//     (`resolveOgCard`, driven headless under ts-register) because a PNG's bytes
//     cannot be read back into "which variant is this"; the ROUTE is asserted
//     over HTTP for reachability, status family and content type;
//   - that removed/archived/tombstoned subjects have NO card (404) — a taken-down
//     page must never unfurl a preview of what it used to be;
//   - share URLs are the CANONICAL slugged URLs: `og:image` and
//     `<link rel=canonical>` on all five surfaces, and the share affordance
//     itself mounted on each;
//   - nav parity across the shell mounts (full: the (app) layout + PublicShell;
//     rail: the chat room + the studio) — the shell trap
//     docs/architecture/app-shell-and-navigation.md exists to prevent;
//   - the sitemap: live pages in, tombstones/archived out, flag-gated /gallery
//     out, signed-in surfaces out, and reachable with no cookie.
//
//   npm run test:community-share
//
// Runs under scripts/ts-register.mjs so the blur decision can be asserted
// directly against `lib/community/og.ts`. Boots its own `next dev` on an
// isolated port + NEXT_DIST_DIR. Set CHAR_BASE to run against a running server.
// REQUIRES DATABASE_URL.

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { seedLineage, shortIdOf, shortIdSql } from "./lib/test-ids.mjs";

// 3182: below moderation-queue's 3183 (3184 removal, 3185 browse, 3186
// notifications, 3187 favorites, 3188 images, 3189 remix, 3190
// character-publish, 3191 chat-fork, 3192 chat-publish, 3193 social, 3194
// persona, …). A foreign server on the port would "pass" waitForServer with the
// wrong env — the pre-boot guard below aborts loudly.
const PORT = Number(process.env.CHARSHARE_PORT ?? 3182);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";
const BLOB_DIR = path.join(process.cwd(), "data", "blobs");

const CREATOR_EMAIL = `charshare-${RUN}-creator@local.dev`;
const READER_EMAIL = `charshare-${RUN}-reader@local.dev`;
const CREATOR_HANDLE = `cs${RUN % 1_000_000}c`;
/** A RUN-unique tag, so the /t/[tag] card can be asserted against fixtures only. */
const TAG = `Sharetag${RUN}`;
const TAG_KEY = TAG.toLowerCase();
/** Deliberately over the card's 60-char title clamp — a real character name can
 *  be this long, and a 1×1-fixture suite would never have found out. */
const LONG_NAME =
  `Archduchess Seraphina Wilhelmina of the Thousand Lanterns and the Quiet Cellar ${RUN}`;
const READER_HANDLE = `cs${RUN % 1_000_000}r`;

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

function client(base = BASE) {
  let cookie = "";
  const self = {
    async fetch(p, opts = {}) {
      const headers = { ...(opts.headers ?? {}), Cookie: cookie };
      if (opts.method && opts.method !== "GET") headers.Origin = base;
      const res = await fetch(`${base}${p}`, { ...opts, redirect: "manual", headers });
      cookie = cookiesFrom(res, cookie);
      return res;
    },
    /** A PAGE fetch that follows the §7.1 slug 308s. */
    async page(p, hops = 5) {
      let url = p;
      for (let i = 0; i < hops; i++) {
        const res = await self.fetch(url);
        if (res.status < 300 || res.status >= 400) return res;
        const loc = res.headers.get("location");
        if (!loc) return res;
        url = loc.startsWith("http") ? loc.slice(base.length) : loc;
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

async function waitForServer(base, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function bootServer({ port, distDir }) {
  console.log(`Booting isolated next dev on :${port} (NEXT_DIST_DIR=${distDir})…`);
  const child = spawn("npx", ["next", "dev", "-p", String(port)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: distDir,
      PORT: String(port),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_INFERENCE: "prompt=1;completion=1;cost=0;reply=test",
      // Deliberately OFF (the production default) — the sitemap must not list a
      // page that 404s, which is the flag-gated half of this suite.
      CHAR_GALLERY: "",
      CHAR_CHARACTER_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHARACTER_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_IMAGE_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_IMAGE_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_CHAT_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHAT_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_PERSONA_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_PERSONA_PUBLISH_RATE_PER_DAY: "10000",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

const WRITTEN_BLOBS = [];

/*
 * REAL, DISTINCT PNGs — both properties matter.
 *   • real, because satori decodes the data URI: `fake-png-…` bytes would make
 *     every OG render throw rather than exercise the template;
 *   • distinct, because the §10.3 blur lookup hashes the AVATAR BYTES and looks
 *     the result up in `generated_image`. Identical bytes for every fixture
 *     would collapse the explicit and safe characters onto one row and the blur
 *     assertion would prove nothing.
 * So fixtures are content-addressed exactly as production is: hash = sha256(bytes).
 */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let crc = 0xffffffff;
  for (const b of buf) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/**
 * A valid truecolour PNG of the given size and RGB. The SIZE matters: a 1×1
 * fixture proves the pipeline decodes and blurs, but nothing about whether the
 * card's layout survives a real portrait — satori lays art out from its intrinsic
 * dimensions, so a 1×1 stretches to fill any box and can never overflow one.
 * Fixtures therefore use the real aspect ratios (2:3 portraits, square gallery
 * art). Solid fills deflate to a few hundred bytes, so this is cheap.
 */
function makePng(w, h, r, g, b) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3).fill(0)]);
  for (let x = 0; x < w; x++) {
    row[1 + x * 3] = r;
    row[2 + x * 3] = g;
    row[3 + x * 3] = b;
  }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Real-world fixture sizes: a 2:3 character portrait, a square gallery image. */
const PORTRAIT = { w: 400, h: 600 };
const SQUARE = { w: 800, h: 800 };
let ART_SEED = 0;
const ART_HASHES = [];
/** One piece of fixture art: distinct bytes at a realistic size + its content
 *  address (production is content-addressed the same way). */
function art(size = PORTRAIT) {
  ART_SEED += 17;
  const bytes = makePng(size.w, size.h, ART_SEED % 251, (ART_SEED * 7) % 251, (ART_SEED * 13) % 251);
  const hash = crypto.createHash("sha256").update(bytes).digest("hex");
  ART_HASHES.push(hash);
  return { bytes, hash };
}

function writeBlob({ hash, bytes }) {
  mkdirSync(BLOB_DIR, { recursive: true });
  writeFileSync(path.join(BLOB_DIR, hash), bytes);
  WRITTEN_BLOBS.push(hash);
}

const SEEDED_PUBLIC_IDS = [];

async function cleanup() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs) — replaces the old
    // hand-rolled DELETE list; publicIds cover the per-target entity_view sweep.
    await wipeTestFootprint(pool, {
      emailLike: `charshare-${RUN}%@local.dev`,
      publicIds: SEEDED_PUBLIC_IDS,
      cardIdLike: `charshare${RUN}%`,
    });
    // Avatars here are content-addressed EXACT hashes, not a run prefix — the
    // helper only supports a LIKE prefix, so sweep them explicitly.
    await pool
      .query(`DELETE FROM character_avatar WHERE hash = ANY($1::text[])`, [ART_HASHES])
      .catch((err) => console.error("[cleanup] character_avatar failed:", err?.message ?? err));
    if (existsSync(BLOB_DIR)) {
      for (const h of WRITTEN_BLOBS) rmSync(path.join(BLOB_DIR, h), { force: true });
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

async function userId(pool, email) {
  const r = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
  return r.rows[0]?.id ?? null;
}

async function seedCharacter(pool, uid, { tag, name, avatar }) {
  const cardId = `charshare${RUN}${tag}`;
  const now = Date.now();
  await pool.query(
    `INSERT INTO character_avatar (hash, bytes, created_at) VALUES ($1, $2, $3)
       ON CONFLICT (hash) DO NOTHING`,
    [avatar.hash, avatar.bytes, now],
  );
  await pool.query(
    `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (card_id) DO NOTHING`,
    [
      cardId,
      JSON.stringify({
        name,
        spec: "chara_card_v3",
        description: `${name} description`,
        tags: ["strict", "teacher", TAG],
        data: { description: `${name} description`, tags: ["strict", "teacher", TAG] },
      }),
      avatar.hash,
      now,
    ],
  );
  const lineageId = `charshare-${RUN}-lin-${tag}`;
  await pool.query(
    `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, tags_override, added_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, 'created', NULL, $4)`,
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

/** A generated_image row whose bytes are the given hash. `explicit` is what the
 *  §10.1 classifier would have stamped — the ONE input to the blur decision. */
async function seedImage(pool, uid, lineageId, tag, { explicit = false, art: a, size } = {}) {
  const piece = a ?? art(size ?? SQUARE);
  const h = piece.hash;
  const id = `charshare-${RUN}-img-${tag}`;
  writeBlob(piece);
  await pool.query(
    `INSERT INTO generated_image
       (id, short_id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, negative,
        params, explicit, screen_verdict, screen_reason, created_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, NULL, $4, 'realistic', 'seeded', NULL, '{}'::jsonb, $5, 'allow', NULL, $6)
     ON CONFLICT (id) DO NOTHING`,
    [id, uid, lineageId, h, explicit, Date.now()],
  );
  // §10 A2: the images API names a row by its humane SHORT ref.
  const ref = await shortIdOf(pool, "generated_image", id);
  return { id, ref, hash: h, art: piece };
}

async function seedChat(pool, uid, cardId, title) {
  const chatId = crypto.randomUUID();
  const now = Date.now();
  // `lineage_id` is NOT NULL since 0061 and FK-backed since 0065, so the
  // synthetic identity has to be a real lineage row. Per (user, card) so two
  // users chatting the same published card don't share one.
  const lineageId = await seedLineage(pool, uid, `lin-${uid}-${cardId}`, cardId);
  await pool.query(
    `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, created_at, updated_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, $4, $5, $6, $6)`,
    [chatId, uid, cardId, lineageId, title, now],
  );
  const msgs = [
    { role: "character", content: `Welcome to the study, ${RUN}.` },
    { role: "user", content: `Tell me about the cellar.` },
  ];
  for (let seq = 0; seq < msgs.length; seq++) {
    await pool.query(
      `INSERT INTO chat_message (id, chat_id, seq, role, content, at, hidden, swipe_id)
       VALUES ($1, $2, $3, $4, $5, $6, false, NULL)`,
      [crypto.randomUUID(), chatId, seq, msgs[seq].role, msgs[seq].content, now + seq],
    );
  }
  return chatId;
}

const meta = (html, prop) => {
  const re = new RegExp(`<meta[^>]+property="${prop}"[^>]+content="([^"]*)"`, "i");
  const alt = new RegExp(`<meta[^>]+content="([^"]*)"[^>]+property="${prop}"`, "i");
  return re.exec(html)?.[1] ?? alt.exec(html)?.[1] ?? null;
};
const namedMeta = (html, name) => {
  const re = new RegExp(`<meta[^>]+name="${name}"[^>]+content="([^"]*)"`, "i");
  const alt = new RegExp(`<meta[^>]+content="([^"]*)"[^>]+name="${name}"`, "i");
  return re.exec(html)?.[1] ?? alt.exec(html)?.[1] ?? null;
};
const canonical = (html) => /<link[^>]+rel="canonical"[^>]+href="([^"]*)"/i.exec(html)?.[1] ?? null;

async function run(pool) {
  console.log(`\nNav · share · OG (slice 8) → ${BASE}\n`);

  const og = await import("@/lib/community/og");
  const urls = await import("@/lib/community/urls");

  const creator = await makeUser(pool, CREATOR_EMAIL, "Creator", { handle: CREATOR_HANDLE });
  const reader = await makeUser(pool, READER_EMAIL, "Reader", { handle: READER_HANDLE });
  const creatorId = await userId(pool, CREATOR_EMAIL);
  const anon = client();

  // ── Fixtures ──────────────────────────────────────────────────────────────
  console.log("— setup —");
  const SAFE_NAME = `Vesper ${RUN}`;
  const EXPLICIT_NAME = `Nyx ${RUN}`;
  const DOOMED_NAME = `Ghost ${RUN}`;

  const safeAvatar = art();
  const explicitAvatar = art();
  const doomedAvatar = art();

  const heroSafe = await seedCharacter(pool, creatorId, {
    tag: "safe",
    name: SAFE_NAME,
    avatar: safeAvatar,
  });
  const heroExplicit = await seedCharacter(pool, creatorId, {
    tag: "expl",
    name: EXPLICIT_NAME,
    avatar: explicitAvatar,
  });
  const heroDoomed = await seedCharacter(pool, creatorId, {
    tag: "doom",
    name: DOOMED_NAME,
    avatar: doomedAvatar,
  });
  const longAvatar = art();
  const heroLong = await seedCharacter(pool, creatorId, {
    tag: "long",
    name: LONG_NAME,
    avatar: longAvatar,
  });

  // The §10.2 provenance rows the publish gate needs — and, since §10.3 copies
  // bytes, the SAME hash is what the OG blur lookup resolves against.
  await seedImage(pool, creatorId, heroSafe.lineageId, "avatar-safe", { art: safeAvatar });
  await seedImage(pool, creatorId, heroExplicit.lineageId, "avatar-explicit", {
    explicit: true,
    art: explicitAvatar,
  });
  await seedImage(pool, creatorId, heroDoomed.lineageId, "avatar-doomed", { art: doomedAvatar });
  await seedImage(pool, creatorId, heroLong.lineageId, "avatar-long", { art: longAvatar });

  const publishCharacter = async (lineageId) => {
    const res = await creator.fetch(
      "/api/community/characters",
      json({ characterRef: (await shortIdOf(pool, "character_lineage", lineageId)) ?? lineageId }),
    );
    const body = await res.json().catch(() => ({}));
    if (res.status !== 200) throw new Error(`publish failed: ${res.status} ${JSON.stringify(body)}`);
    SEEDED_PUBLIC_IDS.push(body.publicId);
    return body.publicId;
  };
  const charSafe = await publishCharacter(heroSafe.lineageId);
  const charExplicit = await publishCharacter(heroExplicit.lineageId);
  const charDoomed = await publishCharacter(heroDoomed.lineageId);
  const charLong = await publishCharacter(heroLong.lineageId);
  check(
    "four characters published (setup)",
    !!charSafe && !!charExplicit && !!charDoomed && !!charLong,
  );

  // Gallery images: one safe, one explicit, one that gets tombstoned.
  const gSafe = await seedImage(pool, creatorId, heroSafe.lineageId, "g-safe");
  const gExplicit = await seedImage(pool, creatorId, heroSafe.lineageId, "g-expl", {
    explicit: true,
  });
  const gDead = await seedImage(pool, creatorId, heroSafe.lineageId, "g-dead");
  const publishImage = async (imageRef) => {
    const res = await creator.fetch("/api/community/images", json({ imageRef }));
    const body = await res.json().catch(() => ({}));
    if (res.status !== 200)
      throw new Error(`image publish failed: ${res.status} ${JSON.stringify(body)}`);
    SEEDED_PUBLIC_IDS.push(body.publicId);
    return body.publicId;
  };
  const imgSafe = await publishImage(gSafe.ref);
  const imgExplicit = await publishImage(gExplicit.ref);
  const imgRemoved = await publishImage(gDead.ref);
  const delImg = await creator.fetch(`/api/community/images/${encodeURIComponent(imgRemoved)}`, {
    method: "DELETE",
  });
  check("one image tombstoned (setup)", delImg.status === 200, `got ${delImg.status}`);

  // A persona, published.
  const personaRes = await creator.fetch(
    "/api/personas",
    json({ name: `Lio ${RUN}`, description: `A quiet archivist ${RUN}.` }),
  );
  const personaBody = await personaRes.json().catch(() => ({}));
  const personaRef = personaBody.persona?.id;
  const personaPub = await creator.fetch(
    "/api/community/personas",
    json({ personaRef, avatarless: true }),
  );
  const personaPubBody = await personaPub.json().catch(() => ({}));
  const personaPublicId = personaPubBody.publicId;
  check("persona published (setup)", !!personaPublicId, `got ${personaPub.status}`);
  if (personaPublicId) SEEDED_PUBLIC_IDS.push(personaPublicId);

  // A published story on the safe character, with the persona attributed.
  const CHAT_TITLE = `Detention, again ${RUN}`;
  const LONG_TITLE = `The Very Long Afternoon In Which Absolutely Everything Went Sideways ${RUN}`;
  const chatId = await seedChat(pool, creatorId, heroSafe.cardId, CHAT_TITLE);
  const chatPub = await creator.fetch(
    "/api/community/chats",
    json({ chatId, title: CHAT_TITLE, description: "A quiet afternoon." }),
  );
  const chatPubBody = await chatPub.json().catch(() => ({}));
  const storyId = chatPubBody.publicId;
  check("story published (setup)", !!storyId, `got ${chatPub.status} ${JSON.stringify(chatPubBody)}`);
  if (storyId) SEEDED_PUBLIC_IDS.push(storyId);

  const longChatId = await seedChat(pool, creatorId, heroSafe.cardId, LONG_TITLE);
  const longChatPub = await creator.fetch(
    "/api/community/chats",
    json({ chatId: longChatId, title: LONG_TITLE }),
  );
  const longStoryId = (await longChatPub.json().catch(() => ({}))).publicId;
  check("long-titled story published (setup)", !!longStoryId, `got ${longChatPub.status}`);
  if (longStoryId) SEEDED_PUBLIC_IDS.push(longStoryId);

  // The doomed character gets tombstoned — a removed subject must have no card.
  await pool.query(
    `UPDATE published_character SET removed_at = $1, removed_kind = 'author' WHERE public_id = $2`,
    [Date.now(), charDoomed],
  );

  // ── A. The OG route over HTTP ─────────────────────────────────────────────
  console.log("\n— OG route —");
  const ogGet = (p) => anon.fetch(p);
  const isPng = async (res) => {
    if (res.status !== 200) return false;
    const type = res.headers.get("content-type") ?? "";
    const bytes = new Uint8Array(await res.arrayBuffer());
    // The PNG magic number — proof the route rendered, not that it 200'd.
    return (
      type.includes("image/png") &&
      bytes.length > 1000 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    );
  };

  check(
    "character card renders a PNG",
    await isPng(await ogGet(urls.ogImageUrl("c", charSafe))),
  );
  check("story card renders a PNG", await isPng(await ogGet(urls.ogImageUrl("s", storyId))));
  check(
    "persona card renders a PNG",
    await isPng(await ogGet(urls.ogImageUrl("p", personaPublicId))),
  );
  check("profile card renders a PNG", await isPng(await ogGet(urls.ogImageUrl("u", CREATOR_HANDLE))));
  check("safe image card renders a PNG", await isPng(await ogGet(urls.ogImageUrl("i", imgSafe))));
  check(
    "explicit image card renders a PNG (the blurred variant, not a refusal)",
    await isPng(await ogGet(urls.ogImageUrl("i", imgExplicit))),
  );

  // The PUBLIC_PATHS proof: a cookie-less scraper REACHES the route. A 307 to
  // /login would unfurl every shared link as a broken image.
  const anonOg = await ogGet(urls.ogImageUrl("c", charSafe));
  check("logged-out request reaches the OG route (not 307 → /login)", anonOg.status === 200,
    `got ${anonOg.status} → ${anonOg.headers.get("location") ?? ""}`);

  const badKind = await ogGet("/og/zz/anything");
  check("unknown card kind 404s", badKind.status === 404, `got ${badKind.status}`);
  const badId = await ogGet(urls.ogImageUrl("c", `nope${RUN}`));
  check("unknown id 404s", badId.status === 404, `got ${badId.status}`);
  const removedCard = await ogGet(urls.ogImageUrl("c", charDoomed));
  check("a TOMBSTONED character has no card (404)", removedCard.status === 404,
    `got ${removedCard.status}`);
  const removedImgCard = await ogGet(urls.ogImageUrl("i", imgRemoved));
  check("a TOMBSTONED image has no card (404)", removedImgCard.status === 404,
    `got ${removedImgCard.status}`);

  // ── B. The decision-16 blur, at the seam that owns it ─────────────────────
  console.log("\n— explicit blur (resolveOgCard) —");
  const cardSafeImg = await og.resolveOgCard("i", imgSafe);
  check("safe image → the REAL card", cardSafeImg?.explicit === false && !!cardSafeImg?.art);
  const cardExplicitImg = await og.resolveOgCard("i", imgExplicit);
  check("flagged image → the BLURRED variant", cardExplicitImg?.explicit === true);
  check("the blurred variant still carries art (a silhouette, not a blank)",
    !!cardExplicitImg?.art);

  const cardSafeChar = await og.resolveOgCard("c", charSafe);
  check("character with a safe avatar → real card", cardSafeChar?.explicit === false);
  const cardExplicitChar = await og.resolveOgCard("c", charExplicit);
  check(
    "character whose avatar IS a flagged generation → blurred (§10.3: the avatar's hash IS the generation's)",
    cardExplicitChar?.explicit === true,
  );

  check("a tombstoned character resolves to NO card", (await og.resolveOgCard("c", charDoomed)) === null);
  check("a tombstoned image resolves to NO card", (await og.resolveOgCard("i", imgRemoved)) === null);
  check("an unknown handle resolves to NO card", (await og.resolveOgCard("u", `nope${RUN}`)) === null);

  const cardStory = await og.resolveOgCard("s", storyId);
  check("story card names the character", (cardStory?.subtitle ?? "").includes(SAFE_NAME));
  check("story card attributes the publisher's handle",
    (cardStory?.subtitle ?? "").includes(`@${CREATOR_HANDLE}`), cardStory?.subtitle);
  const cardProfile = await og.resolveOgCard("u", CREATOR_HANDLE);
  check("profile card titles the @handle", cardProfile?.title === `@${CREATOR_HANDLE}`);
  check("profile card is the round-avatar layout", cardProfile?.round === true);

  // ── B2. Realistic art + the title/subtitle clamps ─────────────────────────
  console.log("\n— long names, real art —");
  check(
    "a 60+ char character name renders a card at all",
    await isPng(await ogGet(urls.ogImageUrl("c", charLong))),
  );
  const cardLong = await og.resolveOgCard("c", charLong);
  check("…and its title is CLAMPED, not overflowed",
    !!cardLong && cardLong.title.length <= 60 && cardLong.title.endsWith("…"),
    `${cardLong?.title.length} chars: ${cardLong?.title}`);
  check(
    "a 60+ char story title renders a card",
    await isPng(await ogGet(urls.ogImageUrl("s", longStoryId))),
  );
  const cardLongStory = await og.resolveOgCard("s", longStoryId);
  check("…and its title is clamped too",
    !!cardLongStory && cardLongStory.title.length <= 60 && cardLongStory.title.endsWith("…"),
    cardLongStory?.title);
  // The fixtures are 400×600 / 800×800, not 1×1: satori lays art out from its
  // INTRINSIC size, so only a real aspect ratio proves the panel doesn't blow up.
  check("character art is a real 2:3 portrait, not a stretched pixel",
    (cardSafeChar?.art ?? "").length > 500, `data-uri ${(cardSafeChar?.art ?? "").length} chars`);
  check("image art is a real square", (cardSafeImg?.art ?? "").length > 500);

  // ── B3. The two BROWSE cards (gallery + tag) ──────────────────────────────
  console.log("\n— browse cards —");
  // The flag-OFF assertions are about the SERVER's environment, which only this
  // suite's own boot controls — skipped against an external CHAR_BASE rather
  // than failed, the same posture test:community-browse takes.
  if (!EXTERNAL) {
    const galleryOff = await ogGet(urls.ogImageUrl("g", "new"));
    check("gallery card 404s while CHAR_GALLERY is off (it must not advertise a 404 page)",
      galleryOff.status === 404, `got ${galleryOff.status}`);
    // Pin the flag OFF for the in-process half too: loadEnvLocal() imports the
    // whole .env.local, so a dev machine with CHAR_GALLERY=on would otherwise
    // fail this check against its own dev data.
    process.env.CHAR_GALLERY = "";
    check("…and resolveOgCard agrees", (await og.resolveOgCard("g", "new")) === null);
  }
  // The flag is ENVIRONMENT, and this suite runs the resolver in-process — so
  // flipping it here is the honest way to assert the ON side without a second
  // server boot (the server's own copy stays off, as the 404 above proves).
  process.env.CHAR_GALLERY = "on";
  const cardGallery = await og.resolveOgCard("g", "new");
  check("with the flag on, the gallery card resolves with art + a count",
    !!cardGallery && !!cardGallery.art && cardGallery.stat !== "", JSON.stringify(cardGallery?.stat));
  check("the gallery card prefers a SAFE lead image over a flagged one",
    cardGallery?.explicit === false);
  process.env.CHAR_GALLERY = "";

  // A tag page and its card BOTH read the cached public catalog (6c), so a
  // just-published character can be missing from both for up to the cache TTL.
  // The invariant that must always hold is therefore CONSISTENCY, not presence:
  // assert the card exists exactly when the page has something on it. Asserting
  // presence outright is what made this check flaky against a warm cache.
  // Compared SERVER-to-SERVER: the in-process resolver has its own (uncached)
  // view of the catalog, so asking it would compare two different caches and
  // fail for a reason that is not a bug. The two server surfaces are also only
  // EVENTUALLY consistent with each other — a publish's revalidateTag lands
  // moments after the response resolves (the same propagation race
  // profile-tests polls through), so poll briefly for AGREEMENT rather than
  // sampling the pair once mid-transition.
  let tagPageStatus = 0;
  let tagPageHasContent = false;
  let tagCardStatus = 0;
  let tagAgree = false;
  for (let i = 0; i < 10 && !tagAgree; i++) {
    const tagPageForCard = await anon.page(urls.tagUrl(TAG_KEY));
    tagPageStatus = tagPageForCard.status;
    const tagPageHtml = tagPageForCard.status === 200 ? await tagPageForCard.text() : "";
    tagPageHasContent = tagPageHtml.includes(SAFE_NAME);
    tagCardStatus = (await ogGet(urls.ogImageUrl("t", TAG_KEY))).status;
    tagAgree = tagPageHasContent ? tagCardStatus === 200 : tagCardStatus === 404;
    if (!tagAgree) await new Promise((r) => setTimeout(r, 500));
  }
  check(
    `tag card and tag page agree (page ${tagPageHasContent ? "populated" : "empty/stale"})`,
    tagAgree,
    `page ${tagPageStatus}, card ${tagCardStatus}`,
  );
  if (tagCardStatus === 200) {
    check("tag card renders a PNG", await isPng(await ogGet(urls.ogImageUrl("t", TAG_KEY))));
  }
  // Shape assertions go through the resolver directly — the catalog read there
  // is fresh, so this is about WHAT a tag card says, not when it appears.
  const cardTag = await og.resolveOgCard("t", TAG_KEY);
  check("tag card titles the #tag", !!cardTag && cardTag.title.startsWith("#"), cardTag?.title);
  check("tag card counts the tagged characters",
    (cardTag?.stat ?? "").includes("character"), cardTag?.stat);
  // The fixture tag carries BOTH a safe and a flagged character. One flagged
  // member must not blur the whole tag's card while a safe portrait exists —
  // the same preference the gallery card applies (this shipped wrong once).
  check("the tag card prefers a SAFE lead portrait over a flagged one",
    cardTag?.explicit === false);
  check("an unknown tag has NO card", (await og.resolveOgCard("t", `nope${RUN}`)) === null);
  const unknownTag = await ogGet(urls.ogImageUrl("t", `nope${RUN}`));
  check("…and the route 404s for it", unknownTag.status === 404, `got ${unknownTag.status}`);

  // ── C. Share URLs are the canonical slugged URLs ──────────────────────────
  console.log("\n— share URLs + affordance —");
  // metadataBase / resolveAppUrl come from BETTER_AUTH_URL, which is the app's
  // configured origin — NOT this suite's test port. Compare against the same
  // helper the code emits with, so a mismatched dev port isn't read as a bug.
  const charPage = await anon.page(urls.characterUrl(charSafe, SAFE_NAME));
  const charHtml = charPage.status === 200 ? await charPage.text() : "";
  check("character page canonical is the SLUGGED url",
    canonical(charHtml) === og.absoluteUrl(urls.characterUrl(charSafe, SAFE_NAME)),
    canonical(charHtml) ?? `status ${charPage.status}`);
  check("character page og:image points at its own card",
    (meta(charHtml, "og:image") ?? "").endsWith(urls.ogImageUrl("c", charSafe)),
    meta(charHtml, "og:image"));
  check("character page declares a large twitter card",
    namedMeta(charHtml, "twitter:card") === "summary_large_image");
  check("character page mounts the share affordance",
    charHtml.includes("Share this character"));

  const storyPage = await anon.page(urls.publishedChatUrl(storyId, CHAT_TITLE));
  const storyHtml = storyPage.status === 200 ? await storyPage.text() : "";
  check("story page og:image points at its own card",
    (meta(storyHtml, "og:image") ?? "").endsWith(urls.ogImageUrl("s", storyId)),
    meta(storyHtml, "og:image"));
  check("story page mounts the share affordance", storyHtml.includes("Share this story"));

  const personaPage = await anon.page(urls.personaUrl(personaPublicId, `Lio ${RUN}`));
  const personaHtml = personaPage.status === 200 ? await personaPage.text() : "";
  check("persona page og:image points at its own card",
    (meta(personaHtml, "og:image") ?? "").endsWith(urls.ogImageUrl("p", personaPublicId)),
    meta(personaHtml, "og:image"));
  check("persona page mounts the share affordance", personaHtml.includes("Share this persona"));

  const profilePage = await anon.page(urls.profileUrl(CREATOR_HANDLE));
  const profileHtml = profilePage.status === 200 ? await profilePage.text() : "";
  check("profile og:image points at its own card",
    (meta(profileHtml, "og:image") ?? "").endsWith(urls.ogImageUrl("u", CREATOR_HANDLE)),
    meta(profileHtml, "og:image"));
  check("profile mounts the share affordance", profileHtml.includes("Share this profile"));

  const imagePagePath = urls.publishedImageUrl(imgSafe);
  const imagePage = await anon.page(imagePagePath);
  const imagePageHtml = imagePage.status === 200 ? await imagePage.text() : "";
  check("the image page is its own canonical (/i/<id>, not a view of /c)",
    canonical(imagePageHtml) === og.absoluteUrl(imagePagePath), canonical(imagePageHtml));
  check("the image page's og:image is the IMAGE card, not the character's",
    (meta(imagePageHtml, "og:image") ?? "").endsWith(urls.ogImageUrl("i", imgSafe)),
    meta(imagePageHtml, "og:image"));
  check("the image page mounts the share affordance", imagePageHtml.includes("Share this image"));

  const tagPage = await anon.page(urls.tagUrl(TAG_KEY));
  const tagHtml = tagPage.status === 200 ? await tagPage.text() : "";
  check("tag page og:image points at its own card",
    (meta(tagHtml, "og:image") ?? "").endsWith(urls.ogImageUrl("t", TAG_KEY)),
    meta(tagHtml, "og:image"));

  const deadPage = await anon.page(urls.characterUrl(charDoomed));
  const deadHtml = deadPage.status === 200 ? await deadPage.text() : "";
  check("a tombstone page is noindex", /<meta[^>]+name="robots"[^>]+content="noindex/i.test(deadHtml),
    `status ${deadPage.status}`);
  check("a tombstone page emits NO og:image override",
    !(meta(deadHtml, "og:image") ?? "").includes("/og/c/"), meta(deadHtml, "og:image"));

  // ── D. Nav parity across the shell mounts ─────────────────────────────────
  // Since the 2026-08-24 consolidation the chrome has ONE definition
  // (components/app-shell.tsx: AppShell full / RailShell rail) — a static
  // guard (app-shell-mounts.test.ts) forbids direct AppNav mounts. This block
  // asserts the two VARIANTS render right at their live doors, full (the (app)
  // layout, PublicShell) and rail (the chat room, the studio).
  console.log("\n— nav parity (shell variants at their mounts) —");
  const navHas = (html, href) =>
    html.includes(`href="${href}"`) || html.includes(`href="${href}?`);

  const appMount = await reader.fetch("/chats");
  const appHtml = appMount.status === 200 ? await appMount.text() : "";
  const publicMount = await reader.fetch("/");
  const publicHtml = publicMount.status === 200 ? await publicMount.text() : "";
  // The chat page resolves ONLY the humane short id now (legacy UUID URLs
  // retired) — mount via the seeded lineage's alias.
  const railMount = await creator.page(`/chats/${encodeURIComponent(await lineageRef(heroSafe.lineageId))}`);
  const railHtml = railMount.status === 200 ? await railMount.text() : "";
  const studioMount = await creator.page("/studio");
  const studioHtml = studioMount.status === 200 ? await studioMount.text() : "";

  check("(app) layout mount renders the shell", appHtml.includes("Primary"), `status ${appMount.status}`);
  check("PublicShell mount renders the shell", publicHtml.includes("Primary"), `status ${publicMount.status}`);
  check("chat rail mount renders the shell", railHtml.includes("Primary"), `status ${railMount.status}`);
  check("studio rail mount renders the shell", studioHtml.includes("Primary"), `status ${studioMount.status}`);

  for (const [label, html] of [
    ["(app) layout", appHtml],
    ["PublicShell", publicHtml],
  ]) {
    check(`${label}: Favorites entry present`, navHas(html, urls.FAVORITES_PATH));
    check(`${label}: inbox bell present`, navHas(html, urls.INBOX_PATH));
  }
  // The static rail deliberately carries NEITHER — it is the one sidebar
  // forced collapsed and reduced to the PRIMARY loop; the full set lives in
  // its client-side overlay expand, which never appears in SSR HTML. Assert
  // the design, not the old expectation.
  for (const [label, html] of [
    ["chat rail", railHtml],
    ["studio rail", studioHtml],
  ]) {
    check(`${label}: Favorites deliberately absent (reduced rail)`, !navHas(html, urls.FAVORITES_PATH));
    check(`${label}: inbox bell deliberately absent (reduced rail)`, !navHas(html, urls.INBOX_PATH));
  }

  const loggedOut = await anon.fetch("/");
  const loggedOutHtml = loggedOut.status === 200 ? await loggedOut.text() : "";
  check("logged-out Discover offers NEITHER signed-in entry",
    !navHas(loggedOutHtml, urls.FAVORITES_PATH) && !navHas(loggedOutHtml, urls.INBOX_PATH));

  // ── E. Sitemap ────────────────────────────────────────────────────────────
  console.log("\n— sitemap + robots —");
  const sm = await anon.fetch("/sitemap.xml");
  const smXml = sm.status === 200 ? await sm.text() : "";
  check("sitemap is reachable with no cookie", sm.status === 200, `got ${sm.status}`);
  check("sitemap is XML", (sm.headers.get("content-type") ?? "").includes("xml"));

  const abs = (p) => og.absoluteUrl(p);
  check("live character listed, with its SLUG",
    smXml.includes(abs(urls.characterUrl(charSafe, SAFE_NAME))));
  check("live story listed, with its SLUG",
    smXml.includes(abs(urls.publishedChatUrl(storyId, CHAT_TITLE))));
  check("live persona listed", smXml.includes(abs(urls.personaUrl(personaPublicId, `Lio ${RUN}`))));
  check("profile listed", smXml.includes(abs(urls.profileUrl(CREATOR_HANDLE))));
  check("live image listed at its own /i/<id>",
    smXml.includes(`${abs(urls.publishedImageUrl(imgSafe))}</loc>`));
  check("a TOMBSTONED character is NOT listed", !smXml.includes(charDoomed));
  // Environment-owned, like the OG assertion above — only meaningful on our boot.
  // The `</loc>` anchor matters: `/i` is a PREFIX of every `/i/<id>` entry now,
  // so a bare substring test would find the gallery in any image's URL.
  if (!EXTERNAL)
    check("the flag-gated /i gallery INDEX is NOT listed while CHAR_GALLERY is off",
      !smXml.includes(`${abs(urls.GALLERY_PATH)}</loc>`));
  check("signed-in surfaces are NOT listed",
    !smXml.includes(abs(urls.FAVORITES_PATH)) && !smXml.includes(abs(urls.INBOX_PATH)));

  if (process.env.CHARSHARE_KEEP) {
    console.log(`\n— /browse fixtures —`);
    console.log(`  character  ${urls.characterUrl(charSafe, SAFE_NAME)}`);
    console.log(`  story      ${urls.publishedChatUrl(storyId, CHAT_TITLE)}`);
    console.log(`  persona    ${urls.personaUrl(personaPublicId, `Lio ${RUN}`)}`);
    console.log(`  profile    ${urls.profileUrl(CREATOR_HANDLE)}`);
    console.log(`  image      ${imagePagePath}`);
    console.log(`  explicit   ${urls.publishedImageUrl(imgExplicit)}`);
    console.log(`  og card    ${urls.ogImageUrl("i", imgExplicit)}`);
  }

  const robots = await anon.fetch("/robots.txt");
  const robotsTxt = robots.status === 200 ? await robots.text() : "";
  check("robots.txt is reachable with no cookie", robots.status === 200, `got ${robots.status}`);
  check("robots.txt points at the sitemap", robotsTxt.includes("/sitemap.xml"));
}

// ── main ────────────────────────────────────────────────────────────────────
loadEnvLocal();
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required (start Postgres and set it in .env.local).");
  process.exit(2);
}

let server = null;
const DIST = ".next-share-test";
if (!EXTERNAL) {
  // A foreign server on the port would "pass" waitForServer with the wrong env.
  try {
    const probe = await fetch(`${BASE}/api/health`);
    if (probe.status < 500) {
      console.error(`Something is already listening on :${PORT} — refusing to test against it.`);
      process.exit(2);
    }
  } catch {
    /* nothing there, good */
  }
  server = bootServer({ port: PORT, distDir: DIST });
  if (!(await waitForServer(BASE))) {
    console.error("server never came up");
    if (server?.pid) process.kill(-server.pid, "SIGTERM");
    process.exit(1);
  }
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });

/** A lineage's humane URL ref — pages resolve ONLY the short id now. */
async function lineageRef(id) {
  const r = await pool.query(`SELECT short_id FROM character_lineage WHERE id = $1`, [id]);
  return r.rows[0]?.short_id ?? id;
}

try {
  await run(pool);
} catch (err) {
  fail++;
  console.error(`\n\x1b[31mfatal:\x1b[0m ${err instanceof Error ? err.stack : String(err)}`);
} finally {
  await pool.end().catch(() => {});
  // CHARSHARE_KEEP leaves the fixtures in place for a manual /browse pass — the
  // suite is also the seeder, so the browser walks the SAME shapes it asserts.
  if (!process.env.CHARSHARE_KEEP) await cleanup();
  else console.log(`\n(kept fixtures — sign in as ${CREATOR_EMAIL} / ${PASSWORD})`);
  if (server?.pid) {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  rmSync(path.join(process.cwd(), DIST), { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
