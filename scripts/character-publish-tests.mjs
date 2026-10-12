// Regression tests for CHARACTER PUBLISHING + the `/c/[id]` page (community
// slice 5a) over the real HTTP stack:
//
//   - the publish route's gates in order: 401 no-cookie, 403 unverified email,
//     404 unknown/foreign lineage, 422 §10.2 avatar gate (no avatar, and an
//     avatar that isn't platform-generated), 422 already-public-unchanged,
//     422 screen refusal, 503 screen outage, 409 no-changes and 409 removed;
//   - the MIGRATION BACKFILL: the 0032 statement is re-executed verbatim from
//     the migration file and must be a no-op — including for a character that
//     has since published a v2 (idempotency that a re-run can't undo);
//   - VERSION CHATTABILITY (decision 18): `/start/[id]?version=N` clones the OLD
//     version's card, not the current one, and an out-of-range version 404s
//     instead of silently handing over a different character;
//   - the WIDENED B1 GATE (carried over from 4b): a chat pinned to a card that
//     is now an OLD version still publishes, and a card that was NEVER published
//     (a private edit) still 422s — the refusal that must survive the widening;
//   - catalog reads exclude archived AND removed rows (Discover, /c/[id],
//     /start, the public-avatar gate);
//   - character reactions: write, counts-only read (no identities), and the
//     target resolver rejecting a tombstoned/archived character;
//   - cross-user isolation: a foreign lineage can't be published, another user's
//     publication can't be updated, and no private column reaches the page;
//   - the 7-state gate matrix for `/c/[id]` + the slug 308.
//
//   npm run test:character-publish
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR with
// CHAR_FAKE_INFERENCE (the publish screen derives verdicts from content markers —
// no model call) and raised publish knobs. Set CHAR_BASE=<url> to run against a
// running server. REQUIRES DATABASE_URL (seeding + row assertions).

import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import crypto from "node:crypto";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { seedLineage, shortIdOf, shortIdSql } from "./lib/test-ids.mjs";

// 3190: below chat-fork's 3191 (3192 chat-publish, 3193 social, 3194 persona,
// 3195 chat-import, 3196 onboarding, 3197 profile/billing, 3198 images/2FA,
// 3199 e2e). A foreign server on the port would "pass" waitForServer with the
// wrong env — the pre-boot guard below aborts loudly instead.
const PORT = Number(process.env.CHARPUB_PORT ?? 3190);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";

const OWNER_EMAIL = `charpub-${RUN}-owner@local.dev`;
const OTHER_EMAIL = `charpub-${RUN}-other@local.dev`;
const UNVERIFIED_EMAIL = `charpub-${RUN}-unverified@local.dev`;
const MINOR_EMAIL = `charpub-${RUN}-minor@local.dev`;
const RAW_EMAIL = `charpub-${RUN}-raw@local.dev`;
const OWNER_HANDLE = `cp${RUN}o`;
const OTHER_HANDLE = `cp${RUN}t`;
const UNVERIFIED_HANDLE = `cp${RUN}u`;
const RAW_HANDLE = `cp${RUN}r`;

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
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-charpub)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-charpub",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_INFERENCE: "prompt=1;completion=1;cost=0;reply=test",
      // The publish screen is under test here, so its posture is stated rather
      // than inherited: a dev .env.local with CHAR_PUBLISH_SCREEN=off made the
      // fake screen's refuse/flag/error markers read as allow (4 false fails).
      CHAR_PUBLISH_SCREEN: "on",
      // This suite publishes faster than any human; the 429 path is asserted at
      // the shared-limiter level (rate-limit tests), not over HTTP.
      CHAR_CHARACTER_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHARACTER_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_CHAT_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHAT_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_PERSONA_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_PERSONA_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_REACT_RATE_PER_MIN: "1000",
      CHAR_REACT_RATE_PER_DAY: "10000",
      CHAR_COMMENT_RATE_PER_MIN: "1000",
      CHAR_COMMENT_RATE_PER_DAY: "10000",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => { if (process.env.CHAR_TEST_SERVER_LOG) process.stdout.write(d); });
  child.stderr.on("data", (d) => { if (process.env.CHAR_TEST_SERVER_LOG) process.stderr.write(d); });
  return child;
}

async function cleanup() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs); lineageIdLike also
    // covers the catalog fixtures seeded by lineage prefix.
    await wipeTestFootprint(pool, {
      emailLike: `charpub-${RUN}%@local.dev`,
      cardIdLike: `charpub${RUN}%`,
      lineageIdLike: `charpub-${RUN}%`,
      avatarHashLike: `${AVATAR_PREFIX}%`,
    });
  } finally {
    await pool.end().catch(() => {});
  }
}

// Distinguishable, deterministic fake avatar hashes (sha256-shaped, so the
// store's `/^[a-f0-9]{64}$/` guard accepts them).
const AVATAR_PREFIX = crypto.createHash("sha256").update(`charpub-${RUN}`).digest("hex").slice(0, 16);
const avatarHash = (tag) =>
  (AVATAR_PREFIX + crypto.createHash("sha256").update(tag).digest("hex")).slice(0, 64);

async function makeUser(pool, email, name, { handle = null, verified = true, minor = false } = {}) {
  const c = client();
  const su = await c.fetch("/api/auth/sign-up/email", json({ email, password: PASSWORD, name }));
  if (su.status !== 200) throw new Error(`sign-up failed for ${email}: ${su.status}`);
  // Always onboard as an adult: every write path validates the 18+ floor, so a
  // minor birthdate cannot be submitted (that IS the platform invariant).
  const ob = await c.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "female" }));
  if (ob.status >= 300) throw new Error(`onboarding failed for ${email}: ${ob.status}`);
  if (handle) {
    const cl = await c.fetch("/api/community/handle", json({ handle }));
    if (cl.status !== 200) throw new Error(`handle claim failed for ${email}: ${cl.status}`);
  }
  if (verified) {
    await pool.query(`UPDATE "user" SET "emailVerified" = true WHERE email = $1`, [email]);
  }
  if (minor) {
    // A STORED minor: the row is rewritten under the app, which is exactly the
    // state the lockout exists for (a birthdate that was legal when written, or
    // one an admin corrected). Signing in AGAIN is required — the session cookie
    // caches user fields for 5 minutes, so a stale cookie would still read adult
    // and the gate probe would silently test nothing.
    await pool.query(`UPDATE "user" SET birthdate = $2 WHERE email = $1`, [
      email,
      `${new Date().getFullYear() - 15}-06-15`,
    ]);
    const again = client();
    const si = await again.fetch("/api/auth/sign-in/email", json({ email, password: PASSWORD }));
    if (si.status !== 200) throw new Error(`re-sign-in failed for ${email}: ${si.status}`);
    return again;
  }
  return c;
}

async function userId(pool, email) {
  const r = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
  return r.rows[0]?.id ?? null;
}

/**
 * Seed a private character at the row level: an immutable card (optionally with
 * an avatar blob), a lineage owned by `uid`, and an entitlement pointer. Returns
 * the lineage id — what the publish API takes.
 */
async function seedCharacter(pool, uid, { tag, name, card = {}, avatar = null }) {
  const cardId = `charpub${RUN}${tag}`;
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
    [cardId, JSON.stringify({ name, spec: "chara_card_v3", ...card }), avatar, now],
  );
  const lineageId = `charpub-${RUN}-lin-${tag}`;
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

/** Move a lineage onto a NEW card snapshot — what an edit does. */
async function editCharacter(pool, lineageId, { tag, name, card = {}, avatar = null }) {
  const cardId = `charpub${RUN}${tag}`;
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
    [cardId, JSON.stringify({ name, spec: "chara_card_v3", ...card }), avatar, now],
  );
  const uid = (
    await pool.query(`SELECT user_id FROM character_lineage WHERE id = $1`, [lineageId])
  ).rows[0].user_id;
  await pool.query(`UPDATE character_lineage SET current_card_id = $2 WHERE id = $1`, [
    lineageId,
    cardId,
  ]);
  await pool.query(
    `INSERT INTO character_pointer (user_id, card_id, source, tags_override, added_at)
     VALUES ($1, $2, 'created', NULL, $3) ON CONFLICT DO NOTHING`,
    [uid, cardId, now],
  );
  await pool.query(
    `INSERT INTO character_lineage_history (lineage_id, card_id, seq, at)
     VALUES ($1, $2, (SELECT COALESCE(MAX(seq),0)+1 FROM character_lineage_history WHERE lineage_id = $1), $3)`,
    [lineageId, cardId, now],
  );
  return cardId;
}

/** Register an avatar hash as a platform-GENERATED image owned by `uid` — what
 *  the §10.2 provenance check looks for. */
async function seedGeneratedImage(pool, uid, lineageId, hash, { verdict = "allow" } = {}) {
  await pool.query(
    `INSERT INTO generated_image
       (id, short_id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, negative,
        params, explicit, screen_verdict, screen_reason, created_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, NULL, $4, 'realistic', 'seeded', NULL, '{}'::jsonb, false, $5, NULL, $6)`,
    [crypto.randomUUID(), uid, lineageId, hash, verdict, Date.now()],
  );
}

async function publish(c, lineageId, body = {}) {
  const res = await c.fetch(
    "/api/community/characters",
    // Resolve the fixture id to the ref the door takes; pass the raw value
    // through when it resolves to nothing, so an UNKNOWN id still reaches the
    // route as an unknown ref and gets the 404 the test asserts — rather than a
    // null that zod would reject as a 400.
    json({
      characterRef: (await shortIdOf(pool, "character_lineage", lineageId)) ?? lineageId,
      ...body,
    }),
  );
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function createPersona(c, name, description) {
  const res = await c.fetch("/api/personas", json({ name, description }));
  const body = await res.json().catch(() => ({}));
  if (!body.persona?.id) throw new Error(`persona create failed: ${res.status}`);
  return body.persona;
}

/** Seed a private chat + messages at the row level (the 4a/4b helper). */
async function seedChat(pool, uid, cardId, messages) {
  const chatId = crypto.randomUUID();
  const now = Date.now();
  // `lineage_id` is NOT NULL since 0061 and FK-backed since 0065, so the
  // synthetic identity has to be a real lineage row. Per (user, card) so two
  // users chatting the same published card don't share one.
  const lineageId = await seedLineage(pool, uid, `lin-${uid}-${cardId}`, cardId);
  await pool.query(
    `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, created_at, updated_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, $4, '', $5, $5)`,
    [chatId, uid, cardId, lineageId, now],
  );
  for (let seq = 0; seq < messages.length; seq++) {
    await pool.query(
      `INSERT INTO chat_message (id, chat_id, seq, role, content, at, hidden, swipe_id)
       VALUES ($1, $2, $3, $4, $5, $6, false, NULL)`,
      [crypto.randomUUID(), chatId, seq, messages[seq].role, messages[seq].content, now + seq],
    );
  }
  return chatId;
}

/** The 0032 backfill statement, read from the migration file itself — so the
 *  test can never assert idempotency of a statement that has drifted from the
 *  one the database actually runs (fragility rule 3). */
function backfillStatement() {
  const file = readdirSync("migrations").find((f) => /^0032_.*\.sql$/.test(f));
  if (!file) throw new Error("migration 0032 not found");
  const sql = readFileSync(`migrations/${file}`, "utf8");
  const i = sql.indexOf('INSERT INTO "published_character_version"');
  if (i === -1) throw new Error("backfill statement not found in migration 0032");
  return sql.slice(i);
}

async function run(pool) {
  console.log(`\nCharacter publishing + /c/[id] — ${BASE}\n`);

  const owner = await makeUser(pool, OWNER_EMAIL, "Owner", { handle: OWNER_HANDLE });
  const other = await makeUser(pool, OTHER_EMAIL, "Other", { handle: OTHER_HANDLE });
  const unverified = await makeUser(pool, UNVERIFIED_EMAIL, "Unverified", {
    handle: UNVERIFIED_HANDLE,
    verified: false,
  });
  const minor = await makeUser(pool, MINOR_EMAIL, "Minor", { verified: true, minor: true });
  const raw = await makeUser(pool, RAW_EMAIL, "Raw", { handle: RAW_HANDLE, verified: true });
  const ownerId = await userId(pool, OWNER_EMAIL);
  const otherId = await userId(pool, OTHER_EMAIL);
  const unverifiedId = await userId(pool, UNVERIFIED_EMAIL);
  const anon = client();

  // ── 1. Publish gates ───────────────────────────────────────────────────────
  console.log("1. Publish gates");
  {
    const generated = avatarHash("hero");
    const { lineageId } = await seedCharacter(pool, ownerId, {
      tag: "hero",
      name: `Seraphine ${RUN}`,
      card: { description: "A fallen star-priestess.", personality: "wry", tags: ["fantasy"] },
      avatar: generated,
    });

    const noCookie = await fetch(`${BASE}/api/community/characters`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: "{}",
      redirect: "manual",
    });
    check("401 with no session cookie", noCookie.status === 401, `got ${noCookie.status}`);

    const unv = await publish(unverified, lineageId);
    check("403 for an unverified email (§9)", unv.status === 403, `got ${unv.status}`);

    const foreign = await publish(other, lineageId);
    check(
      "🔒 404 for another user's lineage (isolation, same miss as unknown)",
      foreign.status === 404,
      `got ${foreign.status}`,
    );
    const unknown = await publish(owner, `charpub-${RUN}-nope`);
    check("404 for an unknown lineage", unknown.status === 404, `got ${unknown.status}`);

    // §10.2: the avatar exists but was NOT generated on the platform.
    const gate = await publish(owner, lineageId);
    check(
      "422 avatar_not_generated — an imported avatar can't go public (§10.2)",
      gate.status === 422 && gate.body.code === "avatar_not_generated",
      `got ${gate.status} ${gate.body.code}`,
    );
    check(
      "the §10.2 refusal says how to fix it",
      /generated on Char/i.test(gate.body.error ?? ""),
      gate.body.error,
    );
    const nothingYet = await pool.query(
      `SELECT COUNT(*)::int AS n FROM published_character WHERE source_lineage_id = $1`,
      [lineageId],
    );
    check("a refused publish writes no catalog row", nothingYet.rows[0].n === 0);

    // A character with NO avatar at all is the same refusal (a public character
    // page without a portrait is not a product).
    const { lineageId: bare } = await seedCharacter(pool, ownerId, {
      tag: "bare",
      name: `Bare ${RUN}`,
      card: { description: "No portrait." },
    });
    const bareRes = await publish(owner, bare);
    check(
      "422 avatar_not_generated when there is no avatar at all",
      bareRes.status === 422 && bareRes.body.code === "avatar_not_generated",
      `got ${bareRes.status} ${bareRes.body.code}`,
    );

    // A REFUSED generated image must not satisfy provenance (it was purged and
    // kept only as the abuse trail).
    const refusedHash = avatarHash("refused");
    const { lineageId: refLin } = await seedCharacter(pool, ownerId, {
      tag: "refused",
      name: `Refused ${RUN}`,
      card: { description: "x" },
      avatar: refusedHash,
    });
    await seedGeneratedImage(pool, ownerId, refLin, refusedHash, { verdict: "refuse" });
    const refRes = await publish(owner, refLin);
    check(
      "422 — a screen-REFUSED generated image fails provenance",
      refRes.status === 422 && refRes.body.code === "avatar_not_generated",
      `got ${refRes.status} ${refRes.body.code}`,
    );

    // Another user's generated image with the same hash must not count either.
    const borrowed = avatarHash("borrowed");
    const { lineageId: borrowLin } = await seedCharacter(pool, ownerId, {
      tag: "borrowed",
      name: `Borrowed ${RUN}`,
      card: { description: "x" },
      avatar: borrowed,
    });
    const { lineageId: otherLin } = await seedCharacter(pool, otherId, {
      tag: "otherown",
      name: `Otherown ${RUN}`,
      card: { description: "x" },
    });
    await seedGeneratedImage(pool, otherId, otherLin, borrowed);
    const borrowRes = await publish(owner, borrowLin);
    check(
      "🔒 422 — someone ELSE's generated image doesn't satisfy my provenance",
      borrowRes.status === 422 && borrowRes.body.code === "avatar_not_generated",
      `got ${borrowRes.status} ${borrowRes.body.code}`,
    );

    // Now register the avatar as the owner's own generated image → publish works.
    await seedGeneratedImage(pool, ownerId, lineageId, generated);
    const ok = await publish(owner, lineageId);
    check("200 once the avatar is platform-generated", ok.status === 200, `got ${ok.status}`);
    check("the response carries seq 1", ok.body.seq === 1, JSON.stringify(ok.body));

    // The editor's upload lock, server half: a PUBLISHED character refuses an
    // uploaded portrait at the door (it could never go public — §10.2), while
    // the same save without one still lands.
    {
      const ref = await shortIdOf(pool, "character_lineage", lineageId);
      const baseCardId = (
        await pool.query(`SELECT current_card_id FROM character_lineage WHERE id = $1`, [lineageId])
      ).rows[0]?.current_card_id;
      const withUpload = new FormData();
      withUpload.set("payload", JSON.stringify({ name: `Imported ${RUN}`, description: "x" }));
      withUpload.set("baseCardId", baseCardId);
      withUpload.set("avatar", new Blob([Buffer.from("not-even-a-png")], { type: "image/png" }), "a.png");
      const locked = await owner.fetch(`/api/characters/${ref}`, { method: "PUT", body: withUpload });
      const lockedBody = await locked.json().catch(() => ({}));
      check(
        "🔒 422 avatar_locked — a published character refuses an UPLOADED portrait (before validation)",
        locked.status === 422 && lockedBody.code === "avatar_locked" && /generated on Char/i.test(lockedBody.error ?? ""),
        `got ${locked.status} ${JSON.stringify(lockedBody)}`,
      );
      const unchangedCard = (
        await pool.query(`SELECT current_card_id FROM character_lineage WHERE id = $1`, [lineageId])
      ).rows[0]?.current_card_id;
      check("…and nothing was written", unchangedCard === baseCardId);
      // The same request WITHOUT an upload gets PAST the lock: a stale base is
      // the save path's own 409 — reached, and nothing written (this fixture's
      // versions are asserted further down, so the proof must not mutate it).
      const textOnly = new FormData();
      textOnly.set("payload", JSON.stringify({ name: `Imported ${RUN}`, description: "edited, portrait untouched" }));
      textOnly.set("baseCardId", `stale-${RUN}`);
      const past = await owner.fetch(`/api/characters/${ref}`, { method: "PUT", body: textOnly });
      check("…the lock is about the UPLOAD: without one the save path is reached (stale base → 409)", past.status === 409, `got ${past.status}`);
    }
    check(
      "the response URL is the canonical slugged /c/ path",
      typeof ok.body.url === "string" && ok.body.url.startsWith(`/c/${ok.body.publicId}/seraphine-`),
      ok.body.url,
    );

    const row = (
      await pool.query(
        `SELECT public_id, current_seq, card_id, removed_at FROM published_character WHERE source_lineage_id = $1`,
        [lineageId],
      )
    ).rows[0];
    check("catalog row written with current_seq 1", row?.current_seq === 1);
    const v = (
      await pool.query(
        `SELECT seq, card_id, screen_verdict FROM published_character_version WHERE public_id = $1 ORDER BY seq`,
        [row.public_id],
      )
    ).rows;
    check("one version row, seq 1, pinning the card", v.length === 1 && v[0].seq === 1 && v[0].card_id === row.card_id);
    check("the version records the §10.1 screen verdict", v[0].screen_verdict === "allow", v[0].screen_verdict);

    // Republishing the same bytes is a no-op, not a phantom v2.
    const again = await publish(owner, lineageId);
    check(
      "409 no_changes when republishing the identical card",
      again.status === 409 && again.body.code === "no_changes",
      `got ${again.status} ${again.body.code}`,
    );
    const stillOne = (
      await pool.query(`SELECT COUNT(*)::int AS n FROM published_character_version WHERE public_id = $1`, [
        row.public_id,
      ])
    ).rows[0].n;
    check("…and no second version row appeared", stillOne === 1, `n ${stillOne}`);

    // "Same card" must NOT short-circuit an ARCHIVED publication — republishing
    // at the same bytes is how an admin unpublish gets restored, and a no-op
    // there would leave the row archived while reporting success. (The admin
    // door is the only one that can archive; this asserts the shared core's
    // behaviour, which both doors run through.)
    await pool.query(`UPDATE published_character SET archived_at = $2 WHERE public_id = $1`, [
      row.public_id,
      Date.now(),
    ]);
    const restored = await publish(owner, lineageId);
    check("republishing an ARCHIVED publication restores it", restored.status === 200, `got ${restored.status}`);
    const afterRestore = (
      await pool.query(
        `SELECT archived_at, current_seq,
                (SELECT COUNT(*)::int FROM published_character_version WHERE public_id = $1) AS versions
           FROM published_character WHERE public_id = $1`,
        [row.public_id],
      )
    ).rows[0];
    check("…un-archived", afterRestore.archived_at === null);
    check(
      "…without inventing a version (the bytes never changed)",
      afterRestore.versions === 1 && afterRestore.current_seq === 1,
      JSON.stringify(afterRestore),
    );

    // ── Studio opt-in flag (slice 4): sticky + flag-only flips ──────────────
    // Default is FALSE (opt-in).
    const flagOf = async () =>
      (
        await pool.query(
          `SELECT allow_image_generation AS f,
                  current_seq,
                  (SELECT COUNT(*)::int FROM published_character_version WHERE public_id = $1) AS versions
             FROM published_character WHERE public_id = $1`,
          [row.public_id],
        )
      ).rows[0];
    check("the studio opt-in defaults to false", (await flagOf()).f === false);

    // A flag-only flip on unchanged bytes is a SUCCESS, not `no_changes` —
    // and it must not mint a version or bump seq (catalog metadata only).
    const flipOn = await publish(owner, lineageId, { allowImageGeneration: true });
    check(
      "200 — same-bytes publish with a flag FLIP succeeds (not 409)",
      flipOn.status === 200,
      `got ${flipOn.status} ${flipOn.body.code ?? ""}`,
    );
    let after = await flagOf();
    check("…the flag is now true", after.f === true);
    check(
      "…with no phantom version and no seq bump",
      after.versions === 1 && after.current_seq === 1,
      JSON.stringify(after),
    );

    // Sticky: an absent field keeps the current value — and stays a no-op 409.
    const absent = await publish(owner, lineageId, {});
    check(
      "409 no_changes when the body omits the flag (sticky)",
      absent.status === 409 && absent.body.code === "no_changes",
      `got ${absent.status} ${absent.body.code}`,
    );
    check("…and the flag kept its value", (await flagOf()).f === true);

    // Same value re-sent = nothing changed = still the honest 409.
    const sameValue = await publish(owner, lineageId, { allowImageGeneration: true });
    check(
      "409 no_changes when the flag is re-sent unchanged",
      sameValue.status === 409 && sameValue.body.code === "no_changes",
      `got ${sameValue.status} ${sameValue.body.code}`,
    );

    // Flip back off works the same way.
    const flipOff = await publish(owner, lineageId, { allowImageGeneration: false });
    check("200 — flipping the flag back off succeeds", flipOff.status === 200, `got ${flipOff.status}`);
    check("…the flag is false again", (await flagOf()).f === false);

    // Rule 4: the field is validated, not coerced.
    const badFlag = await publish(owner, lineageId, { allowImageGeneration: "yes" });
    check("400 for a non-boolean flag", badFlag.status === 400, `got ${badFlag.status}`);

    // Leave the hero opted IN so the v2 republish below proves the flag
    // survives a real version bump (the sticky path through upsertPublished).
    await publish(owner, lineageId, { allowImageGeneration: true });

    // `lineageRef` is the humane short id — since §10 A2 that is what the
    // private character API (the DELETE below) addresses.
    const lineageRef = (
      await pool.query(`SELECT short_id FROM character_lineage WHERE id = $1`, [lineageId])
    ).rows[0]?.short_id;
    globalThis.__hero = { lineageId, lineageRef, publicId: row.public_id, cardId: row.card_id, generated };
  }

  // ── 2. The §10.1 screen ────────────────────────────────────────────────────
  console.log("\n2. Publish screen (§10.1)");
  {
    const h = avatarHash("refusedscreen");
    const { lineageId } = await seedCharacter(pool, ownerId, {
      tag: "screenrefuse",
      name: `Blocked ${RUN}`,
      card: { description: "FAKE_SCREEN_REFUSE — this must never publish." },
      avatar: h,
    });
    await seedGeneratedImage(pool, ownerId, lineageId, h);
    const res = await publish(owner, lineageId);
    check(
      "422 screen_refused when the screen refuses",
      res.status === 422 && res.body.code === "screen_refused",
      `got ${res.status} ${res.body.code}`,
    );
    const n = (
      await pool.query(
        `SELECT COUNT(*)::int AS n FROM published_character WHERE source_lineage_id = $1`,
        [lineageId],
      )
    ).rows[0].n;
    check("a refused character writes NO catalog row", n === 0, `n ${n}`);

    const h2 = avatarHash("flag");
    const { lineageId: flagLin } = await seedCharacter(pool, ownerId, {
      tag: "screenflag",
      name: `Borderline ${RUN}`,
      card: { description: "FAKE_SCREEN_FLAG — borderline but publishable." },
      avatar: h2,
    });
    await seedGeneratedImage(pool, ownerId, flagLin, h2);
    const flagged = await publish(owner, flagLin);
    check("200 — allow-and-flag publishes", flagged.status === 200, `got ${flagged.status}`);
    const verdict = (
      await pool.query(
        `SELECT v.screen_verdict FROM published_character_version v
           JOIN published_character c ON c.public_id = v.public_id
          WHERE c.source_lineage_id = $1`,
        [flagLin],
      )
    ).rows[0]?.screen_verdict;
    check("…and the flag is stored as the slice-7 queue's trail", verdict === "flag", verdict);

    const h3 = avatarHash("outage");
    const { lineageId: errLin } = await seedCharacter(pool, ownerId, {
      tag: "screenerror",
      name: `Outage ${RUN}`,
      card: { description: "FAKE_SCREEN_ERROR — the screen is down." },
      avatar: h3,
    });
    await seedGeneratedImage(pool, ownerId, errLin, h3);
    const down = await publish(owner, errLin);
    check(
      "503 screen_unavailable — FAIL-CLOSED, nothing publishes unscreened",
      down.status === 503 && down.body.code === "screen_unavailable",
      `got ${down.status} ${down.body.code}`,
    );
  }

  // ── 3. Versions + chattability (decision 18) ───────────────────────────────
  console.log("\n3. Versions & chattability");
  const hero = globalThis.__hero;
  {
    const v2Avatar = avatarHash("herov2");
    const v2Card = await editCharacter(pool, hero.lineageId, {
      tag: "herov2",
      name: `Seraphine ${RUN}`,
      card: { description: "Rewritten for v2.", personality: "warmer" },
      avatar: v2Avatar,
    });
    await seedGeneratedImage(pool, ownerId, hero.lineageId, v2Avatar);
    const res = await publish(owner, hero.lineageId);
    check("200 publishing an update", res.status === 200, `got ${res.status}`);
    check("…as seq 2", res.body.seq === 2, JSON.stringify(res.body));

    const row = (
      await pool.query(`SELECT card_id, current_seq FROM published_character WHERE public_id = $1`, [
        hero.publicId,
      ])
    ).rows[0];
    check("the catalog's card_id moved to the new snapshot", row.card_id === v2Card);
    check("current_seq is 2", row.current_seq === 2);
    // Slice 4: the update was published with NO flag in the body, and the hero
    // opted in earlier — a real version bump must keep the opt-in (sticky
    // through upsertPublished's bump branch, not just the short-circuit).
    const v2Flag = (
      await pool.query(
        `SELECT allow_image_generation AS f FROM published_character WHERE public_id = $1`,
        [hero.publicId],
      )
    ).rows[0];
    check("the studio opt-in survived the version bump (sticky)", v2Flag.f === true);
    const versions = (
      await pool.query(
        `SELECT seq, card_id FROM published_character_version WHERE public_id = $1 ORDER BY seq`,
        [hero.publicId],
      )
    ).rows;
    check(
      "both versions exist and v1 still pins the ORIGINAL card",
      versions.length === 2 && versions[0].card_id === hero.cardId && versions[1].card_id === v2Card,
      JSON.stringify(versions),
    );
    hero.v2Card = v2Card;

    // /start?version=1 must clone the OLD bytes, not the current ones.
    const start = await raw.fetch(`/start/${hero.publicId}?version=1`);
    check("/start?version=1 redirects into a chat", start.status === 307 || start.status === 303, `got ${start.status}`);
    const dest = start.headers.get("location") ?? "";
    // The redirect carries the lineage's humane short id (§7.1 inward); accept
    // the legacy UUID form too so this check doesn't pin the URL scheme.
    const clonedLineage = decodeURIComponent(dest.replace("/chats/", ""));
    const clonedCard = (
      await pool.query(
        `SELECT current_card_id FROM character_lineage WHERE id = $1 OR short_id = $1`,
        [clonedLineage],
      )
    ).rows[0]?.current_card_id;
    check(
      "…and the clone pins v1's card, NOT the current one (decision 18)",
      clonedCard === hero.cardId,
      `${clonedCard} vs v1 ${hero.cardId}`,
    );

    const bad = await raw.fetch(`/start/${hero.publicId}?version=99`);
    check(
      "/start?version=99 404s rather than silently starting a different version",
      bad.status === 404,
      `got ${bad.status}`,
    );

    const started = (
      await pool.query(`SELECT chat_started_count FROM published_character WHERE public_id = $1`, [
        hero.publicId,
      ])
    ).rows[0].chat_started_count;
    check("chat_started_count advanced on a real start", started >= 1, `n ${started}`);
  }

  // ── 4. The widened B1 chat-publish gate (carried over from 4b) ─────────────
  console.log("\n4. Widened B1 chat-publish gate");
  {
    const persona = await createPersona(raw, `Reader ${RUN}`, "A quiet reader.");
    const pp = await raw.fetch("/api/community/personas", json({ personaRef: persona.id }));
    if (pp.status !== 200) throw new Error(`persona publish failed: ${pp.status}`);
    const rawId = await userId(pool, RAW_EMAIL);

    // A chat pinned to hero v1 — an OLD version now that v2 is out. Pre-5a this
    // was the 4b residual: unpublishable with a misleading "not public".
    const oldChat = await seedChat(pool, rawId, hero.cardId, [
      { role: "character", content: "The star-priestess turns." },
      { role: "user", content: "I stay." },
    ]);
    const res = await raw.fetch(
      "/api/community/chats",
      json({ chatId: oldChat, title: `Old version story ${RUN}`, description: "", anonymous: false }),
    );
    const body = await res.json().catch(() => ({}));
    check(
      "a chat pinned to an OLD published version publishes (the 4b residual, fixed)",
      res.status === 200,
      `got ${res.status} ${JSON.stringify(body)}`,
    );
    const pinned = (
      await pool.query(
        `SELECT character_public_id, character_card_id FROM published_chat WHERE public_id = $1`,
        [body.publicId],
      )
    ).rows[0];
    check(
      "…pinned to the story's own card, attributed to the live character",
      pinned?.character_card_id === hero.cardId && pinned?.character_public_id === hero.publicId,
      JSON.stringify(pinned),
    );

    // The refusal the widening must NOT lose: a card that was never published.
    const privateCardId = `charpub${RUN}private`;
    await pool.query(
      `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1, $2, NULL, $3)`,
      [privateCardId, JSON.stringify({ name: `Private ${RUN}`, spec: "chara_card_v3" }), Date.now()],
    );
    const privChat = await seedChat(pool, rawId, privateCardId, [
      { role: "character", content: "Only for me." },
    ]);
    const priv = await raw.fetch(
      "/api/community/chats",
      json({ chatId: privChat, title: `Private edit ${RUN}`, description: "", anonymous: false }),
    );
    const privBody = await priv.json().catch(() => ({}));
    check(
      "🔒 a NEVER-published card still 422s (private edits stay private)",
      priv.status === 422 && privBody.code === "character_not_public",
      `got ${priv.status} ${privBody.code}`,
    );
  }

  // ── 5. Backfill idempotency ────────────────────────────────────────────────
  console.log("\n5. Migration backfill (0032)");
  {
    // A legacy-shaped catalog row: no version row, exactly like the pre-5a
    // catalog before the migration ran.
    const legacyCard = `charpub${RUN}legacy`;
    const legacyPublic = `cpleg${RUN}`;
    await pool.query(
      `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1, $2, NULL, $3)`,
      [legacyCard, JSON.stringify({ name: `Legacy ${RUN}`, spec: "chara_card_v3" }), Date.now()],
    );
    await pool.query(
      `INSERT INTO published_character
         (public_id, card_id, source_user_id, source_lineage_id, tags_override, archived_at, published_at)
       VALUES ($1, $2, $3, $4, NULL, NULL, $5)`,
      [legacyPublic, legacyCard, ownerId, `charpub-${RUN}-legacy`, Date.now()],
    );

    const stmt = backfillStatement();
    await pool.query(stmt);
    const first = (
      await pool.query(
        `SELECT seq, card_id, screen_verdict FROM published_character_version WHERE public_id = $1`,
        [legacyPublic],
      )
    ).rows;
    check("the backfill gives a legacy row version 1", first.length === 1 && first[0].seq === 1);
    check("…pinning its current card", first[0].card_id === legacyCard);
    check(
      "…with a NULL verdict (grandfathered, never machine-screened — §10.2)",
      first[0].screen_verdict === null,
    );

    const beforeAll = (
      await pool.query(`SELECT COUNT(*)::int AS n FROM published_character_version`)
    ).rows[0].n;
    await pool.query(stmt);
    const afterAll = (
      await pool.query(`SELECT COUNT(*)::int AS n FROM published_character_version`)
    ).rows[0].n;
    check("running the backfill a SECOND time changes nothing", beforeAll === afterAll, `${beforeAll} → ${afterAll}`);

    const heroVersions = (
      await pool.query(
        `SELECT seq, card_id FROM published_character_version WHERE public_id = $1 ORDER BY seq`,
        [hero.publicId],
      )
    ).rows;
    check(
      "…and cannot rewrite v1 of a character that has since published a v2",
      heroVersions.length === 2 && heroVersions[0].card_id === hero.cardId,
      JSON.stringify(heroVersions),
    );
  }

  // ── 6. The /c/[id] page ────────────────────────────────────────────────────
  console.log("\n6. /c/[id]");
  const canonical = `/c/${hero.publicId}/seraphine-${RUN}`;
  {
    const page = await anon.fetch(canonical);
    const html = page.status === 200 ? await page.text() : "";
    check("logged-out visitor gets 200", page.status === 200, `got ${page.status}`);
    check("the character's name is server-rendered (§8.1 crawlable)", html.includes(`Seraphine ${RUN}`));
    check("the About text is in the HTML", html.includes("Rewritten for v2"));
    check("Start chat points at /start", html.includes(`/start/${hero.publicId}`));
    check("the version timeline offers the old version", html.includes(`/start/${hero.publicId}?version=1`));
    check("the current version is marked", /Current/.test(html));
    check("the public-chats shelf lists the story", html.includes(`Old version story ${RUN}`));
    check("the three shelf chips render", /Most viewed/.test(html) && /&#x27;|Top/.test(html));
    check("the comments section mounts", html.includes('id="comments"'));
    // With zero reactions the bar is just its "+" picker trigger — that button
    // IS the mount (§4: emoji with no count are behind the picker).
    check("the reaction bar mounts", /Add a reaction/.test(html));
    check("the adult self-label is present (public template)", /RTA-5042-1996-1400-1577-RTA/.test(html));
    check(
      "🔒 no private ids leak into the page",
      !html.includes(hero.lineageId) && !html.includes(ownerId),
      "lineage or user id found in HTML",
    );

    const bareUrl = await anon.fetch(`/c/${hero.publicId}`);
    check("a slugless URL 308s to the canonical", bareUrl.status === 308, `got ${bareUrl.status}`);
    check(
      "…at exactly the canonical path",
      (bareUrl.headers.get("location") ?? "").endsWith(canonical),
      bareUrl.headers.get("location"),
    );
    const staleSlug = await anon.fetch(`/c/${hero.publicId}/some-old-name?stories=new`);
    check("a stale slug 308s and KEEPS the sort param", staleSlug.status === 308, `got ${staleSlug.status}`);
    check(
      "…carrying ?stories=new through",
      (staleSlug.headers.get("location") ?? "").includes("stories=new"),
      staleSlug.headers.get("location"),
    );

    const unknown = await anon.fetch(`/c/cpnope${RUN}`);
    check("an unknown id 404s", unknown.status === 404, `got ${unknown.status}`);
    const garbage = await anon.fetch("/c/%E0%A4%A");
    check(
      "a malformed id is rejected cleanly, never a 500",
      garbage.status === 404 || garbage.status === 400,
      `got ${garbage.status}`,
    );
  }

  // ── 7. Gate matrix (architecture §8) ───────────────────────────────────────
  console.log("\n7. /c/[id] gate matrix");
  {
    const states = [
      ["logged-out", anon, 200],
      ["onboarded user", other, 200],
      ["unverified email (browsing is unrestricted)", unverified, 200],
      ["stored minor → 18+ lockout", minor, 307],
    ];
    for (const [label, c, expect] of states) {
      const res = await c.fetch(canonical);
      check(`${label}: ${expect}`, res.status === expect, `got ${res.status}`);
      if (expect === 307) {
        check(
          "…redirected to the 18+ page, not the character",
          (res.headers.get("location") ?? "").includes("eighteen-plus"),
          res.headers.get("location"),
        );
      }
    }
    void unverifiedId;
  }

  // ── 8. Reactions on a character (C1 / §4) ──────────────────────────────────
  console.log("\n8. Character reactions");
  {
    const react = async (c, emoji) => {
      const res = await c.fetch(
        "/api/community/reactions",
        json({ targetKind: "character", targetId: hero.publicId, emoji, on: true }),
      );
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };
    const a = await react(other, "❤️");
    check("a signed-in user can react to a character", a.status === 200, `got ${a.status}`);
    const b = await react(raw, "❤️");
    check("a second user's reaction is counted", b.status === 200, `got ${b.status}`);
    // POST is a TOGGLE (§4): the same call reacts and un-reacts, which is what
    // keeps the one-per-emoji-per-user rule in the PRIMARY KEY instead of in two
    // endpoints that could disagree.
    const off = await react(other, "❤️");
    check("tapping again REMOVES the reaction (it's a toggle)", off.status === 200);
    const afterToggle = (
      await pool.query(
        `SELECT COUNT(*)::int AS n FROM reaction WHERE target_kind = 'character' AND target_id = $1 AND emoji = '❤️'`,
        [hero.publicId],
      )
    ).rows[0].n;
    check("…leaving one row (the other user's)", afterToggle === 1, `n ${afterToggle}`);
    await react(other, "❤️");
    const rows = (
      await pool.query(
        `SELECT COUNT(*)::int AS n FROM reaction WHERE target_kind = 'character' AND target_id = $1 AND emoji = '❤️'`,
        [hero.publicId],
      )
    ).rows[0].n;
    check("two distinct users = exactly two rows (the PK is the rule)", rows === 2, `n ${rows}`);

    const page = await anon.fetch(canonical);
    const html = await page.text();
    check("the page shows the count", /2/.test(html));
    check(
      "🔒 counts only — no reactor identity in the HTML (decision 17)",
      !html.includes(otherId),
      "reactor id found in HTML",
    );

    const bogus = await other.fetch(
      "/api/community/reactions",
      json({ targetKind: "character", targetId: `cpnope${RUN}`, emoji: "❤️", on: true }),
    );
    check(
      "reacting to a non-existent character is rejected by the resolver",
      bogus.status === 404 || bogus.status === 422,
      `got ${bogus.status}`,
    );

    const anonReact = await fetch(`${BASE}/api/community/reactions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: JSON.stringify({ targetKind: "character", targetId: hero.publicId, emoji: "😂", on: true }),
      redirect: "manual",
    });
    check("a logged-out reaction is a 401 (the client prompts sign-in)", anonReact.status === 401, `got ${anonReact.status}`);
  }

  // ── 9. Comments on a character (the shared component's 3rd mount) ──────────
  console.log("\n9. Character comments");
  {
    const res = await other.fetch(
      "/api/community/comments",
      json({ targetKind: "character", targetId: hero.publicId, body: `Great writing ${RUN}` }),
    );
    check("a comment can be posted against a character", res.status === 200, `got ${res.status}`);
    const page = await anon.fetch(canonical);
    const html = await page.text();
    check("…and renders server-side on the page", html.includes(`Great writing ${RUN}`));
  }

  // ── 10. Removal & archive are honoured everywhere ──────────────────────────
  console.log("\n10. Archived + removed rows");
  {
    // Archived: the pre-5a admin unpublish. 404 everywhere, no stub.
    const archCard = `charpub${RUN}arch`;
    const archPublic = `cparch${RUN}`;
    await pool.query(
      `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1, $2, NULL, $3)`,
      [archCard, JSON.stringify({ name: `Archived ${RUN}`, spec: "chara_card_v3" }), Date.now()],
    );
    await pool.query(
      `INSERT INTO published_character
         (public_id, card_id, source_user_id, source_lineage_id, tags_override, archived_at, published_at, current_seq)
       VALUES ($1, $2, $3, $4, NULL, $5, $5, 1)`,
      [archPublic, archCard, ownerId, `charpub-${RUN}-arch`, Date.now()],
    );
    await pool.query(
      `INSERT INTO published_character_version (public_id, seq, card_id, screen_verdict, published_at)
       VALUES ($1, 1, $2, NULL, $3)`,
      [archPublic, archCard, Date.now()],
    );
    const archPage = await anon.fetch(`/c/${archPublic}`);
    check("an ARCHIVED character 404s (no stub — it was never announced)", archPage.status === 404, `got ${archPage.status}`);
    const archStart = await raw.fetch(`/start/${archPublic}`);
    check("…and /start 404s for it", archStart.status === 404, `got ${archStart.status}`);
    const archAvatar = await anon.fetch(`/api/public-avatars/${archCard}`);
    check("…and its avatar bytes are no longer public", archAvatar.status === 404, `got ${archAvatar.status}`);

    // Removed (tombstone): a stub, forever.
    const delRes = await owner.fetch(`/api/characters/${encodeURIComponent(hero.lineageRef)}`, {
      method: "DELETE",
      headers: { Origin: BASE },
    });
    check("deleting the private character succeeds", delRes.status < 300, `got ${delRes.status}`);
    const tomb = (
      await pool.query(`SELECT removed_at, removed_kind FROM published_character WHERE public_id = $1`, [
        hero.publicId,
      ])
    ).rows[0];
    check(
      "…and TOMBSTONES the publication (author), never deletes the row",
      tomb?.removed_at !== null && tomb?.removed_kind === "author",
      JSON.stringify(tomb),
    );
    const stub = await anon.fetch(canonical);
    const stubHtml = stub.status === 200 ? await stub.text() : "";
    check("the page renders a 200 stub", stub.status === 200, `got ${stub.status}`);
    check("…saying the creator deleted it", /deleted by its creator/i.test(stubHtml));
    check("…and noindex", /noindex/.test(stubHtml));
    check("…with the content GONE", !stubHtml.includes("Rewritten for v2"));
    check("…but the attribution chip kept", stubHtml.includes(OWNER_HANDLE));

    const tombStart = await raw.fetch(`/start/${hero.publicId}`);
    check("/start 404s for a tombstoned character", tombStart.status === 404, `got ${tombStart.status}`);
    const tombVersion = await raw.fetch(`/start/${hero.publicId}?version=1`);
    check("…including its old versions", tombVersion.status === 404, `got ${tombVersion.status}`);
    const tombReact = await other.fetch(
      "/api/community/reactions",
      json({ targetKind: "character", targetId: hero.publicId, emoji: "😂", on: true }),
    );
    check(
      "a tombstoned character is no longer a valid reaction target",
      tombReact.status === 404 || tombReact.status === 422,
      `got ${tombReact.status}`,
    );

    // The chat that pinned it keeps working — the whole reason rows are kept.
    const story = (
      await pool.query(`SELECT public_id FROM published_chat WHERE title = $1`, [
        `Old version story ${RUN}`,
      ])
    ).rows[0];
    const storyPage = await anon.fetch(`/s/${story.public_id}`);
    check(
      "a published story pinned to the removed character still renders",
      storyPage.status === 200 || storyPage.status === 308,
      `got ${storyPage.status}`,
    );
  }

  // ── 11. Already-public refusal (the clone-publish rule) ────────────────────
  console.log("\n11. Unmodified-clone publish");
  {
    const h = avatarHash("shared");
    const { lineageId: mine, cardId } = await seedCharacter(pool, ownerId, {
      tag: "shared",
      name: `Shared ${RUN}`,
      card: { description: "The original." },
      avatar: h,
    });
    await seedGeneratedImage(pool, ownerId, mine, h);
    const first = await publish(owner, mine);
    check("the original publishes", first.status === 200, `got ${first.status}`);

    // Another user with a lineage on the SAME content-addressed card — exactly
    // what saving from Discover produces.
    const theirLineage = `charpub-${RUN}-lin-clone`;
    await pool.query(
      `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, tags_override, added_at)
       VALUES ($1, ${shortIdSql()}, $2, $3, 'public', NULL, $4)`,
      [theirLineage, otherId, cardId, Date.now()],
    );
    await pool.query(
      `INSERT INTO character_pointer (user_id, card_id, source, tags_override, added_at)
       VALUES ($1, $2, 'public', NULL, $3) ON CONFLICT DO NOTHING`,
      [otherId, cardId, Date.now()],
    );
    await seedGeneratedImage(pool, otherId, theirLineage, h);
    const clone = await publish(other, theirLineage);
    check(
      "422 already_public — an unmodified clone can't be re-published (owner call 2026-07-27)",
      clone.status === 422 && clone.body.code === "already_public",
      `got ${clone.status} ${clone.body.code}`,
    );
    check("…and the copy points at remixing instead", /Edit it/i.test(clone.body.error ?? ""), clone.body.error);
    const dupes = (
      await pool.query(`SELECT COUNT(*)::int AS n FROM published_character WHERE card_id = $1`, [cardId])
    ).rows[0].n;
    check("…so exactly one catalog row references the card", dupes === 1, `n ${dupes}`);
  }

  // ── 12. Cross-user isolation of the publish state ──────────────────────────
  console.log("\n12. Isolation");
  {
    const mine = (
      await pool.query(
        `SELECT COUNT(*)::int AS n FROM published_character
          WHERE source_user_id = $1 AND source_lineage_id NOT LIKE $2`,
        [otherId, `charpub-${RUN}-lin-%`],
      )
    ).rows[0].n;
    check("🔒 no publication was attributed to a user who didn't publish it", mine === 0, `n ${mine}`);
    const foreignUpdate = await publish(other, globalThis.__hero.lineageId);
    check(
      "🔒 another account can't publish an update to my character",
      foreignUpdate.status === 404,
      `got ${foreignUpdate.status}`,
    );
  }

  // ── 13. The origin idea goes public WITH the character (2026-09-26) ────────
  console.log("\n13. Origin idea");
  {
    const IDEA = `a taciturn tidal-marsh ranger who bands {{user}}'s birds ${RUN}`;
    const now = Date.now();
    // The creator's provenance rows: an idea, and a READY cast member writing
    // into a fresh lineage — what an AI-built character looks like in storage.
    const ideaId = `charpub-${RUN}-idea`;
    await pool.query(
      `INSERT INTO creator_idea (id, short_id, user_id, text, created_at, last_opened_at)
       VALUES ($1, ${shortIdSql()}, $2, $3, $4, $4)`,
      [ideaId, ownerId, IDEA, now],
    );
    const h = avatarHash("origin");
    const born = await seedCharacter(pool, ownerId, {
      tag: "origin",
      name: `Delph ${RUN}`,
      card: { description: "Bands the knots at first light.", tags: ["marsh"] },
      avatar: h,
    });
    await seedGeneratedImage(pool, ownerId, born.lineageId, h);
    await pool.query(
      `INSERT INTO creator_cast_member (id, short_id, user_id, idea_id, lineage_id, status, created_at, updated_at)
       VALUES ($1, ${shortIdSql()}, $2, $3, $4, 'ready', $5, $5)`,
      [`charpub-${RUN}-member`, ownerId, ideaId, born.lineageId, now],
    );

    const pub = await publish(owner, born.lineageId);
    check("an idea-born character publishes", pub.status === 200, `got ${pub.status} ${JSON.stringify(pub.body)}`);
    const row = (
      await pool.query(`SELECT origin_idea_text FROM published_character WHERE public_id = $1`, [pub.body.publicId])
    ).rows[0];
    check("…and the row carries a COPY of the verbatim sentence", row?.origin_idea_text === IDEA, JSON.stringify(row));

    // The canonical (slugged) URL — the bare id answers with a 308 to it.
    const bornPath = `/c/${pub.body.publicId}/delph-${RUN}`;
    const page = await anon.fetch(bornPath);
    const html = page.status === 200 ? await page.text() : "";
    check("the public page shows the Original idea section", /Original idea/.test(html), `status ${page.status}`);
    // The RENDERED text is templated; the raw sentence appears only as the
    // Start button's prop in the RSC payload (a JSON string, never HTML text).
    check(
      "…templated for a visitor ({{user}} → you), never the raw macro as page text",
      html.includes(`bands you&#x27;s birds ${RUN}`) && !html.includes("bands {{user}}&#x27;s birds"),
    );
    check("a guest sees the sign-in door back to this page", /Sign in to start from this idea/.test(html));
    const signedIn = await other.fetch(bornPath);
    const html2 = signedIn.status === 200 ? await signedIn.text() : "";
    check("a signed-in stranger gets the Start from this idea button", /Start from this idea/.test(html2));

    // The hero from §1 was built by hand (no member row): nothing to show.
    const heroPage = await anon.fetch(canonical);
    const heroHtml = heroPage.status === 200 ? await heroPage.text() : "";
    check("a hand-made character has no Original idea section", !/Original idea/.test(heroHtml));
    const heroRow = (
      await pool.query(`SELECT origin_idea_text FROM published_character WHERE public_id = $1`, [hero.publicId])
    ).rows[0];
    check("…and its row stays NULL", heroRow?.origin_idea_text === null, JSON.stringify(heroRow));

    // "Start from this idea" is the ordinary ideas door: the stranger gets THEIR
    // OWN idea with the same sentence, and the publisher's rows are untouched.
    const started = await other.fetch("/api/ideas", json({ text: IDEA }));
    const startedBody = await started.json().catch(() => ({}));
    check("a stranger can start their own idea from the sentence", started.status === 200, `got ${started.status}`);
    const ideas = (
      await pool.query(`SELECT user_id FROM creator_idea WHERE text = $1 ORDER BY created_at`, [IDEA])
    ).rows.map((r) => r.user_id);
    check(
      "🔒 that creates a SECOND idea under the stranger, not a link to the publisher's",
      ideas.length === 2 && ideas.includes(ownerId) && ideas.includes(otherId) && startedBody.idea?.ref,
      JSON.stringify(ideas),
    );
    check(
      "🔒 the publisher's idea and cast member are untouched",
      (await pool.query(`SELECT COUNT(*)::int AS n FROM creator_cast_member WHERE idea_id = $1`, [ideaId])).rows[0].n === 1,
    );
    check(
      "🔒 the stranger's idea does not leak the publisher's id",
      !JSON.stringify(startedBody).includes(ownerId) && !JSON.stringify(startedBody).includes(born.lineageId),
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
          `(fake inference + raised publish knobs). Stop it, or set CHARPUB_PORT.`,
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
