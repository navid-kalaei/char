// Regression tests for the BROWSE SURFACES — the global gallery and tag browse
// (community slice 6c, Epics F + tags) over the real HTTP stack:
//
//   - `/i` CONTENT rules (§4/§5): a tombstoned image is gone, an image
//     HIDDEN by the character's creator is still there (a hide is page curation,
//     not removal — the one rule that is easy to get backwards), and an image
//     whose character left the live catalog drops out rather than tiling a link
//     to a 404;
//   - the six sorts: New by recency, Most loved (wire value `top`) by all-time
//     reactions, Trending by reactions inside the 7-day window, Most viewed /
//     Most chatted / Most commented by their counters — each pinned with a seed
//     where the counted ranking DISAGREES with the recency tie-break;
//   - the Create CTA and the per-tile quick-react bar (SSR'd for a logged-out
//     visitor: counts visible, reacting is the bar's own sign-in prompt);
//   - `/t/[tag]`: which characters and images a tag matches, the All/Characters/
//     Images segments, the sparse-tag state, the fully-empty tag, and the
//     one-tag-one-URL 308 (`/t/Tsundere` → `/t/tsundere`);
//   - clickable tag chips: the character page links its tags here;
//   - the gate matrix (architecture §8) for BOTH pages across all six states;
//   - the sidebar gate BOTH ways: below the volume threshold the entry is
//     absent, at/above it appears — and with `CHAR_GALLERY` off (a SECOND server
//     boot, since the flag is read from the environment) the page 404s and the
//     entry stays hidden no matter the volume.
//
//   npm run test:community-browse
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR. Set CHAR_BASE
// to run the main pass against a running server (the flag-off pass is skipped
// then — it needs an environment this suite controls). REQUIRES DATABASE_URL.

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { shortIdOf, shortIdSql } from "./lib/test-ids.mjs";

// 3185: below community-notifications' 3186 (3187 favorites, 3188 images, 3189
// remix, 3190 character-publish, 3191 chat-fork, 3192 chat-publish, 3193 social,
// 3194 persona, 3195 chat-import, 3196 onboarding, 3197 profile/billing, 3198
// images/2FA, 3199 e2e). A foreign server on the port would "pass"
// waitForServer with the wrong env — the pre-boot guard below aborts loudly.
const PORT = Number(process.env.CHARBROWSE_PORT ?? 3185);
/** The flag-OFF pass gets its own port + dist dir; it is a different env. */
const OFF_PORT = PORT + 500;
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";
const BLOB_DIR = path.join(process.cwd(), "data", "blobs");

const CREATOR_EMAIL = `charbrowse-${RUN}-creator@local.dev`;
const READER_EMAIL = `charbrowse-${RUN}-reader@local.dev`;
const UNVERIFIED_EMAIL = `charbrowse-${RUN}-unverified@local.dev`;
const FRESH_EMAIL = `charbrowse-${RUN}-fresh@local.dev`;
const MINOR_EMAIL = `charbrowse-${RUN}-minor@local.dev`;
const ADMIN_EMAIL = `charbrowse-${RUN}-admin@local.dev`;
const ADMIN2_EMAIL = `charbrowse-${RUN}-admin2@local.dev`;

const CREATOR_HANDLE = `cb${RUN}c`;
const READER_HANDLE = `cb${RUN}r`;
const UNVERIFIED_HANDLE = `cb${RUN}u`;
const MINOR_HANDLE = `cb${RUN}m`;
const ADMIN_HANDLE = `cb${RUN}a`;
const ADMIN2_HANDLE = `cb${RUN}b`;

/** Tags the fixtures carry. The mixed spellings are the point: one tag key. */
const TAG_MAIN = `Tsundere${RUN}`;
const TAG_MAIN_KEY = TAG_MAIN.toLowerCase();
const TAG_SPARSE = `Chrono-Mancer${RUN}`;
const TAG_SPARSE_KEY = TAG_SPARSE.toLowerCase().replace(/[^a-z0-9]/g, "");
const TAG_SECOND = `SciFi${RUN}`;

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
    /** A PAGE fetch that follows redirects (the tag-canonical 308 in particular). */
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

const html = async (res) => (res.status === 200 ? await res.text() : "");

function minorBirthdate() {
  const d = new Date();
  return `${d.getUTCFullYear() - 10}-01-01`;
}

function redirectsTo(res, prefix) {
  return res.status === 307 && (res.headers.get("location") ?? "").includes(prefix);
}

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

function bootServer({ port, distDir, gallery }) {
  console.log(`Booting isolated next dev on :${port} (NEXT_DIST_DIR=${distDir}, CHAR_GALLERY=${gallery || "unset"})…`);
  const child = spawn("npx", ["next", "dev", "-p", String(port)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: distDir,
      PORT: String(port),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_INFERENCE: "prompt=1;completion=1;cost=0;reply=test",
      // The launch flag under test. Unset = the production default (off).
      ...(gallery ? { CHAR_GALLERY: gallery } : { CHAR_GALLERY: "" }),
      // PIN the nav threshold: `next dev` loads the repo's .env.local, where a
      // dev machine may set CHAR_GALLERY_NAV_MIN=1 — which would show the nav
      // entry "below the threshold" and fail that check locally while CI (no
      // .env.local) passes. Explicit process env beats .env.local in Next.
      CHAR_GALLERY_NAV_MIN: "24",
      CHAR_CHARACTER_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHARACTER_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_IMAGE_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_IMAGE_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_REACT_RATE_PER_MIN: "1000",
      CHAR_REACT_RATE_PER_DAY: "10000",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

const HASH_PREFIX = crypto.createHash("sha256").update(`charbrowse-${RUN}`).digest("hex").slice(0, 16);
const hashFor = (tag) =>
  (HASH_PREFIX + crypto.createHash("sha256").update(tag).digest("hex")).slice(0, 64);
const WRITTEN_BLOBS = [];

function writeBlob(hash) {
  mkdirSync(BLOB_DIR, { recursive: true });
  writeFileSync(path.join(BLOB_DIR, hash), Buffer.from(`fake-png-${hash.slice(0, 8)}`));
  WRITTEN_BLOBS.push(hash);
}

const SEEDED_PUBLIC_IDS = [];

async function cleanup() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs) — replaces the old
    // hand-rolled DELETE list; publicIds cover the per-target reaction /
    // entity_view sweeps too.
    await wipeTestFootprint(pool, {
      emailLike: `charbrowse-${RUN}%@local.dev`,
      publicIds: SEEDED_PUBLIC_IDS,
      cardIdLike: `charbrowse${RUN}%`,
      avatarHashLike: `${HASH_PREFIX}%`,
    });
    if (existsSync(BLOB_DIR)) {
      for (const h of WRITTEN_BLOBS) rmSync(path.join(BLOB_DIR, h), { force: true });
    }
  } finally {
    await pool.end().catch(() => {});
  }
}

async function makeUser(pool, email, name, { handle = null, verified = true, onboard = true } = {}) {
  const c = client();
  const su = await c.fetch("/api/auth/sign-up/email", json({ email, password: PASSWORD, name }));
  if (su.status !== 200) throw new Error(`sign-up failed for ${email}: ${su.status}`);
  if (onboard) {
    const ob = await c.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "female" }));
    if (ob.status >= 300) throw new Error(`onboarding failed for ${email}: ${ob.status}`);
  }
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

/** A character whose card carries TAGS — the whole point of this suite's
 *  fixtures. `publishCharacter` copies them onto the catalog row's
 *  `tags_override`, which is what `/t/[tag]` filters on. */
async function seedCharacter(pool, uid, { tag, name, avatar, tags }) {
  const cardId = `charbrowse${RUN}${tag}`;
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
      JSON.stringify({
        name,
        spec: "chara_card_v3",
        description: `${name} description`,
        tags,
        data: { description: `${name} description`, tags },
      }),
      avatar,
      now,
    ],
  );
  const lineageId = `charbrowse-${RUN}-lin-${tag}`;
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

async function seedImage(pool, uid, lineageId, tag) {
  const hash = hashFor(tag);
  const id = `charbrowse-${RUN}-img-${tag}`;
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

/** Publish an image through the real route, returning its public id. */
async function publishImage(c, imageRef) {
  const res = await c.fetch("/api/community/images", json({ imageRef }));
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200) throw new Error(`image publish failed: ${res.status} ${JSON.stringify(body)}`);
  SEEDED_PUBLIC_IDS.push(body.publicId);
  return body.publicId;
}

async function run(pool) {
  console.log("\n=== Community slice 6c — gallery + tag browse ===\n");

  const creator = await makeUser(pool, CREATOR_EMAIL, "Creator", { handle: CREATOR_HANDLE });
  const reader = await makeUser(pool, READER_EMAIL, "Reader", { handle: READER_HANDLE });
  const unverified = await makeUser(pool, UNVERIFIED_EMAIL, "Unverified", {
    handle: UNVERIFIED_HANDLE,
    verified: false,
  });
  const creatorId = await userId(pool, CREATOR_EMAIL);
  const anon = client();

  // ── Fixtures ───────────────────────────────────────────────────────────────
  console.log("— setup —");
  const heroA = await seedCharacter(pool, creatorId, {
    tag: "a",
    name: `Vesper ${RUN}`,
    avatar: hashFor("avatar-a"),
    // Mixed spelling + a stoplisted tag: the stoplist must not become a doorway.
    tags: [TAG_MAIN, TAG_SECOND, "ROOT"],
  });
  const heroB = await seedCharacter(pool, creatorId, {
    tag: "b",
    name: `Marlow ${RUN}`,
    avatar: hashFor("avatar-b"),
    tags: [TAG_MAIN.toLowerCase()],
  });
  const heroC = await seedCharacter(pool, creatorId, {
    tag: "c",
    name: `Quill ${RUN}`,
    avatar: hashFor("avatar-c"),
    tags: [TAG_SPARSE],
  });
  // An avatar image per character so the §10.2 provenance gate passes.
  for (const [lin, t] of [
    [heroA.lineageId, "avatar-a"],
    [heroB.lineageId, "avatar-b"],
    [heroC.lineageId, "avatar-c"],
  ]) {
    await seedImage(pool, creatorId, lin, t);
  }

  const publish = async (lineageId) => {
    const res = await creator.fetch(
      "/api/community/characters",
      json({ characterRef: (await shortIdOf(pool, "character_lineage", lineageId)) ?? lineageId }),
    );
    const body = await res.json().catch(() => ({}));
    if (res.status !== 200) throw new Error(`publish failed: ${res.status} ${JSON.stringify(body)}`);
    SEEDED_PUBLIC_IDS.push(body.publicId);
    return body.publicId;
  };
  const charA = await publish(heroA.lineageId);
  const charB = await publish(heroB.lineageId);
  const charC = await publish(heroC.lineageId);
  check("three tagged characters published (setup)", Boolean(charA && charB && charC));

  const g1 = await seedImage(pool, creatorId, heroA.lineageId, "g1");
  const g2 = await seedImage(pool, creatorId, heroA.lineageId, "g2");
  const g3 = await seedImage(pool, creatorId, heroB.lineageId, "g3");
  const gDead = await seedImage(pool, creatorId, heroB.lineageId, "gdead");
  const imgVisible = await publishImage(creator, g1.ref);
  const imgHidden = await publishImage(creator, g2.ref);
  const imgOther = await publishImage(creator, g3.ref);
  const imgRemoved = await publishImage(creator, gDead.ref);

  // Creator-hide one, tombstone another — the two rules that must NOT be the
  // same rule (§4/§5).
  const hideRes = await creator.fetch(`/api/community/images/${encodeURIComponent(imgHidden)}`, {
    ...json({ hidden: true }),
    method: "PATCH",
  });
  check("creator hides an image (setup)", hideRes.status === 200, `got ${hideRes.status}`);
  const delRes = await creator.fetch(`/api/community/images/${encodeURIComponent(imgRemoved)}`, {
    method: "DELETE",
    headers: { Origin: BASE },
  });
  check("publisher deletes an image (setup)", delRes.status === 200, `got ${delRes.status}`);

  // ── /i content rules (§4/§5) ─────────────────────────────────────────
  console.log("\n— gallery content —");
  {
    const res = await anon.fetch("/i");
    check("logged-out /i renders (flag on)", res.status === 200, `got ${res.status}`);
    const body = await html(res);
    check("a live published image is in the gallery", body.includes(imgVisible));
    check(
      "🔒 an image HIDDEN by the character's creator is STILL in the global gallery",
      body.includes(imgHidden),
      "hide is page curation, not removal (§4/decision 19)",
    );
    check(
      "🔒 a tombstoned image is NOT in the gallery",
      !body.includes(imgRemoved),
      "removed_at is the only exclusion, and it must actually exclude",
    );
    check("images of a second character are there too", body.includes(imgOther));
    check("the Create CTA links to the Studio", body.includes('href="/studio"'));
    check(
      "tiles SSR the quick-react bar for a logged-out visitor",
      body.includes('aria-label="Add a reaction"'),
      "per-tile ReactionBar missing from the logged-out gallery",
    );
  }

  // ── the two sorts ──────────────────────────────────────────────────────────
  console.log("\n— gallery sorts —");
  {
    // imgOther was published LAST of the live three, so New leads with it.
    const fresh = await html(await anon.fetch("/i?sort=new"));
    const posNewOther = fresh.indexOf(imgOther);
    const posNewVisible = fresh.indexOf(imgVisible);
    check(
      "New puts the most recent publication first",
      posNewOther >= 0 && posNewVisible >= 0 && posNewOther < posNewVisible,
      `other@${posNewOther} visible@${posNewVisible}`,
    );

    // One reaction on the OLDEST image is enough to flip Top.
    const react = await reader.fetch(
      "/api/community/reactions",
      json({ targetKind: "image", targetId: imgVisible, emoji: "❤️", on: true }),
    );
    check("reader reacts to the oldest image (setup)", react.status === 200, `got ${react.status}`);
    const top = await html(await anon.fetch("/i?sort=top"));
    const posTopVisible = top.indexOf(imgVisible);
    const posTopOther = top.indexOf(imgOther);
    check(
      "Top ranks the reacted image above the newer unreacted one",
      posTopVisible >= 0 && posTopOther >= 0 && posTopVisible < posTopOther,
      `visible@${posTopVisible} other@${posTopOther}`,
    );
    check(
      "the tile shows the reaction count (the bar's ❤️ pill)",
      top.includes('aria-label="love — 1 reactions'),
    );
    const bogus = await anon.fetch("/i?sort=sideways");
    check(
      "a junk sort falls back to Trending, never a 400",
      bogus.status === 200,
      `got ${bogus.status}`,
    );
    // The bare canonical path IS the default sort — both render Trending active.
    const bare = await html(await anon.fetch("/i"));
    const trendingActive = /aria-current="true"[^>]*>Trending</;
    check("bare /i lands on Trending", trendingActive.test(bare));
    check(
      "…and ?sort=trending is the same view",
      trendingActive.test(await html(await anon.fetch("/i?sort=trending"))),
    );
  }

  // ── an image whose character left the live catalog ──────────────────────────
  console.log("\n— gallery excludes unreachable tiles —");
  {
    await pool.query(`UPDATE published_character SET archived_at = $1 WHERE public_id = $2`, [
      Date.now(),
      charB,
    ]);
    // No cache wait: liveness is a JOIN in the feed query, so it takes effect
    // on the very next request. That immediacy is the point of the design and
    // is what this assertion pins.
    const body = await html(await anon.fetch("/i"));
    check(
      "an image whose character left the live catalog drops out (its page would 404)",
      !body.includes(imgOther),
      "archived character's image still tiled",
    );
    check("…while the other character's images stay", body.includes(imgVisible));
    await pool.query(`UPDATE published_character SET archived_at = NULL WHERE public_id = $1`, [charB]);
  }

  // ── the counted rankings (Trending / Most viewed / Most chatted / Most
  //    commented) — each seeded so the counted order DISAGREES with the recency
  //    tie-break (imgOther is the newest live tile, so a broken counter that
  //    degrades to recency fails these). ────────────────────────────────────
  console.log("\n— gallery counted rankings —");
  {
    // Trending vs Most loved, one seed: imgVisible ends with 2 ALL-TIME
    // reactions (both pushed outside the 7-day window), imgOther with 1 recent.
    const kira = await reader.fetch(
      "/api/community/reactions",
      json({ targetKind: "image", targetId: imgVisible, emoji: "😮", on: true }),
    );
    check("reader adds a second reaction (setup)", kira.status === 200, `got ${kira.status}`);
    await pool.query(`UPDATE reaction SET at = $1 WHERE target_kind = 'image' AND target_id = $2`, [
      Date.now() - 8 * 86_400_000,
      imgVisible,
    ]);
    const recent = await reader.fetch(
      "/api/community/reactions",
      json({ targetKind: "image", targetId: imgOther, emoji: "❤️", on: true }),
    );
    check("reader reacts to the newer image (setup)", recent.status === 200, `got ${recent.status}`);

    const trending = await html(await anon.fetch("/i?sort=trending"));
    check(
      "Trending ranks this week's reaction above two stale ones",
      trending.indexOf(imgOther) >= 0 && trending.indexOf(imgOther) < trending.indexOf(imgVisible),
      `other@${trending.indexOf(imgOther)} visible@${trending.indexOf(imgVisible)}`,
    );
    const loved = await html(await anon.fetch("/i?sort=top"));
    check(
      "…while Most loved stays all-time (2 stale beat 1 recent)",
      loved.indexOf(imgVisible) >= 0 && loved.indexOf(imgVisible) < loved.indexOf(imgOther),
      `visible@${loved.indexOf(imgVisible)} other@${loved.indexOf(imgOther)}`,
    );

    // Most viewed: views on the OLDER image, so the counter must beat recency.
    await pool.query(`UPDATE published_image SET view_count = 5 WHERE public_id = $1`, [imgVisible]);
    const viewed = await html(await anon.fetch("/i?sort=viewed"));
    check(
      "Most viewed ranks the viewed image above the newer unviewed one",
      viewed.indexOf(imgVisible) >= 0 && viewed.indexOf(imgVisible) < viewed.indexOf(imgOther),
      `visible@${viewed.indexOf(imgVisible)} other@${viewed.indexOf(imgOther)}`,
    );

    // Most chatted: chats on the OLDER image's character (charA), same logic.
    await pool.query(
      `UPDATE published_character SET chat_started_count = 7 WHERE public_id = $1`,
      [charA],
    );
    const chatted = await html(await anon.fetch("/i?sort=chatted"));
    check(
      "Most chatted ranks the chatted character's image above the newer one",
      chatted.indexOf(imgVisible) >= 0 && chatted.indexOf(imgVisible) < chatted.indexOf(imgOther),
      `visible@${chatted.indexOf(imgVisible)} other@${chatted.indexOf(imgOther)}`,
    );

    // Most commented: a comment on the OLDER image leads; deleting it reverts
    // the ranking — that second half is what pins `removed_at IS NULL`.
    const posted = await reader.fetch(
      "/api/community/comments",
      json({ targetKind: "image", targetId: imgVisible, body: "counted ranking seed" }),
    );
    const postedBody = await posted.json().catch(() => ({}));
    check("reader comments on the older image (setup)", posted.status === 200, `got ${posted.status}`);
    const commented = await html(await anon.fetch("/i?sort=commented"));
    check(
      "Most commented ranks the commented image above the newer one",
      commented.indexOf(imgVisible) >= 0 &&
        commented.indexOf(imgVisible) < commented.indexOf(imgOther),
      `visible@${commented.indexOf(imgVisible)} other@${commented.indexOf(imgOther)}`,
    );
    const unposted = await reader.fetch(
      `/api/community/comments/${encodeURIComponent(postedBody.id ?? "")}`,
      { method: "DELETE", headers: { Origin: BASE } },
    );
    check("reader deletes the comment (setup)", unposted.status === 200, `got ${unposted.status}`);
    const reverted = await html(await anon.fetch("/i?sort=commented"));
    check(
      "🔒 a removed comment stops counting immediately",
      reverted.indexOf(imgOther) >= 0 && reverted.indexOf(imgOther) < reverted.indexOf(imgVisible),
      "removed_at IS NULL is not being applied to the comment aggregate",
    );
  }

  // ── /t/[tag] ───────────────────────────────────────────────────────────────
  console.log("\n— tag browse —");
  {
    let body = "";
    for (let i = 0; i < 40; i++) {
      body = await html(await anon.fetch(`/t/${TAG_MAIN_KEY}`));
      if (body.includes(charA) && body.includes(charB)) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    check("the tag page lists a character carrying the tag", body.includes(charA));
    check(
      "…and one carrying a DIFFERENT SPELLING of the same tag",
      body.includes(charB),
      "tagKey() is what makes 'Tsundere' and 'tsundere' one page",
    );
    check(
      "…and NOT a character under a different tag",
      !body.includes(charC),
      "tag filter leaked",
    );
    check("images of the tag's characters are mixed in", body.includes(imgVisible));
    check("the header counts both kinds", /\d+ characters? · \d+ images?/.test(body));
  }

  // ── segments ───────────────────────────────────────────────────────────────
  console.log("\n— tag segments —");
  {
    const chars = await html(await anon.fetch(`/t/${TAG_MAIN_KEY}?tab=characters`));
    check("?tab=characters keeps the characters", chars.includes(charA));
    check("…and drops the images", !chars.includes(imgVisible));

    const images = await html(await anon.fetch(`/t/${TAG_MAIN_KEY}?tab=images`));
    check("?tab=images keeps the images", images.includes(imgVisible));
    // An image tile links to `/i/<id>` (its own page since the URL redesign),
    // so the absence test is about the character CELL's `/c/` link.
    const cellLink = new RegExp(`href="/c/${charA}[^?"]*"`);
    check(
      "…and drops the character cards",
      !cellLink.test(images) && cellLink.test(chars),
      "character cell link found in the images-only view",
    );

    const bogus = await anon.fetch(`/t/${TAG_MAIN_KEY}?tab=sideways`);
    check("a junk segment falls back to All, never a 400", bogus.status === 200, `got ${bogus.status}`);
  }

  // ── sparse + empty tags (wireframe §4b) ────────────────────────────────────
  console.log("\n— sparse and empty tags —");
  {
    const sparse = await html(await anon.fetch(`/t/${TAG_SPARSE_KEY}`));
    check("a sparse tag shows what it HAS", sparse.includes(charC));
    check(
      "…is honest about what it lacks",
      /no images at all/i.test(sparse),
      "sparse copy missing",
    );
    check(
      "…and offers a related tag instead of a dead end",
      sparse.includes(`/t/${TAG_MAIN_KEY}`) || /related/i.test(sparse),
      "no related tags offered",
    );

    const emptyRes = await anon.fetch(`/t/nothingunderthis${RUN}`);
    check("a fully-empty tag is a 200, not a 404", emptyRes.status === 200, `got ${emptyRes.status}`);
    const empty = await html(emptyRes);
    check("…with the nothing-here block", /Nothing under/i.test(empty));
    check(
      "…and noindex (§8.1 thin content — the ONE legitimate use)",
      /noindex/i.test(empty),
      "thin tag page is indexable",
    );
    check(
      "…and honest zero counts, not a broken-looking blank",
      /0 characters · 0 images/.test(empty),
      "empty tag header missing its 0/0 counts",
    );
  }

  // ── one tag, one URL ───────────────────────────────────────────────────────
  console.log("\n— tag canonicalization —");
  {
    const mixed = await anon.fetch(`/t/${TAG_MAIN}`);
    check(
      "a differently-spelled tag URL 308s to the canonical key",
      mixed.status === 308 && (mixed.headers.get("location") ?? "").endsWith(`/t/${TAG_MAIN_KEY}`),
      `got ${mixed.status} → ${mixed.headers.get("location")}`,
    );
    const punct = await anon.fetch(`/t/${encodeURIComponent(TAG_SPARSE)}`);
    check(
      "…including punctuation and case together",
      punct.status === 308 && (punct.headers.get("location") ?? "").endsWith(`/t/${TAG_SPARSE_KEY}`),
      `got ${punct.status} → ${punct.headers.get("location")}`,
    );
    const garbage = await anon.fetch("/t/%E0%A4%A");
    check(
      "a malformed tag is a clean 404, never a 500",
      garbage.status === 404 || garbage.status === 400,
      `got ${garbage.status}`,
    );
    const stripped = await anon.fetch("/t/---");
    check(
      "a tag that normalizes to nothing is a 404",
      stripped.status === 404,
      `got ${stripped.status}`,
    );
  }

  // ── tag chips are doorways ─────────────────────────────────────────────────
  console.log("\n— clickable tag chips —");
  {
    const page = await anon.page(`/c/${charA}`);
    const body = await html(page);
    check(
      "the character page links its tags to /t/[tag]",
      body.includes(`/t/${TAG_MAIN_KEY}`),
      "no tag link on the character page",
    );
    check(
      "🔒 a stoplisted platform tag is NOT offered as a doorway",
      !body.includes("/t/root"),
      "ROOT linked",
    );
  }

  // ── Discover card flow (discover-page.md rule 13) ──────────────────────────
  // The card is ONE link to the character sheet; the chat door is the pill only.
  console.log("\n— Discover card flow —");
  {
    const body = await html(await anon.fetch("/"));
    // next/link renders `href` LAST, after the spread props — match in that order.
    const cardLink = new RegExp(`<a[^>]*data-attr="discover:card"[^>]*href="/c/${charA}[^"#]*"`);
    check("the card itself links to the character sheet (/c/)", cardLink.test(body), "no discover:card → /c/ link");
    const chatPill = new RegExp(`<a[^>]*data-attr="discover:card-chat"[^>]*href="/start/${charA}"`);
    check("…and the Chat pill is the one /start door", chatPill.test(body), "no discover:card-chat → /start link");
    const startElsewhere = new RegExp(`<a[^>]*data-attr="discover:card"[^>]*href="/start/${charA}"`);
    check(
      "🔒 a tap on the card never lands in /start (clone + chat_started bump)",
      !startElsewhere.test(body),
      "the card link goes to /start",
    );
    check(
      "a tag chip renders on the card (in-place filter)",
      new RegExp(`data-attr="discover:card-tag"[^>]*>${TAG_MAIN}<`).test(body),
      "no tag chip",
    );
    check(
      "the dots pill deep-links to the sheet's gallery",
      new RegExp(`data-attr="discover:card-gallery"[^>]*href="/c/${charA}[^"]*#gallery"`).test(body),
      "no gallery deep link",
    );
    const missing = await anon.fetch(`/c/nope${RUN}`);
    check("an unknown character sheet is a real 404", missing.status === 404, `got ${missing.status}`);
  }

  // ── gate matrix (architecture §8) for BOTH pages ────────────────────────────
  console.log("\n— gate matrix —");
  {
    const fresh = client();
    await fresh.fetch(
      "/api/auth/sign-up/email",
      json({ email: FRESH_EMAIL, password: PASSWORD, name: "Fresh" }),
    );

    await makeUser(pool, MINOR_EMAIL, "Minor", { handle: MINOR_HANDLE });
    await pool.query(`UPDATE "user" SET birthdate = $1 WHERE email = $2`, [
      minorBirthdate(),
      MINOR_EMAIL,
    ]);
    const minor = client();
    await minor.fetch("/api/auth/sign-in/email", json({ email: MINOR_EMAIL, password: PASSWORD }));

    await makeUser(pool, ADMIN_EMAIL, "Admin", { handle: ADMIN_HANDLE });
    await pool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [ADMIN_EMAIL]);
    const adminNo2fa = client();
    await adminNo2fa.fetch("/api/auth/sign-in/email", json({ email: ADMIN_EMAIL, password: PASSWORD }));

    const admin2 = await makeUser(pool, ADMIN2_EMAIL, "Admin2", { handle: ADMIN2_HANDLE });
    await pool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [ADMIN2_EMAIL]);
    const enableRes = await admin2.fetch("/api/auth/two-factor/enable", json({ password: PASSWORD }));
    const enableBody = await enableRes.json().catch(() => ({}));
    const totpURI = enableBody.totpURI ?? enableBody?.data?.totpURI;
    let adminWith2fa = null;
    if (typeof totpURI === "string") {
      const parsed = parseTotpUri(totpURI);
      await admin2.fetch("/api/auth/two-factor/verify-totp", json({ code: totp(parsed.secret, parsed) }));
      adminWith2fa = client();
      await adminWith2fa.fetch(
        "/api/auth/sign-in/email",
        json({ email: ADMIN2_EMAIL, password: PASSWORD }),
      );
      await adminWith2fa.fetch(
        "/api/auth/two-factor/verify-totp",
        json({ code: totp(parsed.secret, parsed) }),
      );
    }

    for (const [path, label] of [
      ["/i", "/i"],
      [`/t/${TAG_MAIN_KEY}`, "/t/[tag]"],
    ]) {
      const states = [
        ["logged-out", anon, 200],
        ["onboarded user", reader, 200],
        ["unverified email (browsing is unrestricted)", unverified, 200],
        ["admin without 2FA (the gate is admin-surface-only)", adminNo2fa, 200],
      ];
      for (const [name, c, expect] of states) {
        const res = await c.fetch(path);
        check(`${label} · ${name}: ${expect}`, res.status === expect, `got ${res.status}`);
      }
      const freshRes = await fresh.fetch(path);
      check(
        `${label} · authed-not-onboarded → 307 /onboarding`,
        redirectsTo(freshRes, "/onboarding"),
        `got ${freshRes.status} → ${freshRes.headers.get("location")}`,
      );
      const minorRes = await minor.fetch(path);
      check(
        `${label} · 🔒 stored minor → 307 /eighteen-plus`,
        redirectsTo(minorRes, "eighteen-plus"),
        `got ${minorRes.status} → ${minorRes.headers.get("location")}`,
      );
      if (adminWith2fa) {
        const res = await adminWith2fa.fetch(path);
        check(`${label} · admin with 2FA: 200`, res.status === 200, `got ${res.status}`);
      } else {
        check(`${label} · admin with 2FA: 200`, false, "two-factor enable returned no totpURI");
      }
    }
  }

  // ── the sidebar volume gate, both ways ─────────────────────────────────────
  console.log("\n— sidebar volume gate —");
  {
    const liveNow = (
      await pool.query(`SELECT count(*)::int AS n FROM published_image WHERE removed_at IS NULL`)
    ).rows[0].n;
    const below = await html(await reader.fetch("/characters"));
    check(
      `below the threshold (${liveNow} live images) the sidebar offers no Gallery entry`,
      !/href="\/i"/.test(below),
      "nav entry shown under the threshold",
    );

    // Fill past the threshold with bare rows — the gate asks the TABLE, so this
    // is the honest fixture (no publish flow to re-test here).
    await seedFillerImages(pool, creatorId, charA, 30);
    const above = await html(await reader.fetch("/characters"));
    check(
      "at/above the threshold the sidebar offers Gallery",
      /href="\/i"/.test(above),
      "nav entry missing above the threshold",
    );
    const publicPage = await html(await reader.fetch(`/t/${TAG_MAIN_KEY}`));
    check(
      "…and so does the PublicShell mount (same ONE shell)",
      /href="\/i"/.test(publicPage),
      "nav entry missing on the public shell",
    );
    const loggedOut = await html(await anon.fetch(`/t/${TAG_MAIN_KEY}`));
    check(
      "…and the logged-out GUEST sidebar offers it too (one shell, both states)",
      /href="\/i"/.test(loggedOut),
      "nav entry missing on the guest shell",
    );
  }
}

/** Bare `published_image` rows past the volume threshold. Deliberately not a
 *  publish-flow drive: this fixture exists to move a COUNT, and 5c already
 *  tests the flow. */
async function seedFillerImages(pool, uid, characterPublicId, n) {
  const now = Date.now();
  for (let i = 0; i < n; i++) {
    const hash = hashFor(`filler-${i}`);
    const publicId = `cbfill${RUN}${i}`;
    SEEDED_PUBLIC_IDS.push(publicId);
    writeBlob(hash);
    await pool.query(
      `INSERT INTO published_image
         (public_id, source_image_id, publisher_user_id, character_public_id,
          source_character_lineage_id, hash, explicit, screen_verdict,
          hidden_by_character_creator, view_count, published_at)
       VALUES ($1, $2, $3, $4, $5, $6, false, 'allow', false, 0, $7)`,
      [publicId, `${publicId}-src`, uid, characterPublicId, `${publicId}-lin`, hash, now - 100_000 - i],
    );
  }
}

/** The launch flag's OFF side. A separate server, because the flag is read from
 *  the environment — the only honest way to prove "off means gone". */
async function runFlagOff() {
  console.log("\n— CHAR_GALLERY off —");
  const base = `http://localhost:${OFF_PORT}`;
  const off = client(base);
  const res = await off.fetch("/i");
  check(
    "🔒 with the flag off, /i is a plain 404 (not a teaser, not a redirect)",
    res.status === 404,
    `got ${res.status}`,
  );
  const tagRes = await off.fetch(`/t/${TAG_MAIN_KEY}`);
  check(
    "…while /t/[tag] still works — it is deliberately NOT behind the flag",
    tagRes.status === 200,
    `got ${tagRes.status}`,
  );
  const body = await html(tagRes);
  check(
    "…and the sidebar offers no Gallery entry regardless of volume",
    !/href="\/i"/.test(body),
    "nav entry shown with the flag off",
  );
}

// ── TOTP (for the admin-with-2FA gate state) ────────────────────────────────

function base32Decode(s) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of s.replace(/=+$/, "").toUpperCase()) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) continue;
    bits += idx.toString(2).padStart(5, "0");
  }
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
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

// ── main ────────────────────────────────────────────────────────────────────

loadEnvLocal();
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required (row-level seeding + assertions).");
  process.exit(2);
}

let server = null;
let offServer = null;
if (!EXTERNAL) {
  for (const p of [PORT, OFF_PORT]) {
    try {
      const probe = await fetch(`http://localhost:${p}/api/health`);
      if (probe.status < 500) {
        console.error(
          `Something is already listening on :${p}. This suite needs its OWN servers ` +
            `(the CHAR_GALLERY flag differs per boot). Stop it, or set CHARBROWSE_PORT.`,
        );
        process.exit(2);
      }
    } catch {
      /* nothing there — good */
    }
  }
  server = bootServer({ port: PORT, distDir: ".next-charbrowse", gallery: "on" });
  offServer = bootServer({ port: OFF_PORT, distDir: ".next-charbrowse-off", gallery: "" });
  if (!(await waitForServer(BASE))) {
    console.error("server did not come up");
    for (const s of [server, offServer]) {
      try {
        process.kill(-s.pid);
      } catch {
        /* already gone */
      }
    }
    process.exit(1);
  }
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
let code = 0;
try {
  await run(pool);
  if (offServer) {
    if (await waitForServer(`http://localhost:${OFF_PORT}`)) {
      await runFlagOff();
    } else {
      check("CHAR_GALLERY-off server came up", false, "second server did not boot");
    }
  } else {
    console.log("\n  \x1b[33m⊘ SKIP\x1b[0m CHAR_GALLERY-off pass (needs a server this suite owns)");
  }
  console.log(`\n\x1b[${fail ? 31 : 32}m${pass} passed, ${fail} failed\x1b[0m`);
  code = fail > 0 ? 1 : 0;
} catch (err) {
  console.error("\nsuite crashed:", err);
  code = 1;
} finally {
  await pool.end().catch(() => {});
  await cleanup();
  for (const s of [server, offServer]) {
    if (!s) continue;
    try {
      process.kill(-s.pid);
    } catch {
      /* already gone */
    }
  }
}
process.exit(code);
