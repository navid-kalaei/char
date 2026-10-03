// Regression tests for IMAGE PUBLISHING + the character gallery (community
// slice 5c, Epic C2) over the real HTTP stack:
//
//   - the publish route's gates: 401 no-cookie, 403 unverified email (§9), 404
//     for a foreign / unknown / `refuse`d image, 422 when the character isn't
//     public, 409 on a second publish and 409 FOREVER after a delete;
//   - a HOLDER publishing to someone else's public character page (wireframe
//     §04's "published by @…"), which is what the two-hop character resolution
//     exists for;
//   - the EXPLICIT flag propagating from the generation-time classifier onto
//     `published_image` (it is shown, never chosen);
//   - `/img/<hash>`'s new PUBLIC branch: a published image serves to a
//     logged-out visitor, and 404s again the moment it is tombstoned;
//   - CREATOR HIDE (decision 19): only the character's creator can hide, it
//     removes the image from the character PAGE only, and it survives on the
//     publisher's profile — plus the creator still sees it, muted;
//   - DELETE → tombstone (§10.3): the stub renders at the direct URL, the R2
//     object is purged when nothing references it and KEPT when something does,
//     and the avatar bytes a §10.3 crossover copied are never touched;
//   - the §5 cascade: removing the character takes its published images with it;
//   - MESSAGE HIGHLIGHTS ranking (most-reacted first, tombstoned stories out);
//   - the §10.4 UPDATE OFFER: a new published version never mutates a pinned
//     chat, and the offer only appears for an unedited holder copy;
//   - the image page's social paths: react + comment against the `image` target
//     kind, and both refused for an unpublished/tombstoned id;
//   - cross-user isolation on every mutation.
//
//   npm run test:community-images
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR with
// CHAR_FAKE_INFERENCE and raised publish knobs. Set CHAR_BASE=<url> to run
// against a running server. REQUIRES DATABASE_URL (seeding + row assertions).

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { shortIdOf, shortIdSql } from "./lib/test-ids.mjs";

// 3188: below character-remix's 3189 (3190 character-publish, 3191 chat-fork,
// 3192 chat-publish, 3193 social, 3194 persona, 3195 chat-import, 3196
// onboarding, 3197 profile/billing, 3198 images/2FA, 3199 e2e). A foreign server
// on the port would "pass" waitForServer with the wrong env — the pre-boot guard
// below aborts loudly.
const PORT = Number(process.env.CHARIMG_PORT ?? 3188);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";
const BLOB_DIR = path.join(process.cwd(), "data", "blobs");

const CREATOR_EMAIL = `charimg-${RUN}-creator@local.dev`;
const HOLDER_EMAIL = `charimg-${RUN}-holder@local.dev`;
const THIRD_EMAIL = `charimg-${RUN}-third@local.dev`;
const UNVERIFIED_EMAIL = `charimg-${RUN}-unverified@local.dev`;
const CREATOR_HANDLE = `ci${RUN}c`;
const HOLDER_HANDLE = `ci${RUN}h`;
const THIRD_HANDLE = `ci${RUN}t`;
const UNVERIFIED_HANDLE = `ci${RUN}u`;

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
    /**
     * A PAGE fetch that follows redirects, keeping the cookie jar. Load-bearing
     * here: `/c/[id]` 308s to its canonical slug (§7.1) and `/start/[id]` 307s
     * into the chat room that actually CREATES the chat, so a manual-redirect
     * fetch of either returns an empty body and proves nothing.
     */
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
const patch = (body) => ({ ...json(body), method: "PATCH" });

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
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-charimg)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-charimg",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_INFERENCE: "prompt=1;completion=1;cost=0;reply=test",
      // This suite publishes faster than any human; the 429 paths are asserted at
      // the shared-limiter level (rate-limit tests), not over HTTP.
      CHAR_IMAGE_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_IMAGE_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_CHARACTER_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHARACTER_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_REACT_RATE_PER_MIN: "1000",
      CHAR_COMMENT_RATE_PER_MIN: "1000",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

const HASH_PREFIX = crypto.createHash("sha256").update(`charimg-${RUN}`).digest("hex").slice(0, 16);
const hashFor = (tag) =>
  (HASH_PREFIX + crypto.createHash("sha256").update(tag).digest("hex")).slice(0, 64);

/** Write the dev blob (data/blobs/<hash>) the way the generator would. */
function writeBlob(hash) {
  mkdirSync(BLOB_DIR, { recursive: true });
  writeFileSync(path.join(BLOB_DIR, hash), Buffer.from(`fake-png-${hash.slice(0, 8)}`));
}
const blobExists = (hash) => existsSync(path.join(BLOB_DIR, hash));

async function cleanup() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs) — replaces the old
    // hand-rolled DELETE list. No publicIds: this suite publishes ids in too
    // many ad-hoc places to track cleanly; the helper reaches every
    // published_* row through the run users' ids.
    await wipeTestFootprint(pool, {
      emailLike: `charimg-${RUN}%@local.dev`,
      cardIdLike: `charimg${RUN}%`,
      avatarHashLike: `${HASH_PREFIX}%`,
    });
    // Blobs this run wrote to the dev store.
    if (existsSync(BLOB_DIR)) {
      for (const tag of BLOB_TAGS) rmSync(path.join(BLOB_DIR, hashFor(tag)), { force: true });
    }
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Every blob tag the suite writes — cleanup removes exactly these. */
const BLOB_TAGS = [
  "guest",
  "a",
  "b",
  "c",
  "d",
  "avatar",
  "shared",
  "holder",
  "explicit",
  "unpublished",
  "cascade",
];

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

async function seedCharacter(pool, uid, { tag, name, avatar = null, source = "created" }) {
  const cardId = `charimg${RUN}${tag}`;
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
    [cardId, JSON.stringify({ name, spec: "chara_card_v3", description: `${name} description` }), avatar, now],
  );
  const lineageId = `charimg-${RUN}-lin-${tag}`;
  await pool.query(
    `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, tags_override, added_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, $4, NULL, $5)`,
    [lineageId, uid, cardId, source, now],
  );
  await pool.query(
    `INSERT INTO character_pointer (user_id, card_id, source, tags_override, added_at)
     VALUES ($1, $2, $3, NULL, $4) ON CONFLICT DO NOTHING`,
    [uid, cardId, source, now],
  );
  await pool.query(
    `INSERT INTO character_lineage_history (lineage_id, card_id, seq, at) VALUES ($1, $2, 1, $3)`,
    [lineageId, cardId, now],
  );
  return { lineageId, cardId };
}

/** A generated image row = the §10.2 provenance registry entry + its blob. */
async function seedImage(pool, uid, lineageId, tag, { verdict = "allow", explicit = false } = {}) {
  const hash = hashFor(tag);
  const id = `charimg-${RUN}-img-${tag}`;
  writeBlob(hash);
  await pool.query(
    `INSERT INTO generated_image
       (id, short_id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, negative,
        params, explicit, screen_verdict, screen_reason, created_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, NULL, $4, 'realistic', 'seeded', NULL, '{}'::jsonb, $5, $6, NULL, $7)`,
    [id, uid, lineageId, hash, explicit, verdict, Date.now()],
  );
  // §10 A2: `/api/images/…` and the listing both speak the humane SHORT ref.
  const ref = await shortIdOf(pool, "generated_image", id);
  return { id, ref, hash };
}

async function publishCharacter(c, lineageId, body = {}) {
  const res = await c.fetch(
    "/api/community/characters",
    json({
      characterRef: (await shortIdOf(pool, "character_lineage", lineageId)) ?? lineageId,
      ...body,
    }),
  );
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function publishImage(c, imageRef) {
  const res = await c.fetch("/api/community/images", json({ imageRef }));
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function hideImage(c, publicId, hidden) {
  const res = await c.fetch(
    `/api/community/images/${encodeURIComponent(publicId)}`,
    patch({ hidden }),
  );
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function deleteImage(c, publicId) {
  const res = await c.fetch(`/api/community/images/${encodeURIComponent(publicId)}`, {
    method: "DELETE",
    headers: { Origin: BASE },
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

const text = async (res) => await res.text().catch(() => "");

async function run(pool) {
  console.log("\n=== Community slice 5c — image publishing, gallery, highlights ===\n");

  const anon = client();
  const creator = await makeUser(pool, CREATOR_EMAIL, "Creator", { handle: CREATOR_HANDLE });
  const holder = await makeUser(pool, HOLDER_EMAIL, "Holder", { handle: HOLDER_HANDLE });
  const third = await makeUser(pool, THIRD_EMAIL, "Third", { handle: THIRD_HANDLE });
  const unverified = await makeUser(pool, UNVERIFIED_EMAIL, "Unverified", {
    handle: UNVERIFIED_HANDLE,
    verified: false,
  });
  const creatorId = await userId(pool, CREATOR_EMAIL);
  const holderId = await userId(pool, HOLDER_EMAIL);
  const thirdId = await userId(pool, THIRD_EMAIL);
  const unverifiedId = await userId(pool, UNVERIFIED_EMAIL);

  // The creator's public character (its avatar is a generated image, so the
  // §10.2 gate passes).
  const avatarHash = hashFor("avatar");
  const hero = await seedCharacter(pool, creatorId, {
    tag: "hero",
    name: `Seraphine ${RUN}`,
    avatar: avatarHash,
  });
  await seedImage(pool, creatorId, hero.lineageId, "avatar");
  const published = await publishCharacter(creator, hero.lineageId);
  check("character publishes (setup)", published.status === 200, JSON.stringify(published.body));
  const heroPublicId = published.body.publicId;

  // A second, PRIVATE character of the creator's — the "not public" refusal.
  const secret = await seedCharacter(pool, creatorId, {
    tag: "secret",
    name: `Private ${RUN}`,
    avatar: avatarHash,
  });

  console.log("\n— publish gates —");
  const imgA = await seedImage(pool, creatorId, hero.lineageId, "a");
  {
    const res = await anon.fetch("/api/community/images", json({ imageRef: imgA.ref }));
    check("401 without a session", res.status === 401, `got ${res.status}`);
  }
  {
    const r = await publishImage(unverified, imgA.ref);
    check("403 for an unverified email (§9 gate)", r.status === 403, `got ${r.status}`);
  }
  {
    const r = await publishImage(holder, imgA.ref);
    check("404 for another user's image (isolation)", r.status === 404, `got ${r.status}`);
  }
  {
    const r = await publishImage(creator, `charimg-${RUN}-nope`);
    check("404 for an unknown image id", r.status === 404, `got ${r.status}`);
  }
  {
    const refused = await seedImage(pool, creatorId, hero.lineageId, "b", { verdict: "refuse" });
    const r = await publishImage(creator, refused.ref);
    check("404 for a screen-REFUSED image (never in the provenance set)", r.status === 404);
  }
  {
    const priv = await seedImage(pool, creatorId, secret.lineageId, "c");
    const r = await publishImage(creator, priv.ref);
    check(
      "422 when the character isn't public",
      r.status === 422 && r.body.code === "character_not_public",
      `${r.status} ${JSON.stringify(r.body)}`,
    );
  }

  console.log("\n— publishing —");
  const firstPublish = await publishImage(creator, imgA.ref);
  check("creator publishes their image", firstPublish.status === 200, JSON.stringify(firstPublish.body));
  const imageAPublicId = firstPublish.body.publicId;
  check(
    "the response URL is the image's own /i/<id> page",
    firstPublish.body.url === `/i/${encodeURIComponent(imageAPublicId)}`,
    firstPublish.body.url,
  );
  {
    const again = await publishImage(creator, imgA.ref);
    check("409 on a second publish of the same image", again.status === 409, `got ${again.status}`);
  }
  {
    const row = (
      await pool.query(
        `SELECT character_public_id, publisher_user_id, hash, explicit, screen_verdict,
                hidden_by_character_creator, removed_at
           FROM published_image WHERE public_id = $1`,
        [imageAPublicId],
      )
    ).rows[0];
    check("row lands on the right character", row?.character_public_id === heroPublicId);
    check("publisher is the session user, never the body", row?.publisher_user_id === creatorId);
    check("the hash is copied (serving survives the private row)", row?.hash === imgA.hash);
    check("verdict copied from generation, not re-screened", row?.screen_verdict === "allow");
    check("not hidden by default", row?.hidden_by_character_creator === false);
  }

  // The explicit flag rides across, untouched by anything the client sends.
  {
    const spicy = await seedImage(pool, creatorId, hero.lineageId, "explicit", { explicit: true });
    const r = await publishImage(creator, spicy.ref);
    check("an explicit image publishes", r.status === 200);
    const row = (
      await pool.query(`SELECT explicit FROM published_image WHERE public_id = $1`, [r.body.publicId])
    ).rows[0];
    check("🔞 the generation-time explicit flag propagates to published_image", row?.explicit === true);
  }

  console.log("\n— a holder publishes to someone else's page —");
  // The holder clones the public character (the /start path), then publishes an
  // image of their copy — it must land on the ORIGINAL's page.
  const holderLineage = await seedCharacter(pool, holderId, {
    tag: "holder",
    name: `Seraphine ${RUN}`,
    avatar: avatarHash,
    source: "public",
  });
  await pool.query(`UPDATE character_lineage SET current_card_id = $2 WHERE id = $1`, [
    holderLineage.lineageId,
    hero.cardId,
  ]);
  const holderImg = await seedImage(pool, holderId, holderLineage.lineageId, "holder");

  // The creator's studio opt-in (allow_image_generation) gates HOLDER
  // publications. The hero was published without it (default false), so:
  {
    const blocked = await publishImage(holder, holderImg.ref);
    check(
      "🔒 a holder is refused while the creator's opt-in is OFF",
      blocked.status === 403 && blocked.body.code === "images_not_allowed",
      `${blocked.status} ${JSON.stringify(blocked.body)}`,
    );
    // The creator themselves is never gated by their own flag.
    const creatorImg = await seedImage(pool, creatorId, hero.lineageId, "flag-off-own");
    const own = await publishImage(creator, creatorImg.ref);
    check(
      "…while the CREATOR still publishes with the flag off",
      own.status === 200,
      JSON.stringify(own.body),
    );
    // Flag-only flip republish turns holder publishing on.
    const flip = await publishCharacter(creator, hero.lineageId, { allowImageGeneration: true });
    check("flag-only flip republish succeeds (setup)", flip.status === 200, JSON.stringify(flip.body));
  }

  const holderPublish = await publishImage(holder, holderImg.ref);
  check(
    "a holder's image publishes to the ORIGINAL character's page once the opt-in is ON",
    holderPublish.status === 200,
    JSON.stringify(holderPublish.body),
  );
  const holderImagePublicId = holderPublish.body.publicId;
  {
    const row = (
      await pool.query(`SELECT character_public_id FROM published_image WHERE public_id = $1`, [
        holderImagePublicId,
      ])
    ).rows[0];
    check("…on the original's public id, not a second page", row?.character_public_id === heroPublicId);
  }

  console.log("\n— the gallery + the image page —");
  {
    const html = await text(await anon.page(`/c/${heroPublicId}`));
    check("the gallery renders logged out", html.includes("Gallery"));
    check("…with the published image", html.includes(`/img/${imgA.hash}`));
    check("…and the holder's image", html.includes(`/img/${holderImg.hash}`));
  }
  {
    const html = await text(
      await anon.page(`/i/${encodeURIComponent(holderImagePublicId)}`),
    );
    check("the image page renders logged out", html.includes("published by"));
    check("…crediting the PUBLISHER, not the character's creator", html.includes(HOLDER_HANDLE));
    check("…with the comments component mounted", html.includes("Comments"));
    check("…and a Start chat funnel back to the character", html.includes(`/start/${heroPublicId}`));
  }
  {
    const res = await anon.page(`/i/charimg-${RUN}-unknown`);
    check("an unknown image id 404s (a bad share link says so)", res.status === 404, `got ${res.status}`);
  }
  {
    // Since the URL redesign an image page carries ONE id and resolves its own
    // character server-side, so the old "two ids that disagree → 404" case is
    // gone by construction. What must still hold is that the funnel points at
    // the image's OWN character, never at whichever page you arrived from.
    // Its own generated avatar — the §10.2 provenance gate is scoped to the
    // PUBLISHER, so borrowing the hero's hash would 422 the publish.
    const otherAvatarHash = hashFor("otheravatar");
    const other = await seedCharacter(pool, thirdId, {
      tag: "other",
      name: `Other ${RUN}`,
      avatar: otherAvatarHash,
    });
    await seedImage(pool, thirdId, other.lineageId, "otheravatar");
    const pub = await publishCharacter(third, other.lineageId);
    check("second character publishes (setup)", pub.status === 200, JSON.stringify(pub.body));
    const otherImg = await seedImage(pool, thirdId, other.lineageId, "shared");
    const otherPublished = await publishImage(third, otherImg.ref);
    check("its image publishes (setup)", otherPublished.status === 200, JSON.stringify(otherPublished.body));
    const res = await anon.page(
      `/i/${encodeURIComponent(otherPublished.body.publicId)}`,
    );
    check("another character's image renders at its own /i/<id>", res.status === 200, `got ${res.status}`);
    const html = await text(res);
    check(
      "🔒 …funnelling to ITS character, not the one we were browsing",
      html.includes(`/start/${pub.body.publicId}`) && !html.includes(`/start/${heroPublicId}`),
      `other char ${pub.body.publicId}`,
    );
  }

  console.log("\n— /img/<hash>: the published branch —");
  {
    const res = await fetch(`${BASE}/img/${imgA.hash}`, { redirect: "manual" });
    check("a published image serves to a logged-out visitor", res.status === 200, `got ${res.status}`);
    check(
      "…as shared-cacheable public bytes",
      (res.headers.get("cache-control") ?? "").includes("public"),
      res.headers.get("cache-control") ?? "",
    );
  }
  {
    const unpublished = await seedImage(pool, creatorId, hero.lineageId, "unpublished");
    const res = await fetch(`${BASE}/img/${unpublished.hash}`, { redirect: "manual" });
    check("🔒 an UNpublished image still 404s logged out", res.status === 404, `got ${res.status}`);
  }

  console.log("\n— creator hide (decision 19) —");
  {
    const r = await hideImage(third, holderImagePublicId, true);
    check("🔒 a stranger can't hide an image", r.status === 404, `got ${r.status}`);
    const r2 = await hideImage(holder, holderImagePublicId, true);
    check("🔒 the PUBLISHER can't hide it either — hide is the character creator's", r2.status === 404);
  }
  {
    const r = await hideImage(creator, holderImagePublicId, true);
    check("the character's creator hides it", r.status === 200, `got ${r.status}`);
    const html = await text(await anon.page(`/c/${heroPublicId}`));
    check("…it disappears from the character page", !html.includes(`/img/${holderImg.hash}`));
    const profile = await text(await anon.page(`/u/${HOLDER_HANDLE}`));
    check("…and SURVIVES on the publisher's profile", profile.includes(`/img/${holderImg.hash}`));
    const stillServes = await fetch(`${BASE}/img/${holderImg.hash}`, { redirect: "manual" });
    check("…and still serves (a hide is not an unpublish)", stillServes.status === 200);
  }
  {
    const html = await text(await creator.page(`/c/${heroPublicId}`));
    check(
      "the creator still sees it in their own management view",
      html.includes(`/img/${holderImg.hash}`) && html.includes("hidden"),
    );
  }
  {
    const r = await hideImage(creator, holderImagePublicId, false);
    check("the hide is reversible", r.status === 200);
    const html = await text(await anon.page(`/c/${heroPublicId}`));
    check("…and the image comes back", html.includes(`/img/${holderImg.hash}`));
  }

  console.log("\n— image-page social paths —");
  const imageTarget = { targetKind: "image", targetId: imageAPublicId };
  {
    const res = await third.fetch("/api/community/reactions", json({ ...imageTarget, emoji: "❤️" }));
    check("a reader can react to a published image", res.status === 200, `got ${res.status}`);
    const n = (
      await pool.query(
        `SELECT COUNT(*)::int n FROM reaction WHERE target_kind = 'image' AND target_id = $1`,
        [imageAPublicId],
      )
    ).rows[0].n;
    check("…and the row lands under the `image` kind", n === 1);
  }
  {
    const res = await third.fetch(
      "/api/community/comments",
      json({ ...imageTarget, body: `lightbox comment ${RUN}` }),
    );
    check("a reader can comment on a published image", res.status === 200, `got ${res.status}`);
    const html = await text(
      await anon.page(`/i/${encodeURIComponent(imageAPublicId)}`),
    );
    check("…and it renders on the image page", html.includes(`lightbox comment ${RUN}`));
  }
  {
    const res = await third.fetch(
      "/api/community/reactions",
      json({ targetKind: "image", targetId: `charimg-${RUN}-ghost`, emoji: "❤️" }),
    );
    check("🔒 reacting to an unpublished image id is refused", res.status === 404, `got ${res.status}`);
  }

  console.log("\n— the private library reports publication state + social tallies —");
  {
    // My images / the studio never mount the social components; GET /api/images
    // annotates each row with its live publication (public URL + reaction and
    // comment counts) so the private surface can LINK to where the thread lives.
    const res = await creator.fetch("/api/images");
    check("creator's own listing is 200", res.status === 200, `got ${res.status}`);
    const list = await res.json().catch(() => ({ images: [] }));
    const rowA = list.images.find((i) => i.id === imgA.ref);
    check(
      "a published image carries its publication",
      rowA?.published?.id === imageAPublicId,
      JSON.stringify(rowA?.published ?? null),
    );
    check(
      "…with the public image-page URL",
      rowA?.published?.url === `/i/${encodeURIComponent(imageAPublicId)}`,
      rowA?.published?.url,
    );
    check(
      "…and the LIVE social tallies (the ❤️ and the comment above)",
      rowA?.published?.reactions === 1 && rowA?.published?.comments === 1,
      JSON.stringify(rowA?.published ?? null),
    );
    check(
      "an unpublished image reports published: null",
      list.images.some((i) => i.published === null),
    );
    check(
      "🔒 the listing never contains another user's image",
      !list.images.some((i) => i.id === holderImg.id),
    );
  }
  {
    // The private viewer (`/images/<ref>`) is where a My images tile lands; a
    // PUBLISHED image links out from there to its public page with `?from=m`,
    // so ‹ › on the public page pages the creator's own publications and ✕
    // returns to My images.
    const res = await creator.fetch(`/images/${encodeURIComponent(imgA.ref)}`);
    check("the private viewer renders the creator's published image", res.status === 200, `got ${res.status}`);
    const html = await text(res);
    check(
      "…with the 'Published ✓ … view on page' pill → /i/<id>?from=m",
      html.includes(`href="/i/${encodeURIComponent(imageAPublicId)}?from=m"`),
    );
    check(
      "…mounting the REAL comment thread (the comment posted on the public page renders here)",
      html.includes('id="comments"') && html.includes(`lightbox comment ${RUN}`),
    );
    check("…and the live reaction state (the ❤️ from the public page)", html.includes("❤️"));
    const foreign = await holder.fetch(`/images/${encodeURIComponent(imgA.ref)}`);
    check("🔒 the holder cannot open the creator's private image page", foreign.status === 404, `got ${foreign.status}`);
  }
  {
    // The HOLDER's copy published to the creator's page: the URL is the image's
    // own `/i/<id>`, same as the publish response returned.
    const res = await holder.fetch("/api/images");
    const list = await res.json().catch(() => ({ images: [] }));
    const row = list.images.find((i) => i.id === holderImg.ref);
    check(
      "a holder's listing links their publication to its image page",
      row?.published?.id === holderImagePublicId &&
        row?.published?.url === `/i/${encodeURIComponent(holderImagePublicId)}`,
      JSON.stringify(row?.published ?? null),
    );
  }

  console.log("\n— message highlights —");
  {
    // Two frozen stories on this character, seeded at row level; reactions decide
    // the ranking.
    const chatA = `charimg-${RUN}-story-a`;
    const chatB = `charimg-${RUN}-story-b`;
    for (const [publicId, title, seqText] of [
      [chatA, `Story A ${RUN}`, "the quiet line"],
      [chatB, `Story B ${RUN}`, "the loud line"],
    ]) {
      await pool.query(
        `INSERT INTO published_chat
           (public_id, source_chat_id, publisher_user_id, anonymous, title, description,
            character_public_id, character_card_id, character_name, speaker_name, persona_public_id,
            persona_version_seq, message_count, screen_verdict, published_at)
         VALUES ($1, $2, $3, false, $4, '', $5, $6, $7, 'Seed', $8, 1, 2, 'allow', $9)`,
        [
          publicId,
          `${publicId}-src`,
          creatorId,
          title,
          heroPublicId,
          hero.cardId,
          `Seraphine ${RUN}`,
          `charimg-${RUN}-persona`,
          Date.now(),
        ],
      );
      await pool.query(
        `INSERT INTO published_chat_message (published_chat_id, seq, role, content)
         VALUES ($1, 1, 'user', 'hello'), ($1, 2, 'character', $2)`,
        [publicId, seqText],
      );
    }
    // Story B's message gets two loved reactions; story A's gets one loved plus
    // two NEGATIVES — three raw rows, but negatives never make a highlight, so
    // B must still rank first.
    const react = (target, uid, emoji) =>
      pool.query(
        `INSERT INTO reaction (target_kind, target_id, emoji, user_id, at)
         VALUES ('chat_message', $1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [target, emoji, uid, Date.now()],
      );
    await react(`${chatA}:2`, thirdId, "❤️");
    await react(`${chatB}:2`, thirdId, "❤️");
    await react(`${chatB}:2`, holderId, "😂");
    await react(`${chatA}:2`, thirdId, "😡");
    await react(`${chatA}:2`, holderId, "🤬");

    const html = await text(await anon.page(`/c/${heroPublicId}`));
    check("the highlights section renders", html.includes("Message highlights"));
    const loud = html.indexOf("the loud line");
    const quiet = html.indexOf("the quiet line");
    check("both moments appear", loud >= 0 && quiet >= 0);
    check("🏆 the most-LOVED message ranks first (negatives don't count)", loud >= 0 && loud < quiet, `${loud} vs ${quiet}`);
    check("…and Branch-from-here is offered on them", html.includes("Branch from message"));

    // Tombstoning the story removes its highlight BY QUERY (§5: no cascade row).
    await pool.query(
      `UPDATE published_chat SET removed_at = $2, removed_kind = 'author' WHERE public_id = $1`,
      [chatB, Date.now()],
    );
    const after = await text(await anon.page(`/c/${heroPublicId}`));
    check(
      "a tombstoned story's highlight vanishes (by query, no cascade)",
      !after.includes("the loud line") && after.includes("the quiet line"),
    );
  }

  console.log("\n— §10.4 the update offer —");
  {
    // The holder starts a chat on the public character, then the creator
    // publishes v2. The chat must not move.
    const start = await holder.page(`/start/${heroPublicId}`);
    check("the holder can start a chat from the public page", start.status < 400, `got ${start.status}`);
    const chatRow = (
      await pool.query(
        `SELECT id, character_id, lineage_id FROM chat WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [holderId],
      )
    ).rows[0];
    check("…and it pins a card", Boolean(chatRow?.character_id), JSON.stringify(chatRow ?? {}));
    const pinnedBefore = chatRow?.character_id;

    // Creator edits + republishes → v2.
    const v2Card = `charimg${RUN}herov2`;
    await pool.query(
      `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (card_id) DO NOTHING`,
      [
        v2Card,
        JSON.stringify({
          name: `Seraphine ${RUN}`,
          spec: "chara_card_v3",
          description: "a rewritten description",
        }),
        avatarHash,
        Date.now(),
      ],
    );
    await pool.query(`UPDATE character_lineage SET current_card_id = $2 WHERE id = $1`, [
      hero.lineageId,
      v2Card,
    ]);
    await pool.query(
      `INSERT INTO character_pointer (user_id, card_id, source, tags_override, added_at)
       VALUES ($1, $2, 'created', NULL, $3) ON CONFLICT DO NOTHING`,
      [creatorId, v2Card, Date.now()],
    );
    await pool.query(
      `INSERT INTO character_lineage_history (lineage_id, card_id, seq, at)
       VALUES ($1, $2, 2, $3)`,
      [hero.lineageId, v2Card, Date.now()],
    );
    const republished = await publishCharacter(creator, hero.lineageId);
    check("the creator publishes v2", republished.status === 200 && republished.body.seq === 2,
      JSON.stringify(republished.body));

    const pinnedAfter = (
      await pool.query(`SELECT character_id FROM chat WHERE id = $1`, [chatRow.id])
    ).rows[0]?.character_id;
    check(
      "🔒 publishing a new version NEVER mutates a pinned chat (offer-never-push)",
      pinnedAfter === pinnedBefore,
      `${pinnedBefore} → ${pinnedAfter}`,
    );

    const room = await text(await holder.page(`/chats/${encodeURIComponent(await lineageRef(chatRow.lineage_id))}`));
    check(
      "the holder is OFFERED the new version in the room",
      room.includes("The creator published"),
      room.slice(0, 0),
    );
    check("…pointing at a NEW chat on the latest version", room.includes(`/start/${heroPublicId}`));

    const stillPinned = (
      await pool.query(`SELECT character_id FROM chat WHERE id = $1`, [chatRow.id])
    ).rows[0]?.character_id;
    check("…and merely rendering the offer changes nothing", stillPinned === pinnedBefore);

    const creatorRoom = await text(
      await creator.page(`/chats/${encodeURIComponent(await lineageRef(hero.lineageId))}`),
    );
    check(
      "the CREATOR never sees the upstream offer on their own character",
      !creatorRoom.includes("The creator published"),
    );
  }

  console.log("\n— delete → tombstone + byte purge (§10.3) —");
  {
    const r = await deleteImage(third, imageAPublicId);
    check("🔒 a stranger can't delete a publication", r.status === 404, `got ${r.status}`);
  }
  {
    // imgA's bytes are ALSO referenced by the creator's private row, so the
    // object must survive the tombstone.
    const r = await deleteImage(creator, imageAPublicId);
    check("the publisher deletes their publication", r.status === 200, `got ${r.status}`);
    const row = (
      await pool.query(`SELECT removed_at, removed_kind FROM published_image WHERE public_id = $1`, [
        imageAPublicId,
      ])
    ).rows[0];
    check("…as a TOMBSTONE, not a row delete", row?.removed_at !== null && row?.removed_kind === "author");
    check("…the bytes stay while the private image still references them", blobExists(imgA.hash));
    const html = await text(
      await anon.page(`/i/${encodeURIComponent(imageAPublicId)}`),
    );
    check("…the direct URL renders the stub, not a 404", html.includes("removed"));
    const gallery = await text(await anon.page(`/c/${heroPublicId}`));
    check("…and it is gone from the gallery", !gallery.includes(`/img/${imgA.hash}`));
    const serves = await fetch(`${BASE}/img/${imgA.hash}`, { redirect: "manual" });
    check(
      "…and stops serving publicly (the owner still sees it privately)",
      serves.status === 404,
      `got ${serves.status}`,
    );
    const again = await publishImage(creator, imgA.ref);
    check("…republishing is refused FOREVER", again.status === 409, `got ${again.status}`);
  }
  {
    // Now the UNreferenced case: delete the private row too, and the object goes.
    const res = await creator.fetch(`/api/images/${encodeURIComponent(imgA.ref)}`, {
      method: "DELETE",
      headers: { Origin: BASE },
    });
    check("the private image deletes", res.status === 200, `got ${res.status}`);
    check("🧹 with nothing left referencing them, the bytes are purged", !blobExists(imgA.hash));
  }
  {
    // The §10.3 crossover: avatar bytes were COPIED into the avatar store, so a
    // gallery deletion can never break a published version's portrait.
    const avatarRow = (
      await pool.query(`SELECT hash FROM character_avatar WHERE hash = $1`, [avatarHash])
    ).rows[0];
    check("🖼 the avatar blob is untouched by any gallery deletion", avatarRow?.hash === avatarHash);
    const res = await fetch(`${BASE}/api/public-avatars/${encodeURIComponent(hero.cardId)}`, {
      redirect: "manual",
    });
    check("…and the published version's portrait still serves", res.status === 200, `got ${res.status}`);
  }
  {
    // Deleting the PRIVATE image of a live publication tombstones the publication
    // too — the bytes the user deleted must stop being public.
    const row = (
      await pool.query(`SELECT removed_at FROM published_image WHERE public_id = $1`, [
        holderImagePublicId,
      ])
    ).rows[0];
    check("(the holder's publication is live before the private delete)", row?.removed_at === null);
    const res = await holder.fetch(`/api/images/${encodeURIComponent(holderImg.ref)}`, {
      method: "DELETE",
      headers: { Origin: BASE },
    });
    check("the holder deletes the private source image", res.status === 200, `got ${res.status}`);
    const after = (
      await pool.query(`SELECT removed_at FROM published_image WHERE public_id = $1`, [
        holderImagePublicId,
      ])
    ).rows[0];
    check("…which tombstones its publication too", after?.removed_at !== null);
    check("…and purges the now-unreferenced bytes", !blobExists(holderImg.hash));
  }

  console.log("\n— guest studio: sign in at the first send, not at the door —");
  {
    // A live publication for the "what you'd get" strip (image A is gone by now).
    const guestImg = await seedImage(pool, creatorId, hero.lineageId, "guest");
    const guestPub = await publishImage(creator, guestImg.ref);
    check("(an image is published on the character)", guestPub.status === 200, JSON.stringify(guestPub.body));
    // Logged out, the studio door RENDERS the guest composer (no bounce).
    const res = await anon.fetch(`/start/${heroPublicId}?to=images`);
    const html = await text(res);
    check("logged-out /start?to=images renders the guest studio (200)", res.status === 200, `got ${res.status}`);
    check("…with the character's name", html.includes(`Seraphine ${RUN}`));
    check("…and the composer", html.includes("<textarea"));
    check("…and the public gallery strip", html.includes(`/i/${guestPub.body.publicId}`));
    check("…under the GUEST shell (Create account CTA)", html.includes('data-attr="nav:create-account"'));
    check("…and is noindex (an action URL, not a canonical page)", /<meta name="robots" content="noindex/.test(html));
    // The chat door is untouched: still the historical bounce.
    const chat = await anon.fetch(`/start/${heroPublicId}`);
    check("logged-out bare /start (chat) still 307s to /login", chat.status === 307 && (chat.headers.get("location") ?? "").includes("/login?next="), `got ${chat.status}`);
    // An id the catalog doesn't have never gets a page that says it exists.
    const unknown = await anon.fetch(`/start/charimg-${RUN}-nope?to=images`);
    check("logged-out /start?to=images for an unknown id 307s to /login", unknown.status === 307 && (unknown.headers.get("location") ?? "").includes("/login"), `got ${unknown.status}`);
    // The private character is not public → same bounce, no leak.
    const secretRef = await shortIdOf(pool, "character_lineage", secret.lineageId);
    const priv = await anon.fetch(`/start/${secretRef}?to=images`);
    check("…and a PRIVATE character's ref leaks nothing", priv.status === 307, `got ${priv.status}`);
    // A draft over the turn cap is clamped server-side, not a 500.
    const long = await anon.fetch(`/start/${heroPublicId}?to=images&prompt=${"x".repeat(10_000)}`);
    check("a 10k-char ?prompt= is clamped, not a 500", long.status === 200, `got ${long.status}`);

    // Signed in + onboarded: the door clones and lands in the studio with the
    // draft forwarded as the session composer's seed.
    const hops = [];
    let url = `/start/${heroPublicId}?to=images&prompt=${encodeURIComponent("a knight at dawn")}`;
    let last = null;
    for (let i = 0; i < 6; i++) {
      last = await third.fetch(url);
      if (last.status < 300 || last.status >= 400) break;
      const loc = last.headers.get("location") ?? "";
      url = loc.startsWith("http") ? loc.slice(BASE.length) : loc;
      hops.push(url);
    }
    const studioHop = hops.find((h) => h.startsWith("/studio/"));
    check("signed-in /start?to=images&prompt= lands in the studio", Boolean(studioHop), hops.join(" → "));
    check("…with the draft forwarded as ?prompt=", hops.every((h) => !h.startsWith("/studio/") || h.includes("prompt=a+knight+at+dawn") || h.includes("prompt=a%20knight%20at%20dawn")), hops.join(" → "));
    check("…and the final room renders", last?.status === 200, `got ${last?.status} at ${url}`);

    // Signed in but NOT onboarded: the draft survives the onboarding hop too.
    const fresh = client();
    const su = await fresh.fetch("/api/auth/sign-up/email", json({ email: `charimg-${RUN}-guest@local.dev`, password: PASSWORD, name: "Guest" }));
    check("(a fresh, un-onboarded account signs up)", su.status === 200, `got ${su.status}`);
    const ob = await fresh.fetch(`/start/${heroPublicId}?to=images&prompt=hello`);
    const obLoc = ob.headers.get("location") ?? "";
    check("un-onboarded → 307 /onboarding?next=", ob.status === 307 && obLoc.includes("/onboarding?next="), `got ${ob.status} ${obLoc}`);
    check("…whose next still carries the draft", decodeURIComponent(obLoc).includes("prompt=hello"), obLoc);
  }

  console.log("\n— §5 cascade: the character takes its images with it —");
  {
    const img = await seedImage(pool, creatorId, hero.lineageId, "cascade");
    const pub = await publishImage(creator, img.ref);
    check("(an image is published on the character)", pub.status === 200);
    // §10 A2: the private character API is addressed by the humane short ref.
    const heroRef = await shortIdOf(pool, "character_lineage", hero.lineageId);
    const res = await creator.fetch(`/api/characters/${encodeURIComponent(heroRef)}`, {
      method: "DELETE",
      headers: { Origin: BASE },
    });
    check("the creator deletes the character", res.status < 400, `got ${res.status}`);
    const row = (
      await pool.query(`SELECT removed_at, removed_kind FROM published_image WHERE public_id = $1`, [
        pub.body.publicId,
      ])
    ).rows[0];
    check(
      "…and every published image on it is tombstoned (§5 matrix)",
      row?.removed_at !== null,
      JSON.stringify(row ?? {}),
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
          `(fake inference + raised publish knobs). Stop it, or set CHARIMG_PORT.`,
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

/** A lineage's humane URL ref — pages resolve ONLY the short id now. */
async function lineageRef(id) {
  const r = await pool.query(`SELECT short_id FROM character_lineage WHERE id = $1`, [id]);
  return r.rows[0]?.short_id ?? id;
}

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
