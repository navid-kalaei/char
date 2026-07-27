// Generated-image storage, serving & provenance (community slice 2a) —
// docs/roadmap/community/architecture.md §3.3 / §10.2, image-generator.md §3/§7.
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
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();

const { pgPool } = await import("@/lib/auth/db");
const { putBlob, getBlob, deleteBlob, blobExists, usingR2 } = await import("@/lib/images/blobs");
const { ownsGeneratedHash, findOwnedImage } = await import("@/lib/images/provenance");
const { purgeImageCache } = await import("@/lib/images/purge");
const { imagePath, imageUrl, isImageHash } = await import("@/lib/images/urls");

const PORT = Number(process.env.IMAGE_PORT ?? 3198);
const BASE = process.env.CHAR_BASE ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";
const OWNER_EMAIL = `img-${RUN}-owner@local.dev`;
const OTHER_EMAIL = `img-${RUN}-other@local.dev`;
const MINOR_EMAIL = `img-${RUN}-minor@local.dev`;
const LINEAGE = `imglin-${RUN}`;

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
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", () => {});
  child.stderr?.on("data", () => {});
  return child;
}

// ── Seeding ──────────────────────────────────────────────────────────────────
type Seeded = { id: string; hash: string; bytes: Uint8Array };

async function seedImage(
  userId: string,
  bytes: Uint8Array,
  opts: { verdict?: string; store?: boolean } = {}
): Promise<Seeded> {
  const hash = sha256(bytes);
  const id = randomUUID();
  if (opts.store !== false) await putBlob(hash, bytes);
  await pgPool.query(
    `INSERT INTO generated_image
       (id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, negative,
        params, explicit, screen_verdict, screen_reason, created_at)
     VALUES ($1,$2,$3,NULL,$4,'realistic','a test portrait',NULL,$5,false,$6,NULL,$7)`,
    [id, userId, LINEAGE, hash, JSON.stringify({ seed: 1 }), opts.verdict ?? "allow", Date.now()]
  );
  return { id, hash, bytes };
}

async function cleanup(): Promise<void> {
  await pgPool
    .query(`DELETE FROM generated_image WHERE character_lineage_id = $1`, [LINEAGE])
    .catch(() => {});
  await pgPool.query(`DELETE FROM character_lineage WHERE id = $1`, [LINEAGE]).catch(() => {});
  await pgPool.query(`DELETE FROM "user" WHERE email LIKE $1`, [`img-${RUN}%@local.dev`]).catch(() => {});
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

// ── A. Data-layer invariants ─────────────────────────────────────────────────
async function testSchemaInvariants(userId: string): Promise<void> {
  console.log("\nData-layer invariants (§3.3 rooting + closed verdict set)\n");
  const insert = (lineage: string | null, persona: string | null, verdict: string) =>
    pgPool.query(
      `INSERT INTO generated_image
         (id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, params,
          explicit, screen_verdict, created_at)
       VALUES ($1,$2,$3,$4,$5,'realistic','p','{}'::jsonb,false,$6,$7)`,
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
  check("purge dedupes and returns absolute /img/<hash> URLs", urls.length === 1 && urls[0] === imageUrl(hash));
  check("empty input is a no-op", (await purgeImageCache([])).length === 0);
}

// ── B. /img/[hash] over HTTP ─────────────────────────────────────────────────
async function testServing(
  owner: ReturnType<typeof client>,
  other: ReturnType<typeof client>,
  minor: ReturnType<typeof client>,
  owned: Seeded,
  refused: Seeded,
  ghost: Seeded
): Promise<void> {
  console.log("\n/img/[hash] authorization\n");

  const ok = await owner.fetch(imagePath(owned.hash));
  check("owner gets 200", ok.status === 200, `status ${ok.status}`);
  const body = Buffer.from(await ok.arrayBuffer());
  check("owner gets the exact bytes back", body.equals(Buffer.from(owned.bytes)));
  check("Content-Type is forced to image/png", ok.headers.get("content-type") === "image/png");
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

// ── C. check:env R2 rules ────────────────────────────────────────────────────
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
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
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
    await makeUser(MINOR_EMAIL, "Img Minor");
    await pgPool.query(`UPDATE "user" SET birthdate = $1 WHERE email = $2`, [minorBirthdate(), MINOR_EMAIL]);
    const minor = client();
    await minor.fetch("/api/auth/sign-in/email", json({ email: MINOR_EMAIL, password: PASSWORD }));

    const ids = await pgPool.query<{ id: string; email: string }>(
      `SELECT id, email FROM "user" WHERE email = ANY($1)`,
      [[OWNER_EMAIL, OTHER_EMAIL]]
    );
    const ownerId = ids.rows.find((r) => r.email === OWNER_EMAIL)?.id ?? "";
    const otherId = ids.rows.find((r) => r.email === OTHER_EMAIL)?.id ?? "";
    if (!ownerId || !otherId) throw new Error("seeded users not found");

    await pgPool.query(
      `INSERT INTO character_lineage (id, user_id, current_card_id, source, added_at)
       VALUES ($1,$2,'imgcard','native',$3)`,
      [LINEAGE, ownerId, Date.now()]
    );

    const owned = await seedImage(ownerId, png(2));
    const refused = await seedImage(ownerId, png(3), { verdict: "refuse", store: false });
    const ghost = await seedImage(ownerId, png(4), { store: false }); // row, no bytes

    await testBlobStore();
    await testSchemaInvariants(ownerId);
    await testProvenance(ownerId, otherId, owned, refused);
    await testPurge(owned.hash);
    await testServing(owner, other, minor, owned, refused, ghost);
    await testCheckEnv();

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
