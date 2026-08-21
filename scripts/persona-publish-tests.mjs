// Regression tests for persona publishing (community slice 3a) over the real
// HTTP stack:
//
//   - the publish route's gates in order: 401 no-cookie, 403 unverified email,
//     400 bad body, 404 foreign/absent persona (cross-user isolation);
//   - VERSION IMMUTABILITY: republish appends seq N+1 and never mutates the
//     already-published version rows;
//   - the §10.1 publish screen (fake-marker driven): refuse → 422 + zero rows,
//     screen error → 503 fail-closed + zero rows, flag → published with the
//     verdict stored on the version row;
//   - the §10.2 avatar gate: non-generated avatar bytes → 422; explicit
//     avatarless publish; provenance-passing bytes publish the byte COPY;
//     a refused generated_image row does NOT count as provenance;
//   - /p/[id]/[[...slug]]: canonical 308s (bare id, stale slug), ?v old-version
//     views, the 404 family, crawlability + adult self-labels, own-view
//     affordance, and the auth.md §13 gate matrix across all seven states;
//   - tombstones: author delete keeps the attributed stub + version snapshots
//     (avatar bytes keep serving after the generated_image cascade —
//     the §10.3 asymmetry), moderation removal scrubs chip + avatar, a removed
//     publication can never be republished (409);
//   - the profile-avatar picker (§10.2 pick-only): pick/clear round-trip, the
//     /img/[hash] public branch for logged-out visitors, foreign/refused images
//     are the same 404, and the picker's listing offers only provenance-passing
//     images.
//
//   npm run test:persona-publish
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR with
// CHAR_FAKE_INFERENCE (the publish screen derives verdicts from content
// markers — no model call) and raised publish-rate knobs (the suite publishes
// faster than a human; the 429 path is covered at the shared-limiter level by
// its own suite). Set CHAR_BASE=<url> to run against a running server.
// REQUIRES DATABASE_URL (seeding + row assertions).

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { shortIdOf, shortIdSql } from "./lib/test-ids.mjs";

// 3194: the first port NOT claimed by another suite (3195 chat-import, 3196
// onboarding, 3197 profile/billing, 3198 images/2FA, 3199 e2e + the manual
// billing-verify server). Sharing a port is worse than it looks: waitForServer
// can't tell OUR server from a stale one, and a foreign server "passes" the
// wait with the wrong env (no fake screen, wrong rate knobs) — exactly the
// failure the pre-boot guard below turns into a loud abort.
const PORT = Number(process.env.PERSONA_PORT ?? 3194);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";

const PUBLISHER_EMAIL = `persona-${RUN}-pub@local.dev`;
const OTHER_EMAIL = `persona-${RUN}-other@local.dev`;
const UNVERIFIED_EMAIL = `persona-${RUN}-unverified@local.dev`;
const FRESH_EMAIL = `persona-${RUN}-fresh@local.dev`;
const NOHANDLE_EMAIL = `persona-${RUN}-nohandle@local.dev`;
const MINOR_EMAIL = `persona-${RUN}-minor@local.dev`;
const ADMIN_EMAIL = `persona-${RUN}-admin@local.dev`;
const ADMIN2_EMAIL = `persona-${RUN}-admin2@local.dev`;
const PUBLISHER_HANDLE = `pp${RUN}`;
const OTHER_HANDLE = `pp${RUN}o`;
const UNVERIFIED_HANDLE = `pp${RUN}u`;
const MINOR_HANDLE = `pp${RUN}m`;
const ADMIN_HANDLE = `pp${RUN}a`;
const ADMIN2_HANDLE = `pp${RUN}b`;
const PUBLISHER_NAME = "Yuki Personatest";

const NAME_A = `Night Owl ${RUN}`;
const SLUG_A = `night-owl-${RUN}`;
const DESC_V1 = `A quiet insomniac v1 ${RUN}.`;
const DESC_V2 = `A quiet insomniac v2 ${RUN} — softened.`;
const NAME_KEEP = `Day Lark ${RUN}`;
const SLUG_KEEP = `day-lark-${RUN}`;

const BLOB_DIR = path.join(process.cwd(), "data", "blobs");
const writtenBlobs = [];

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
const jsonPut = (body) => ({ ...json(body), method: "PUT" });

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

// ── PNG + blob helpers ────────────────────────────────────────────────────────
/** A tiny valid-enough PNG, distinct per tag (bytes only need to be unique). */
function png(tag) {
  const head = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([head, Buffer.from(`fake-png-${tag}-${RUN}`)]);
}
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");

/** Dev blob store = data/blobs/<hash> on disk (blobs.ts local fallback). */
function writeBlob(hash, bytes) {
  mkdirSync(BLOB_DIR, { recursive: true });
  writeFileSync(path.join(BLOB_DIR, hash), bytes);
  writtenBlobs.push(hash);
}

// §10 A2: the API hands out short refs, but `persona.id` / `persona_id` /
// `source_persona_id` are all the uuid PK. Every raw-SQL statement below that
// keys a persona goes through this — comparing a ref to a uuid column silently
// matches ZERO rows, which turns a "left no rows behind" assertion into a
// vacuous pass rather than a failure.
async function personaUuid(pool, ref) {
  const { rows } = await pool.query(`SELECT id FROM persona WHERE short_id = $1`, [ref]);
  const id = rows[0]?.id;
  if (!id) throw new Error(`no persona row for ref ${ref}`);
  return id;
}

async function seedImage(pool, userId, personaRef, bytes, { verdict = "allow", store = true } = {}) {
  const hash = sha256(bytes);
  const id = crypto.randomUUID();
  const personaId = await personaUuid(pool, personaRef);
  if (store) writeBlob(hash, bytes);
  await pool.query(
    `INSERT INTO generated_image
       (id, short_id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, negative,
        params, explicit, screen_verdict, screen_reason, created_at)
     VALUES ($1, ${shortIdSql()},$2,NULL,$3,$4,'realistic','a test portrait',NULL,$5,false,$6,NULL,$7)`,
    [id, userId, personaId, hash, JSON.stringify({ seed: 1 }), verdict, Date.now()],
  );
  // §10 A2: the images API and the profile-avatar pick both name an image by
  // its humane SHORT ref, so hand both back — `id` for direct SQL assertions.
  const ref = await shortIdOf(pool, "generated_image", id);
  return { id, ref, hash };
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

function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-persona)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-persona",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      // The publish screen's fake seam (verdicts from content markers, no model
      // call) — same containment posture as every CHAR_FAKE_* flag.
      CHAR_FAKE_INFERENCE: "prompt=1;completion=1;cost=0;reply=test",
      // The suite publishes faster than any human; the 429 path is asserted at
      // the shared-limiter level (rate-limit tests), not over HTTP here.
      CHAR_PERSONA_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_PERSONA_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_IMAGE_RATE_PER_MIN: "1000",
      CHAR_IMAGE_RATE_PER_DAY: "100000",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

async function cleanup() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs).
    await wipeTestFootprint(pool, { emailLike: `persona-${RUN}%@local.dev` });
  } finally {
    await pool.end().catch(() => {});
  }
  for (const hash of writtenBlobs) {
    try {
      unlinkSync(path.join(BLOB_DIR, hash));
    } catch {
      /* already gone */
    }
  }
}

function redirectsTo(res, target) {
  return res.status === 307 && (res.headers.get("location") ?? "").startsWith(target);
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
  // §9: publish requires a verified email; sign-up leaves it false.
  if (verified) await pool.query(`UPDATE "user" SET "emailVerified" = true WHERE email = $1`, [email]);
  return c;
}

async function createPersona(c, name, description) {
  const res = await c.fetch("/api/personas", json({ name, description }));
  const body = await res.json().catch(() => ({}));
  if (!body.persona?.id) throw new Error(`persona create failed: ${res.status}`);
  return body.persona;
}

async function publish(c, personaRef, body = {}) {
  // §10 A5/§14.3: publishing is a POST to the COLLECTION; the private persona
  // rides the body by its humane short ref.
  const res = await c.fetch("/api/community/personas", json({ personaRef, ...body }));
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function run(pool) {
  console.log(`\nPersona publishing (slice 3a) → ${BASE}\n`);

  // ── Accounts ───────────────────────────────────────────────────────────────
  const publisher = await makeUser(pool, PUBLISHER_EMAIL, PUBLISHER_NAME, { handle: PUBLISHER_HANDLE });
  const other = await makeUser(pool, OTHER_EMAIL, "Other O", { handle: OTHER_HANDLE });
  const unverified = await makeUser(pool, UNVERIFIED_EMAIL, "Unverified U", {
    handle: UNVERIFIED_HANDLE,
    verified: false,
  });
  const fresh = client(); // signed up, no demographics
  await fresh.fetch("/api/auth/sign-up/email", json({ email: FRESH_EMAIL, password: PASSWORD, name: "Fresh F" }));
  const noHandle = client(); // demographics done, handle still NULL
  await noHandle.fetch("/api/auth/sign-up/email", json({ email: NOHANDLE_EMAIL, password: PASSWORD, name: "NoHandle N" }));
  await noHandle.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "male" }));

  const publisherId = (await pool.query(`SELECT id FROM "user" WHERE email = $1`, [PUBLISHER_EMAIL])).rows[0]?.id;
  const otherId = (await pool.query(`SELECT id FROM "user" WHERE email = $1`, [OTHER_EMAIL])).rows[0]?.id;
  if (!publisherId || !otherId) throw new Error("seeded users not found");

  const personaA = await createPersona(publisher, NAME_A, DESC_V1);
  const personaKeep = await createPersona(publisher, NAME_KEEP, `Keep description ${RUN}.`);

  // ── Route gates ────────────────────────────────────────────────────────────
  const anonPub = await client().fetch("/api/community/personas", json({ personaRef: personaA.id }));
  check("🔒 unauthenticated publish → 401", anonPub.status === 401, `status ${anonPub.status}`);

  const unverPersona = await createPersona(unverified, `Unverified P ${RUN}`, "desc");
  const unver = await publish(unverified, unverPersona.id);
  check(
    "🔒 unverified email → 403 email_unverified",
    unver.status === 403 && unver.body.code === "email_unverified",
    `status ${unver.status} code ${unver.body.code}`,
  );

  const badBody = await publish(publisher, personaA.id, { avatarless: "yes" });
  check("🔒 non-boolean avatarless → 400", badBody.status === 400, `status ${badBody.status}`);

  const foreign = await publish(other, personaA.id);
  check("🔒 cross-user publish of another's persona → 404", foreign.status === 404, `status ${foreign.status}`);

  // ── First publish ──────────────────────────────────────────────────────────
  const v1 = await publish(publisher, personaA.id);
  check("first publish → 200, seq 1", v1.status === 200 && v1.body.seq === 1, `status ${v1.status} body ${JSON.stringify(v1.body)}`);
  const publicIdA = v1.body.publicId;
  check(
    "publish returns the canonical slugged url",
    v1.body.url === `/p/${publicIdA}/${SLUG_A}`,
    `url ${v1.body.url}`,
  );
  {
    const parent = (await pool.query(`SELECT * FROM published_persona WHERE public_id = $1`, [publicIdA])).rows[0];
    const version = (
      await pool.query(`SELECT * FROM published_persona_version WHERE public_id = $1 AND seq = 1`, [publicIdA])
    ).rows[0];
    check(
      "parent row: source pair + current_seq 1, not removed",
      parent?.source_user_id === publisherId &&
        parent?.source_persona_id === (await personaUuid(pool, personaA.id)) &&
        parent?.current_seq === 1 &&
        parent?.removed_at === null,
      JSON.stringify(parent),
    );
    check(
      "version 1 froze name + description, verdict allow, no avatar",
      version?.name === NAME_A && version?.description === DESC_V1 && version?.screen_verdict === "allow" && version?.avatar_blob === null,
      JSON.stringify({ ...version, avatar_blob: version?.avatar_blob ? "<bytes>" : null }),
    );
  }

  // ── Version immutability on republish ──────────────────────────────────────
  const edit = await publisher.fetch(`/api/personas/${personaA.id}`, jsonPut({ description: DESC_V2 }));
  check("persona edit (private) succeeds", edit.status === 200, `status ${edit.status}`);
  const v2 = await publish(publisher, personaA.id);
  check(
    "republish → SAME public id, seq 2",
    v2.status === 200 && v2.body.publicId === publicIdA && v2.body.seq === 2,
    JSON.stringify(v2.body),
  );
  {
    const versions = (
      await pool.query(
        `SELECT seq, name, description FROM published_persona_version WHERE public_id = $1 ORDER BY seq`,
        [publicIdA],
      )
    ).rows;
    const parent = (await pool.query(`SELECT current_seq FROM published_persona WHERE public_id = $1`, [publicIdA]))
      .rows[0];
    check("republish APPENDED (2 versions, current_seq 2)", versions.length === 2 && parent?.current_seq === 2);
    check(
      "🔒 version 1 row is byte-identical after republish (immutability)",
      versions[0]?.seq === 1 && versions[0]?.name === NAME_A && versions[0]?.description === DESC_V1,
      JSON.stringify(versions[0]),
    );
    check("version 2 carries the edited description", versions[1]?.description === DESC_V2);
  }

  // ── Publish screen (fake markers ride the description) ─────────────────────
  const personaRefuse = await createPersona(publisher, `Refused ${RUN}`, `bad content FAKE_SCREEN_REFUSE ${RUN}`);
  const refused = await publish(publisher, personaRefuse.id);
  check(
    "🔒 screen refuse → 422 screen_refused",
    refused.status === 422 && refused.body.code === "screen_refused",
    `status ${refused.status} code ${refused.body.code}`,
  );
  const personaError = await createPersona(publisher, `Errored ${RUN}`, `boom FAKE_SCREEN_ERROR ${RUN}`);
  const errored = await publish(publisher, personaError.id);
  check(
    "🔒 screen failure → 503 fail-closed (nothing published)",
    errored.status === 503 && errored.body.code === "screen_unavailable",
    `status ${errored.status} code ${errored.body.code}`,
  );
  {
    const rows = await pool.query(
      `SELECT 1 FROM published_persona WHERE source_persona_id IN ($1, $2)`,
      [await personaUuid(pool, personaRefuse.id), await personaUuid(pool, personaError.id)],
    );
    check("🔒 refused/errored publishes left ZERO published rows", rows.rows.length === 0);
  }
  const personaFlag = await createPersona(publisher, `Flagged ${RUN}`, `edgy FAKE_SCREEN_FLAG ${RUN}`);
  const flagged = await publish(publisher, personaFlag.id);
  const flagRow = (
    await pool.query(
      `SELECT v.screen_verdict FROM published_persona p
         JOIN published_persona_version v ON v.public_id = p.public_id AND v.seq = p.current_seq
       WHERE p.source_persona_id = $1`,
      [await personaUuid(pool, personaFlag.id)],
    )
  ).rows[0];
  check(
    "allow-and-flag publishes with verdict 'flag' stored on the version",
    flagged.status === 200 && flagRow?.screen_verdict === "flag",
    `status ${flagged.status} verdict ${flagRow?.screen_verdict}`,
  );
  {
    // G1: every publish-screen call leaves a usage_event row (kind='screen') —
    // the platform-paid burn's only trace. The fake seam fakes the provider
    // call; metering runs real, so rows must exist for this publisher.
    const screenUsage = await pool.query(
      `SELECT count(*) AS n FROM usage_event ue
         JOIN "user" u ON u.id = ue.user_id
        WHERE u.email = $1 AND ue.kind = 'screen'`,
      [PUBLISHER_EMAIL],
    );
    check(
      "🧾 publish-screen calls recorded in usage_event (kind=screen)",
      Number(screenUsage.rows[0]?.n) >= 1,
      `rows=${screenUsage.rows[0]?.n}`,
    );
  }

  // ── §10.2 avatar gate ──────────────────────────────────────────────────────
  const personaAv = await createPersona(publisher, `Avatar Owl ${RUN}`, `has an avatar ${RUN}`);
  const uploadedBytes = png("uploaded");
  await pool.query(`UPDATE persona SET avatar_blob = $1 WHERE short_id = $2`, [uploadedBytes, personaAv.id]);

  const gate = await publish(publisher, personaAv.id);
  check(
    "🔒 non-generated avatar bytes → 422 avatar_not_generated",
    gate.status === 422 && gate.body.code === "avatar_not_generated",
    `status ${gate.status} code ${gate.body.code}`,
  );
  const avatarless = await publish(publisher, personaAv.id, { avatarless: true });
  check("explicit avatarless publish succeeds", avatarless.status === 200 && avatarless.body.seq === 1, JSON.stringify(avatarless.body));
  const publicIdAv = avatarless.body.publicId;
  {
    const version = (
      await pool.query(`SELECT avatar_blob FROM published_persona_version WHERE public_id = $1 AND seq = 1`, [publicIdAv])
    ).rows[0];
    check("avatarless version stored NO avatar bytes", version && version.avatar_blob === null);
  }

  // Provenance-passing: the SAME bytes now exist as the publisher's generated image.
  await seedImage(pool, publisherId, personaAv.id, uploadedBytes);
  const withAvatar = await publish(publisher, personaAv.id);
  check("generated (provenance-passing) avatar publishes", withAvatar.status === 200 && withAvatar.body.seq === 2, JSON.stringify(withAvatar.body));
  {
    const version = (
      await pool.query(`SELECT avatar_blob FROM published_persona_version WHERE public_id = $1 AND seq = 2`, [publicIdAv])
    ).rows[0];
    check(
      "version 2 stored the avatar BYTE COPY",
      Buffer.isBuffer(version?.avatar_blob) && Buffer.compare(version.avatar_blob, uploadedBytes) === 0,
    );
  }
  const avatarServe = await fetch(`${BASE}/api/public-avatars/personas/${publicIdAv}/2`, { redirect: "manual" });
  check("version avatar serves logged-out (200 PNG)", avatarServe.status === 200 && avatarServe.headers.get("content-type") === "image/png", `status ${avatarServe.status}`);
  const avatarMissing = await fetch(`${BASE}/api/public-avatars/personas/${publicIdAv}/1`, { redirect: "manual" });
  check("avatar-less version's avatar → 404", avatarMissing.status === 404, `status ${avatarMissing.status}`);

  // A REFUSED generated image is not provenance (§10.2 excludes refuse).
  const personaMod = await createPersona(publisher, `Mod Owl ${RUN}`, `moderation case ${RUN}`);
  const modBytes = png("mod");
  await pool.query(`UPDATE persona SET avatar_blob = $1 WHERE short_id = $2`, [modBytes, personaMod.id]);
  await seedImage(pool, publisherId, personaMod.id, modBytes, { verdict: "refuse", store: false });
  const refusedProvenance = await publish(publisher, personaMod.id);
  check(
    "🔒 refused generated image does NOT pass the gate → 422",
    refusedProvenance.status === 422 && refusedProvenance.body.code === "avatar_not_generated",
    `status ${refusedProvenance.status} code ${refusedProvenance.body.code}`,
  );
  const modAllowed = await seedImage(pool, publisherId, personaMod.id, modBytes);
  const modPub = await publish(publisher, personaMod.id);
  check("same bytes with an allowed row pass", modPub.status === 200, `status ${modPub.status}`);
  const publicIdMod = modPub.body.publicId;

  // ── Isolation: other's publish touches only their rows ─────────────────────
  const personaO = await createPersona(other, `Other Owl ${RUN}`, `other's ${RUN}`);
  const oPub = await publish(other, personaO.id);
  check("another user's own publish works", oPub.status === 200, `status ${oPub.status}`);
  {
    const mine = await pool.query(`SELECT COUNT(*)::int AS n FROM published_persona WHERE source_user_id = $1`, [publisherId]);
    check("🔒 publisher's row count untouched by other's publish", mine.rows[0]?.n === 4, `n ${mine.rows[0]?.n}`);
  }

  // ── The keep persona (profile tab + picker source) ─────────────────────────
  const keepPub = await publish(publisher, personaKeep.id);
  check("keep persona publishes", keepPub.status === 200, `status ${keepPub.status}`);
  const publicIdKeep = keepPub.body.publicId;

  // ── /p page: canonical slugs, versions, 404 family, crawlability ───────────
  const canonical = `/p/${publicIdA}/${SLUG_A}`;
  const pageRes = await fetch(`${BASE}${canonical}`, { redirect: "manual" });
  check("canonical page → 200 logged-out", pageRes.status === 200, `status ${pageRes.status}`);
  const pageHtml = pageRes.status === 200 ? await pageRes.text() : "";
  check("page carries the persona name", pageHtml.includes(NAME_A));
  check("page carries the CURRENT (v2) description", pageHtml.includes(DESC_V2));
  check("page attributes the publisher (@handle)", pageHtml.includes(`@${PUBLISHER_HANDLE}`));
  check("attribution links the profile", pageHtml.includes(`href="/u/${PUBLISHER_HANDLE}"`));
  check("version history renders (2 versions)", pageHtml.includes("Version history"));
  check("empty chats shelf is the intentional empty state", pageHtml.includes("No published chats yet"));
  check(
    "canonical link present",
    pageHtml.includes(`${canonical}"`) && /rel="canonical"/.test(pageHtml),
    "canonical link missing",
  );
  check("live page is NOT noindexed", !/noindex/.test(pageHtml));
  check(
    "🔒 crawlability: content server-rendered under the consent overlay",
    pageHtml.includes("consent-gate-title") && pageHtml.includes(NAME_A),
  );
  check(
    'adult self-label meta present (root layout)',
    /name="rating"[^>]*content="adult"|content="adult"[^>]*name="rating"/.test(pageHtml),
  );
  check("🔒 publisher email never appears", !pageHtml.includes(PUBLISHER_EMAIL));
  check("visitor view has no owner affordance", !pageHtml.includes("This is yours"));

  const bare = await fetch(`${BASE}/p/${publicIdA}`, { redirect: "manual" });
  check(
    "bare /p/[id] → 308 to the slugged canonical",
    bare.status === 308 && (bare.headers.get("location") ?? "").endsWith(canonical),
    `status ${bare.status} loc ${bare.headers.get("location")}`,
  );
  const staleSlug = await fetch(`${BASE}/p/${publicIdA}/stale-old-name`, { redirect: "manual" });
  check(
    "stale slug → 308 to the canonical",
    staleSlug.status === 308 && (staleSlug.headers.get("location") ?? "").endsWith(canonical),
    `status ${staleSlug.status} loc ${staleSlug.headers.get("location")}`,
  );

  const oldVersion = await fetch(`${BASE}${canonical}?version=1`, { redirect: "manual" });
  const oldHtml = oldVersion.status === 200 ? await oldVersion.text() : "";
  check("?version=1 renders the FROZEN v1 content", oldVersion.status === 200 && oldHtml.includes(DESC_V1), `status ${oldVersion.status}`);
  check("old-version view is labeled frozen", oldHtml.includes("frozen version"));
  const badVersion = await fetch(`${BASE}${canonical}?version=99`, { redirect: "manual" });
  check("out-of-range ?v → 404", badVersion.status === 404, `status ${badVersion.status}`);
  const nanVersion = await fetch(`${BASE}${canonical}?version=abc`, { redirect: "manual" });
  check("non-numeric ?v → 404", nanVersion.status === 404, `status ${nanVersion.status}`);

  const unknown = await fetch(`${BASE}/p/zzzzzzzzzzzz`, { redirect: "manual" });
  check("unknown id → 404", unknown.status === 404, `status ${unknown.status}`);
  const badSyntax = await fetch(`${BASE}/p/not-a-valid-id!`, { redirect: "manual" });
  check("invalid id syntax → 404", badSyntax.status === 404, `status ${badSyntax.status}`);
  const malformed = await fetch(`${BASE}/p/%e0%a4%a`, { redirect: "manual" });
  check("🔒 malformed percent-encoding → 4xx, not 500", malformed.status === 400 || malformed.status === 404, `status ${malformed.status}`);
  const bareP = await fetch(`${BASE}/p`, { redirect: "manual" });
  check("bare /p → 404 (not a login bounce)", bareP.status === 404, `status ${bareP.status}`);

  const ownPage = await publisher.fetch(canonical);
  const ownPageHtml = ownPage.status === 200 ? await ownPage.text() : "";
  check("own view shows the owner affordance", ownPageHtml.includes("This is yours"), `status ${ownPage.status}`);

  // ── Gate matrix (auth.md §13) for /p ───────────────────────────────────────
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

  // ── Profile: personas tab + the pick-only avatar picker ────────────────────
  const profileRes = await fetch(`${BASE}/u/${PUBLISHER_HANDLE}`, { redirect: "manual" });
  const profileHtml = profileRes.status === 200 ? await profileRes.text() : "";
  check(
    "profile personas tab lists the published persona (link to /p)",
    profileHtml.includes(`href="/p/${publicIdKeep}/${SLUG_KEEP}"`),
    "persona card link missing",
  );

  const keepImage = await seedImage(pool, publisherId, personaKeep.id, png("profile-avatar"));
  const refusedImage = await seedImage(pool, publisherId, personaKeep.id, png("refused-image"), {
    verdict: "refuse",
    store: false,
  });

  const anonPick = await client().fetch("/api/community/profile/avatar", json({ imageRef: keepImage.ref }));
  check("🔒 unauthenticated avatar pick → 401", anonPick.status === 401, `status ${anonPick.status}`);
  const foreignPick = await other.fetch("/api/community/profile/avatar", json({ imageRef: keepImage.ref }));
  check("🔒 foreign image pick → 404", foreignPick.status === 404, `status ${foreignPick.status}`);
  const refusedPick = await publisher.fetch("/api/community/profile/avatar", json({ imageRef: refusedImage.ref }));
  check("🔒 refused image pick → 404 (provenance excludes refuse)", refusedPick.status === 404, `status ${refusedPick.status}`);

  const listRes = await publisher.fetch("/api/images");
  const listBody = await listRes.json().catch(() => ({}));
  const listedIds = (listBody.images ?? []).map((i) => i.id);
  check(
    "🔒 picker listing offers ONLY provenance-passing images (refused excluded)",
    listedIds.includes(keepImage.ref) && !listedIds.includes(refusedImage.ref),
    `listed ${listedIds.length}`,
  );

  const pick = await publisher.fetch("/api/community/profile/avatar", json({ imageRef: keepImage.ref }));
  const pickBody = await pick.json().catch(() => ({}));
  check(
    "avatar pick succeeds with the /img url",
    pick.status === 200 && pickBody.avatarUrl === `/img/${keepImage.hash}`,
    JSON.stringify(pickBody),
  );
  const profileAfter = await fetch(`${BASE}/u/${PUBLISHER_HANDLE}`, { redirect: "manual" });
  const profileAfterHtml = profileAfter.status === 200 ? await profileAfter.text() : "";
  check("profile renders the picked avatar image", profileAfterHtml.includes(`/img/${keepImage.hash}`));

  const imgPublic = await fetch(`${BASE}/img/${keepImage.hash}`, { redirect: "manual" });
  check(
    "🔒 /img public branch: profile avatar serves LOGGED-OUT with public caching",
    imgPublic.status === 200 && (imgPublic.headers.get("cache-control") ?? "").includes("public"),
    `status ${imgPublic.status} cc ${imgPublic.headers.get("cache-control")}`,
  );

  const clear = await publisher.fetch("/api/community/profile/avatar", json({ imageRef: null }));
  const clearBody = await clear.json().catch(() => ({}));
  check("avatar clear succeeds", clear.status === 200 && clearBody.avatarUrl === null, JSON.stringify(clearBody));
  const imgAfterClear = await fetch(`${BASE}/img/${keepImage.hash}`, { redirect: "manual" });
  check("🔒 /img reverts to 404 for visitors after the clear", imgAfterClear.status === 404, `status ${imgAfterClear.status}`);
  const imgOwner = await publisher.fetch(`/img/${keepImage.hash}`);
  check("owner still sees their image privately after the clear", imgOwner.status === 200, `status ${imgOwner.status}`);

  // ── Tombstones ─────────────────────────────────────────────────────────────
  const del = await publisher.fetch(`/api/personas/${personaA.id}`, { method: "DELETE" });
  check("persona delete succeeds", del.status === 200 || del.status === 204, `status ${del.status}`);
  {
    const parent = (await pool.query(`SELECT removed_kind FROM published_persona WHERE public_id = $1`, [publicIdA])).rows[0];
    check("delete tombstoned the publication (removed_kind author)", parent?.removed_kind === "author", JSON.stringify(parent));
    const versions = await pool.query(`SELECT COUNT(*)::int AS n FROM published_persona_version WHERE public_id = $1`, [publicIdA]);
    check("🔒 version snapshots SURVIVE the tombstone (pinned renders)", versions.rows[0]?.n === 2, `n ${versions.rows[0]?.n}`);
  }
  const tombRes = await fetch(`${BASE}/p/${publicIdA}`, { redirect: "manual" });
  const tombHtml = tombRes.status === 200 ? await tombRes.text() : "";
  check("tombstoned page renders the stub (200)", tombRes.status === 200, `status ${tombRes.status}`);
  check("author-delete copy present", tombHtml.includes("deleted by its author"));
  check("attribution chip SURVIVES an author delete", tombHtml.includes(`@${PUBLISHER_HANDLE}`));
  check("tombstone shows no persona content", !tombHtml.includes(DESC_V2));
  check("tombstone is noindexed (§8.1 thin content)", /noindex/.test(tombHtml));

  // Deleting the avatar persona CASCADES its generated_image rows away — the
  // version's byte COPY must keep serving (the §10.3 asymmetry).
  await publisher.fetch(`/api/personas/${personaAv.id}`, { method: "DELETE" });
  const avAfterDelete = await fetch(`${BASE}/api/public-avatars/personas/${publicIdAv}/2`, { redirect: "manual" });
  check(
    "🔒 tombstoned persona's pinned avatar snapshot still serves",
    avAfterDelete.status === 200,
    `status ${avAfterDelete.status}`,
  );

  // Moderation removal (slice 7 writes this; the render contract exists now).
  await pool.query(
    `UPDATE published_persona SET removed_at = $1, removed_kind = 'moderation' WHERE public_id = $2`,
    [Date.now(), publicIdMod],
  );
  const modRes = await fetch(`${BASE}/p/${publicIdMod}`, { redirect: "manual" });
  const modHtml = modRes.status === 200 ? await modRes.text() : "";
  check("moderation-removed page renders the stub", modRes.status === 200 && modHtml.includes("Removed by moderation"), `status ${modRes.status}`);
  check("🔒 moderation removal scrubs the attribution chip", !modHtml.includes(`@${PUBLISHER_HANDLE}`));
  const modAvatar = await fetch(`${BASE}/api/public-avatars/personas/${publicIdMod}/1`, { redirect: "manual" });
  check("🔒 moderation removal stops avatar serving (404)", modAvatar.status === 404, `status ${modAvatar.status}`);
  void modAllowed;

  // A removed publication never resurrects: personaFlag is DB-tombstoned while
  // its private persona still exists — republish must 409.
  await pool.query(
    `UPDATE published_persona SET removed_at = $1, removed_kind = 'author' WHERE source_persona_id = $2`,
    [Date.now(), await personaUuid(pool, personaFlag.id)],
  );
  const resurrect = await publish(publisher, personaFlag.id);
  check(
    "🔒 republish of a removed publication → 409 removed",
    resurrect.status === 409 && resurrect.body.code === "removed",
    `status ${resurrect.status} code ${resurrect.body.code}`,
  );
}

async function main() {
  loadEnvLocal();
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m persona-publish tests need DATABASE_URL");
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
        console.log(`  \x1b[31m✗ port ${PORT} is already serving — kill it or set PERSONA_PORT/CHAR_BASE\x1b[0m`);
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
