// Regression tests for the image pipeline's GLOBAL CONCURRENCY CAP
// (image-pipeline-concurrency-and-memory.md §3.1/§5) — the load-shaped test
// that could never exist against the classic 1×1-instant fake:
//
//   - in-process: acquireImageSlot cap/release/0-disables semantics;
//   - over HTTP, with a REALISTICALLY SIZED (1.9 MB) and SLOW (3 s) fake
//     payload: N parallel generations against cap 4 → exactly 4 succeed and
//     the rest get a clean 503 `busy` with Retry-After + retryAfterSec;
//   - busy requests are NEVER charged (no reserve was taken);
//   - slots RELEASE: a second wave after the first completes succeeds;
//   - informational RSS readout of the server under the concurrent load.
//
//   npm run test:image-concurrency
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR. REQUIRES
// DATABASE_URL. Not in ci-http-suites: the slow/large fake knobs would drag
// every other suite sharing the CI server.

import { spawn } from "node:child_process";
import { execSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { ensureDatabaseUrl } from "./test-support.ts";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { shortIdOf, shortIdSql } from "./lib/test-ids.mjs";

function loadEnvLocal(): void {
  let raw = "";
  try {
    raw = readFileSync(".env.local", "utf8");
  } catch {
    return;
  }
  for (const line of raw.split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m?.[1] && m[2] !== undefined && !process.env[m[1]]) {
      process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  }
}
loadEnvLocal();
ensureDatabaseUrl();

const { pgPool } = await import("@/lib/auth/db");
const { credit, getBalance } = await import("@/lib/billing/wallet");
const { getPublicImageCatalog } = await import("@/lib/images/image-catalog");

const PORT = Number(process.env.IMGCONC_PORT ?? 3185);
const BASE = process.env.CHAR_BASE ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";
const EMAIL = `imgconc-${RUN}@local.dev`;
const CAP = 4;
const WAVE = 8;
const FAKE_BYTES = 1_900_000; // ≈ a real 832×1216 render
const FAKE_DELAY_MS = 3_000; // holds the slot like a real render does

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

// ── in-process semaphore unit checks (no server needed) ──────────────────────
async function unitChecks(): Promise<void> {
  console.log("Semaphore unit semantics\n");
  const { acquireImageSlot, imageSlotsInFlight } = await import("@/lib/images/concurrency");
  process.env.CHAR_IMAGE_MAX_CONCURRENT = "2";
  const a = acquireImageSlot();
  const b = acquireImageSlot();
  const c = acquireImageSlot();
  check("cap 2: two slots acquire, the third refuses", a !== null && b !== null && c === null);
  check("in-flight gauge reads 2", imageSlotsInFlight() === 2);
  a?.();
  a?.(); // double release must not free someone else's slot
  check("release is idempotent (double release frees ONE)", imageSlotsInFlight() === 1);
  const d = acquireImageSlot();
  check("a freed slot re-acquires", d !== null);
  b?.();
  d?.();
  check("all released → 0 in flight", imageSlotsInFlight() === 0);
  process.env.CHAR_IMAGE_MAX_CONCURRENT = "0";
  const e = acquireImageSlot();
  check("=0 disables the cap (unbounded escape hatch)", e !== null && imageSlotsInFlight() === 0);
  e?.();
  delete process.env.CHAR_IMAGE_MAX_CONCURRENT;
}

// ── HTTP harness ─────────────────────────────────────────────────────────────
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
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-imgconc)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-imgconc",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_IMAGE: "1",
      CHAR_FAKE_IMAGE_BYTES: String(FAKE_BYTES),
      CHAR_FAKE_IMAGE_DELAY_MS: String(FAKE_DELAY_MS),
      CHAR_FAKE_INFERENCE: "prompt=200;completion=60;cost=0.0005;reply=unused",
      CHAR_IMAGE_MAX_CONCURRENT: String(CAP),
      CHAR_IMAGE_RATE_PER_MIN: "1000",
      CHAR_IMAGE_RATE_PER_DAY: "100000",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", () => {});
  child.stderr?.on("data", () => {});
  return child;
}

/** Informational: RSS of every process under the isolated dist dir. */
function serverRssMb(): number | null {
  try {
    const out = execSync("ps -ax -o rss,command", { encoding: "utf8" })
      .split("\n")
      .filter((l) => l.includes(".next-imgconc") && !l.includes("grep"));
    const kb = out.reduce((sum, l) => sum + (Number(l.trim().split(/\s+/)[0]) || 0), 0);
    return kb > 0 ? Math.round(kb / 1024) : null;
  } catch {
    return null;
  }
}

const deliveredHashes: string[] = [];

async function run(): Promise<void> {
  await unitChecks();

  console.log("\nHTTP: cap enforcement under a realistic payload\n");
  const c = client();
  let r = await c.fetch("/api/auth/sign-up/email", json({ email: EMAIL, password: PASSWORD, name: "Conc" }));
  if (r.status !== 200) throw new Error(`sign-up failed: ${r.status}`);
  r = await c.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "female" }));
  if (r.status >= 300) throw new Error(`onboarding failed: ${r.status}`);
  const u = await pgPool.query<{ id: string }>(`SELECT id FROM "user" WHERE email = $1`, [EMAIL]);
  const userId = u.rows[0]?.id;
  if (!userId) throw new Error("no user");

  const now = Date.now();
  const cardId = `imgconc${RUN}`;
  const lineageId = `imgconc-${RUN}-lin`;
  await pgPool.query(
    `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1,$2,NULL,$3)`,
    [cardId, JSON.stringify({ name: "Conc", spec: "chara_card_v3", description: "load test subject" }), now],
  );
  await pgPool.query(
    `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, tags_override, added_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, 'created', NULL, $4)`,
    [lineageId, userId, cardId, now],
  );
  // §10 A2: the generate subject names its character by the humane short ref.
  const lineageRef = await shortIdOf(pgPool, "character_lineage", lineageId);
  await credit({ userId, amountMicro: 2_000_000, source: "admin", refId: `imgconc-${RUN}` });

  const models = await getPublicImageCatalog();
  const model = models[0];
  if (!model) throw new Error("no enabled image model in the catalog");
  const before = (await getBalance(userId)).balanceMicro;

  const rssIdle = serverRssMb();
  const wave = await Promise.all(
    Array.from({ length: WAVE }, () =>
      c
        .fetch(
          "/api/images",
          json({ modelId: model.id, subject: { characterRef: lineageRef }, prompt: "load test portrait" }),
        )
        .then(async (res) => ({
          status: res.status,
          retryHeader: res.headers.get("Retry-After"),
          body: (await res.json().catch(() => ({}))) as Record<string, unknown>,
        })),
    ),
  );
  const rssLoaded = serverRssMb();

  const ok = wave.filter((w) => w.status === 200);
  const busy = wave.filter((w) => w.status === 503 && w.body.code === "busy");
  check(`exactly cap=${CAP} of ${WAVE} parallel generations succeed`, ok.length === CAP, `ok=${ok.length}`);
  check(`the other ${WAVE - CAP} get 503 busy`, busy.length === WAVE - CAP, `busy=${busy.length}`);
  check(
    "busy carries Retry-After header AND body retryAfterSec",
    busy.every((w) => w.retryHeader !== null && typeof w.body.retryAfterSec === "number"),
  );
  for (const w of ok) {
    const hash = w.body.hash;
    if (typeof hash === "string") deliveredHashes.push(hash);
  }
  check(
    "successful renders carry the realistic payload (delivered hash present)",
    deliveredHashes.length === CAP,
  );

  const after = (await getBalance(userId)).balanceMicro;
  check(
    `only the ${CAP} delivered images were charged (busy takes NO reserve)`,
    before - after === CAP * model.priceMicroPerImage,
    `charged ${before - after}µ, expected ${CAP * model.priceMicroPerImage}µ`,
  );

  // Slots release: one more generation after the wave completes goes through.
  const again = await c.fetch(
    "/api/images",
    json({ modelId: model.id, subject: { characterRef: lineageRef }, prompt: "after the wave" }),
  );
  const againBody = (await again.json().catch(() => ({}))) as { hash?: string };
  check("slots RELEASE — the next wave generates normally", again.status === 200, `status ${again.status}`);
  if (typeof againBody.hash === "string") deliveredHashes.push(againBody.hash);

  if (rssIdle != null && rssLoaded != null) {
    console.log(
      `\n  ℹ server RSS: ~${rssIdle} MB idle → ~${rssLoaded} MB during ${CAP}×${Math.round(FAKE_BYTES / 1e6)}MB in-flight (informational — arithmetic says +${Math.round((CAP * FAKE_BYTES * 4) / 1e6)} MB worst-case with screen copies)`,
    );
  }
}

async function cleanup(): Promise<void> {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    await wipeTestFootprint(pool, {
      emailLike: `imgconc-${RUN}%@local.dev`,
      cardIdLike: `imgconc${RUN}%`,
    });
  } finally {
    await pool.end().catch(() => {});
  }
  // The 1.9 MB dev blobs this run wrote.
  for (const hash of deliveredHashes) {
    rmSync(path.join(process.cwd(), "data", "blobs", hash), { force: true });
  }
}

const external = Boolean(process.env.CHAR_BASE);
const server = external ? null : bootServer();
try {
  if (!(await waitForServer())) throw new Error(`server on ${BASE} never became healthy`);
  await run();
} catch (err) {
  fail++;
  console.error("\x1b[31mFATAL\x1b[0m", err);
} finally {
  await cleanup().catch((e) => console.error("cleanup failed:", e));
  if (server?.pid) {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  process.exit(fail > 0 ? 1 : 0);
}
