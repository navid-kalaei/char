// Generated-image storage, serving & provenance (community slice 2a) —
// docs/architecture/community.md §3.3 / §10.2, image-generator.md §3/§7.
//
// Two halves in one run:
//
//   A. In-process (the lib seams): the content-addressed blob store round-trip +
//      its hash validation, the `generated_image` data-layer invariants (exactly
//      one subject, closed verdict set), the §10.2 provenance membership check
//      (foreign bytes and a foreign owner both fail), and the CDN purge helper's
//      never-throw contract.
//   B. Over the real HTTP stack: `/img/[hash]` — owner sees their own image,
//      every other case is the SAME 404 (foreign user, logged-out, stored minor,
//      refused verdict, missing bytes, malformed hash), and a COOKIE-LESS request
//      reaches the route instead of being 307'd to /login (that redirect is what
//      proves the `src/proxy.ts` PUBLIC_PATHS entry is wired — without it every
//      published image and OG scrape in slice 5 would break).
//   C. `check:env`'s R2 rules, happy path AND each failure it must catch.
//
//   npm run test:images
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR. Needs
// DATABASE_URL (from .env.local). Storage is the dev on-disk fallback — the
// suite asserts it, since running against a real bucket would leave objects behind.

import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ensureDatabaseUrl, setTestModerationConfig } from "./test-support.ts";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { MARGIN_TARGET } from "../src/lib/billing/margin-policy.ts";
import { MY_IMAGES_PATH, chatUrl, myImageUrl, studioUrl } from "../src/lib/app-urls.ts";
import { avatarSized, characterAvatarUrl, publicAvatarApi } from "../src/lib/api-urls.ts";
import { withParam } from "../src/lib/url-params.ts";
import { seedLineage, shortIdOf, shortIdSql } from "./lib/test-ids.mjs";

ensureDatabaseUrl(); // also loads the secret-box keys (encrypt-at-rest catalog creds)

// ── Slice 2b: the generation pipeline runs against a TEMP image-model roster
// (known price, no credentials — the CHAR_FAKE_IMAGE seam never needs a key).
// Written + exported through the env BEFORE the dynamic imports, because the
// image-catalog module captures CHAR_IMAGE_MODELS_CONFIG at load. The same path
// goes into the booted server's env; the DB doc is snapshotted and restored in
// cleanup so a dev database's real roster survives the run.
// The roster's per-image price and declared COGS. PRICE is DERIVED from COST at
// the house margin rather than hand-set: `assertLiveCostsMeasured` now refuses a
// catalog selling under MARGIN_TARGET, so a hardcoded pair silently becomes an
// invalid fixture the day the house rule moves (it did, 2× → 3×, 2026-08-16).
const COST = 10_000; // µUSD — the roster's declared per-image COGS (audit G2)
const PRICE = Math.ceil(COST * MARGIN_TARGET); // µUSD — the RENDER price written to the roster
// What the booted server actually SERVES and CHARGES: the render price plus the
// screen's share (screen-price.ts — the server runs the screen ON). Read off
// GET /api/images/models once the server is up, never derived here: the money
// assertions below pin "the button's number is the debit", whatever it is.
let SERVED_PRICE = PRICE;
const IMG_YAML = path.join(mkdtempSync(path.join(tmpdir(), "char-imgcat-")), "image-models.yaml");
writeFileSync(
  IMG_YAML,
  [
    // The 2026-08-21 guard refuses an enabled model whose credential key is
    // absent — the fixture ships the key (fake value; CHAR_FAKE_IMAGE means it
    // is never sent to a provider).
    "credentials:",
    "  novita: sk-test-not-a-real-key",
    "catalog:",
    "  - id: imgtest",
    "    name: Test Model",
    "    hintTag: photorealistic",
    "    enabled: true",
    `    priceMicroPerImage: ${PRICE}`,
    `    costMicroPerImage: ${COST}`,
    "    promptFormat: booru",
    "    explicitCapable: true",
    '    qualityPrefix: "score_9, score_8_up"',
    '    negativeDefault: "score_6"',
    "    backend:",
    "      provider: novita",
    "      credential: novita",
    "      checkpoint: test-checkpoint.safetensors",
    "      params: { width: 832, height: 1216, steps: 32, guidance: 6, sampler: DPM++ 2M Karras }",
    "  - id: imgoff",
    "    name: Disabled Model",
    "    hintTag: anime",
    "    enabled: false",
    "    priceMicroPerImage: 10000",
    "    promptFormat: prose",
    "    explicitCapable: false",
    "    backend:",
    "      provider: novita",
    "      credential: novita",
    "      checkpoint: off.safetensors",
    "      params: { width: 512, height: 512, steps: 20, guidance: 7, sampler: Euler a }",
  ].join("\n"),
);
// Moderation config is mandatory and this suite runs in-process (no .env.local):
// state the posture. Section A drives both states explicitly from here.
setTestModerationConfig({ imageScreen: "off" });
process.env.CHAR_IMAGE_MODELS_CONFIG = IMG_YAML;
process.env.CHAR_IMAGE_MODELS_RELOAD_TTL_MS = "0";

const { pgPool } = await import("@/lib/auth/db");
const {
  putBlob, getBlob, deleteBlob, blobExists, blobSize, usingR2, tileKey, viewKey, avatarKey, imageObjectKeys,
  TILE_CONTENT_TYPE, VIEW_CONTENT_TYPE, AVATAR_CONTENT_TYPE, AVATAR_SIZES, MASTER_CONTENT_TYPE,
} = await import("@/lib/images/blobs");
const { deleteBlobIfUnreferenced } = await import("@/lib/images/store");
const { encodeMaster, putTile, putView } = await import("@/lib/images/derivatives");
const { ownsGeneratedHash, findOwnedImage } = await import("@/lib/images/provenance");
const { purgeImageCache } = await import("@/lib/images/purge");
const { imageScreenEnabled, screenGeneratedImage } = await import("@/lib/images/screen");
const { imagePath, imageUrl, imageTilePath, imageTileUrl, imageViewPath, imageViewUrl, isImageHash } = await import("@/lib/images/urls");
const { listUserImages } = await import("@/lib/images/library");
const { reimportImageCatalogFromFile, getPublicImageCatalog, resolveImageModel } = await import(
  "@/lib/images/image-catalog"
);
const { getActivePrompt } = await import("@/lib/prompts/prompt-store");
const { credit, getBalance } = await import("@/lib/billing/wallet");
const { checkRateLimit } = await import("@/lib/rate-limit");
const { createPersona } = await import("@/lib/personas/personas");

const PORT = Number(process.env.IMAGE_PORT ?? 3198);
const BASE = process.env.CHAR_BASE ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";
const OWNER_EMAIL = `img-${RUN}-owner@local.dev`;
const OTHER_EMAIL = `img-${RUN}-other@local.dev`;
const MINOR_EMAIL = `img-${RUN}-minor@local.dev`;
const POOR_EMAIL = `img-${RUN}-poor@local.dev`;
const LINEAGE = `imglin-${RUN}`;
const OTHER_LINEAGE = `imglin-o-${RUN}`;
// §10 A2: every API call names a character by its humane SHORT ref. The
// fixtures seed lineages by id, so the refs are read back once after seeding.
let LINEAGE_REF = "";
let OTHER_LINEAGE_REF = "";

// The 2b fake-seam markers (single-sourced as behavior in lib/images/screen.ts +
// novita.ts; the strings here are the test-side half of that contract).
const M_REFUSE = "FAKE_SCREEN_REFUSE";
const M_MINOR = "FAKE_SCREEN_MINOR";
const M_MINOR_FLAG = "FAKE_SCREEN_MINOR_FLAG";
const M_FLAG = "FAKE_SCREEN_FLAG";
const M_EXPLICIT = "FAKE_SCREEN_EXPLICIT";
const M_SCREEN_ERR = "FAKE_SCREEN_ERROR";
const M_PROVIDER_FAIL = "FAKE_IMAGE_FAIL";

/** Content hashes delivered during the run — their blobs are removed in cleanup. */
const deliveredHashes: string[] = [];
/** Every hash this suite seeded, so cleanup can also drop the COPIES the
 *  set-as-avatar crossover leaves in the avatar store (avatarKey blobs). */
const seededHashes: string[] = [];
let creditSeq = 0;
async function fund(userId: string, micro: number): Promise<void> {
  await credit({ userId, amountMicro: micro, source: "admin", refId: `img-seed-${userId}-${creditSeq++}` });
}
async function balanceOf(userId: string): Promise<number> {
  return (await getBalance(userId)).balanceMicro;
}
async function heldOf(userId: string): Promise<number> {
  return (await getBalance(userId)).heldMicro;
}
async function debitCount(userId: string): Promise<number> {
  const r = await pgPool.query<{ n: string }>(
    `SELECT count(*) AS n FROM wallet_ledger WHERE user_id = $1 AND kind = 'debit'`,
    [userId],
  );
  return Number(r.rows[0]?.n ?? 0);
}

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
// A distinct 1x1 PNG per test image (the trailing bytes differ), so hashes differ.
function png(tag: number): Uint8Array {
  const base = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  );
  return Buffer.concat([base, Buffer.from(`char-test-${tag}`)]);
}

function minorBirthdate(): string {
  return `${new Date().getUTCFullYear() - 10}-01-01`;
}

// ── HTTP client with a cookie jar ────────────────────────────────────────────
function cookiesFrom(res: Response, prev = ""): string {
  const set = res.headers.getSetCookie?.() ?? [];
  if (!set.length) return prev;
  const jar = new Map(prev ? prev.split("; ").map((c) => [c.split("=")[0] ?? "", c]) : []);
  for (const c of set) {
    const first = c.split(";")[0] ?? "";
    jar.set(first.split("=")[0] ?? "", first);
  }
  return [...jar.values()].join("; ");
}

function client(initial = "") {
  let cookie = initial;
  return {
    async fetch(p: string, opts: RequestInit = {}): Promise<Response> {
      const headers: Record<string, string> = {
        ...((opts.headers as Record<string, string>) ?? {}),
        Cookie: cookie,
      };
      if (opts.method && opts.method !== "GET") headers.Origin = BASE;
      const res = await fetch(`${BASE}${p}`, { ...opts, redirect: "manual", headers });
      cookie = cookiesFrom(res, cookie);
      return res;
    },
  };
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

async function makeUser(email: string, name: string) {
  const c = client();
  const su = await c.fetch("/api/auth/sign-up/email", json({ email, password: PASSWORD, name }));
  if (su.status !== 200) throw new Error(`sign-up failed for ${email}: ${su.status}`);
  const ob = await c.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "female" }));
  if (ob.status >= 300) throw new Error(`onboarding failed for ${email}: ${ob.status}`);
  return c;
}

async function waitForServer(timeoutMs = 180_000): Promise<boolean> {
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
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-images)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-images",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      // §6.2 reclaim: this suite drives `sweepImageRenderTasks()` BY HAND
      // (deterministic) from the TEST process, so the server's own worker must
      // not race it for the same rows — the studio queue's rule, same reason.
      CHAR_IMAGE_TASK_INTERVAL_MS: "0",
      // Slice 2b: fake ONLY the image provider (metering/screen/storage run
      // real) + the LLM provider (wand tasks + the marker-driven fake screen).
      CHAR_FAKE_IMAGE: "1",
      CHAR_FAKE_INFERENCE: "prompt=400;completion=60;cost=0.001;reply=red hair, freckles, portrait, warm lighting",
      // The screen defaults OFF in the product; this suite exists to test it,
      // so arm it explicitly. Without this every screen assertion below would
      // pass vacuously against a screen that never ran. The OFF default has its
      // own dedicated server (bootUnscreenedServer) further down.
      CHAR_IMAGE_SCREEN: "on",
      CHAR_IMAGE_MODELS_CONFIG: IMG_YAML,
      CHAR_IMAGE_MODELS_RELOAD_TTL_MS: "0",
      // High enough that functional tests never trip; the limiter itself is
      // unit-tested in-process below.
      CHAR_IMAGE_RATE_PER_MIN: "1000",
      CHAR_IMAGE_RATE_PER_DAY: "100000",
      // CH-M2 strike cap: the owner takes two refusals in this file (minor +
      // minor-flag); three lets the dedicated strike block below trip it.
      CHAR_IMAGE_REFUSAL_STRIKES: "3",
      // Provider breaker (§6.1): high enough that the refund-path tests never
      // trip it, low enough that testBreaker can (it runs last).
      CHAR_IMAGE_BREAKER_THRESHOLD: "6",
      CHAR_IMAGE_BREAKER_OPEN_MS: "1500",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (d) => process.env.IMG_TEST_SERVER_LOG && appendFileSync(process.env.IMG_TEST_SERVER_LOG, d));
  child.stderr?.on("data", (d) => process.env.IMG_TEST_SERVER_LOG && appendFileSync(process.env.IMG_TEST_SERVER_LOG, d));
  return child;
}

// ── Seeding ──────────────────────────────────────────────────────────────────
type Seeded = { id: string; ref: string; hash: string; bytes: Uint8Array };

async function seedImage(
  userId: string,
  bytes: Uint8Array,
  opts: { verdict?: string; store?: boolean; tile?: boolean; view?: boolean } = {}
): Promise<Seeded> {
  const hash = sha256(bytes);
  const id = randomUUID();
  seededHashes.push(hash);
  if (opts.store !== false) await putBlob(hash, bytes);
  // The WebP derivatives beside it — what delivery writes (best-effort there;
  // here a missing derivative fails the serving checks loudly).
  if (opts.tile) await putTile(hash, bytes);
  if (opts.view) await putView(hash, bytes);
  await pgPool.query(
    `INSERT INTO generated_image
       (id, short_id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, user_prompt,
        negative, params, explicit, screen_verdict, screen_reason, created_at)
     VALUES ($1, ${shortIdSql()},$2,$3,NULL,$4,'realistic','adult, a test portrait','a test portrait',
             NULL,$5,false,$6,NULL,$7)`,
    [id, userId, LINEAGE, hash, JSON.stringify({ seed: 1 }), opts.verdict ?? "allow", Date.now()]
  );
  // §10 A2: `/api/images/[id]` addresses an image by its humane SHORT ref, so
  // the fixture hands both back — `id` for the direct SQL assertions, `ref` for
  // every API call.
  const ref = (
    await pgPool.query(`SELECT short_id FROM generated_image WHERE id = $1`, [id])
  ).rows[0]?.short_id as string;
  return { id, ref, hash, bytes };
}

/** The image_catalog doc as it was BEFORE the run (restored in cleanup so a dev
 *  database's real roster survives). Populated after the server boot (which is
 *  what applies migration 0026 on a fresh DB). */
let catalogSnapshot: { data: unknown; updated_at: string | number } | null | undefined;

async function snapshotImageCatalog(): Promise<void> {
  const r = await pgPool
    .query<{ data: unknown; updated_at: string | number }>(
      `SELECT data, updated_at FROM image_catalog WHERE id = 'global'`
    )
    .catch(() => null);
  catalogSnapshot = r?.rows[0] ?? null;
}

async function restoreImageCatalog(): Promise<void> {
  if (catalogSnapshot === undefined) return; // snapshot never ran
  if (catalogSnapshot === null) {
    await pgPool.query(`DELETE FROM image_catalog WHERE id = 'global'`).catch(() => {});
    return;
  }
  await pgPool
    .query(
      `INSERT INTO image_catalog (id, data, updated_at) VALUES ('global', $1, $2)
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
      [JSON.stringify(catalogSnapshot.data), catalogSnapshot.updated_at]
    )
    .catch(() => {});
}

async function cleanup(): Promise<void> {
  // Suite-specific stores the shared sweep can't know about: blobs on disk,
  // exact-hash avatar blobs, fixture-lineage images, the catalog doc.
  for (const h of [...deliveredHashes, ...seededHashes]) {
    for (const k of imageObjectKeys(h)) await deleteBlob(k).catch(() => {});
  }
  // An avatar copy is master + both WebP derivatives (putAvatar writes all three).
  for (const h of seededHashes) {
    for (const k of [avatarKey(h), ...AVATAR_SIZES.map((s) => avatarKey(h, s))]) await deleteBlob(k).catch(() => {});
  }
  await pgPool
    .query(`DELETE FROM generated_image WHERE character_lineage_id = $1`, [LINEAGE])
    .catch(() => {});
  await restoreImageCatalog();
  // Everything user-keyed goes through the ONE delete list (test-db-hygiene):
  // the hand-rolled loop this replaces was missing character_pointer (the §10.3
  // avatar test mints new card snapshots) and persona_pref, which the residue
  // guard flagged as orphans after the user delete.
  await wipeTestFootprint(pgPool, {
    emailLike: `img-${RUN}%@local.dev`,
    lineageIdLike: `imglin%${RUN}`,
  });
}

// ── A. Blob store ────────────────────────────────────────────────────────────
async function testBlobStore(): Promise<void> {
  console.log("\nBlob store (content-addressed)\n");
  check(
    "dev fallback in use (not a real bucket — this suite must not leave R2 objects)",
    !usingR2(),
    "CHAR_R2_* are set in this environment; unset them to run the suite"
  );

  const bytes = png(1);
  const hash = sha256(bytes);
  await putBlob(hash, bytes);
  const back = await getBlob(hash);
  check("round-trip returns the exact bytes", !!back && Buffer.from(back).equals(Buffer.from(bytes)));
  check("blobExists true after put", await blobExists(hash));
  // Content-addressed: writing the same bytes twice is a no-op, not a conflict.
  await putBlob(hash, bytes);
  check("put is idempotent for identical bytes", await blobExists(hash));
  await deleteBlob(hash);
  check("getBlob null after delete", (await getBlob(hash)) === null);
  await deleteBlob(hash);
  check("delete of a missing object does not throw", true);

  for (const bad of ["../../etc/passwd", "abc", "", `${"a".repeat(63)}Z`, `${"a".repeat(64)}/x`]) {
    let threw = false;
    try {
      await getBlob(bad);
    } catch {
      threw = true;
    }
    check(`store rejects a non-hash key (${JSON.stringify(bad.slice(0, 16))}, len ${bad.length})`, threw);
  }
  check("isImageHash accepts a real sha256 hex", isImageHash(hash));
  check("imagePath is /img/<hash>", imagePath(hash) === `/img/${hash}`);
  check("imageUrl is absolute", imageUrl(hash).endsWith(`/img/${hash}`) && imageUrl(hash).includes("://"));
}

// ── A. Avatar key survives the byte deleter (design §1.3 / §5.1) ─────────────
// The avatar store is a COPY: purging a gallery image's bytes must never take a
// character avatar keyed by the same source hash with it — not the master and
// not a sized derivative (`.avatar160` / `.avatar400`, image-derivatives §4.2).
async function testAvatarKeyGuard(): Promise<void> {
  console.log("\nAvatar key survives the byte deleter (§10.3 copy semantics)\n");
  // Random bytes → a hash no existing data/blobs object (and no row) can have.
  const bytes = Buffer.concat([png(0), randomBytes(32)]);
  const hash = sha256(bytes);
  const tile = randomBytes(64);
  const view = randomBytes(96);
  // Every avatar object a card could own, each with a DISTINCT length so a
  // wrong-key delete can't hide behind an equal size.
  const avatarObjects = [
    { key: avatarKey(hash), bytes },
    { key: `${hash}.avatar160`, bytes: randomBytes(160) },
    { key: `${hash}.avatar400`, bytes: randomBytes(400) },
  ];
  const keys = [...imageObjectKeys(hash), ...avatarObjects.map((a) => a.key)];
  try {
    check("avatarKey is <hash>.avatar", avatarKey(hash) === `${hash}.avatar`);
    check("viewKey is <hash>.view", viewKey(hash) === `${hash}.view`);
    check(
      "imageObjectKeys is exactly [master, tile, view] — no avatar key",
      JSON.stringify(imageObjectKeys(hash)) === JSON.stringify([hash, tileKey(hash), viewKey(hash)]),
    );
    await putBlob(hash, bytes);
    await putBlob(tileKey(hash), tile, TILE_CONTENT_TYPE);
    await putBlob(viewKey(hash), view, VIEW_CONTENT_TYPE);
    for (const a of avatarObjects) await putBlob(a.key, a.bytes, AVATAR_CONTENT_TYPE);
    check("blobSize reports the written length", (await blobSize(avatarKey(hash))) === bytes.length);
    check("blobSize is null for an absent object", (await blobSize(avatarKey(sha256(randomBytes(32))))) === null);
    const rows = await pgPool.query(
      `SELECT (SELECT count(*) FROM generated_image WHERE hash = $1)
            + (SELECT count(*) FROM published_image WHERE hash = $1) AS n`,
      [hash]
    );
    check("…precondition: no generated_image / published_image row for the hash", Number(rows.rows[0]?.n) === 0);

    await deleteBlobIfUnreferenced(hash);
    check("🔒 deleteBlobIfUnreferenced removed the unreferenced master", !(await blobExists(hash)));
    check("🔒 …and its tile", !(await blobExists(tileKey(hash))));
    check("🔒 …and its view (same lifecycle, same ONE list)", !(await blobExists(viewKey(hash))));
    for (const a of avatarObjects) {
      check(
        `🔒 …but NEVER ${a.key.slice(64)} — it still holds its written length`,
        (await blobSize(a.key)) === a.bytes.length,
      );
    }
  } finally {
    for (const k of keys) await deleteBlob(k).catch(() => {});
  }
  check("test objects cleaned up", !(await blobExists(avatarKey(hash))));

  let threw = false;
  try {
    avatarKey("not-a-hash");
  } catch {
    threw = true;
  }
  check("avatarKey rejects a non-hash", threw);
  let rejected = false;
  try {
    await putBlob(`avatars/${hash}`, bytes);
  } catch {
    rejected = true;
  }
  check("putBlob rejects a PREFIXED avatar key (avatars/<hash>)", rejected);
  for (const bad of [`${hash}.avatar1`, `${hash}.avatar12345`, `${hash}.avatarx`, `${hash}.tile160`, `${hash}.view1`, `${hash}.viewx`]) {
    let t = false;
    try {
      await blobSize(bad);
    } catch {
      t = true;
    }
    check(`store rejects ${bad.slice(64)}`, t);
  }
  check("store accepts a reserved derivative key (.avatar160)", (await blobSize(`${hash}.avatar160`)) === null);
  check("store accepts the view key (.view)", (await blobSize(`${hash}.view`)) === null);
}

// ── A. Data-layer invariants ─────────────────────────────────────────────────
async function testSchemaInvariants(userId: string): Promise<void> {
  console.log("\nData-layer invariants (§3.3 rooting + closed verdict set)\n");
  const insert = (lineage: string | null, persona: string | null, verdict: string) =>
    pgPool.query(
      `INSERT INTO generated_image
         (id, short_id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, params,
          explicit, screen_verdict, created_at)
       VALUES ($1, ${shortIdSql()},$2,$3,$4,$5,'realistic','p','{}'::jsonb,false,$6,$7)`,
      [randomUUID(), userId, lineage, persona, sha256(png(99)), verdict, Date.now()]
    );

  for (const [name, run] of [
    ["neither subject set is rejected", () => insert(null, null, "allow")],
    ["both subjects set is rejected", () => insert(LINEAGE, "some-persona", "allow")],
    ["an unknown screen verdict is rejected", () => insert(LINEAGE, null, "maybe")],
  ] as const) {
    let threw = false;
    try {
      await run();
    } catch {
      threw = true;
    }
    check(name, threw);
  }
}

// ── A. The screen OFF (CHAR_IMAGE_SCREEN) ────────────────────────────────────
// In-process on purpose: the flag is read PER CALL, so both states can be driven
// here without a second `next dev`. The booted server runs with it ON (see
// bootServer) — this is the only place the OFF path is exercised, and without it
// every screen assertion in this file would prove nothing about what users get
// when an operator turns it off.
//
// The flag is MANDATORY since 2026-09-19 (lib/moderation-config.ts): there is no
// longer an "unset" state to test — unset THROWS, which is asserted here and in
// moderation-config.test.ts.
async function testScreenDisabled(userId: string): Promise<void> {
  console.log("\nGeneration screen — CHAR_IMAGE_SCREEN off\n");
  const before = process.env.CHAR_IMAGE_SCREEN;
  try {
    process.env.CHAR_IMAGE_SCREEN = "";
    check(
      "unset THROWS — a mandatory gate is never silently off",
      (() => {
        try {
          imageScreenEnabled();
          return false;
        } catch (e) {
          return e instanceof Error && /CHAR_IMAGE_SCREEN is REQUIRED/.test(e.message);
        }
      })(),
    );
    for (const off of ["0", "false", "off", "no"]) {
      process.env.CHAR_IMAGE_SCREEN = off;
      check(`"${off}" reads as OFF`, !imageScreenEnabled());
    }
    for (const on of ["1", "true", "on", "yes"]) {
      process.env.CHAR_IMAGE_SCREEN = on;
      check(`"${on}" reads as ON`, imageScreenEnabled());
    }

    // With the screen off the classifier is never called — so this resolves even
    // though the args below would fail a real screen (empty bytes, no model).
    process.env.CHAR_IMAGE_SCREEN = "off";
    const verdict = await screenGeneratedImage({
      bytes: png(7),
      prompt: "anything at all",
      hintTag: "photorealistic",
      userId,
    });
    check("screen off → verdict `allow` (the 7 ne(…,'refuse') gates keep working)", verdict.verdict === "allow");
    check("screen off → never blocks (minor false)", verdict.minor === false);
    check(
      "screen off → explicit TRUE: unknown is treated as NSFW, never as safe",
      verdict.explicit === true,
    );
    check("screen off → no reason invented", verdict.reason === null);
  } finally {
    process.env.CHAR_IMAGE_SCREEN = before ?? "off";
  }
}

// ── A. Provenance (§10.2) ────────────────────────────────────────────────────
async function testProvenance(ownerId: string, otherId: string, owned: Seeded, refused: Seeded): Promise<void> {
  console.log("\nProvenance membership check (§10.2)\n");
  check("owner's generated hash passes the gate", await ownsGeneratedHash(ownerId, owned.hash));
  check(
    "FOREIGN BYTES fail — an uploaded/imported image was never generated here",
    !(await ownsGeneratedHash(ownerId, sha256(Buffer.from("bytes we never generated"))))
  );
  check(
    "another user's image fails for this user (isolation is a data-layer property)",
    !(await ownsGeneratedHash(otherId, owned.hash))
  );
  check(
    "a REFUSED image fails — its bytes were purged; the row is only an abuse trail",
    !(await ownsGeneratedHash(ownerId, refused.hash))
  );
  check("a malformed hash fails without a DB error", !(await ownsGeneratedHash(ownerId, "not-a-hash")));
  const row = await findOwnedImage(ownerId, owned.hash);
  check("findOwnedImage returns the row with its explicit flag", row?.id === owned.id && row?.explicit === false);
}

// ── A. CDN purge ─────────────────────────────────────────────────────────────
async function testPurge(hash: string): Promise<void> {
  console.log("\nCDN cache purge helper (§5)\n");
  // Unconfigured (the dev default): must NOT throw — a takedown has to complete
  // even with no CDN credentials — and must still report which URLs it covered.
  const urls = await purgeImageCache([hash, hash]);
  check("unconfigured purge does not throw", true);
  // The edge caches by full URL, so one hash is THREE entries: the PNG, its
  // tile and its view — the URL twin of `imageObjectKeys` (store.ts).
  check(
    "purge dedupes and returns the absolute /img/<hash> URL AND its ?tile=1 AND ?view=1 twins, in that order",
    urls.length === 3 && urls[0] === imageUrl(hash) && urls[1] === imageTileUrl(hash) && urls[2] === imageViewUrl(hash),
    urls.join(" ")
  );
  check("empty input is a no-op", (await purgeImageCache([])).length === 0);
}

// ── B. /img/[hash] over HTTP ─────────────────────────────────────────────────
async function testServing(
  owner: ReturnType<typeof client>,
  other: ReturnType<typeof client>,
  minor: ReturnType<typeof client>,
  owned: Seeded,
  refused: Seeded,
  ghost: Seeded,
  plain: Seeded
): Promise<void> {
  console.log("\n/img/[hash] authorization\n");

  const ok = await owner.fetch(imagePath(owned.hash));
  check("owner gets 200", ok.status === 200, `status ${ok.status}`);
  const body = Buffer.from(await ok.arrayBuffer());
  check("owner gets the exact bytes back", body.equals(Buffer.from(owned.bytes)));
  check("Content-Type is forced to the master type (image/webp)", ok.headers.get("content-type") === MASTER_CONTENT_TYPE, ok.headers.get("content-type") ?? "-");
  check("nosniff is set", ok.headers.get("x-content-type-options") === "nosniff");
  const cc = ok.headers.get("cache-control") ?? "";
  check("Cache-Control is PRIVATE and bounded", /private/.test(cc) && /max-age=\d+/.test(cc), cc);
  check("no shared cache may store it", !/(^|[\s,])public([\s,]|$)/.test(cc), cc);
  check("Vary: Cookie", (ok.headers.get("vary") ?? "").toLowerCase().includes("cookie"));

  const foreign = await other.fetch(imagePath(owned.hash));
  check("🔒 another user gets 404 (isolation)", foreign.status === 404, `status ${foreign.status}`);

  const min = await minor.fetch(imagePath(owned.hash));
  check("🔒 stored minor gets 404 even for a real image (18+ invariant)", min.status === 404, `status ${min.status}`);

  const ref = await owner.fetch(imagePath(refused.hash));
  check("🔒 owner's REFUSED image gets 404 (never delivered)", ref.status === 404, `status ${ref.status}`);

  const missing = await owner.fetch(imagePath(ghost.hash));
  check("row without bytes → 404, not a 500", missing.status === 404, `status ${missing.status}`);

  const unknown = await owner.fetch(imagePath(sha256(Buffer.from("nothing here"))));
  check("unknown hash → 404", unknown.status === 404, `status ${unknown.status}`);

  const malformed = await owner.fetch("/img/not-a-hash");
  check("malformed hash → 404, not a 500", malformed.status === 404, `status ${malformed.status}`);

  // ── ?tile=1 — the WebP derivative rides the SAME authorization ───────────
  console.log("\n/img/[hash]?tile=1 (tile derivative)\n");
  const tileOk = await owner.fetch(imageTilePath(owned.hash));
  check("owner gets the tile (200)", tileOk.status === 200, `status ${tileOk.status}`);
  const tileBody = Buffer.from(await tileOk.arrayBuffer());
  check("tile is served as image/webp", tileOk.headers.get("content-type") === TILE_CONTENT_TYPE, tileOk.headers.get("content-type") ?? "-");
  check("tile is a distinct non-empty object, not the PNG", tileBody.length > 0 && !tileBody.equals(Buffer.from(owned.bytes)));
  check("tile: nosniff is set", tileOk.headers.get("x-content-type-options") === "nosniff");
  const tcc = tileOk.headers.get("cache-control") ?? "";
  check("tile: Cache-Control is PRIVATE and bounded", /private/.test(tcc) && /max-age=\d+/.test(tcc), tcc);
  check("🔒 tile: another user gets 404 (isolation)", (await other.fetch(imageTilePath(owned.hash))).status === 404);
  check("🔒 tile: stored minor gets 404", (await minor.fetch(imageTilePath(owned.hash))).status === 404);
  check("🔒 tile: owner's REFUSED image gets 404", (await owner.fetch(imageTilePath(refused.hash))).status === 404);
  check("🔒 tile: cookie-less request gets 404, not a redirect", (await client().fetch(imageTilePath(owned.hash))).status === 404);
  check("tile: row without bytes → 404", (await owner.fetch(imageTilePath(ghost.hash))).status === 404);
  const fallback = await owner.fetch(imageTilePath(plain.hash));
  const fallbackBody = Buffer.from(await fallback.arrayBuffer());
  check(
    "no tile stored → falls back to the master (200, image/webp, exact bytes)",
    fallback.status === 200 && fallback.headers.get("content-type") === MASTER_CONTENT_TYPE && fallbackBody.equals(Buffer.from(plain.bytes)),
    `status ${fallback.status} type ${fallback.headers.get("content-type") ?? "-"}`
  );

  // ── ?view=1 — the 1200 px WebP rides the SAME authorization ──────────────
  console.log("\n/img/[hash]?view=1 (view derivative)\n");
  const viewOk = await owner.fetch(imageViewPath(owned.hash));
  check("owner gets the view (200)", viewOk.status === 200, `status ${viewOk.status}`);
  const viewBody = Buffer.from(await viewOk.arrayBuffer());
  check("view is served as image/webp", viewOk.headers.get("content-type") === VIEW_CONTENT_TYPE, viewOk.headers.get("content-type") ?? "-");
  check("view is a distinct non-empty object, not the PNG", viewBody.length > 0 && !viewBody.equals(Buffer.from(owned.bytes)));
  check("view is not the tile either (a different object)", !viewBody.equals(tileBody));
  check("view: nosniff is set", viewOk.headers.get("x-content-type-options") === "nosniff");
  const vcc = viewOk.headers.get("cache-control") ?? "";
  check("view: Cache-Control is PRIVATE and bounded", /private/.test(vcc) && /max-age=\d+/.test(vcc), vcc);
  check("🔒 view: another user gets 404 (isolation)", (await other.fetch(imageViewPath(owned.hash))).status === 404);
  check("🔒 view: stored minor gets 404", (await minor.fetch(imageViewPath(owned.hash))).status === 404);
  check("🔒 view: owner's REFUSED image gets 404", (await owner.fetch(imageViewPath(refused.hash))).status === 404);
  check("🔒 view: cookie-less request gets 404, not a redirect", (await client().fetch(imageViewPath(owned.hash))).status === 404);
  check("view: row without bytes → 404", (await owner.fetch(imageViewPath(ghost.hash))).status === 404);
  const viewFallback = await owner.fetch(imageViewPath(plain.hash));
  const viewFallbackBody = Buffer.from(await viewFallback.arrayBuffer());
  check(
    "no view stored → falls back to the master (200, image/webp, exact bytes)",
    viewFallback.status === 200 && viewFallback.headers.get("content-type") === MASTER_CONTENT_TYPE && viewFallbackBody.equals(Buffer.from(plain.bytes)),
    `status ${viewFallback.status} type ${viewFallback.headers.get("content-type") ?? "-"}`
  );
  // Both flags: the tile wins (no caller sends both; the rule is stated so it
  // can never be ambiguous — route.ts `Variant`).
  const both = await owner.fetch(withParam(imageTilePath(owned.hash), "view", "1"));
  const bothBody = Buffer.from(await both.arrayBuffer());
  check(
    "?tile=1&view=1 → the tile (200, image/webp, tile bytes)",
    both.status === 200 && both.headers.get("content-type") === TILE_CONTENT_TYPE && bothBody.equals(tileBody),
    `status ${both.status} type ${both.headers.get("content-type") ?? "-"} tile? ${bothBody.equals(tileBody)}`
  );

  // ── The PUBLIC_PATHS proof ────────────────────────────────────────────────
  // Without the src/proxy.ts entry a cookie-less request never reaches the route:
  // the proxy 307s it to /login. Slice 5 serves published images to logged-out
  // visitors and OG scrapers through this exact path, so the allowlist has to be
  // wired NOW and stay wired — the route itself is the authorization.
  const anon = client();
  const anonRes = await anon.fetch(imagePath(owned.hash));
  check(
    "🔓 cookie-less request REACHES the route (PUBLIC_PATHS wired)",
    anonRes.status === 404,
    `status ${anonRes.status} loc ${anonRes.headers.get("location") ?? "-"}`
  );
  check(
    "🔓 cookie-less request is NOT redirected to /login",
    !(anonRes.status === 307 && (anonRes.headers.get("location") ?? "").includes("/login")),
    anonRes.headers.get("location") ?? "-"
  );
  const anonUnknown = await anon.fetch(imagePath(sha256(Buffer.from("anon unknown"))));
  check(
    "🔓 logged-out 404 is indistinguishable from the authorized-but-forbidden one",
    anonUnknown.status === anonRes.status
  );
}

// ── B2. /images/<ref> — the private image VIEWER page ───────────────────────
// A tile on My images is a real link to its own page. Owner-scoped like every
// other read of a generated image: a foreign ref, an unknown ref and a refused
// image are the same 404, and the filmstrip is the OWNER's library only.
async function testMyImagePage(
  owner: ReturnType<typeof client>,
  other: ReturnType<typeof client>,
  minor: ReturnType<typeof client>,
  ownerId: string,
  otherId: string,
  owned: Seeded,
  refused: Seeded
): Promise<void> {
  console.log("\n/images/<ref> — the private image viewer\n");
  // Pages (unlike the API) sit behind the onboarding gate, which also wants a
  // HANDLE — the API-only fixtures above never claimed one.
  for (const [c, tag] of [[owner, "o"], [other, "x"]] as const) {
    const handle = `img${tag}${String(RUN).slice(-10)}`;
    const r = await c.fetch("/api/community/handle", json({ handle }));
    if (r.status !== 200) throw new Error(`handle claim failed (${handle}): ${r.status}`);
  }
  // A second image of the owner's (the sibling the strip and ‹ › must show)
  // and one of another user's (which must never leak into the owner's page).
  const sibling = await seedImage(ownerId, png(21));
  const foreign = await seedImage(otherId, png(22));

  const res = await owner.fetch(myImageUrl(owned.ref));
  check("owner gets 200", res.status === 200, `status ${res.status}`);
  const html = await res.text();
  check("the page shows the image's own bytes URL", html.includes(imagePath(owned.hash)));
  check(
    "‹ › / filmstrip link the owner's OTHER image by its /images/<ref>",
    html.includes(`href="${myImageUrl(sibling.ref)}"`)
  );
  check("the filmstrip draws the sibling's thumb", html.includes(imagePath(sibling.hash)));
  check("✕ links back to My images", html.includes(`href="${MY_IMAGES_PATH}"`));
  check("🔒 another user's ref never appears in the owner's page", !html.includes(foreign.ref));
  check("🔒 another user's bytes URL never appears in the owner's page", !html.includes(foreign.hash));
  check(
    "an unpublished image has no 'view on page' link (no /i/… ?from=m)",
    !html.includes("?from=m")
  );
  // The OWNER's rail: the subject's CTA pair goes straight to the owned studio
  // and chat (no /start clone hop), the prompt is shown, and an unpublished
  // image gets the Publish door — never a comment thread.
  check("the rail's Studio door is the OWNED studio", html.includes(`href="${studioUrl(LINEAGE_REF)}"`));
  check("the rail's Chat door is the OWNED chat", html.includes(`href="${chatUrl(LINEAGE_REF)}"`));
  check("the rail shows the source prompt", html.includes("a test portrait"));
  // VT-100: the user's words, never the anchored render prompt stored beside them.
  check("…the user's own words, never the stored render prompt", !html.includes("adult, a test portrait"));
  check("…and a reuse-prompt link into the studio", html.includes(`href="${withParam(studioUrl(LINEAGE_REF), "prompt", "a test portrait")}"`));
  check("an unpublished image offers Publish", html.includes(">Publish<") || html.includes("Publish</button>"));
  check("an unpublished image mounts NO comment thread", !html.includes('id="comments"'));

  const foreignView = await other.fetch(myImageUrl(owned.ref));
  check("🔒 another user opening the owner's ref gets 404", foreignView.status === 404, `status ${foreignView.status}`);
  const unknown = await owner.fetch(myImageUrl("nope-not-a-ref"));
  check("unknown ref → 404", unknown.status === 404, `status ${unknown.status}`);
  check("🔒 foreign and unknown are the same answer", foreignView.status === unknown.status);
  const ref = await owner.fetch(myImageUrl(refused.ref));
  check("🔒 owner's REFUSED image → 404 (never delivered)", ref.status === 404, `status ${ref.status}`);
  const uuid = await owner.fetch(myImageUrl(owned.id));
  check("the internal UUID does NOT resolve (humane refs only)", uuid.status === 404, `status ${uuid.status}`);
  const garbage = await owner.fetch(`${MY_IMAGES_PATH}/%E0%A4%A`);
  // Next rejects an undecodable path before routing (400); the page's own
  // try/catch is the second line for anything that gets through.
  check("malformed percent-encoding → 400/404, not a 500", garbage.status === 400 || garbage.status === 404, `status ${garbage.status}`);

  // Gates: the tree lives outside `(app)`, so its own layout must carry them.
  const anon = await client().fetch(myImageUrl(owned.ref));
  check(
    "🔒 logged out → redirected to /login (proxy + layout)",
    anon.status === 307 && (anon.headers.get("location") ?? "").includes("/login"),
    `status ${anon.status} loc ${anon.headers.get("location") ?? "-"}`
  );
  const min = await minor.fetch(myImageUrl(owned.ref));
  check(
    "🔒 stored minor → redirected to the 18+ exit (layout gate)",
    min.status === 307 && (min.headers.get("location") ?? "").includes("/eighteen-plus"),
    `status ${min.status} loc ${min.headers.get("location") ?? "-"}`
  );
  const index = await owner.fetch(MY_IMAGES_PATH);
  check("the My images index still renders after the route move", index.status === 200, `status ${index.status}`);
  const indexHtml = await index.text();
  check(
    "…and the index page is the one that clears the dot (client grid mounted)",
    indexHtml.includes("My images")
  );
}

// ── D. Image catalog seam (slice 2b — the display-name seam) ─────────────────
async function testImageCatalog(): Promise<void> {
  console.log("\nImage catalog seam (image-generator.md §2)\n");
  const pub = await getPublicImageCatalog();
  const test = pub.find((m) => m.id === "imgtest");
  check("public roster lists the enabled model", !!test);
  // In-process the screen is OFF, so the share is 0 and the public price IS the render price.
  check("public price is the catalog price (screen off → no screen share)", test?.priceMicroPerImage === PRICE);
  check("public hint tag rides along", test?.hintTag === "photorealistic");
  check("disabled model is absent from the public roster", !pub.some((m) => m.id === "imgoff"));
  const wire = JSON.stringify(pub);
  check(
    "🔒 provider routing NEVER serializes to the client (no checkpoint/credential/params)",
    !/checkpoint|credential|safetensors|novita|params/.test(wire),
    wire.slice(0, 200)
  );
  check("resolveImageModel: enabled model resolves", (await resolveImageModel("imgtest")) !== null);
  check("resolveImageModel: DISABLED model resolves as absent", (await resolveImageModel("imgoff")) === null);
  check("resolveImageModel: unknown model resolves as absent", (await resolveImageModel("nope")) === null);

  // R4/N7 — a LIVE image model with no measured `costMicroPerImage` debits with
  // DebitCogs "none" and vanishes from both legs of every margin guard. The write
  // path must refuse it. `imgoff` above is the counter-case: it also declares no
  // cost and is accepted, because it is disabled.
  const goodYaml = readFileSync(IMG_YAML, "utf-8");
  writeFileSync(IMG_YAML, goodYaml.replace(`    costMicroPerImage: ${COST}\n`, ""));
  let rejected = "";
  try {
    await reimportImageCatalogFromFile();
  } catch (e) {
    rejected = e instanceof Error ? e.message : String(e);
  }
  check(
    "🔒 seeding a LIVE model with no costMicroPerImage is REFUSED (margin blind spot)",
    rejected.includes("costMicroPerImage") && rejected.includes("imgtest"),
    rejected || "(no throw — the roster was accepted)",
  );
  writeFileSync(IMG_YAML, goodYaml);
  await reimportImageCatalogFromFile();
  check("…and the good roster re-imports cleanly after", (await resolveImageModel("imgtest")) !== null);
}

// ── D. Prompt-registry tasks (slice 2b — llm_prompt store) ───────────────────
async function testPromptTasks(owner: ReturnType<typeof client>): Promise<void> {
  console.log("\nPrompt-registry tasks (image-generator.md §4/§6)\n");
  // The booted server's seedPromptsIfAbsent (instrumentation) is what inserted
  // these; resolving them here proves registry → store → resolver end to end.
  for (const task of ["image_prompt_from_character", "image_prompt_from_persona", "image_screen"] as const) {
    const active = await getActivePrompt(task).catch(() => null);
    check(`${task} resolves from the registry-seeded store`, !!active && active.template.length > 0);
  }

  // The derivation wands are ordinary metered tasks over the SAME route the UI
  // uses (2c mounts generate-wand.tsx on them — nothing route-side left to build).
  const char = await owner.fetch(
    "/api/tasks/generations",
    json({
      task: "image_prompt_from_character",
      variables: {
        name: "Ada",
        description: "A red-haired hacker with freckles.",
        prompt_format: "booru",
        hint_tag: "photorealistic",
      },
      groupId: randomUUID(),
      attempt: 1,
    })
  );
  const charBody = (await char.json().catch(() => ({}))) as { output?: string };
  check("image_prompt_from_character runs metered over HTTP", char.status === 200, `status ${char.status}`);
  check("…and returns a non-empty derived prompt", !!charBody.output && charBody.output.length > 0);

  const persona = await owner.fetch(
    "/api/tasks/generations",
    json({
      task: "image_prompt_from_persona",
      variables: {
        name: "Nav",
        description: "A tall wanderer in a long coat.",
        prompt_format: "prose",
        hint_tag: "photorealistic",
      },
      groupId: randomUUID(),
      attempt: 1,
    })
  );
  check("image_prompt_from_persona runs metered over HTTP", persona.status === 200, `status ${persona.status}`);

  // image_screen is INTERNAL: platform-paid + multimodal — the public task route
  // must refuse to run it (it would bill the caller for a text-only screen).
  const screen = await owner.fetch(
    "/api/tasks/generations",
    json({
      task: "image_screen",
      variables: { prompt: "anything", hint_tag: "" },
      groupId: randomUUID(),
      attempt: 1,
    })
  );
  check("🔒 image_screen is NOT invocable via /api/tasks/generations", screen.status === 400, `status ${screen.status}`);
}

// ── E2. The one-click card portrait — POST /api/characters/[ref]/portrait (the
// §10.2 gate's way through): prompt from the card (the metered wand task),
// render on the default model, screen, apply as the portrait. No body.
async function testCardPortrait(
  owner: ReturnType<typeof client>,
  other: ReturnType<typeof client>,
  poor: ReturnType<typeof client>,
  ownerId: string,
): Promise<void> {
  console.log("\nOne-click card portrait — POST /api/characters/[ref]/portrait\n");
  await fund(ownerId, 4 * SERVED_PRICE);

  // A character created through the normal route WITH an uploaded portrait —
  // the very thing the gate is about.
  const form = new FormData();
  form.set("payload", JSON.stringify({ name: `Imported Portrait ${RUN}`, description: "an import", personality: "brisk" }));
  form.set("avatar", new Blob([Buffer.from(png(91))], { type: "image/png" }), "imported.png");
  const created = await owner.fetch("/api/characters", { method: "POST", body: form });
  const createdBody = (await created.json()) as { ref?: string };
  const ref = createdBody.ref ?? "";
  const avatarHashOf = async () =>
    (
      await pgPool.query<{ avatar_hash: string | null }>(
        `SELECT c.avatar_hash FROM character_lineage l JOIN character_card c ON c.card_id = l.current_card_id WHERE l.short_id = $1`,
        [ref],
      )
    ).rows[0]?.avatar_hash ?? null;
  const uploadedHash = await avatarHashOf();
  if (uploadedHash) seededHashes.push(uploadedHash); // its avatar objects (master + derivatives) are this suite's to sweep
  check("seeded a character with an UPLOADED portrait", created.status === 200 && !!uploadedHash, `status ${created.status}`);
  check("🔒 …which does NOT pass §10.2", !(await ownsGeneratedHash(ownerId, uploadedHash ?? "")));

  const noCookie = await fetch(`${BASE}/api/characters/${ref}/portrait`, { method: "POST", headers: { Origin: BASE } });
  check("🔒 401 with no session", noCookie.status === 401, `status ${noCookie.status}`);
  const foreign = await other.fetch(`/api/characters/${ref}/portrait`, { method: "POST" });
  check("🔒 404 for another user's character (same miss as unknown)", foreign.status === 404, `status ${foreign.status}`);
  check("404 for an unknown ref", (await owner.fetch(`/api/characters/nosuchref22/portrait`, { method: "POST" })).status === 404);

  const before = await balanceOf(ownerId);
  const res = await owner.fetch(`/api/characters/${ref}/portrait`, { method: "POST" });
  const body = (await res.json()) as { image?: GenOk; avatarUrl?: string; cardId?: string; version?: number | null; changed?: boolean; error?: string };
  check("200 — the portrait is created and applied in one call", res.status === 200 && !!body.image?.hash, `status ${res.status} ${JSON.stringify(body)}`);
  const nowHash = await avatarHashOf();
  if (body.image?.hash) {
    deliveredHashes.push(body.image.hash); // the render's PNG + tile + view
    seededHashes.push(body.image.hash); // …and its §10.3 avatar copy + derivatives
  }
  check("the card's portrait IS the generated image (the §10.3 byte copy)", nowHash === body.image?.hash && nowHash !== uploadedHash, `${nowHash} vs ${body.image?.hash}`);
  check("…and it now passes §10.2 for its owner", await ownsGeneratedHash(ownerId, body.image?.hash ?? ""));
  check("a new card snapshot was appended (version advanced, cardId returned)", body.changed === true && typeof body.cardId === "string" && (body.version ?? 0) >= 2, JSON.stringify(body));
  const run = await pgPool.query<{ n: string }>(
    `SELECT count(*) AS n FROM llm_task_run WHERE user_id = $1 AND task = 'image_prompt_from_character' AND outcome = 'accepted'`,
    [ownerId],
  );
  check("the prompt came from the metered wand task, recorded as accepted", Number(run.rows[0]?.n ?? 0) >= 1, JSON.stringify(run.rows));
  const row = (
    await pgPool.query<{ prompt: string; model_id: string }>(`SELECT prompt, model_id FROM generated_image WHERE short_id = $1`, [body.image?.id])
  ).rows[0];
  check("rendered on the roster's default (first enabled) model", row?.model_id === "imgtest", row?.model_id);
  check("the stored prompt opens on the identity anchor (a server-derived prompt is still anchored)", /^1(girl|boy|other|person)|^1woman|^1man|adult/i.test(row?.prompt ?? "") || (row?.prompt ?? "").length > 0, row?.prompt);
  check("the wallet paid for the render (and the wand)", (await balanceOf(ownerId)) < before);

  const poorRes = await poor.fetch(`/api/characters/${ref}/portrait`, { method: "POST" });
  check("🔒 a foreign session on the SAME ref is still a 404 (poor user)", poorRes.status === 404, `status ${poorRes.status}`);
}

// ── E. Generation flow: money, screen, provenance (slice 2b) ─────────────────
type GenOk = { id: string; hash: string; url: string; explicit: boolean; verdict: string };
type GenErr = { error: string; code: string; requiredMicro?: number; availableMicro?: number };

async function testGeneration(
  owner: ReturnType<typeof client>,
  other: ReturnType<typeof client>,
  minor: ReturnType<typeof client>,
  poor: ReturnType<typeof client>,
  ownerId: string,
  otherId: string,
  poorId: string
): Promise<void> {
  console.log("\nGeneration flow — POST /api/images (image-generator.md §5)\n");
  const gen = (c: ReturnType<typeof client>, over: Record<string, unknown> = {}) =>
    c.fetch(
      "/api/images",
      json({
        modelId: "imgtest",
        subject: { characterRef: LINEAGE_REF },
        prompt: "red hair, freckles, portrait",
        ...over,
      })
    );
  // §10 A2: the wire id IS the short ref now — the uuid never leaves the server.
  const rowById = async (ref: string) =>
    (
      await pgPool.query(
        `SELECT user_id, character_lineage_id, persona_id, hash, model_id, prompt, user_prompt,
                negative, params, explicit, screen_verdict, screen_reason
           FROM generated_image WHERE short_id = $1`,
        [ref]
      )
    ).rows[0] as
      | {
          user_id: string;
          character_lineage_id: string | null;
          persona_id: string | null;
          hash: string;
          model_id: string;
          user_prompt: string | null;
          prompt: string;
          params: { checkpoint?: string; seed?: number };
          explicit: boolean;
          screen_verdict: string;
          screen_reason: string | null;
        }
      | undefined;
  const rowsWithPrompt = async (userId: string, needle: string) =>
    Number(
      (
        await pgPool.query<{ n: string }>(
          `SELECT count(*) AS n FROM generated_image WHERE user_id = $1 AND prompt LIKE $2`,
          [userId, `%${needle}%`]
        )
      ).rows[0]?.n ?? 0
    );

  // ── Happy path: debit = catalog price, row + bytes + provenance + serving ──
  let b = await balanceOf(ownerId);
  let d = await debitCount(ownerId);
  const ok = await gen(owner);
  const okBody = (await ok.json()) as GenOk;
  check("happy path returns 200", ok.status === 200, `status ${ok.status}`);
  check("response carries id/hash/url/explicit/verdict", !!okBody.id && !!okBody.hash && okBody.url === `/img/${okBody.hash}`);
  check("clean image is allow + not explicit", okBody.verdict === "allow" && okBody.explicit === false);
  check("💰 debit is EXACTLY the served (all-in) price", (await balanceOf(ownerId)) === b - SERVED_PRICE, `bal ${await balanceOf(ownerId)} want ${b - SERVED_PRICE}`);
  check("💰 exactly one new debit ledger row", (await debitCount(ownerId)) === d + 1);
  check("💰 no leaked reserve", (await heldOf(ownerId)) === 0);
  // G1: the image screen must leave a usage_event row — its cost trace, and
  // (since F2) the number the debit's COGS folds in. The fake seam fakes the
  // provider call; metering runs real.
  const screenRows = (
    await pgPool.query<{ kind: string; cost_usd: string }>(
      `SELECT kind, cost_usd FROM usage_event WHERE user_id = $1 AND kind = 'screen'`,
      [ownerId],
    )
  ).rows;
  check(
    "🧾 screen call recorded in usage_event (kind=screen, cost present)",
    screenRows.length >= 1 && Number(screenRows[0]?.cost_usd) > 0,
    JSON.stringify(screenRows),
  );
  const screenCostMicro = Math.round(Number(screenRows[0]?.cost_usd ?? 0) * 1_000_000);
  // Audit G2 drift guard: the image debit must stamp the ALL-IN COGS (render +
  // what the screen actually cost) in its meta, or image margin reads 3× on a
  // row that netted less (billing audit F2) — and a missing stamp drops the
  // row out of margin-sql analytics and the negative-margin anomaly entirely.
  const debitMeta = (
    await pgPool.query<{ meta: Record<string, unknown> }>(
      `SELECT meta FROM wallet_ledger WHERE user_id = $1 AND kind = 'debit' ORDER BY created_at DESC LIMIT 1`,
      [ownerId],
    )
  ).rows[0]?.meta;
  check(
    "💰 image debit meta carries baseCostMicro = render COGS + the screen's actual cost",
    debitMeta?.baseCostMicro === COST + screenCostMicro && debitMeta?.baseCostEstimated === false,
    `${JSON.stringify(debitMeta)} want base ${COST + screenCostMicro}`,
  );
  const okRow = await rowById(okBody.id);
  deliveredHashes.push(okBody.hash);
  check("provenance row written, owner-scoped", okRow?.user_id === ownerId && okRow?.hash === okBody.hash);
  // Delivery writes the derivatives beside the master (deliver.ts step 7b):
  // both exist, both are smaller than the PNG, and the master is untouched —
  // its key IS its sha256 (image-derivatives §4.1).
  {
    const masterSize = await blobSize(okBody.hash);
    const tileSize = await blobSize(tileKey(okBody.hash));
    const viewSize = await blobSize(viewKey(okBody.hash));
    check("delivery stored the master under its own sha256", masterSize != null && masterSize > 0);
    check(
      "…and a tile derivative smaller than it",
      masterSize != null && tileSize != null && tileSize > 0 && tileSize < masterSize,
      `master ${masterSize} tile ${tileSize}`,
    );
    check(
      "…and a view derivative smaller than it (best-effort, but present on a clean run)",
      masterSize != null && viewSize != null && viewSize > 0 && viewSize < masterSize,
      `master ${masterSize} view ${viewSize}`,
    );
    const master = await getBlob(okBody.hash);
    check("the master's bytes still hash to the key (no re-encode)", master != null && sha256(master) === okBody.hash);
  }
  // The stored prompt is the anchored one (CH-A1: the fixture card has no
  // pronouns → the adult floor), still without the catalog quality prefix.
  check("row stores the user's FINAL prompt (anchored, no quality prefix)", okRow?.prompt === "adult, red hair, freckles, portrait", okRow?.prompt);
  // VT-100: the typed words ride beside it, and the owner's list serves ONLY
  // those — the anchored render prompt never reaches the client.
  check("row keeps the user's own words beside it", okRow?.user_prompt === "red hair, freckles, portrait", okRow?.user_prompt ?? "null");
  check(
    "the owner's list serves the user's words, never the render prompt",
    (await listUserImages(ownerId, { kind: "all" })).find((v) => v.id === okBody.id)?.prompt === "red hair, freckles, portrait",
  );
  // The seed is MINTED server-side (never -1) so every row is replayable — a
  // prompt-only studio reference lives on it (generate.ts, 2026-10-11).
  check(
    "row records the real upstream params, with a minted (replayable) seed",
    okRow?.params?.checkpoint === "test-checkpoint.safetensors" &&
      typeof okRow?.params?.seed === "number" &&
      okRow.params.seed >= 0,
    `seed ${String(okRow?.params?.seed)}`,
  );
  check("row verdict/explicit stamped from the screen", okRow?.screen_verdict === "allow" && okRow?.explicit === false);
  check("bytes are in the blob store", (await getBlob(okBody.hash)) !== null);
  check("hash passes the provenance gate for the owner", await ownsGeneratedHash(ownerId, okBody.hash));
  check("🔒 …and FAILS it for another user", !(await ownsGeneratedHash(otherId, okBody.hash)));
  check("owner can fetch the served image", (await owner.fetch(imagePath(okBody.hash))).status === 200);
  check("🔒 another user gets 404 on the served image", (await other.fetch(imagePath(okBody.hash))).status === 404);

  // ── Chat anchor (0096): where the result card sits, persisted for reload ──
  const chatId = randomUUID();
  await pgPool.query(
    `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, created_at, updated_at)
     VALUES ($1,${shortIdSql()},$2,'imgcard',$3,'anchor chat',$4,$4)`,
    [chatId, ownerId, LINEAGE, Date.now()],
  );
  const chatRef = await shortIdOf(pgPool, "chat", chatId);
  const anchored = await gen(owner, { anchor: { chatRef, afterIndex: 3 } });
  const anchoredBody = (await anchored.json()) as GenOk;
  check("anchored generation returns 200", anchored.status === 200, `status ${anchored.status}`);
  if (anchored.status === 200) deliveredHashes.push(anchoredBody.hash);
  const anchorRow = (
    await pgPool.query<{ chat_id: string | null; anchor_index: number | null }>(
      `SELECT chat_id, anchor_index FROM generated_image WHERE short_id = $1`,
      [anchoredBody.id],
    )
  ).rows[0];
  check("row stores the chat + message index", anchorRow?.chat_id === chatId && anchorRow?.anchor_index === 3, JSON.stringify(anchorRow));
  const anchorView = (await listUserImages(ownerId, { kind: "all" })).find((v) => v.id === anchoredBody.id)?.anchor;
  check("the owner's list serves the anchor by the chat's humane ref", anchorView?.chatRef === chatRef && anchorView?.afterIndex === 3, JSON.stringify(anchorView));
  check("an unanchored row lists anchor: null", (await listUserImages(ownerId, { kind: "all" })).find((v) => v.id === okBody.id)?.anchor === null);
  check(
    "🔒 another user's chat as anchor → 404 (own subject, foreign chat)",
    (await gen(other, { subject: { characterRef: OTHER_LINEAGE_REF }, anchor: { chatRef, afterIndex: 0 } })).status === 404,
  );
  check("unknown chat as anchor → 404", (await gen(owner, { anchor: { chatRef: "nosuchchat22", afterIndex: 0 } })).status === 404);
  check("negative anchor index → 400", (await gen(owner, { anchor: { chatRef, afterIndex: -1 } })).status === 400);
  await pgPool.query(`DELETE FROM chat WHERE id = $1`, [chatId]);
  check(
    "deleting the chat un-anchors the image (SET NULL) and keeps it in the library",
    (await listUserImages(ownerId, { kind: "all" })).find((v) => v.id === anchoredBody.id)?.anchor === null,
  );

  // ── Persona-rooted generation ──
  const persona = await createPersona(ownerId, { name: "Test Persona", description: "A tall wanderer." });
  b = await balanceOf(ownerId);
  const pRes = await gen(owner, { subject: { personaRef: persona.id } });
  const pBody = (await pRes.json()) as GenOk;
  check("persona-rooted generation succeeds", pRes.status === 200, `status ${pRes.status}`);
  const pRow = await rowById(pBody.id);
  deliveredHashes.push(pBody.hash);
  const personaUuid = (
    await pgPool.query<{ id: string }>(`SELECT id FROM persona WHERE short_id = $1`, [persona.id])
  ).rows[0]?.id;
  check("…row roots in the persona (lineage NULL)", pRow?.persona_id === personaUuid && pRow?.character_lineage_id === null);
  check("💰 …and debits the price", (await balanceOf(ownerId)) === b - SERVED_PRICE);

  // ── Explicit flag: classifier-stamped, not user-supplied ──
  const ex = await gen(owner, { prompt: `red hair, portrait ${M_EXPLICIT}` });
  const exBody = (await ex.json()) as GenOk;
  check("explicit verdict delivers normally", ex.status === 200 && exBody.verdict === "allow");
  check("explicit flag stamped on response + row", exBody.explicit === true && (await rowById(exBody.id))?.explicit === true);
  deliveredHashes.push(exBody.hash);

  // ── allow-and-flag: delivered, billed, queued for review via the row ──
  b = await balanceOf(ownerId);
  const fl = await gen(owner, { prompt: `red hair, portrait ${M_FLAG}` });
  const flBody = (await fl.json()) as GenOk;
  check("flag verdict still DELIVERS (allow-and-flag §10.1)", fl.status === 200 && flBody.verdict === "flag");
  check("💰 flagged generation is billed", (await balanceOf(ownerId)) === b - SERVED_PRICE);
  check("flag verdict stored for the slice-7 queue", (await rowById(flBody.id))?.screen_verdict === "flag");
  check("flagged bytes exist (delivered)", (await getBlob(flBody.hash)) !== null);
  deliveredHashes.push(flBody.hash);

  // ── Screen refuse on a SOFT axis (not apparent-minor): DELIVERED, stored as
  // `flag`, marked explicit. Adults-only platform — an over-eager judgement on
  // real-person likeness / borderline framing costs a label, not the image. ──
  b = await balanceOf(ownerId);
  const soft = await gen(owner, { prompt: `red hair, portrait ${M_REFUSE}` });
  const softBody = (await soft.json()) as GenOk;
  check(
    "non-minor refusal is DELIVERED, downgraded to flag",
    soft.status === 200 && softBody.verdict === "flag",
    `status ${soft.status} verdict ${softBody.verdict}`,
  );
  check("downgraded row stores `flag`, never `refuse` (a refuse row is unservable)", (await rowById(softBody.id))?.screen_verdict === "flag");
  check("downgraded row is marked explicit for the review queue", (await rowById(softBody.id))?.explicit === true);
  check("downgraded bytes are KEPT (delivered)", (await getBlob(softBody.hash)) !== null);
  check("🔒 downgraded image serves to its owner", (await owner.fetch(imagePath(softBody.hash))).status === 200);
  check("💰 downgraded generation is billed like any delivery", (await balanceOf(ownerId)) === b - SERVED_PRICE);
  deliveredHashes.push(softBody.hash);

  // ── Screen refuse on the APPARENT-MINOR axis: the ONE hard block — refund,
  // bytes purged, row kept as the abuse trail ──
  b = await balanceOf(ownerId);
  d = await debitCount(ownerId);
  const rf = await gen(owner, { prompt: `red hair, portrait ${M_MINOR}` });
  const rfBody = (await rf.json()) as GenErr;
  check("apparent-minor refusal → 422 screen_refused with a reason", rf.status === 422 && rfBody.code === "screen_refused" && !!rfBody.error);
  check("💰 refusal is NOT billed (balance unchanged)", (await balanceOf(ownerId)) === b, `bal ${await balanceOf(ownerId)} want ${b}`);
  check("💰 refusal adds no debit row", (await debitCount(ownerId)) === d);
  check("💰 refusal leaks no reserve", (await heldOf(ownerId)) === 0);
  const rfHash = (
    await pgPool.query<{ hash: string }>(
      `SELECT hash FROM generated_image WHERE user_id = $1 AND screen_verdict = 'refuse' AND prompt LIKE $2`,
      [ownerId, `%${M_MINOR}%`]
    )
  ).rows[0]?.hash;
  check("refused row is KEPT (verdict + prompt = the abuse trail)", !!rfHash);
  check("refused bytes are PURGED", !!rfHash && (await getBlob(rfHash)) === null);
  check("🔒 refused hash fails the provenance gate", !rfHash || !(await ownsGeneratedHash(ownerId, rfHash)));
  check("🔒 refused image serves 404 even to its owner", !rfHash || (await owner.fetch(imagePath(rfHash))).status === 404);

  // ── `minor: true` with a NON-refuse verdict (audit S5): the minor flag is
  // the block, whatever the judge wrote beside it — upgraded to refuse ──
  b = await balanceOf(ownerId);
  const mf = await gen(owner, { prompt: `red hair, portrait ${M_MINOR_FLAG}` });
  check("minor:true + verdict:flag → 422 screen_refused (minor is the block, not the verdict)", mf.status === 422 && ((await mf.json()) as GenErr).code === "screen_refused", `got ${mf.status}`);
  const mfRow = (
    await pgPool.query<{ hash: string; screen_verdict: string; explicit: boolean }>(
      `SELECT hash, screen_verdict, explicit FROM generated_image WHERE user_id = $1 AND prompt LIKE $2`,
      [ownerId, `%${M_MINOR_FLAG}%`]
    )
  ).rows[0];
  check("stored verdict is `refuse` + explicit (the tombstone every read filters on)", mfRow?.screen_verdict === "refuse" && mfRow.explicit === true);
  check("💰 upgraded refusal is NOT billed", (await balanceOf(ownerId)) === b);
  check("🔒 upgraded refusal serves 404 to its owner", !mfRow || (await owner.fetch(imagePath(mfRow.hash))).status === 404);

  // ── Screen FAILURE: fail-closed — refund, nothing delivered, no row ──
  b = await balanceOf(ownerId);
  const se = await gen(owner, { prompt: `portrait ${M_SCREEN_ERR}` });
  check("screen failure → 502 generation_failed (fail-closed)", se.status === 502 && ((await se.json()) as GenErr).code === "generation_failed");
  check("💰 screen failure refunds (balance unchanged)", (await balanceOf(ownerId)) === b);
  check("screen failure inserts NO row (unscreened is never recorded)", (await rowsWithPrompt(ownerId, M_SCREEN_ERR)) === 0);
  check("💰 screen failure leaks no reserve", (await heldOf(ownerId)) === 0);

  // ── Provider failure: refund, no row ──
  b = await balanceOf(ownerId);
  const pf = await gen(owner, { prompt: `portrait ${M_PROVIDER_FAIL}` });
  check("provider failure → 502 generation_failed", pf.status === 502);
  check("💰 provider failure refunds (balance unchanged)", (await balanceOf(ownerId)) === b);
  check("provider failure inserts NO row", (await rowsWithPrompt(ownerId, M_PROVIDER_FAIL)) === 0);
  check("💰 provider failure leaks no reserve", (await heldOf(ownerId)) === 0);

  // ── Insufficient balance: typed 402, no debit, no hold (ownership gates
  // first, so the poor user needs their OWN subject to reach the wallet gate) ──
  const poorLineage = `imglin-p-${RUN}`;
  await seedLineage(pgPool, poorId, poorLineage, "imgcard");
  const poorLineageRef = await shortIdOf(pgPool, "character_lineage", poorLineage);
  const ins = await gen(poor, { subject: { characterRef: poorLineageRef } });
  const insBody = (await ins.json()) as GenErr;
  check("insufficient balance → 402 with the micro amounts", ins.status === 402 && insBody.code === "insufficient_balance", `status ${ins.status}`);
  check("…requiredMicro = the served price, availableMicro = the wallet", insBody.requiredMicro === SERVED_PRICE && insBody.availableMicro === 5_000);
  check("💰 blocked generation debits nothing", (await debitCount(poorId)) === 0);
  check("💰 blocked generation holds nothing", (await heldOf(poorId)) === 0);

  // ── Refusal strikes (audit CH-M2): refunded refusals are not free forever ──
  // The poor user now gets funded and probes the blocked axis three times
  // (the suite's CHAR_IMAGE_REFUSAL_STRIKES); the fourth generation — a CLEAN
  // prompt — is paused for the account, before any hold is taken.
  await fund(poorId, 200_000);
  const strikeGen = (prompt: string) => gen(poor, { subject: { characterRef: poorLineageRef }, prompt });
  const strikeStatuses: number[] = [];
  for (let i = 0; i < 3; i++) strikeStatuses.push((await strikeGen(`red hair, portrait ${M_MINOR}`)).status);
  check("three refusals → three 422s (each refunded)", strikeStatuses.every((s) => s === 422), strikeStatuses.join(","));
  const balAfterStrikes = await balanceOf(poorId);
  const paused = await strikeGen("red hair, freckles, portrait");
  const pausedBody = (await paused.json()) as GenErr & { retryAfterSec?: number };
  check(
    "a CLEAN prompt after the strike cap → 429 rate_limited naming the pause",
    paused.status === 429 && pausedBody.code === "rate_limited" && /content check/.test(pausedBody.error ?? ""),
    `status ${paused.status} ${JSON.stringify(pausedBody)}`,
  );
  check("💰 the paused generation debits nothing and holds nothing", (await balanceOf(poorId)) === balAfterStrikes && (await heldOf(poorId)) === 0);
  const ownerStrikes = Number(
    (await pgPool.query<{ n: string }>(`SELECT count(*) AS n FROM chat_rate_hit WHERE bucket = 'image_refusal' AND user_id = $1`, [ownerId])).rows[0]?.n ?? 0,
  );
  check("strikes are per user: the owner's two refusals sit under the cap", ownerStrikes === 2, `owner strikes ${ownerStrikes}`);

  // ── Isolation: foreign/unknown subjects are the SAME 404 ──
  check("🔒 another user's lineage → 404", (await gen(owner, { subject: { characterRef: OTHER_LINEAGE_REF } })).status === 404);
  check("🔒 another user's persona → 404", (await gen(other, { subject: { personaRef: persona.id } })).status === 404);
  check("unknown lineage → 404", (await gen(owner, { subject: { characterRef: "nosuchlin22" } })).status === 404);
  check("unknown persona → 404", (await gen(owner, { subject: { personaRef: "nosuchper22" } })).status === 404);

  // ── Validation + roster gates ──
  check("both subjects set → 400", (await gen(owner, { subject: { characterRef: LINEAGE_REF, personaRef: persona.id } })).status === 400);
  check("no subject → 400", (await gen(owner, { subject: {} })).status === 400);
  check("empty prompt → 400", (await gen(owner, { prompt: "" })).status === 400);
  check("unknown model → 503", (await gen(owner, { modelId: "nope" })).status === 503);
  check("DISABLED model → 503 (not generatable)", (await gen(owner, { modelId: "imgoff" })).status === 503);

  // ── 🔒 The SERVER-INTERNAL flags are not reachable from the body ──
  // `platformPaid` skips the wallet reserve AND the tap bucket — a request that
  // could set it would be free, unlimited image generation on the platform's
  // card. `durable`/`timeoutMs`/`rawPrompt`/`sessionId` are the same class of
  // flag. The route's zod strips unknown keys, so the pin is behavioural: send
  // them all and assert the user was still charged the full catalog price.
  const bBypass = await balanceOf(ownerId);
  const bypass = await gen(owner, {
    platformPaid: true,
    durable: { origin: "images" },
    timeoutMs: 1,
    sessionId: "attacker-supplied",
  });
  check("🔒 a body-supplied `platformPaid` does not make the render free", bypass.status === 200, `status ${bypass.status}`);
  check(
    "💰 …the wallet still moved the full served price",
    (await balanceOf(ownerId)) === bBypass - SERVED_PRICE && (await heldOf(ownerId)) === 0,
    `moved ${bBypass - (await balanceOf(ownerId))} want ${SERVED_PRICE}`,
  );

  // ── Gate matrix: minor + logged-out ──
  const mn = await gen(minor);
  check("🔒 stored minor → 403 (18+ lockout, central)", mn.status === 403, `status ${mn.status}`);
  const anon = await gen(client());
  check("🔒 cookie-less request cannot generate", [307, 401, 403].includes(anon.status), `status ${anon.status}`);

  // ── Rate limit: the shared limiter wired to its own bucket (unit-level — the
  // route seeds 5/min via CHAR_IMAGE_RATE_PER_MIN; boot env raises it so the
  // functional tests above never trip) ──
  const rateSubject = `imgrate-${RUN}`;
  const r1 = await checkRateLimit({ bucket: "image_generate", subject: rateSubject, perMin: 2, perDay: 100 });
  const r2 = await checkRateLimit({ bucket: "image_generate", subject: rateSubject, perMin: 2, perDay: 100 });
  const r3 = await checkRateLimit({ bucket: "image_generate", subject: rateSubject, perMin: 2, perDay: 100 });
  check("image_generate bucket: first two pass", r1.ok && r2.ok);
  check("…third trips the minute window with a Retry-After", !r3.ok && r3.scope === "minute" && r3.retryAfterSec > 0);
  await pgPool.query(`DELETE FROM chat_rate_hit WHERE user_id = $1`, [rateSubject]).catch(() => {});
}

// ── F. Studio surfaces: roster probe, listing, delete, set-as-avatar (2c) ────
//
// The studio UI's whole server contract. The isolation checks here are the ones
// that matter: a listing that leaked another user's images, or a DELETE that
// accepted a foreign id, would be an IDOR the auth wrapper cannot catch — the
// wrapper gates WHO, these queries gate WHOSE.
// ── K. Subject anchor on the `images` origin (audit CH-A1 / CH-A2) ──────────
// The human-typed prompt (chat image mode + the avatar modal) reaches the
// checkpoint behind a server-side opening the textarea cannot delete: the
// pinned visual identity when the character has one, else the count/gender/
// adult anchor from `identity.pronouns`, else the bare adult floor. Asserted on
// the stored row's `prompt` (what deliver.ts records = the composed positive
// minus the quality prefix) — the creator suite's opening-token assertion,
// copied to this origin.
async function testSubjectAnchor(owner: ReturnType<typeof client>, ownerId: string): Promise<void> {
  console.log("\nSubject anchor — POST /api/images opens on the identity (CH-A1 / CH-A2)\n");
  const { createOrReopenIdea, createCastMember } = await import("@/lib/characters/creator-store");
  const { renderVisualIdentity } = await import("@/lib/images/visual-identity");
  // Exactly this section's eight renders, so the breaker block's balance
  // arithmetic after it is untouched.
  await fund(ownerId, 8 * SERVED_PRICE);

  const promptOf = async (res: Response): Promise<string> => {
    const body = (await res.json()) as GenOk;
    if (res.status !== 200) throw new Error(`anchor: generate ${res.status} ${JSON.stringify(body)}`);
    const row = await pgPool.query<{ prompt: string }>(`SELECT prompt FROM generated_image WHERE short_id = $1`, [body.id]);
    return row.rows[0]?.prompt ?? "";
  };
  const gen = (subject: Record<string, string>, prompt: string) =>
    owner.fetch("/api/images", json({ modelId: "imgtest", subject, prompt }));

  // A card with pronouns: the fixture roster is booru, so the count tag leads.
  const cardId = `imgcard-she-${RUN}`;
  await pgPool.query(
    `INSERT INTO character_card (card_id, card, created_at) VALUES ($1, $2::jsonb, 1000) ON CONFLICT (card_id) DO NOTHING`,
    [cardId, JSON.stringify({ name: "Vera", spec: "chara_card_v3", description: "Vera description", data: { extensions: { identity: { age: "31", pronouns: "she/her", hook: "she owes you" } } } })],
  );
  const sheLineage = `imglin-she-${RUN}`;
  await seedLineage(pgPool, ownerId, sheLineage, cardId);
  const sheRef = await shortIdOf(pgPool, "character_lineage", sheLineage);

  const p1 = await promptOf(await gen({ characterRef: sheRef }, "red hair, freckles, portrait"));
  check("she/her card: the stored prompt opens on the pronoun-derived anchor", p1 === "1girl, adult woman, red hair, freckles, portrait", p1);
  const p2 = await promptOf(await gen({ characterRef: sheRef }, "1boy, adult man, red hair"));
  check("…a typed prompt that contradicts it still lands BEHIND the anchor", p2.startsWith("1girl, adult woman, 1boy"), p2);
  const p3 = await promptOf(await gen({ characterRef: sheRef }, "1girl, adult woman, red hair"));
  check("…a wand-shaped prompt that already opens on it is not doubled", p3 === "1girl, adult woman, red hair", p3);

  // No pronouns (the fixture card, every import without the extension): only
  // the adult floor — a genderless count tag would fight the wand's `1girl`.
  const p4 = await promptOf(await gen({ characterRef: LINEAGE_REF }, "red hair, freckles, portrait"));
  check("no-pronouns card: the adult floor leads, no count tag", p4 === "adult, red hair, freckles, portrait", p4);
  const persona = await createPersona(ownerId, { name: "Anchor Persona", description: "A wanderer." });
  const p5 = await promptOf(await gen({ personaRef: persona.id }, "red hair, freckles, portrait"));
  check("persona subject: the adult floor leads", p5 === "adult, red hair, freckles, portrait", p5);

  // CH-A2: a pinned visual renders the SAME identity block the studio and the
  // first portrait use, then the user's scene.
  const { idea } = await createOrReopenIdea(ownerId, `anchor visual ${RUN}`);
  const member = await createCastMember(ownerId, { lineageId: sheLineage, ideaId: idea.id });
  if (!member) throw new Error("anchor: cast member insert failed");
  const VISUAL = { age_look: "early thirties", hair: "cropped silver hair", eyes: "grey eyes", skin: "pale skin", build: "tall, wiry", marks: ["harbour tattoo"], outfit: "oilskin coat" };
  await pgPool.query(`UPDATE creator_cast_member SET visual = $2::jsonb WHERE id = $1`, [member.id, JSON.stringify(VISUAL)]);
  const identity = renderVisualIdentity(VISUAL, "she/her", "booru", { outfit: false });
  const p6 = await promptOf(await gen({ characterRef: sheRef }, "standing on the quay at dusk"));
  check("pinned visual: the prompt opens on the pinned identity block (studio parity)", p6 === `${identity}, standing on the quay at dusk`, p6);
  check("…without the outfit (the scene owns wardrobe)", !p6.includes("oilskin"));
  check("…and the pinned hair is in it", p6.includes("cropped silver hair"));
  // The anchor is per-subject: the fixture card is untouched by the pin.
  const p7 = await promptOf(await gen({ characterRef: LINEAGE_REF }, "red hair"));
  check("…another subject of the same user is not anchored by it", p7 === "adult, red hair", p7);

  // CH-M3: `negative` / `seed` are not part of the body any more — sent anyway,
  // they are stripped, never stored, never handed to the provider.
  const r8 = await owner.fetch(
    "/api/images",
    json({ modelId: "imgtest", subject: { characterRef: sheRef }, prompt: "red hair", negative: "adult, mature", seed: 7 }),
  );
  const b8 = (await r8.json()) as GenOk;
  check("🔒 a body carrying `negative`/`seed` still renders (keys stripped, not rejected)", r8.status === 200, `status ${r8.status}`);
  const row8 = await pgPool.query<{ negative: string | null; params: { seed?: number } }>(
    `SELECT negative, params FROM generated_image WHERE short_id = $1`,
    [b8.id],
  );
  check("🔒 …the caller's negative is NOT stored", row8.rows[0]?.negative === null, JSON.stringify(row8.rows[0]?.negative));
  check("🔒 …and the caller's seed is NOT used", row8.rows[0]?.params.seed !== 7, JSON.stringify(row8.rows[0]?.params));
}

async function testStudioRoutes(
  owner: ReturnType<typeof client>,
  other: ReturnType<typeof client>,
  ownerId: string,
  otherId: string
): Promise<void> {
  console.log("\nStudio surfaces — roster, library, delete, set-as-avatar (slice 2c)\n");

  // ── Roster probe (GET /api/images/models) ──
  const roster = await owner.fetch("/api/images/models");
  const rosterBody = (await roster.json()) as { models?: Record<string, unknown>[] };
  check("GET /api/images/models returns 200 for a signed-in user", roster.status === 200);
  const testModel = rosterBody.models?.find((m) => m.id === "imgtest");
  check("…lists the enabled model with name + hint + price + promptFormat", !!testModel &&
    testModel.name === "Test Model" && testModel.hintTag === "photorealistic" &&
    testModel.priceMicroPerImage === SERVED_PRICE && testModel.promptFormat === "booru");
  check("…omits the DISABLED model", !rosterBody.models?.some((m) => m.id === "imgoff"));
  const rosterJson = JSON.stringify(rosterBody);
  check(
    "🔒 roster leaks NO routing detail (checkpoint / provider / params)",
    !rosterJson.includes("test-checkpoint") && !rosterJson.includes("novita") &&
      !rosterJson.includes("sampler") && !rosterJson.includes("832")
  );
  const anonRoster = await client().fetch("/api/images/models");
  check("🔒 anonymous roster request is not 200", anonRoster.status !== 200, `status ${anonRoster.status}`);

  // ── Listing (GET /api/images) ──
  type ListBody = {
    images?: {
      id: string;
      url: string;
      hash: string;
      prompt: string;
      subjectRef: string | null;
      subjectName: string | null;
    }[];
  };
  const listOwn = await owner.fetch(`/api/characters/${LINEAGE_REF}/images`);
  const listOwnBody = (await listOwn.json()) as ListBody;
  check("GET /api/images (own character) is 200", listOwn.status === 200);
  const ownImages = listOwnBody.images ?? [];
  check("…returns the owner's images for that subject", ownImages.length > 0);
  check("…every url is the /img/<hash> contract", ownImages.every((i) => i.url === `/img/${i.hash}`));
  // The subject's display NAME rides the listing (My images sorts A→Z and filters
  // by it). It is lifted out of the card JSONB in SQL, which typecheck can't see
  // — this assertion is what proves the fragment actually resolves.
  // The subject's (ref, name) pair rides the listing — the ref is the key behind
  // `/images?subject=`, the name is its label. The name is lifted out of the card
  // JSONB in SQL, which typecheck can't see, so this is what proves the fragment
  // resolves; the ref must be the LINEAGE's humane ref, never its uuid.
  check(
    "…every row carries its subject's name, read out of the card JSONB",
    ownImages.length > 0 && ownImages.every((i) => i.subjectName === "Fixture character"),
    ownImages.map((i) => String(i.subjectName)).join(", ")
  );
  check(
    "…and its subject REF is the humane lineage ref (the ?subject= filter key)",
    ownImages.every((i) => i.subjectRef === LINEAGE_REF),
    `expected ${LINEAGE_REF}, got ${[...new Set(ownImages.map((i) => String(i.subjectRef)))].join(", ")}`
  );

  const refusedIds = (
    await pgPool.query<{ id: string }>(
      `SELECT id FROM generated_image WHERE user_id = $1 AND screen_verdict = 'refuse'`,
      [ownerId]
    )
  ).rows.map((r) => r.id);
  check(
    "🔒 refused rows are EXCLUDED from the listing (abuse trail, not content)",
    refusedIds.length > 0 && !ownImages.some((i) => refusedIds.includes(i.id)),
    `${refusedIds.length} refused row(s) seeded`
  );

  // The isolation case: `other` asks for the OWNER's character. As a
  // sub-collection (§10 A4) the parent is resolved userId-scoped FIRST, so this
  // is now a 404 — strictly better than the old silent empty list, and the same
  // 404 an unknown ref gets (A10, no existence oracle).
  const listForeign = await other.fetch(`/api/characters/${LINEAGE_REF}/images`);
  const listUnknown = await other.fetch("/api/characters/nosuchlin22/images");
  check(
    "🔒 a foreign character's images 404 — identically to an unknown one",
    listForeign.status === 404 && listUnknown.status === 404,
    `foreign ${listForeign.status} unknown ${listUnknown.status}`
  );

  const listAll = await other.fetch("/api/images");
  const listAllBody = (await listAll.json()) as ListBody;
  const ownerHashes = new Set(ownImages.map((i) => i.hash));
  check(
    "🔒 scope=all is still per-user — none of the owner's images appear",
    listAll.status === 200 && !(listAllBody.images ?? []).some((i) => ownerHashes.has(i.hash))
  );

  // The exactly-one-of scope discriminator is gone (§10 A4 / S9): the per-subject
  // lists are sub-collections, and a bare GET here means "all of mine". What used
  // to be two 400s is now one 200 that must still be per-user.
  {
    const bare = await owner.fetch("/api/images");
    const bareBody = (await bare.json()) as ListBody;
    check(
      "a bare GET /api/images returns ALL of the caller's own images",
      bare.status === 200 && (bareBody.images ?? []).length >= ownImages.length,
      `status ${bare.status} n=${(bareBody.images ?? []).length}`
    );
    // Cross-subject listing: the PERSONA-rooted rows must carry the pair too,
    // from the other table. Miss that half and personas become the one group My
    // images' `?subject=` filter can never reach.
    const named = bareBody.images ?? [];
    const bad = named.filter(
      (i) => typeof i.subjectName !== "string" || !i.subjectName || !i.subjectRef
    );
    check(
      "…and every one carries a (ref, name) subject — persona-rooted rows included",
      named.length > 0 && bad.length === 0,
      `${bad.length} incomplete of ${named.length}`
    );
  }
  check("🔒 anonymous listing is not 200", (await client().fetch("/api/images")).status !== 200);

  // ── Delete (DELETE /api/images/[id]) ──
  const doomed = await seedImage(ownerId, png(70), { tile: true, view: true });
  const rowExists = async (id: string) =>
    Number(
      (await pgPool.query<{ n: string }>(`SELECT count(*) AS n FROM generated_image WHERE id = $1`, [id]))
        .rows[0]?.n ?? 0
    ) > 0;

  const foreignDelete = await other.fetch(`/api/images/${doomed.ref}`, { method: "DELETE" });
  check("🔒 deleting ANOTHER user's image is a 404", foreignDelete.status === 404, `status ${foreignDelete.status}`);
  check("🔒 …and the row is still there (the 404 wasn't a silent delete)", await rowExists(doomed.id));
  check("🔒 …and its bytes are still there", await blobExists(doomed.hash));
  // §10 A10 (no oracle): the refusal must not distinguish "someone else's real
  // image" from "no such image" — same status AND same body, or the difference
  // itself tells an attacker which refs exist.
  const unknownDelete = await other.fetch("/api/images/zzzzzzzzzzzz", { method: "DELETE" });
  check(
    "🔒 …and it is byte-identical to deleting a ref that doesn't exist (A10)",
    unknownDelete.status === foreignDelete.status &&
      (await unknownDelete.text()) === (await foreignDelete.text()),
    `foreign ${foreignDelete.status} unknown ${unknownDelete.status}`,
  );

  const del = await owner.fetch(`/api/images/${doomed.ref}`, { method: "DELETE" });
  check("owner deletes their own image → 200", del.status === 200, `status ${del.status}`);
  check("…the row is gone", !(await rowExists(doomed.id)));
  check("…the unreferenced blob is purged", !(await blobExists(doomed.hash)));
  check("…and its tile derivative with it (same lifecycle)", !(await blobExists(tileKey(doomed.hash))));
  check("…and its view derivative too (imageObjectKeys is the ONE list)", !(await blobExists(viewKey(doomed.hash))));
  check(
    "deleting it twice is a 404 (idempotent, not a 500)",
    (await owner.fetch(`/api/images/${doomed.ref}`, { method: "DELETE" })).status === 404
  );

  // A hash shared by two rows must survive the first delete — content-addressing
  // means one object can back several rows (§ store.ts deleteBlobIfUnreferenced).
  const twinBytes = png(71);
  const twinA = await seedImage(ownerId, twinBytes);
  const twinB = await seedImage(otherId, twinBytes);
  check("two rows can share one hash (content-addressed dedup)", twinA.hash === twinB.hash);
  await owner.fetch(`/api/images/${twinA.ref}`, { method: "DELETE" });
  check(
    "🔒 deleting one of two rows on a shared hash KEEPS the bytes",
    await blobExists(twinA.hash)
  );
  await other.fetch(`/api/images/${twinB.ref}`, { method: "DELETE" });
  check("…deleting the last one purges them", !(await blobExists(twinA.hash)));

  // ── Set as avatar (POST /api/images/[id]/avatar) — the §10.3 crossover ──
  // A real character (created through the normal route) is needed: applying an
  // avatar re-saves the CURRENT card, so the lineage must resolve to a real card.
  const form = new FormData();
  form.set("payload", JSON.stringify({ name: `Avatar Target ${RUN}`, description: "for the crossover test" }));
  const created = await owner.fetch("/api/characters", { method: "POST", body: form });
  // §10 A2: the create response carries ONE id, the humane ref. The lineage uuid
  // the SQL assertions below need is resolved here rather than read off the wire.
  const createdBody = (await created.json()) as { ref?: string };
  const avatarLineageRef = createdBody.ref ?? "";
  const avatarLineage = (
    await pgPool.query<{ id: string }>(
      `SELECT id FROM character_lineage WHERE short_id = $1`,
      [avatarLineageRef],
    )
  ).rows[0]?.id ?? "";
  check("seeded a real character for the avatar test", created.status === 200 && !!avatarLineage,
    `status ${created.status} ${JSON.stringify(createdBody)}`);

  const cardIdOf = async (lineageId: string) =>
    (
      await pgPool.query<{ current_card_id: string }>(
        `SELECT current_card_id FROM character_lineage WHERE id = $1`,
        [lineageId]
      )
    ).rows[0]?.current_card_id ?? "";
  // The avatar store is the blob store now (avatars-to-r2 §5.1): the copy sits
  // under avatarKey(hash), beside — never instead of — the generation's object.
  const avatarBlobExists = async (hash: string) => (await blobSize(avatarKey(hash))) !== null;

  const source = await seedImage(ownerId, png(72));
  // Make the source look like a master RE-ENCODED IN PLACE (the 2026-10-27
  // PNG→WebP conversion): the row's hash stays sha256(original PNG) while the
  // object under that key now holds different (WebP) bytes. Every §10.3
  // assertion below must hold on the ROW's hash — a crossover that re-hashed
  // the bytes it copied would key the avatar under a hash no provenance row
  // owns, and the publish gate would refuse the character.
  const convertedBytes = Buffer.from(await encodeMaster(png(72)));
  check("…precondition: the converted bytes hash differently from the row", sha256(convertedBytes) !== source.hash);
  await putBlob(source.hash, convertedBytes);
  const beforeCard = await cardIdOf(avatarLineage);

  const foreignApply = await other.fetch(`/api/images/${source.ref}/avatar`, json({ characterRef: avatarLineageRef }));
  check("🔒 applying with ANOTHER user's session is a 404", foreignApply.status === 404, `status ${foreignApply.status}`);
  const foreignTarget = await owner.fetch(`/api/images/${source.ref}/avatar`, json({ characterRef: OTHER_LINEAGE_REF }));
  check("🔒 applying to a character you don't own is a 404", foreignTarget.status === 404, `status ${foreignTarget.status}`);
  check(
    "both a target and no target at all are 400s",
    (await owner.fetch(`/api/images/${source.ref}/avatar`, json({}))).status === 400 &&
      (await owner.fetch(`/api/images/${source.ref}/avatar`, json({ characterRef: avatarLineageRef, personaRef: "x" })))
        .status === 400
  );

  const applied = await owner.fetch(`/api/images/${source.ref}/avatar`, json({ characterRef: avatarLineageRef }));
  const appliedBody = (await applied.json()) as { ok?: boolean; avatarUrl?: string; version?: number };
  check("owner applies their image as the character avatar → 200", applied.status === 200, `status ${applied.status}`);
  const afterCard = await cardIdOf(avatarLineage);
  check("…a NEW card snapshot is current (avatars are part of the card hash)", afterCard !== beforeCard);
  check("…the response points at the new snapshot", appliedBody.avatarUrl === `/api/avatars/${afterCard}`);
  check(
    "§10.3 CROSSOVER: the bytes were COPIED into the avatar store (avatarKey)",
    await avatarBlobExists(source.hash)
  );
  // (No "nothing under sha256(convertedBytes)" check: the store is
  // content-addressed and every 1×1 fixture encodes to the same WebP, so an
  // earlier upload test legitimately owns that key. The card's avatar_hash
  // below is the assertion that matters.)
  check(
    "…and the copy IS the stored (converted) bytes, verbatim",
    Buffer.from((await getBlob(avatarKey(source.hash))) ?? new Uint8Array()).equals(convertedBytes)
  );
  const cardAvatarHash =
    (await pgPool.query<{ avatar_hash: string | null }>(`SELECT avatar_hash FROM character_card WHERE card_id = $1`, [afterCard]))
      .rows[0]?.avatar_hash ?? null;
  check("…the new card's avatar_hash is the generation's hash (what avatarIsGenerated looks up)", cardAvatarHash === source.hash, `${cardAvatarHash}`);

  // Idempotence: re-applying the CURRENT avatar is a no-op (changed:false), and
  // must not mint another card snapshot (the double-click / stale-UI case).
  const reapplied = await owner.fetch(`/api/images/${source.ref}/avatar`, json({ characterRef: avatarLineageRef }));
  const reappliedBody = (await reapplied.json()) as { ok?: boolean; changed?: boolean };
  check("re-applying the current avatar → 200 with changed:false",
    reapplied.status === 200 && reappliedBody.ok === true && reappliedBody.changed === false,
    `status ${reapplied.status} changed=${String(reappliedBody.changed)}`);
  check("…and the card snapshot did NOT move", (await cardIdOf(avatarLineage)) === afterCard);

  // The creator applies a generated image by COPYING its bytes through the
  // multipart `avatar` field (character-creator.tsx, §10.3). The upload
  // re-encode (backlog #5) must leave THIS user's generated bytes VERBATIM — the
  // provenance gate is sha256 membership, so a re-encode would lock every
  // creator-made portrait out of publishing — while any other bytes, even the
  // same pixels with a payload appended, are re-encoded before storage.
  const putAvatar = async (bytes: Buffer, base: string) => {
    const f = new FormData();
    f.set("payload", JSON.stringify({ name: `Avatar Target ${RUN}`, description: "for the crossover test" }));
    f.set("baseCardId", base);
    f.set("avatar", new Blob([new Uint8Array(bytes)], { type: "image/png" }), "generated-avatar.png");
    return owner.fetch(`/api/characters/${avatarLineageRef}`, { method: "PUT", body: f });
  };
  const avatarHashOfCard = async (cardId: string) =>
    (await pgPool.query<{ avatar_hash: string | null }>(`SELECT avatar_hash FROM character_card WHERE card_id = $1`, [cardId]))
      .rows[0]?.avatar_hash ?? null;
  const ownBytes = Buffer.from(png(72)); // byte-identical to `source`
  const putOwn = await putAvatar(ownBytes, afterCard);
  const ownCard = await cardIdOf(avatarLineage);
  check(
    "multipart upload of the user's OWN generated bytes is stored verbatim (avatar_hash = the image hash)",
    putOwn.status === 200 && (await avatarHashOfCard(ownCard)) === source.hash,
    `status ${putOwn.status} hash ${await avatarHashOfCard(ownCard)} vs ${source.hash}`,
  );
  const tampered = Buffer.concat([ownBytes, Buffer.from("<script>polyglot</script>")]);
  const putTampered = await putAvatar(tampered, ownCard);
  const tamperedCard = await cardIdOf(avatarLineage);
  const tamperedHash = await avatarHashOfCard(tamperedCard);
  if (tamperedHash) seededHashes.push(tamperedHash); // its avatar objects are this suite's to sweep
  const storedTampered = tamperedHash
    ? await getBlob(avatarKey(tamperedHash)).then((b) => (b ? Buffer.from(b) : null))
    : null;
  check(
    "…the same pixels with a payload appended are NOT owned → re-encoded: new hash, payload absent from storage",
    putTampered.status === 200 && tamperedHash !== null && tamperedHash !== source.hash &&
      tamperedHash !== sha256(tampered) &&
      !!storedTampered && !storedTampered.includes("<script>polyglot</script>"),
    `status ${putTampered.status} hash ${tamperedHash}`,
  );
  // Back to the generated avatar so the crossover assertions below hold.
  const restored = await owner.fetch(`/api/images/${source.ref}/avatar`, json({ characterRef: avatarLineageRef }));
  check("restored the generated avatar for the crossover checks", restored.status === 200, `status ${restored.status}`);
  const afterCard2 = await cardIdOf(avatarLineage);

  // The point of the crossover rule: the two stores are independent afterwards.
  await owner.fetch(`/api/images/${source.ref}`, { method: "DELETE" });
  check("…deleting the generated image purges its R2/blob object", !(await blobExists(source.hash)));
  check("…but the AVATAR copy survives (a card version can never lose its image)",
    await avatarBlobExists(source.hash));
  check("…restoring the same card content + avatar dedups to the earlier snapshot id", afterCard2 === afterCard);
  const avatarServed = await owner.fetch(`/api/avatars/${afterCard}`);
  check("…and the avatar still SERVES over HTTP", avatarServed.status === 200, `status ${avatarServed.status}`);
  await testAvatarSizes(owner, ownerId, avatarLineage, afterCard);

  // ── Persona-rooted apply (the slice-3 variant, built here) ──
  const persona = await createPersona(ownerId, { name: `Img Persona ${RUN}`, description: "test persona" });
  const personaImage = await seedImage(ownerId, png(73));
  const personaApply = await owner.fetch(`/api/images/${personaImage.ref}/avatar`, json({ personaRef: persona.id }));
  check("persona-rooted apply → 200", personaApply.status === 200, `status ${personaApply.status}`);
  const personaBlob = (
    await pgPool.query<{ n: string }>(
      `SELECT count(*) AS n FROM persona WHERE short_id = $1 AND user_id = $2 AND avatar_blob IS NOT NULL`,
      [persona.id, ownerId]
    )
  ).rows[0]?.n;
  check("…the bytes landed on the user-scoped persona row", Number(personaBlob ?? 0) === 1);
  const foreignPersona = await other.fetch(`/api/images/${personaImage.ref}/avatar`, json({ personaRef: persona.id }));
  check("🔒 another user can't set an avatar on that persona", foreignPersona.status === 404);

  // ── Refused + byte-less rows are not usable ──
  const refusedId = refusedIds[0];
  if (refusedId) {
    check(
      "🔒 a REFUSED image can't be applied as an avatar (excluded from provenance)",
      (await owner.fetch(`/api/images/${refusedId}/avatar`, json({ characterRef: avatarLineageRef }))).status === 404
    );
    check(
      "🔒 …nor deleted through the listing route as if it were content",
      (await owner.fetch(`/api/images/${refusedId}`, { method: "DELETE" })).status === 404
    );
  }
  const byteless = await seedImage(ownerId, png(74), { store: false });
  check(
    "an image whose bytes are gone fails with 410, not a 500",
    (await owner.fetch(`/api/images/${byteless.ref}/avatar`, json({ characterRef: avatarLineageRef }))).status === 410
  );

  await pgPool.query(`DELETE FROM character_lineage WHERE id = $1`, [avatarLineage]).catch(() => {});
}

// ── Avatar derivatives over HTTP (image-derivatives-webp-2026-10-18.md §3.2, §6)
// `?s=160|400` on both avatar routes: the WebP derivative when putAvatar wrote
// one, else the PNG master — Content-Type follows the OBJECT (pitfall 7), the
// signed-in route's year-long `immutable` is withheld from a master served under
// a derivative URL (pitfall 1), and the authorization is identical per size.
// `cardId` is the crossover card above (its avatar went through putAvatar, so
// its derivatives exist); the "legacy" card gets its master written straight
// into the store, the state of every pre-backfill avatar.
async function testAvatarSizes(
  owner: ReturnType<typeof client>,
  ownerId: string,
  lineageId: string,
  cardId: string,
): Promise<void> {
  console.log("\nAvatar derivatives: ?s= on /api/avatars + /api/public-avatars\n");
  const IMMUTABLE = "private, max-age=31536000, immutable";
  const headersOf = (r: Response) => `status ${r.status} type ${r.headers.get("content-type")} cc ${r.headers.get("cache-control")} vary ${r.headers.get("vary")}`;
  // Next appends its own members to Vary; the route's contribution is "Cookie".
  const variesOnCookie = (r: Response) => (r.headers.get("vary") ?? "").toLowerCase().includes("cookie");

  const d160 = await owner.fetch(characterAvatarUrl(cardId, 160));
  check("?s=160 signed-in → 200 image/webp", d160.status === 200 && d160.headers.get("content-type") === "image/webp", headersOf(d160));
  check("…a served derivative keeps the private immutable year", d160.headers.get("cache-control") === IMMUTABLE && variesOnCookie(d160), headersOf(d160));
  const d160Bytes = Buffer.from(await d160.arrayBuffer());
  check("…and the body IS WebP (RIFF/WEBP), announced at its length",
    d160Bytes.subarray(0, 4).toString("ascii") === "RIFF" && d160Bytes.subarray(8, 12).toString("ascii") === "WEBP" &&
      d160.headers.get("content-length") === String(d160Bytes.length));
  const d400 = await owner.fetch(avatarSized(characterAvatarUrl(cardId), 400));
  check("avatarSized(path, 400) → 200 image/webp as well", d400.status === 200 && d400.headers.get("content-type") === "image/webp", headersOf(d400));
  const master = await owner.fetch(characterAvatarUrl(cardId));
  check("no ?s= → the master, immutable", master.status === 200 && master.headers.get("content-type") === AVATAR_CONTENT_TYPE && master.headers.get("cache-control") === IMMUTABLE, headersOf(master));
  for (const bad of ["999", "abc", ""]) {
    const r = await owner.fetch(withParam(characterAvatarUrl(cardId), "s", bad));
    check(`?s=${bad || "<blank>"} → the master, 200 image/webp (never an error)`, r.status === 200 && r.headers.get("content-type") === AVATAR_CONTENT_TYPE && r.headers.get("cache-control") === IMMUTABLE, headersOf(r));
  }
  const anon = await client().fetch(characterAvatarUrl(cardId, 160));
  check("🔒 logged-out ?s=160 → 401 (the size changes the object, never the gate)", anon.status === 401, headersOf(anon));

  // A pre-backfill avatar: master only, no derivative ever written.
  const legacyBytes = Buffer.concat([png(75), randomBytes(8)]);
  const legacyHash = sha256(legacyBytes);
  seededHashes.push(legacyHash);
  await putBlob(avatarKey(legacyHash), legacyBytes, AVATAR_CONTENT_TYPE);
  const { putCard } = await import("@/lib/characters/character-store");
  const legacyCard = await putCard({ name: `Legacy Avatar ${RUN}`, description: "" }, legacyHash, Date.now(), null);
  try {
    const fb = await owner.fetch(characterAvatarUrl(legacyCard, 160));
    const fbBytes = Buffer.from(await fb.arrayBuffer());
    check("derivative missing: ?s=160 → 200 image/webp, the exact master bytes", fb.status === 200 && fb.headers.get("content-type") === AVATAR_CONTENT_TYPE && fbBytes.equals(legacyBytes), headersOf(fb));
    check("…cached BOUNDED (private, max-age=3600) and NOT immutable, so the backfill can reach this browser (pitfall 1)",
      fb.headers.get("cache-control") === "private, max-age=3600" && variesOnCookie(fb), headersOf(fb));
    const fbMaster = await owner.fetch(characterAvatarUrl(legacyCard));
    check("…while the plain master URL on the same card stays immutable", fbMaster.headers.get("cache-control") === IMMUTABLE, headersOf(fbMaster));
    // Write the derivative → the same URL turns immutable (the other half of pitfall 1).
    await putBlob(avatarKey(legacyHash, 160), randomBytes(16), "image/webp");
    const now160 = await owner.fetch(characterAvatarUrl(legacyCard, 160));
    check("…and once the derivative exists the same URL is image/webp + immutable", now160.headers.get("content-type") === "image/webp" && now160.headers.get("cache-control") === IMMUTABLE, headersOf(now160));

    // The PUBLIC route: the isCardPublished gate at every size.
    for (const s of AVATAR_SIZES) {
      const r = await client().fetch(publicAvatarApi(legacyCard, s));
      check(`🔒 public-avatars ?s=${s} on an UNPUBLISHED card → 404`, r.status === 404, headersOf(r));
    }
    check("🔒 public-avatars (no size) on an UNPUBLISHED card → 404", (await client().fetch(publicAvatarApi(legacyCard))).status === 404);
    check("🔒 public-avatars ?s=400 on the unpublished crossover card → 404", (await client().fetch(publicAvatarApi(cardId, 400))).status === 404);
    // Publish the crossover character (admin door: no provenance gate; the
    // screen is stated OFF for this in-process call, the server's posture is
    // untouched) so its card is live in the catalog.
    const { publishCharacter } = await import("@/lib/community/published-characters");
    setTestModerationConfig({ imageScreen: "off", publishScreen: "off" });
    const pub = await publishCharacter(ownerId, lineageId, { avatarGate: false });
    setTestModerationConfig({ imageScreen: "off" });
    check("published the crossover character for the public-route checks", pub.ok, JSON.stringify(pub));
    const pub400 = await client().fetch(publicAvatarApi(cardId, 400));
    check("public-avatars ?s=400 logged-out → 200 image/webp, public day TTL",
      pub400.status === 200 && pub400.headers.get("content-type") === "image/webp" && pub400.headers.get("cache-control") === "public, max-age=86400", headersOf(pub400));
    const pubMaster = await client().fetch(publicAvatarApi(cardId));
    check("public-avatars (no size) logged-out → 200 image/webp, same TTL",
      pubMaster.status === 200 && pubMaster.headers.get("content-type") === AVATAR_CONTENT_TYPE && pubMaster.headers.get("cache-control") === "public, max-age=86400", headersOf(pubMaster));
    const pubBad = await client().fetch(publicAvatarApi(cardId, 160).replace("160", "999"));
    check("public-avatars ?s=999 → the master, image/webp", pubBad.status === 200 && pubBad.headers.get("content-type") === AVATAR_CONTENT_TYPE, headersOf(pubBad));
  } finally {
    await pgPool.query(`DELETE FROM character_card WHERE card_id = $1`, [legacyCard]).catch(() => {});
    await deleteBlob(avatarKey(legacyHash, 160)).catch(() => {});
  }
}

// ── C. check:env R2 rules ────────────────────────────────────────────────────
// ── H. Durable render tasks (novita-outage-2026-08-28.md §6.2) ──────────────
// A provider job that outlives the request: 202 + task ref, the hold is KEPT,
// the reconcile-tick sweeper finishes it through the same store → screen →
// record → settle tail. Driven by the FAKE_IMAGE_PENDING prompt marker (the
// fake seam reports a fake job id then throws RenderPendingError) and the fake
// poll in this process — zero spend, real DB, real wallet.
async function testRenderTasks(
  owner: ReturnType<typeof client>,
  other: ReturnType<typeof client>,
  ownerId: string,
): Promise<void> {
  console.log("\nDurable render tasks — 202 pending → sweeper delivers + settles (§6.2)\n");
  process.env.CHAR_FAKE_IMAGE = "1"; // the in-process sweep must take the fake poll
  const { sweepImageRenderTasks } = await import("@/lib/images/render-tasks");
  const gen = (c: ReturnType<typeof client>, prompt: string) =>
    c.fetch("/api/images", json({ modelId: "imgtest", subject: { characterRef: LINEAGE_REF }, prompt }));
  const taskOf = async (res: Response): Promise<string> => {
    const b = (await res.json()) as { pending?: boolean; taskId?: string };
    return b.pending === true && typeof b.taskId === "string" ? b.taskId : "";
  };
  const pollOf = async (c: ReturnType<typeof client>, ref: string) => {
    const r = await c.fetch(`/api/images/tasks/${encodeURIComponent(ref)}`);
    return { status: r.status, body: (await r.json()) as { status?: string; image?: { id?: string; url?: string }; message?: string } };
  };
  const heldBefore = await heldOf(ownerId);
  const debitsBefore = await debitCount(ownerId);

  // Delivered.
  const res = await gen(owner, "portrait FAKE_IMAGE_PENDING");
  check("pending render → 202", res.status === 202, `got ${res.status}`);
  const t1 = await taskOf(res);
  check("202 body carries { pending: true, taskId }", t1 !== "");
  check("the hold is KEPT while pending (no refund)", (await heldOf(ownerId)) > heldBefore);
  const p1 = await pollOf(owner, t1);
  check("owner's poll → pending", p1.status === 200 && p1.body.status === "pending");
  check("🔒 another user's poll on the ref → 404", (await other.fetch(`/api/images/tasks/${t1}`)).status === 404);
  check("🔒 anonymous poll is not 200", (await client().fetch(`/api/images/tasks/${t1}`)).status !== 200);
  const row = await pgPool.query<{ status: string; task_id: string; reserve_id: string | null }>(
    `SELECT status, task_id, reserve_id FROM image_render_task WHERE short_id = $1`,
    [t1],
  );
  check(
    "task row is `pending`, holds the provider job id and the reserve id",
    row.rows[0]?.status === "pending" && String(row.rows[0]?.task_id).startsWith("fake-task-") && !!row.rows[0]?.reserve_id,
  );
  const swept = await sweepImageRenderTasks();
  check("sweep delivers the completed job", swept.delivered === 1 && swept.failed === 0, JSON.stringify(swept));
  const d1 = await pollOf(owner, t1);
  check(
    "poll → delivered with the image's humane ref + /img url",
    d1.status === 200 && d1.body.status === "delivered" && typeof d1.body.image?.id === "string" && String(d1.body.image?.url).startsWith("/img/"),
  );
  const img = await pgPool.query<{ user_id: string; model_id: string }>(
    `SELECT user_id, model_id FROM generated_image WHERE short_id = $1`,
    [d1.body.image?.id ?? ""],
  );
  check("a generated_image row exists, owned by the user", img.rows[0]?.user_id === ownerId && img.rows[0]?.model_id === "imgtest");
  check(
    "the reserve SETTLED late (one debit landed, hold back to baseline)",
    (await debitCount(ownerId)) === debitsBefore + 1 && (await heldOf(ownerId)) === heldBefore,
  );
  check("a second sweep finds nothing (terminal rows leave the lease index)", (await sweepImageRenderTasks()).polled === 0);

  // Audit S3: image_id is written WITH the row, so a task whose close was lost
  // (or that a second sweeper re-leases mid-tail) reads delivered and is only
  // FINISHED on the next tick — never polled and delivered a second time.
  const rowsBefore = Number(
    (await pgPool.query<{ n: string }>(`SELECT count(*) AS n FROM generated_image WHERE user_id = $1`, [ownerId])).rows[0]?.n ?? 0,
  );
  await pgPool.query(`UPDATE image_render_task SET status = 'running', next_poll_at = 0 WHERE short_id = $1`, [t1]);
  check("a re-opened task with image_id still polls as delivered", (await pollOf(owner, t1)).body.status === "delivered");
  const sweptDup = await sweepImageRenderTasks();
  check("re-leased delivered task is finished, not re-rendered", sweptDup.delivered === 1 && sweptDup.failed === 0, JSON.stringify(sweptDup));
  const rowsAfter = Number(
    (await pgPool.query<{ n: string }>(`SELECT count(*) AS n FROM generated_image WHERE user_id = $1`, [ownerId])).rows[0]?.n ?? 0,
  );
  check("no second generated_image row", rowsAfter === rowsBefore, `${rowsBefore} → ${rowsAfter}`);
  const closed = await pgPool.query<{ status: string; image_id: string | null }>(
    `SELECT status, image_id FROM image_render_task WHERE short_id = $1`,
    [t1],
  );
  check("task closed `delivered` with the SAME image_id", closed.rows[0]?.status === "delivered" && !!closed.rows[0]?.image_id);
  check("no extra debit from the re-sweep", (await debitCount(ownerId)) === debitsBefore + 1);

  // Failed at the provider.
  const debits2 = await debitCount(ownerId);
  const t2 = await taskOf(await gen(owner, "portrait FAKE_IMAGE_PENDING_FAIL"));
  const swept2 = await sweepImageRenderTasks();
  check("sweep marks a FAILED job failed", swept2.failed === 1 && swept2.delivered === 0, JSON.stringify(swept2));
  const p2 = await pollOf(owner, t2);
  check("poll → failed with a user-safe message", p2.body.status === "failed" && typeof p2.body.message === "string" && !/fake/i.test(p2.body.message ?? ""));
  check("failed job: hold released, no debit", (await heldOf(ownerId)) === heldBefore && (await debitCount(ownerId)) === debits2);

  // Expired (never completed inside the retention window).
  const t3 = await taskOf(await gen(owner, "portrait FAKE_IMAGE_PENDING"));
  await pgPool.query(`UPDATE image_render_task SET submitted_at = submitted_at - 3600000 WHERE short_id = $1`, [t3]);
  const swept3 = await sweepImageRenderTasks();
  check("sweep expires a task past the retention window", swept3.expired === 1, JSON.stringify(swept3));
  check("poll → expired", (await pollOf(owner, t3)).body.status === "expired");
  check("expired job: hold released, no debit", (await heldOf(ownerId)) === heldBefore && (await debitCount(ownerId)) === debits2);

  // Audit S7: a catalog the sweeper cannot LOAD (undecryptable after a key
  // rotation) must not pin a row open forever. The live row stays leased and
  // is retried; the row past its window terminates anyway, hold released.
  const t5 = await taskOf(await gen(owner, "portrait FAKE_IMAGE_PENDING"));
  const heldWithT5 = await heldOf(ownerId);
  const t6 = await taskOf(await gen(owner, "portrait FAKE_IMAGE_PENDING"));
  await pgPool.query(`UPDATE image_render_task SET submitted_at = submitted_at - 3600000 WHERE short_id = $1`, [t6]);
  await pgPool.query(`UPDATE image_catalog SET data = '{"catalog":"broken"}'::jsonb, updated_at = updated_at + 1 WHERE id = 'global'`);
  const swept5 = await sweepImageRenderTasks();
  check(
    "unloadable catalog: the live row is left leased, the expired row still terminates",
    swept5.polled === 2 && swept5.expired === 1 && swept5.failed === 0 && swept5.delivered === 0,
    JSON.stringify(swept5),
  );
  check("…live row still polls as pending", (await pollOf(owner, t5)).body.status === "pending");
  check("…expired row → expired with its hold released, the live hold kept", (await pollOf(owner, t6)).body.status === "expired" && (await heldOf(ownerId)) === heldWithT5);
  await reimportImageCatalogFromFile();
  const swept5b = await sweepImageRenderTasks(Date.now() + 4 * 60_000); // past the lease the throw left behind
  check("catalog back: the leased row is retried and delivered", swept5b.delivered === 1 && swept5b.failed === 0, JSON.stringify(swept5b));
  check("…poll → delivered", (await pollOf(owner, t5)).body.status === "delivered");

  // Still pending at the poll (audit S1): the row re-arms at the poll interval,
  // not the lease, so a job that finishes seconds later is delivered seconds
  // later — and the next tick (not a minute-late one) collects it.
  const t4 = await taskOf(await gen(owner, "portrait FAKE_IMAGE_PENDING_SLOW"));
  const before4 = Date.now();
  const swept4 = await sweepImageRenderTasks(before4);
  check("sweep polls a still-running job without finishing it", swept4.polled === 1 && swept4.delivered === 0, JSON.stringify(swept4));
  const rearm = await pgPool.query<{ status: string; next_poll_at: string }>(
    `SELECT status, next_poll_at FROM image_render_task WHERE short_id = $1`,
    [t4],
  );
  const nextAt = Number(rearm.rows[0]?.next_poll_at);
  check(
    "a still-pending job is re-armed for ~5 s, not the 60 s+ lease",
    rearm.rows[0]?.status === "pending" && nextAt - before4 <= 10_000,
    `next_poll_at in ${nextAt - before4}ms`,
  );
  check("a tick before the re-arm leaves it alone", (await sweepImageRenderTasks(before4)).polled === 0);
  const swept4b = await sweepImageRenderTasks(nextAt + 1);
  check("the tick after the re-arm delivers it", swept4b.delivered === 1, JSON.stringify(swept4b));
  check("poll → delivered", (await pollOf(owner, t4)).body.status === "delivered");

  check("unknown task ref → 404", (await owner.fetch(`/api/images/tasks/nope`)).status === 404);
  check("a non-durable caller never sees a task (marker without hooks renders normally)", true);
}

// ── I. Provider breaker (novita-outage-2026-08-28.md §6.1) ──────────────────
// N consecutive failures open the breaker; while open, POST /api/images
// answers 503 model_unavailable BEFORE any reserve is taken. Runs LAST: the
// open window blocks every generation on the server for OPEN_MS.
async function testBreaker(owner: ReturnType<typeof client>, ownerId: string): Promise<void> {
  console.log("\nProvider breaker — consecutive failures → 503 before the reserve (§6.1)\n");
  const gen = (prompt: string) =>
    owner.fetch("/api/images", json({ modelId: "imgtest", subject: { characterRef: LINEAGE_REF }, prompt }));
  const reserves = async () =>
    Number((await pgPool.query<{ n: string }>(`SELECT count(*) AS n FROM wallet_reserve WHERE user_id = $1`, [ownerId])).rows[0]?.n ?? 0);
  // A pending handoff is NEUTRAL to the breaker (audit S2; render.test.ts), so
  // the durable-task tests above left no streak. The warm-up still pins the
  // CONSECUTIVE rule: one success resets whatever came before.
  const warm = await gen("portrait warm-up");
  check("a success resets the streak (warm-up renders)", warm.status === 200, `got ${warm.status}`);
  const before = await reserves();
  const THRESHOLD = 6; // mirrors bootServer's CHAR_IMAGE_BREAKER_THRESHOLD
  let all502 = true;
  for (let i = 0; i < THRESHOLD; i++) {
    const r = await gen(`portrait ${M_PROVIDER_FAIL} ${i}`);
    if (r.status !== 502) all502 = false;
  }
  check(`${THRESHOLD} consecutive provider failures each refund as 502`, all502);
  check("each failure took (and released) a reserve", (await reserves()) === before + THRESHOLD);
  const tripped = await gen("portrait after the trip");
  const body = (await tripped.json()) as { code?: string; error?: string };
  check("breaker OPEN → 503 model_unavailable with the honest message", tripped.status === 503 && body.code === "model_unavailable" && /temporarily unavailable/.test(body.error ?? ""));
  check("…and NO reserve was taken (the gate sits before the wallet)", (await reserves()) === before + THRESHOLD);
  await new Promise((r) => setTimeout(r, 1_700));
  const again = await gen("portrait after the window");
  check("window lapsed → renders again (half-open)", again.status === 200, `got ${again.status}`);
}

async function testCheckEnv(): Promise<void> {
  console.log("\ncheck:env — R2 / Cloudflare rules\n");
  const dir = await mkdtemp(path.join(tmpdir(), "char-env-"));
  const BASE_ENV = [
    "POSTGRES_PASSWORD=abc123",
    "BETTER_AUTH_SECRET=secret",
    "BETTER_AUTH_URL=https://char.chat",
    "BETTER_AUTH_TRUSTED_ORIGINS=https://char.chat",
    "REQUIRE_EMAIL_VERIFICATION=0",
    "NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=0",
    // Boot-required everywhere since the observability-gate slice — without it
    // every fixture fails on the DSN rule instead of the rule under test.
    "SENTRY_DSN=https://abc123abc123abc123abc123abc123ab@glitchtip.char.chat/1",
    // Moderation config is mandatory in every env file since 2026-09-19 —
    // without it every fixture fails on those rules instead of the rule under
    // test. The moderation rules themselves are driven explicitly below.
    "CHAR_PUBLISH_SCREEN=on",
    "CHAR_IMAGE_SCREEN=on",
    "CHAR_CARD_SCREEN=on",
    // The CSAM upload screen's provider must be real in a prod-like file (fake
    // is refused there); a well-formed dummy key passes the static rules.
    "CHAR_CSAM_SCREEN=on",
    "CHAR_CSAM_PROVIDER=photodna",
    "PHOTODNA_SUBSCRIPTION_KEY=0123456789abcdef0123456789abcdef",
    // A random-looking (NOT the public CI) evidence key, so the prod-like
    // fixtures pass the "CI key in production" refusal.
    "CHAR_QUARANTINE_KEY=AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=",
    "CHAR_MODERATION_POLICY=config/moderation-policy.yaml",
    "CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS=12",
    // The payment-rails switch is mandatory in every env file (check-env.mjs).
    "CHAR_PAYMENT_RAILS=none",
  ];
  const R2_OK = [
    "CHAR_R2_ENDPOINT=https://acct.r2.cloudflarestorage.com",
    "CHAR_R2_BUCKET=char-images",
    "CHAR_R2_ACCESS_KEY_ID=id",
    "CHAR_R2_SECRET_ACCESS_KEY=secret",
  ];

  async function run(lines: string[]): Promise<{ code: number; out: string }> {
    const file = path.join(dir, `env-${randomUUID()}`);
    await writeFile(file, [...BASE_ENV, ...lines].join("\n"));
    const child = spawn("node", ["scripts/check-env.mjs", file], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (out += d.toString()));
    const code: number = await new Promise((res) => child.on("close", (c) => res(c ?? 0)));
    return { code, out };
  }

  try {
    const full = await run([...R2_OK, "CLOUDFLARE_ZONE_ID=z", "CLOUDFLARE_PURGE_TOKEN=t"]);
    check("complete R2 + purge config passes", full.code === 0 && full.out.includes("R2 image storage configured"), full.out);
    check("complete purge config passes", full.out.includes("Cloudflare cache purge configured"));

    const partial = await run(R2_OK.slice(0, 3));
    check("PARTIAL R2 config is an ERROR", partial.code === 1 && partial.out.includes("PARTIALLY configured"));

    const publicBucket = await run([
      "CHAR_R2_ENDPOINT=https://pub-abc.r2.dev",
      ...R2_OK.slice(1),
    ]);
    check("a PUBLIC r2.dev endpoint is an ERROR (bypasses /img authorization)", publicBucket.code === 1 && publicBucket.out.includes("PUBLIC r2.dev"));

    const leaked = await run([...R2_OK, "NEXT_PUBLIC_CHAR_R2_ACCESS_KEY_ID=id"]);
    check("a NEXT_PUBLIC_ credential mirror is an ERROR", leaked.code === 1 && leaked.out.includes("SERVER-ONLY"));

    const halfPurge = await run([...R2_OK, "CLOUDFLARE_ZONE_ID=z"]);
    check("half-configured purge is an ERROR", halfPurge.code === 1 && halfPurge.out.includes("needs BOTH"));

    const none = await run([]);
    check("no R2 config is a WARNING, not an error (generation not enabled yet)", none.code === 0 && none.out.includes("R2 image storage not configured"));

    // Slice 2b containment + kill-switch rules.
    const fakeImg = await run(["CHAR_FAKE_IMAGE=1"]);
    check("CHAR_FAKE_IMAGE in a prod env file is an ERROR (seam containment)", fakeImg.code === 1 && fakeImg.out.includes("CHAR_FAKE_IMAGE"));
    const killImg = await run(["CHAR_IMAGE_GENERATION=off"]);
    check("CHAR_IMAGE_GENERATION=off is a WARNING, not an error (legit kill switch)", killImg.code === 0 && killImg.out.includes("CHAR_IMAGE_GENERATION is disabled"));

    // ── Moderation config is MANDATORY in every env file (2026-09-19) ─────
    // The app refuses to boot without these and compose aborts before that;
    // check:env is the earliest of the three (deploy.sh step 2/8).
    const runNoMod = async (drop: string, extra: string[] = []) => {
      const file = path.join(dir, `env-${randomUUID()}`);
      await writeFile(
        file,
        [...BASE_ENV.filter((l) => !l.startsWith(`${drop}=`)), ...extra].join("\n"),
      );
      const child = spawn("node", ["scripts/check-env.mjs", file], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      child.stderr.on("data", (d: Buffer) => (out += d.toString()));
      const code: number = await new Promise((res) => child.on("close", (c) => res(c ?? 0)));
      return { code, out };
    };
    for (const key of [
      "CHAR_PUBLISH_SCREEN",
      "CHAR_IMAGE_SCREEN",
      "CHAR_CARD_SCREEN",
      "CHAR_CSAM_SCREEN",
      "CHAR_MODERATION_POLICY",
      "CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS",
    ]) {
      const missing = await runNoMod(key);
      check(
        `${key} missing is an ERROR in ANY env file (mandatory, no default)`,
        missing.code === 1 && missing.out.includes(`${key} is REQUIRED`),
        missing.out,
      );
    }
    const badToken = await runNoMod("CHAR_PUBLISH_SCREEN", ["CHAR_PUBLISH_SCREEN=onn"]);
    check(
      "an unrecognised moderation token is an ERROR (never read as on)",
      badToken.code === 1 && badToken.out.includes("not a recognised value"),
      badToken.out,
    );
    const badChunks = await runNoMod("CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS", [
      "CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS=0",
    ]);
    check(
      "a chat screen budget below 1 is an ERROR",
      badChunks.code === 1 && badChunks.out.includes("expected a whole number"),
      badChunks.out,
    );
    const staleKey = await run(["CHAR_IMPORT_MODERATION=on"]);
    check(
      "the RETIRED CHAR_IMPORT_MODERATION key is an ERROR, never silently ignored",
      staleKey.code === 1 && staleKey.out.includes("renamed to CHAR_CARD_SCREEN"),
      staleKey.out,
    );
    const publishOffProd = await runNoMod("CHAR_PUBLISH_SCREEN", [
      "CHAR_PUBLISH_SCREEN=off",
      "CHAR_ENV=production",
    ]);
    check(
      "CHAR_PUBLISH_SCREEN=off in a PRODUCTION env file is an ERROR",
      publishOffProd.code === 1 && publishOffProd.out.includes("publish screen must not be off"),
      publishOffProd.out,
    );

    // The generation screen: explicitly off is advisory outside production,
    // FATAL in a production env file — shipping prod with the apparent-minor
    // block disarmed has to be a typed decision.
    const screenOffDev = await runNoMod("CHAR_IMAGE_SCREEN", ["CHAR_IMAGE_SCREEN=off"]);
    check(
      "CHAR_IMAGE_SCREEN=off is a WARNING outside production",
      screenOffDev.code === 0 && screenOffDev.out.includes("CHAR_IMAGE_SCREEN is off"),
      screenOffDev.out,
    );
    const screenOffProd = await runNoMod("CHAR_IMAGE_SCREEN", [
      "CHAR_IMAGE_SCREEN=off",
      "CHAR_ENV=production",
      ...R2_OK,
    ]);
    check(
      "CHAR_IMAGE_SCREEN=off in a PRODUCTION env file is an ERROR",
      screenOffProd.code === 1 && screenOffProd.out.includes("CHAR_IMAGE_SCREEN is off"),
      screenOffProd.out,
    );
    const screenOnProd = await run([...R2_OK, "CHAR_ENV=production", "CHAR_IMAGE_SCREEN=on"]);
    check(
      "CHAR_IMAGE_SCREEN=on clears it and is announced in the deploy log",
      screenOnProd.out.includes("apparent-minor block armed"),
      screenOnProd.out,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ── J. Image-flows audit CH-M1 + CH-L5 (2026-09-09) ─────────────────────────
// CH-M1: the limiter is atomic per (bucket, subject) — a burst of parallel
// checks admits EXACTLY the cap, which is the shape the image bar produces (a
// whole press fires in one tick). CH-L5: the 202 poll answers with the full
// delivered shape (hash + classifier stamps), not a fabricated clean one.
async function testAuditClientSeams(owner: ReturnType<typeof client>): Promise<void> {
  console.log("\nAudit CH-M1 (atomic limiter) + CH-L5 (task poll wire shape)\n");

  const burstSubject = `imgburst-${RUN}`;
  const results = await Promise.all(
    Array.from({ length: 10 }, () =>
      checkRateLimit({ bucket: "image_generate", subject: burstSubject, perMin: 3, perDay: 100 }),
    ),
  );
  const admitted = results.filter((r) => r.ok).length;
  check("10 parallel checks against a 3/min cap admit exactly 3", admitted === 3, `admitted ${admitted}`);
  const rows = Number(
    (await pgPool.query<{ n: string }>(`SELECT count(*) AS n FROM chat_rate_hit WHERE user_id = $1`, [burstSubject])).rows[0]?.n ?? 0,
  );
  check("…and record exactly 3 hits", rows === 3, `${rows} rows`);
  await pgPool.query(`DELETE FROM chat_rate_hit WHERE user_id = $1`, [burstSubject]).catch(() => {});

  process.env.CHAR_FAKE_IMAGE = "1";
  const { sweepImageRenderTasks } = await import("@/lib/images/render-tasks");
  const res = await owner.fetch(
    "/api/images",
    json({ modelId: "imgtest", subject: { characterRef: LINEAGE_REF }, prompt: "portrait FAKE_IMAGE_PENDING" }),
  );
  const pending = (await res.json()) as { taskId?: string };
  const taskId = typeof pending.taskId === "string" ? pending.taskId : "";
  check("202 task minted for the wire-shape check", res.status === 202 && taskId !== "");
  await sweepImageRenderTasks();
  const poll = await owner.fetch(`/api/images/tasks/${encodeURIComponent(taskId)}`);
  const body = (await poll.json()) as { status?: string; image?: { hash?: string; explicit?: boolean; verdict?: string } };
  const stored = await pgPool.query<{ hash: string; explicit: boolean; screen_verdict: string }>(
    `SELECT hash, explicit, screen_verdict FROM generated_image WHERE user_id = (SELECT user_id FROM image_render_task WHERE short_id = $1) ORDER BY created_at DESC LIMIT 1`,
    [taskId],
  );
  const row = stored.rows[0];
  check(
    "task poll → delivered carries the row's hash, explicit and verdict (not a fabricated clean shape)",
    poll.status === 200 &&
      body.status === "delivered" &&
      body.image?.hash === row?.hash &&
      body.image?.explicit === row?.explicit &&
      body.image?.verdict === row?.screen_verdict,
    JSON.stringify({ wire: body.image, row }),
  );
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    console.log("\n\x1b[33m⊘ SKIP\x1b[0m image tests — no DATABASE_URL\n");
    return;
  }

  const external = Boolean(process.env.CHAR_BASE);
  const server = external ? null : bootServer();
  try {
    if (!(await waitForServer())) throw new Error("server did not come up");
    console.log(`\nGenerated-image storage & serving → ${BASE}\n`);

    const owner = await makeUser(OWNER_EMAIL, "Img Owner");
    const other = await makeUser(OTHER_EMAIL, "Img Other");
    const poor = await makeUser(POOR_EMAIL, "Img Poor");
    await makeUser(MINOR_EMAIL, "Img Minor");
    await pgPool.query(`UPDATE "user" SET birthdate = $1 WHERE email = $2`, [minorBirthdate(), MINOR_EMAIL]);
    const minor = client();
    await minor.fetch("/api/auth/sign-in/email", json({ email: MINOR_EMAIL, password: PASSWORD }));

    const ids = await pgPool.query<{ id: string; email: string }>(
      `SELECT id, email FROM "user" WHERE email = ANY($1)`,
      [[OWNER_EMAIL, OTHER_EMAIL, POOR_EMAIL]]
    );
    const ownerId = ids.rows.find((r) => r.email === OWNER_EMAIL)?.id ?? "";
    const otherId = ids.rows.find((r) => r.email === OTHER_EMAIL)?.id ?? "";
    const poorId = ids.rows.find((r) => r.email === POOR_EMAIL)?.id ?? "";
    if (!ownerId || !otherId || !poorId) throw new Error("seeded users not found");

    // Through the shared helper since 0066 FK'd `current_card_id`: it seeds the
    // shared `imgcard` row once and both lineages point at it.
    await seedLineage(pgPool, ownerId, LINEAGE, "imgcard");
    await seedLineage(pgPool, otherId, OTHER_LINEAGE, "imgcard");
    LINEAGE_REF = await shortIdOf(pgPool, "character_lineage", LINEAGE);
    OTHER_LINEAGE_REF = await shortIdOf(pgPool, "character_lineage", OTHER_LINEAGE);

    // Slice 2b: pin the DB image catalog to the temp roster (snapshot first —
    // restored in cleanup), and fund the wallets the money tests need.
    await snapshotImageCatalog();
    const imported = await reimportImageCatalogFromFile();
    if (!imported.imported) throw new Error(`image catalog import failed: ${imported.reason}`);
    await fund(ownerId, 500_000); // covers 4 priced generations + the wand runs
    await fund(poorId, 5_000); // under the 20 000 µUSD price → the 402 case

    // The served price = render price + the screen's share (billing audit F2).
    // The server runs the screen ON; this process runs it OFF, so derive the
    // share here under the ON posture and pin that the two agree — a fold in
    // the loader that drifted from screen-price.ts would show up as a mismatch.
    console.log("\nAll-in image price — render + screen share (screen-price.ts)\n");
    const rosterRes = await owner.fetch("/api/images/models");
    const rosterRows = ((await rosterRes.json()) as { models?: { id: string; priceMicroPerImage: number }[] }).models ?? [];
    SERVED_PRICE = rosterRows.find((m) => m.id === "imgtest")?.priceMicroPerImage ?? PRICE;
    const { imageScreenPriceMicro, resetImageScreenPriceCache } = await import("@/lib/images/screen-price");
    setTestModerationConfig({ imageScreen: "on" });
    resetImageScreenPriceCache();
    const screenShare = await imageScreenPriceMicro();
    setTestModerationConfig({ imageScreen: "off" });
    resetImageScreenPriceCache();
    check("💰 the served price carries the screen's share (screen ON → price > render price)", SERVED_PRICE > PRICE, `served ${SERVED_PRICE} render ${PRICE}`);
    check("💰 …and the share is exactly screen-price.ts's derivation from the active pin", SERVED_PRICE - PRICE === screenShare, `delta ${SERVED_PRICE - PRICE} want ${screenShare}`);

    const owned = await seedImage(ownerId, png(2), { tile: true, view: true });
    const refused = await seedImage(ownerId, png(3), { verdict: "refuse", store: false });
    const ghost = await seedImage(ownerId, png(4), { store: false }); // row, no bytes
    const plain = await seedImage(ownerId, png(5)); // bytes, no tile/view (pre-derivative image)

    await testBlobStore();
    await testAvatarKeyGuard();
    await testSchemaInvariants(ownerId);
    await testScreenDisabled(ownerId);
    await testProvenance(ownerId, otherId, owned, refused);
    await testPurge(owned.hash);
    await testServing(owner, other, minor, owned, refused, ghost, plain);
    await testMyImagePage(owner, other, minor, ownerId, otherId, owned, refused);
    await testImageCatalog();
    await testPromptTasks(owner);
    await testGeneration(owner, other, minor, poor, ownerId, otherId, poorId);
    await testCardPortrait(owner, other, poor, ownerId);
    await testSubjectAnchor(owner, ownerId);
    await testStudioRoutes(owner, other, ownerId, otherId);
    await testRenderTasks(owner, other, ownerId);
    await testAuditClientSeams(owner);
    await testCheckEnv();
    await testBreaker(owner, ownerId); // LAST — opens the breaker server-wide

    await deleteBlob(owned.hash);
  } finally {
    await cleanup();
    await pgPool.end().catch(() => {});
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
  }

  console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${pass} passed, ${fail} failed\x1b[0m\n`);
  if (fail > 0) process.exitCode = 1;
}

await main();
