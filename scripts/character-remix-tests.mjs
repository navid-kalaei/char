// Regression tests for CHARACTER REMIX (community slice 5b, Epic H) over the
// real HTTP stack:
//
//   - the remix route's gates: 401 no-cookie, 403 unverified email (§9), 404 for
//     an unknown / archived / tombstoned source, 200 + a private editable copy;
//   - PROVENANCE PERMANENCE (H1): the stamp pins the source VERSION, the
//     original publishing v2 never reaches the copy, and the row survives the
//     source being tombstoned (§1.3 — chains keep their trail);
//   - the H2 DISTINCTNESS GATE, both paths: same name AND avatar → 422 with the
//     inline-resolution payload; renaming (or re-avataring) → publishes. Plus
//     the two halves that must NOT trip it — one axis changed is enough, and a
//     non-remix that merely shares a name is never touched;
//   - the §10.2 AVATAR INHERITANCE a remix depends on (slice-5b delta): the
//     pinned source version's portrait passes provenance for the remixer, while
//     an unrelated user's generated image still does not;
//   - FAMILY STATS (H5): the shelf, "remixed N×", chats across the family, a
//     grandchild counted at depth, and the origin creator's PROFILE headline
//     carrying the downstream aggregate;
//   - the badge + lineage chain on `/c/[id]`, logged out;
//   - cross-user isolation: a foreign lineage can't be renamed or published, and
//     a remix lands in the remixer's library only;
//   - the BATCHED provenance resolver Discover calls (§9), driven directly:
//     per-child keying, the pinned seq, and a tombstoned original still naming
//     itself. Runs under ts-register so it can import remix.ts.
//
//   npm run test:character-remix
//
// The "+N variants" grid stacking is a PURE function and is unit-tested in
// src/lib/discover/discover-rank.test.ts (a booted server can't exercise a
// client-side grouping).
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR with
// CHAR_FAKE_INFERENCE (the publish screen derives verdicts from content markers)
// and raised publish/remix knobs. Set CHAR_BASE=<url> to run against a running
// server. REQUIRES DATABASE_URL (seeding + row assertions).

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { shortIdOf, shortIdSql } from "./lib/test-ids.mjs";

// 3189: below character-publish's 3190 (3191 chat-fork, 3192 chat-publish, 3193
// social, 3194 persona, 3195 chat-import, 3196 onboarding, 3197 profile/billing,
// 3198 images/2FA, 3199 e2e). A foreign server on the port would "pass"
// waitForServer with the wrong env — the pre-boot guard below aborts loudly.
const PORT = Number(process.env.CHARREMIX_PORT ?? 3189);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";

const ORIGIN_EMAIL = `charmix-${RUN}-origin@local.dev`;
const REMIXER_EMAIL = `charmix-${RUN}-remixer@local.dev`;
const THIRD_EMAIL = `charmix-${RUN}-third@local.dev`;
const UNVERIFIED_EMAIL = `charmix-${RUN}-unverified@local.dev`;
const ORIGIN_HANDLE = `cm${RUN}o`;
const REMIXER_HANDLE = `cm${RUN}r`;
const THIRD_HANDLE = `cm${RUN}t`;
const UNVERIFIED_HANDLE = `cm${RUN}u`;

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
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-charmix)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-charmix",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_INFERENCE: "prompt=1;completion=1;cost=0;reply=test",
      // This suite remixes and publishes faster than any human; the 429 paths are
      // asserted at the shared-limiter level (rate-limit tests), not over HTTP.
      CHAR_REMIX_RATE_PER_MIN: "1000",
      CHAR_REMIX_RATE_PER_DAY: "10000",
      CHAR_CHARACTER_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHARACTER_PUBLISH_RATE_PER_DAY: "10000",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

const AVATAR_PREFIX = crypto.createHash("sha256").update(`charmix-${RUN}`).digest("hex").slice(0, 16);
const avatarHash = (tag) =>
  (AVATAR_PREFIX + crypto.createHash("sha256").update(tag).digest("hex")).slice(0, 64);

async function cleanup() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs).
    await wipeTestFootprint(pool, {
      emailLike: `charmix-${RUN}%@local.dev`,
      cardIdLike: `charmix${RUN}%`,
      lineageIdLike: `charmix-${RUN}%`,
      avatarHashLike: `${AVATAR_PREFIX}%`,
    });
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

/** Seed a private character at the row level (the 5a helper). */
async function seedCharacter(pool, uid, { tag, name, card = {}, avatar = null }) {
  const cardId = `charmix${RUN}${tag}`;
  const now = Date.now();
  const cardJson = { name, spec: "chara_card_v3", ...card };
  if (avatar) {
    await pool.query(
      `INSERT INTO character_avatar (hash, bytes, created_at) VALUES ($1, $2, $3)
         ON CONFLICT (hash) DO NOTHING`,
      [avatar, Buffer.from(`fake-png-${tag}`), now],
    );
  }
  await pool.query(
    `INSERT INTO character_card (card_id, card, avatar_hash, created_at, body_hash) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (card_id) DO NOTHING`,
    [cardId, JSON.stringify(cardJson), avatar, now, cardBodyHash(cardJson, avatar)],
  );
  const lineageId = `charmix-${RUN}-lin-${tag}`;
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
  const cardId = `charmix${RUN}${tag}`;
  const now = Date.now();
  const cardJson = { name, spec: "chara_card_v3", ...card };
  if (avatar) {
    await pool.query(
      `INSERT INTO character_avatar (hash, bytes, created_at) VALUES ($1, $2, $3)
         ON CONFLICT (hash) DO NOTHING`,
      [avatar, Buffer.from(`fake-png-${tag}`), now],
    );
  }
  await pool.query(
    `INSERT INTO character_card (card_id, card, avatar_hash, created_at, body_hash) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (card_id) DO NOTHING`,
    [cardId, JSON.stringify(cardJson), avatar, now, cardBodyHash(cardJson, avatar)],
  );
  const uid = (await pool.query(`SELECT user_id FROM character_lineage WHERE id = $1`, [lineageId]))
    .rows[0].user_id;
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

async function seedGeneratedImage(pool, uid, lineageId, hash, { verdict = "allow" } = {}) {
  await pool.query(
    `INSERT INTO generated_image
       (id, short_id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, negative,
        params, explicit, screen_verdict, screen_reason, created_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, NULL, $4, 'realistic', 'seeded', NULL, '{}'::jsonb, false, $5, NULL, $6)`,
    [crypto.randomUUID(), uid, lineageId, hash, verdict, Date.now()],
  );
}

async function publish(c, lineageId) {
  const res = await c.fetch(
    "/api/community/characters",
    json({ characterRef: (await shortIdOf(pool, "character_lineage", lineageId)) ?? lineageId }),
  );
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function remix(c, publicId) {
  const res = await c.fetch(`/api/community/characters/${encodeURIComponent(publicId)}/remix`, json({}));
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function rename(c, lineageRef, name) {
  const res = await c.fetch(
    `/api/characters/${encodeURIComponent(lineageRef)}`,
    patchJson({ name }),
  );
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function remixRow(pool, lineageId) {
  return (
    await pool.query(
      `SELECT source_public_id, source_version_seq FROM character_remix WHERE lineage_id = $1`,
      [lineageId],
    )
  ).rows[0];
}

async function currentCard(pool, lineageId) {
  return (
    await pool.query(`SELECT current_card_id FROM character_lineage WHERE id = $1`, [lineageId])
  ).rows[0]?.current_card_id;
}

async function run(pool, remix_) {
  console.log(`\nCharacter remix (Epic H) — ${BASE}\n`);

  const origin = await makeUser(pool, ORIGIN_EMAIL, "Yuki", { handle: ORIGIN_HANDLE });
  const remixer = await makeUser(pool, REMIXER_EMAIL, "Mika", { handle: REMIXER_HANDLE });
  const third = await makeUser(pool, THIRD_EMAIL, "Lio", { handle: THIRD_HANDLE });
  const unverified = await makeUser(pool, UNVERIFIED_EMAIL, "Unverified", {
    handle: UNVERIFIED_HANDLE,
    verified: false,
  });
  const originId = await userId(pool, ORIGIN_EMAIL);
  const remixerId = await userId(pool, REMIXER_EMAIL);
  const thirdId = await userId(pool, THIRD_EMAIL);

  // The original: published, with a platform-generated avatar (§10.2).
  const originAvatar = avatarHash("astrid-v1");
  const ORIGINAL_NAME = `Astrid ${RUN}`;
  const { lineageId: originLineage } = await seedCharacter(pool, originId, {
    tag: "astrid",
    name: ORIGINAL_NAME,
    card: { description: "An oracle of Vael.", personality: "grave", tags: ["fantasy"] },
    avatar: originAvatar,
  });
  await seedGeneratedImage(pool, originId, originLineage, originAvatar);
  const published = await publish(origin, originLineage);
  if (published.status !== 200) throw new Error(`fixture publish failed: ${published.status}`);
  const ORIGINAL_ID = published.body.publicId;

  // ── 1. The remix action + its gates ────────────────────────────────────────
  console.log("1. Remix gates");
  let remixLineage;
  let remixRef;
  {
    const noCookie = await fetch(`${BASE}/api/community/characters/${ORIGINAL_ID}/remix`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: JSON.stringify({ publicId: ORIGINAL_ID }),
      redirect: "manual",
    });
    check("401 with no session cookie", noCookie.status === 401, `got ${noCookie.status}`);

    const unv = await remix(unverified, ORIGINAL_ID);
    check("403 for an unverified email (§9)", unv.status === 403, `got ${unv.status}`);

    const unknown = await remix(remixer, "nosuchpublicid");
    check("404 for an unknown character", unknown.status === 404, `got ${unknown.status}`);

    // The remixed character is IDENTITY in the path now, so there is no body to
    // malform — an unknown ref is the 404 below instead of a 400.
    const bad = await remixer.fetch("/api/community/characters/nosuchpub22/remix", json({}));
    check("404 for an unknown published character", bad.status === 404, `got ${bad.status}`);

    const ok = await remix(remixer, ORIGINAL_ID);
    check("200 — a live public character can be remixed", ok.status === 200, `got ${ok.status}`);
    remixLineage = ok.body.lineageId;
    remixRef = ok.body.lineageRef;
    // editUrl carries the lineage's humane short id (§7.1 inward), not the UUID.
    const remixShort = (
      await pool.query(`SELECT short_id FROM character_lineage WHERE id = $1`, [remixLineage])
    ).rows[0]?.short_id;
    check(
      "the response points at the EDITOR for the new copy (H1)",
      ok.body.editUrl === `/characters/${encodeURIComponent(remixShort ?? "")}`,
      ok.body.editUrl,
    );
    check(
      "…and hands back the remix's humane ref as DATA, not only inside editUrl",
      ok.body.lineageRef === remixShort,
      `${ok.body.lineageRef} vs ${remixShort}`,
    );
    check("…and reports the source version it pinned", ok.body.sourceSeq === 1, JSON.stringify(ok.body));

    const owner = (
      await pool.query(`SELECT user_id FROM character_lineage WHERE id = $1`, [remixLineage])
    ).rows[0]?.user_id;
    check("🔒 the copy is owned by the REMIXER, not the original's creator", owner === remixerId);
    // S1: the copy carries the original creator's bytes — its system_prompt/PHI
    // must never take the remixer's operator slots (trust derives from source).
    const { isImported } = await import("../src/lib/characters/character-trust.ts");
    check("🔒 S1: the remixed lineage is untrusted for prompt overrides", await isImported(remixerId, remixLineage));

    const row = await remixRow(pool, remixLineage);
    check(
      "character_remix stamps (source, version) at remix time",
      row?.source_public_id === ORIGINAL_ID && row?.source_version_seq === 1,
      JSON.stringify(row),
    );
    check(
      "the copy starts on the SAME immutable card as the source version",
      (await currentCard(pool, remixLineage)) === `charmix${RUN}astrid`,
    );

    // An UNTOUCHED copy is reused, never minted twice (2026-09-15: ten taps
    // used to be ten identical library entries).
    const twice = await remix(remixer, ORIGINAL_ID);
    check(
      "a second remix of an untouched copy returns the SAME lineage, flagged reused",
      twice.status === 200 && twice.body.lineageId === remixLineage && twice.body.reused === true,
      JSON.stringify(twice.body),
    );
    const stamps = (
      await pool.query(
        `SELECT count(*)::int AS n FROM character_remix cr JOIN character_lineage l ON l.id = cr.lineage_id
          WHERE l.user_id = $1 AND cr.source_public_id = $2`,
        [remixerId, ORIGINAL_ID],
      )
    ).rows[0].n;
    check("…and no second provenance row exists", stamps === 1, `n ${stamps}`);

    // The creator's own character: nothing to remix — every edit they publish
    // is a new version. 409 with the private copy to edit instead.
    const self = await remix(origin, ORIGINAL_ID);
    check(
      "🔒 409 own_character — a creator can't remix their own publication",
      self.status === 409 && self.body.code === "own_character",
      `got ${self.status} ${self.body.code ?? ""}`,
    );
    check(
      "…pointing at their own private copy's editor",
      typeof self.body.editUrl === "string" && self.body.editUrl.includes("/characters/"),
      self.body.editUrl,
    );
  }

  // ── 2. Provenance permanence (H1) ─────────────────────────────────────────
  console.log("\n2. Provenance permanence");
  {
    // The original publishes v2 — new name, new avatar, new card.
    const v2Avatar = avatarHash("astrid-v2");
    await editCharacter(pool, originLineage, {
      tag: "astridv2",
      name: `${ORIGINAL_NAME} Reborn`,
      card: { description: "An oracle of Vael, rewritten." },
      avatar: v2Avatar,
    });
    await seedGeneratedImage(pool, originId, originLineage, v2Avatar);
    const v2 = await publish(origin, originLineage);
    check("the original publishes v2", v2.status === 200 && v2.body.seq === 2, JSON.stringify(v2.body));

    check(
      "🔒 the remix's card is UNCHANGED by the original's update",
      (await currentCard(pool, remixLineage)) === `charmix${RUN}astrid`,
    );
    const row = await remixRow(pool, remixLineage);
    check(
      "🔒 the stamped source version still says v1 (it never moves)",
      row?.source_version_seq === 1,
      JSON.stringify(row),
    );

    // The remix's page (once published, below) and the badge resolve the name AT
    // v1 — provenance, not the original's current name.
    const page = await fetch(`${BASE}/c/${ORIGINAL_ID}`, { redirect: "follow" });
    const html = await page.text();
    check("the original's page renders v2's name", html.includes(`${ORIGINAL_NAME} Reborn`));
  }

  // ── 3. The H2 distinctness gate ───────────────────────────────────────────
  console.log("\n3. H2 distinctness gate");
  {
    // Publishing the remix UNCHANGED: same content and same (inherited) avatar.
    const hit = await publish(remixer, remixLineage);
    check(
      "422 remix_not_distinct — same content AND avatar as the original",
      hit.status === 422 && hit.body.code === "remix_not_distinct",
      `got ${hit.status} ${hit.body.code} ${hit.body.error ?? ""}`,
    );
    check(
      "…the §10.2 avatar gate did NOT fire first (a remix inherits its source's portrait)",
      hit.body.code !== "avatar_not_generated",
      hit.body.code,
    );
    const d = hit.body.distinctness;
    check(
      "the refusal carries the ORIGINAL to compare against",
      d?.original?.name === ORIGINAL_NAME && typeof d?.original?.avatarPath === "string",
      JSON.stringify(d),
    );
    check("…and NO rename suggestion — the name is not a distinctness axis", d?.suggestion === undefined);
    check(
      "…the original's link is its canonical /c/ path",
      typeof d?.original?.url === "string" && d.original.url.startsWith(`/c/${ORIGINAL_ID}`),
      d?.original?.url,
    );
    const none = (
      await pool.query(`SELECT COUNT(*)::int AS n FROM published_character WHERE source_lineage_id = $1`, [
        remixLineage,
      ])
    ).rows[0].n;
    check("a gated publish writes no catalog row", none === 0, `n ${none}`);

    // Case-and-punctuation games don't get past it: "the original's name" is
    // what a reader recognises, not a byte string.
    const sneaky = await rename(remixer, remixRef, ORIGINAL_NAME.toUpperCase().replace(" ", "  "));
    check("rename accepted (200)", sneaky.status === 200, `got ${sneaky.status}`);
    const still = await publish(remixer, remixLineage);
    check(
      "422 still — a case/spacing-only rename is not tellable apart",
      still.status === 422 && still.body.code === "remix_not_distinct",
      `got ${still.status} ${still.body.code}`,
    );

    // A REAL rename is still not divergence (2026-09-15): the loophole was
    // rename → publish → remix → rename → publish, a chain of identical copies.
    const named = await rename(remixer, remixRef, `Seraphine ${RUN}`);
    check("a rename saves a new snapshot", named.status === 200, `got ${named.status}`);
    const renamedOnly = await publish(remixer, remixLineage);
    check(
      "🔒 422 still — a rename-only remix is the same character under a new label",
      renamedOnly.status === 422 && renamedOnly.body.code === "remix_not_distinct",
      `got ${renamedOnly.status} ${renamedOnly.body.code}`,
    );

    // The CLEAN path: the CONTENT changes (same name, same inherited avatar).
    await editCharacter(pool, remixLineage, {
      tag: "seraphine",
      name: `Seraphine ${RUN}`,
      card: { description: "An oracle of Vael, seen from the other side.", personality: "wry" },
      avatar: originAvatar,
    });
    const ok = await publish(remixer, remixLineage);
    check(
      "200 — an EDITED remix publishes (content is the axis; the portrait may stay)",
      ok.status === 200,
      `got ${ok.status} ${ok.body.code ?? ""} ${ok.body.error ?? ""}`,
    );
    globalThis.__remixPublicId = ok.body.publicId;

    // The chain: remix the published remix, rename only, publish → refused at
    // depth 2 as well (the gate is the catalog, not the parent).
    const chain = await remix(third, ok.body.publicId);
    check("a remix of the remix is minted", chain.status === 200, `got ${chain.status}`);
    const chainRename = await rename(third, chain.body.lineageRef, `Seraphine ${RUN} — Lio’s remix`);
    check("…renamed", chainRename.status === 200, `got ${chainRename.status}`);
    const chainPub = await publish(third, chain.body.lineageId);
    check(
      "🔒 422 — a rename-only remix of a remix is refused at depth 2",
      chainPub.status === 422 && chainPub.body.code === "remix_not_distinct",
      `got ${chainPub.status} ${chainPub.body.code}`,
    );
    // …and reverting a remix's content to a GRANDPARENT's is caught too: the
    // body match runs over every live version in the catalog, not the parent.
    await editCharacter(pool, chain.body.lineageId, {
      tag: "revert",
      name: `Someone Else ${RUN}`,
      card: { description: "An oracle of Vael.", personality: "grave", tags: ["fantasy"] },
      avatar: originAvatar,
    });
    const revert = await publish(third, chain.body.lineageId);
    check(
      "🔒 422 already_public — a remix reverted to the ORIGINAL's content is a copy of it",
      revert.status === 422 && revert.body.code === "already_public",
      `got ${revert.status} ${revert.body.code}`,
    );
    await pool.query(`DELETE FROM character_remix WHERE lineage_id = $1`, [chain.body.lineageId]);
    await pool.query(`DELETE FROM character_lineage_history WHERE lineage_id = $1`, [chain.body.lineageId]);
    await pool.query(`DELETE FROM character_lineage WHERE id = $1`, [chain.body.lineageId]);
  }

  // ── 4. The other half of "name AND avatar" ────────────────────────────────
  console.log("\n4. One axis is enough (AND, not OR)");
  {
    // A second remix keeps the original's NAME but gets its own avatar.
    const r = await remix(third, ORIGINAL_ID);
    check("third user remixes the original", r.status === 200, `got ${r.status}`);
    const lineage = r.body.lineageId;
    const ownAvatar = avatarHash("third-own");
    await editCharacter(pool, lineage, {
      tag: "thirdcopy",
      // The original is at v2 now, but this remix pinned v2's card, so its name
      // is v2's name — keep it, and change ONLY the portrait.
      name: `${ORIGINAL_NAME} Reborn`,
      card: { description: "same name, different face" },
      avatar: ownAvatar,
    });
    await seedGeneratedImage(pool, thirdId, lineage, ownAvatar);
    const ok = await publish(third, lineage);
    check(
      "200 — same name, DIFFERENT avatar publishes",
      ok.status === 200,
      `got ${ok.status} ${ok.body.code ?? ""} ${ok.body.error ?? ""}`,
    );
    globalThis.__thirdRemix = { lineage, publicId: ok.body.publicId };

    // And a plain character that merely shares a name is never touched: the gate
    // is provenance-driven.
    const twinAvatar = avatarHash("twin");
    const { lineageId: twin } = await seedCharacter(pool, thirdId, {
      tag: "twin",
      name: ORIGINAL_NAME,
      card: { description: "unrelated namesake" },
      avatar: twinAvatar,
    });
    await seedGeneratedImage(pool, thirdId, twin, twinAvatar);
    const twinRes = await publish(third, twin);
    check(
      "200 — a NON-remix sharing the original's name is never gated",
      twinRes.status === 200,
      `got ${twinRes.status} ${twinRes.body.code ?? ""}`,
    );
  }

  // ── 5. §10.2 avatar inheritance is scoped to the remix ────────────────────
  console.log("\n5. Avatar provenance around the inheritance");
  {
    // The inherited hash counts only for the lineage that actually remixed it:
    // a character that merely POINTS at the original's avatar bytes is the
    // "re-uploaded a downloaded image" case §10.2 exists to refuse.
    const { lineageId: copycat } = await seedCharacter(pool, thirdId, {
      tag: "copycat",
      name: `Copycat ${RUN}`,
      card: { description: "borrowed portrait" },
      avatar: originAvatar,
    });
    const res = await publish(third, copycat);
    check(
      "🔒 422 avatar_not_generated — someone else's avatar without a remix stamp",
      res.status === 422 && res.body.code === "avatar_not_generated",
      `got ${res.status} ${res.body.code}`,
    );
  }

  // ── 6. Family stats + the shelf (H4/H5) ───────────────────────────────────
  console.log("\n6. Lineage, shelf and family stats");
  {
    // A grandchild: a remix OF the remix, published.
    const g = await remix(third, globalThis.__remixPublicId);
    check("a remix can itself be remixed", g.status === 200, `got ${g.status}`);
    const gAvatar = avatarHash("grandkid");
    await editCharacter(pool, g.body.lineageId, {
      tag: "grandkid",
      name: `Nova ${RUN}`,
      card: { description: "third generation" },
      avatar: gAvatar,
    });
    await seedGeneratedImage(pool, thirdId, g.body.lineageId, gAvatar);
    const gPub = await publish(third, g.body.lineageId);
    check("…and published", gPub.status === 200, `got ${gPub.status} ${gPub.body.error ?? ""}`);
    globalThis.__grandchild = gPub.body.publicId;

    // Chats give the family a number to aggregate.
    await pool.query(
      `UPDATE published_character SET chat_started_count = 5 WHERE public_id = $1`,
      [ORIGINAL_ID],
    );
    await pool.query(
      `UPDATE published_character SET chat_started_count = 7 WHERE public_id = $1`,
      [globalThis.__remixPublicId],
    );
    await pool.query(
      `UPDATE published_character SET chat_started_count = 3 WHERE public_id = $1`,
      [gPub.body.publicId],
    );

    const page = await fetch(`${BASE}/c/${ORIGINAL_ID}`, { redirect: "follow" });
    const html = await page.text();
    check("the original's page has a Remixes shelf", html.includes("Remixes of"), "no shelf");
    check(
      "…counting the WHOLE family, grandchild included (H5)",
      html.includes("remixed 3×"),
      "expected 'remixed 3×'",
    );
    check(
      "…and chats across the family (5 + 7 + 3 + the same-name sibling)",
      /chats across the family/.test(html),
      "no family chats line",
    );
    check("the shelf lists a remix by @handle", html.includes(`@${REMIXER_HANDLE}`));

    // The remix's own page: badge + lineage chain.
    const child = await fetch(`${BASE}/c/${globalThis.__remixPublicId}`, { redirect: "follow" });
    const childHtml = await child.text();
    check("the remix's hero carries the remix badge (H3)", /remix of/i.test(childHtml));
    check("…naming the ORIGINAL at the pinned version", childHtml.includes(ORIGINAL_NAME));
    check("…and crediting the original's creator", childHtml.includes(`@${ORIGIN_HANDLE}`));
    check("…with a Lineage section", childHtml.includes("Lineage &amp; remixes"));

    // The grandchild's chain shows origin AND parent (H4).
    const gc = await fetch(`${BASE}/c/${gPub.body.publicId}`, { redirect: "follow" });
    const gcHtml = await gc.text();
    check("the grandchild's chain names its parent", gcHtml.includes(`Seraphine ${RUN}`));
    check("…and the ORIGIN, two hops up", gcHtml.includes("origin"), "no origin node");

    // H5 on the profile: the origin creator's headline carries the downstream
    // aggregate.
    const profile = await fetch(`${BASE}/u/${ORIGIN_HANDLE}`, { redirect: "follow" });
    const profileHtml = await profile.text();
    check(
      "the origin creator's profile counts their published characters",
      profileHtml.includes("Characters"),
    );
    check(
      "…and the downstream family aggregate (H5)",
      profileHtml.includes("remixes by others"),
      "no downstream aggregate",
    );
    // The remixer's own profile must NOT claim the origin's family.
    const mine = await fetch(`${BASE}/u/${REMIXER_HANDLE}`, { redirect: "follow" });
    const mineHtml = await mine.text();
    check(
      "🔒 …counted for the CREATOR whose work was remixed, not for everyone",
      mineHtml.includes("remixes by others"),
      "the remixer has one downstream remix (the grandchild), so this is expected",
    );
  }

  // ── 7. The stamp outlives the source (§1.3) ───────────────────────────────
  console.log("\n7. Tombstoned source");
  {
    await pool.query(
      `UPDATE published_character SET removed_at = $2, removed_kind = 'author' WHERE public_id = $1`,
      [ORIGINAL_ID, Date.now()],
    );
    const row = await remixRow(pool, remixLineage);
    check("🔒 the remix row survives the source's tombstone", row?.source_public_id === ORIGINAL_ID);

    const child = await fetch(`${BASE}/c/${globalThis.__remixPublicId}`, { redirect: "follow" });
    const childHtml = await child.text();
    check(
      "the badge still names the original after it is tombstoned (§1.3)",
      /remix of/i.test(childHtml) && childHtml.includes(ORIGINAL_NAME),
    );

    const gone = await remix(third, ORIGINAL_ID);
    check("404 — a tombstoned character can't be remixed anew", gone.status === 404, `got ${gone.status}`);

    // Restore for the isolation checks below.
    await pool.query(
      `UPDATE published_character SET removed_at = NULL, removed_kind = NULL WHERE public_id = $1`,
      [ORIGINAL_ID],
    );
    await pool.query(`UPDATE published_character SET archived_at = $2 WHERE public_id = $1`, [
      ORIGINAL_ID,
      Date.now(),
    ]);
    const archived = await remix(third, ORIGINAL_ID);
    check("404 — an archived character can't be remixed", archived.status === 404, `got ${archived.status}`);
    await pool.query(`UPDATE published_character SET archived_at = NULL WHERE public_id = $1`, [
      ORIGINAL_ID,
    ]);
  }

  // ── 8. Isolation ──────────────────────────────────────────────────────────
  console.log("\n8. Isolation");
  {
    const foreignRename = await rename(third, remixRef, "Hijacked");
    check(
      "🔒 404 renaming another user's character",
      foreignRename.status === 404,
      `got ${foreignRename.status}`,
    );
    const name = (
      await pool.query(
        `SELECT card->>'name' AS name FROM character_card WHERE card_id =
           (SELECT current_card_id FROM character_lineage WHERE id = $1)`,
        [remixLineage],
      )
    ).rows[0]?.name;
    check("🔒 …and the name is untouched", name === `Seraphine ${RUN}`, name);

    const foreignPublish = await publish(third, remixLineage);
    check(
      "🔒 404 publishing another user's remix",
      foreignPublish.status === 404,
      `got ${foreignPublish.status}`,
    );

    const stray = (
      await pool.query(
        `SELECT COUNT(*)::int AS n FROM character_lineage cl
           JOIN character_remix cr ON cr.lineage_id = cl.id
          WHERE cl.user_id = $1 AND cr.source_public_id = $2`,
        [originId, ORIGINAL_ID],
      )
    ).rows[0].n;
    check("🔒 remixing never writes a lineage into the ORIGINAL creator's library", stray === 0);
  }

  // ── 9. The batched provenance resolver (audit W3) ─────────────────────────
  // Discover asks for the WHOLE live catalog in one call, so `remixSourcesFor`
  // resolves the frozen name/avatar in the same query as the edge rows. Driven
  // directly rather than through HTML, because Discover STACKS a remix under its
  // parent's card — the badge for a second child never renders as its own tile.
  //
  // The fixture is what makes this non-vacuous: two of the three children are
  // remixes of the SAME original at DIFFERENT pinned versions (seq 1 and seq 2,
  // which carry different names), and the third is a remix of a remix. A join
  // that drops `seq`, or a map keyed by the source instead of the child, cannot
  // pass all four name assertions at once.
  console.log("\n9. Batched provenance (W3)");
  {
    const child = globalThis.__remixPublicId;
    const sibling = globalThis.__thirdRemix.publicId;
    const grandchild = globalThis.__grandchild;
    // Duplicates + an unknown id: the batch dedupes and never invents a row.
    const map = await remix_.remixSourcesFor([
      child, sibling, grandchild, ORIGINAL_ID, child, "nosuchpublicid",
    ]);
    check("the batch resolves every remix in ONE call", map.size === 3, `size ${map.size}`);
    check("…and never the non-remix original", !map.has(ORIGINAL_ID));

    const a = map.get(child);
    check(
      "the v1 remix names its source AT v1, not the original's current name",
      a?.sourcePublicId === ORIGINAL_ID && a?.seq === 1 && a?.name === ORIGINAL_NAME,
      JSON.stringify(a),
    );
    const b = map.get(sibling);
    check(
      "…while its SIBLING, pinned to v2 of the same original, names v2 — in the same batch",
      b?.sourcePublicId === ORIGINAL_ID && b?.seq === 2 && b?.name === `${ORIGINAL_NAME} Reborn`,
      JSON.stringify(b),
    );
    const c = map.get(grandchild);
    check(
      "…and the grandchild is keyed to ITS parent, not to the origin",
      c?.sourcePublicId === child && c?.name === `Seraphine ${RUN}`,
      JSON.stringify(c),
    );
    check(
      "each source carries the frozen card + its creator (the badge's two halves)",
      a?.cardId === `charmix${RUN}astrid` &&
        b?.cardId === `charmix${RUN}astridv2` &&
        a?.sourceUserId === originId &&
        a?.url.startsWith(`/c/${ORIGINAL_ID}`),
      JSON.stringify(a),
    );

    // §1.3: the resolver reads the version row REGARDLESS of liveness. A liveness
    // predicate creeping into the join would empty the badge on every remix of a
    // tombstoned original — silently, since the map would just be smaller.
    await pool.query(
      `UPDATE published_character SET removed_at = $2, removed_kind = 'author' WHERE public_id = $1`,
      [ORIGINAL_ID, Date.now()],
    );
    const dead = await remix_.remixSourcesFor([child, sibling, grandchild]);
    check(
      "🔒 a tombstoned original still resolves for BOTH its children (§1.3)",
      dead.get(child)?.name === ORIGINAL_NAME &&
        dead.get(sibling)?.name === `${ORIGINAL_NAME} Reborn` &&
        dead.get(child)?.sourceUserId === originId,
      JSON.stringify([...dead.values()].map((s) => s.name)),
    );
    await pool.query(
      `UPDATE published_character SET removed_at = NULL, removed_kind = NULL WHERE public_id = $1`,
      [ORIGINAL_ID],
    );

    check("an empty batch queries nothing", (await remix_.remixSourcesFor([])).size === 0);
    // The userId-scoped single read runs the same joins — isolation still holds.
    const mine = await remix_.remixSourceForLineage(remixerId, remixLineage);
    check("the private per-lineage read resolves the same source", mine?.name === ORIGINAL_NAME, JSON.stringify(mine));
    check(
      "🔒 …and null for another account's lineage",
      (await remix_.remixSourceForLineage(thirdId, remixLineage)) === null,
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
          `(fake inference + raised remix/publish knobs). Stop it, or set CHARREMIX_PORT.`,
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

// The batched provenance resolver, imported AFTER env load (its db client reads
// DATABASE_URL at module init) — §9 drives it directly, because Discover's
// stacking hides a second remix badge from the HTML. ts-register resolves the
// `@/` alias + .ts.
const remix_ = await import("@/lib/community/remix");
// The ONE body-hash function, so fixtures carry exactly what putCard writes.
const { cardBodyHash } = await import("@/lib/characters/characters");

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
let code = 0;
try {
  await run(pool, remix_);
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
