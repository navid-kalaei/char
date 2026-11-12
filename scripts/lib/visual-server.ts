// The ONE server + database every visual-regression session renders against
// (docs/testing/visual-regression.md §4.1, §4.3). The seed boots through it
// today; the crawl, the flow specs and the real-content pass boot through it
// later, so every screenshot comes from the same environment and the same data.
//
//   const db = await ensureVisualDatabase();        // create + migrate char_visual
//   const server = await startVisualServer();       // next dev on :3210
//   … fetch(`${server.base}/…`) …
//   await server.stop();
//
// Why each piece:
//   • OWN DATABASE (`char_visual`). /admin/users, /admin/analytics and
//     /admin/moderation render the WHOLE database; on the dev DB they are
//     dominated by dev accounts that drift. The dev DB is refused outright.
//   • OWN PORT (3210, VISUAL_PORT overrides) and OWN dist dir (.next-visual,
//     wiped every boot: it holds unstable_cache data — Discover and story
//     reaction totals are cached 300 s, so a stale dir renders pre-seed numbers).
//     The user's running `next dev` and its .next are never touched.
//   • PINNED ENV. Every value that changes a rendered pixel or makes an outbound
//     call is set explicitly, so a capture does not depend on one developer's
//     .env.local (CI has none). An explicit "" beats .env.local: @next/env only
//     fills a key that is undefined in process.env.
//   • `next dev`, never a production build: `next start` sets NODE_ENV=production,
//     which disables every CHAR_FAKE_* seam by design.
//
// Relative imports only, so this loads under scripts/ts-register.mjs (the seed)
// and under Playwright's loader (the crawl) alike.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parseEnv } from "node:util";
import pg from "pg";
import { z } from "zod";

import { numEnv, truthyEnv } from "../../src/lib/env-flags.ts";
import { testModerationEnv } from "../test-support.ts";

export const VISUAL_PORT = numEnv(process.env.VISUAL_PORT, 3210);
export const VISUAL_DIST_DIR = ".next-visual";
export const VISUAL_DB = "char_visual";

// ── The gate (session 9a, §6) ────────────────────────────────────────────────
/** `VISUAL_GATE=1`: the assertion suite (`test:visual`, `test:visual:update`),
 *  as opposed to the capture-only crawl. Gate mode drops and reseeds the
 *  database, funds flow users through the direct rail, pins the Stripe keys to
 *  a dummy test-mode pair, requires the pinned Linux browser, and asserts every
 *  capture against its committed baseline. */
export const isGateMode = (): boolean => truthyEnv(process.env.VISUAL_GATE);
/** The Playwright browser server's port (D11's 3200 range; the app is 3210). */
export const VISUAL_BROWSER_PORT = 3211;
/** The container the gate starts (`docker rm -f` clears a stale one). */
export const VISUAL_BROWSER_CONTAINER = "char-visual-browser";
/** The browser container's memory cap for N Playwright workers: `run-server`
 *  launches one Chromium per connecting worker, so a fixed cap OOMs as N
 *  grows (3 GiB was measured fine at 1 worker, 9a). 2 GiB of headroom plus
 *  1 GiB per worker; the measured peaks per N are in §6.1. */
export const browserMemoryGiB = (workers: number): number => 2 + 1 * Math.max(1, Math.floor(workers));

// Anchored on the repo root, not import.meta.url: Playwright compiles this file
// to CommonJS (no "type": "module"), where import.meta is a syntax error.
const require = createRequire(path.resolve("package.json"));
const playwrightVersion = z.object({ version: z.string() }).parse(require("@playwright/test/package.json")).version;
// browsers.json is not in playwright-core's `exports`, so it is read beside its package.json.
const browsersJson = z
  .object({ browsers: z.array(z.object({ name: z.string(), browserVersion: z.string().optional() })) })
  .parse(JSON.parse(readFileSync(path.join(path.dirname(require.resolve("playwright-core/package.json")), "browsers.json"), "utf8")));
/** The pinned browser, derived from the installed `@playwright/test` — the
 *  image tag and the Chromium version the update guard compares against are
 *  never re-typed literals (§6 rule 1). */
export const PINNED_BROWSER = {
  playwright: playwrightVersion,
  image: `mcr.microsoft.com/playwright:v${playwrightVersion}-noble`,
  chromium: browsersJson.browsers.find((b) => b.name === "chromium")?.browserVersion ?? "",
};
if (!PINNED_BROWSER.chromium) throw new Error("visual-server: playwright-core/browsers.json names no chromium");
/** A syntactically valid test-mode pair that check-env's mode and 16-char
 *  account-fingerprint rules accept. It configures the top-up UI (a blank key
 *  hides it) and is what CI sets as a plain literal (D13: no new secrets).
 *  Nothing renders through Stripe: no page load calls it, and the flows answer
 *  every intent/card call in the browser and fail on any *.stripe.com request. */
export const VISUAL_STRIPE_KEYS = {
  STRIPE_SECRET_KEY: "sk_test_visualgatefake0000000000000000",
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_visualgatefake0000000000000000",
};
/** The ONE display instant (decision D4, §4.4). The server renders every
 *  "3d ago", window and chart against it (CHAR_FAKE_NOW → src/lib/now.ts
 *  displayNowMs), the seed anchors its rows to it, and the crawl pins the
 *  browser to it with page.clock.setFixedTime (the manifest's `displayNow`). */
export const VISUAL_DISPLAY_NOW = "2026-09-15T12:00:00Z";
/** Program-owned image bytes (CHAR_BLOB_DIR → src/lib/images/blobs.ts). The dev
 *  DB's `data/blobs` is content-addressed and SHARED by hash, so a purge decided
 *  against char_visual could delete bytes the dev DB still serves. */
export const VISUAL_BLOB_DIR = path.resolve(".visual", "blobs");
const LOG_DIR = path.resolve(".visual", "logs");
const BOOT_TIMEOUT_MS = 240_000;
const STOP_GRACE_MS = 10_000;

/** `.env.local` as a map — read, never merged into process.env. */
export function envLocal(): Record<string, string | undefined> {
  try {
    return parseEnv(readFileSync(".env.local", "utf8"));
  } catch {
    return {};
  }
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
/** host:port/name, loopback aliases folded — two URLs naming one database. */
function dbIdentity(u: URL): string {
  const host = LOOPBACK.has(u.hostname) ? "loopback" : u.hostname.toLowerCase();
  return `${host}:${u.port || "5432"}/${decodeURIComponent(u.pathname.slice(1))}`;
}

/**
 * The visual database's URL: `VISUAL_DATABASE_URL` when set (CI's seam), else
 * the dev `DATABASE_URL` from .env.local with its database swapped for
 * `char_visual`. THROWS if the result is the dev database (host, port and name
 * compared, loopback aliases folded) — pinned by `npm run test:visual-server`.
 */
export function visualDatabaseUrl(
  { visualUrl, devUrl }: { visualUrl: string | undefined; devUrl: string | undefined } = {
    visualUrl: process.env.VISUAL_DATABASE_URL,
    devUrl: envLocal().DATABASE_URL,
  },
): string {
  let target: URL;
  if (visualUrl?.trim()) {
    target = new URL(visualUrl.trim());
  } else {
    if (!devUrl) {
      throw new Error("visual-server: set VISUAL_DATABASE_URL, or DATABASE_URL in .env.local to derive it from");
    }
    target = new URL(devUrl);
    target.pathname = `/${VISUAL_DB}`;
  }
  if (devUrl && dbIdentity(target) === dbIdentity(new URL(devUrl))) {
    throw new Error(`visual-server: refusing the dev database (${dbIdentity(target)}) — the program owns its own`);
  }
  return target.toString();
}

/** Create the visual database if absent, then bring it fully up with
 *  `npm run db:setup` (Better Auth tables first, then Drizzle). Idempotent;
 *  runs every time so a new migration or auth plugin lands before a capture. */
export async function ensureVisualDatabase(): Promise<string> {
  const url = visualDatabaseUrl();
  const maintenance = new URL(url);
  const name = decodeURIComponent(maintenance.pathname.slice(1));
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`visual-server: unsafe database name ${name}`);
  maintenance.pathname = "/postgres";
  const client = new pg.Client({ connectionString: maintenance.toString() });
  await client.connect();
  try {
    const found = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (!found.rowCount) {
      await client.query(`CREATE DATABASE "${name}"`);
      console.log(`  created database ${name}`);
    }
  } finally {
    await client.end();
  }
  await dbSetup(url, name);
  return url;
}

/**
 * Gate mode's fresh world (§4.3): every schema in `char_visual` dropped (its
 * tables, the vector extension, drizzle's migration log) and the program's
 * blob dir wiped, then migrated again from nothing. A baseline must never
 * depend on a database's history. The database itself is kept rather than
 * dropped: the dev Postgres (pgvector pg18) went into crash recovery minutes
 * after each `DROP DATABASE … WITH (FORCE)` in 9a's first two gate runs, and
 * a schema drop leaves nothing a page can render either. Refuses the dev
 * database through visualDatabaseUrl(), like every other reader.
 */
export async function resetVisualDatabase(): Promise<string> {
  const url = await ensureVisualDatabase();
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ nspname: string }>(
      `SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema'`,
    );
    for (const { nspname } of rows) await client.query(`DROP SCHEMA "${nspname}" CASCADE`);
    await client.query(`CREATE SCHEMA public`);
    console.log(`  reset database ${name}: dropped ${rows.map((r) => r.nspname).join(", ")}`);
  } finally {
    await client.end();
  }
  rmSync(VISUAL_BLOB_DIR, { recursive: true, force: true });
  await dbSetup(url, name);
  return url;
}

async function dbSetup(url: string, name: string): Promise<void> {
  const setup = spawnSync("npm", ["run", "db:setup"], {
    env: { ...process.env, DATABASE_URL: url },
    encoding: "utf8",
  });
  if (setup.status !== 0) {
    console.error(setup.stdout, setup.stderr);
    throw new Error(`visual-server: db:setup failed on ${name} (exit ${setup.status})`);
  }
}

/**
 * The pinned environment (visual-regression.md §4.1 has the table and the
 * reason for each). Keys NOT listed are inherited from .env.local and have no
 * rendered or outbound effect — the table says which.
 */
export function visualEnv(
  opts: { port?: number; distDir?: string; stripeWebhookSecret?: string } = {},
): Record<string, string> {
  const port = opts.port ?? VISUAL_PORT;
  const base = `http://localhost:${port}`;
  const local = envLocal();

  // Stripe is test mode only. Absent keys are fine (CI has none — D13); a
  // live key is not. The gate renders against the dummy pair, never a
  // developer's own, so local and CI baselines agree.
  const gate = isGateMode();
  const sk = gate ? VISUAL_STRIPE_KEYS.STRIPE_SECRET_KEY : (process.env.STRIPE_SECRET_KEY ?? local.STRIPE_SECRET_KEY ?? "");
  const pk = gate
    ? VISUAL_STRIPE_KEYS.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
    : (process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? local.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "");
  if (sk && !sk.startsWith("sk_test_")) throw new Error("visual-server: STRIPE_SECRET_KEY is not sk_test_… — refusing");
  if (pk && !pk.startsWith("pk_test_")) {
    throw new Error("visual-server: NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY is not pk_test_… — refusing");
  }

  return {
    NEXT_DIST_DIR: opts.distDir ?? VISUAL_DIST_DIR,
    PORT: String(port),
    DATABASE_URL: visualDatabaseUrl(),
    // Stripe return URLs and Better Auth's baseURL point HERE, not at :3000.
    APP_URL: base,
    BETTER_AUTH_URL: base,

    // Provider fakes (HTTP only — reserve/settle/debit stay real).
    CHAR_FAKE_INFERENCE: "1",
    CHAR_FAKE_IMAGE: "1",
    // Headless sign-in.
    TURNSTILE_SECRET_KEY: "",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
    AUTH_DISABLE_RATELIMIT: "1",
    REQUIRE_EMAIL_VERIFICATION: "0",
    NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION: "0",
    // Discord: no live online count, no invite modal/links, no OAuth button.
    DISCORD_GUILD_ID: "",
    NEXT_PUBLIC_DISCORD_INVITE_URL: "",
    NEXT_PUBLIC_DISCORD_AUTH_ENABLED: "0",
    DISCORD_CLIENT_ID: "",
    DISCORD_CLIENT_SECRET: "",
    // The settings footer's social links (settings/layout.tsx reads these at
    // render): off, so a developer's .env.local cannot add a row to every
    // /settings/* baseline that CI (which has none) would then fail.
    NEXT_PUBLIC_SOCIAL_X_URL: "",
    NEXT_PUBLIC_SOCIAL_REDDIT_URL: "",
    NEXT_PUBLIC_SOCIAL_GITHUB_URL: "",
    // Browse-surface gates: the gallery on at the product threshold (the seed
    // publishes 26 ≥ 24), the Stories nav at 1 (the seed publishes one story).
    CHAR_GALLERY: "on",
    // Private chats ship OFF; the private-chats flow spec creates one.
    CHAR_PRIVATE_CHATS: "on",
    // …and one managed model has no zero-retention route, so the private
    // model picker pins its "unavailable in private chats" row (fake inference
    // never loads the real provider roster).
    CHAR_FAKE_ZDR_INELIGIBLE: "char-saga",
    CHAR_GALLERY_NAV_MIN: "24",
    CHAR_STORIES_NAV_MIN: "1",
    // Moderation posture, stated — the same one CI's database job uses.
    ...testModerationEnv(),

    // No outbound traffic: analytics, email, Discord billing alerts, crypto
    // rail, prompt tracing, provider sweeps.
    NEXT_PUBLIC_POSTHOG_KEY: "",
    RESEND_API_KEY: "",
    CHAR_FAKE_EMAIL_LOG: path.resolve(".visual", "mail.log"),
    DISCORD_BILLING_WEBHOOK_URL: "",
    NOWPAYMENTS_API_KEY: "",
    NOWPAYMENTS_IPN_SECRET: "",
    CHAR_PROMPT_PLATFORM: "fake",
    LANGFUSE_HOST: "",
    LANGFUSE_PUBLIC_KEY: "",
    LANGFUSE_SECRET_KEY: "",
    CHAR_PROMPT_TEST_API_KEY: "",
    // Background sweeps that call providers or rewrite catalog prices after a
    // 5–10 min warmup — mid-crawl drift. 0 = off (instrumentation-node.ts).
    CHAR_HOST_HEALTH_INTERVAL_MS: "0",
    CHAR_SNAPSHOT_INTERVAL_MS: "0",
    CHAR_REALIZED_MARGIN_INTERVAL_MS: "0",
    CHAR_PAYMENT_WATCH_INTERVAL_MS: "0",
    CHAR_OBS_HEARTBEAT_INTERVAL_MS: "0",
    // The per-provider image breaker (failure-watch.ts) opens after 3
    // consecutive render failures, fakes included, and refuses every render
    // for 5 min. A flow's DELIBERATE fake failure is not a provider outage,
    // and there is no provider under CHAR_FAKE_IMAGE to protect: three
    // viewports' failing-idea builds in a row left the next viewport's real
    // portrait with "model_unavailable" (9a). 0 = off.
    CHAR_IMAGE_BREAKER_THRESHOLD: "0",

    // Always on, deliberately (a GlitchTip outage must not block a capture
    // boot). It skips only the BOOT probe: an inherited SENTRY_DSN still reports.
    CHAR_ALLOW_NO_OBSERVABILITY: "1",
    ...(sk ? { STRIPE_SECRET_KEY: sk } : {}),
    ...(pk ? { NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: pk } : {}),
    ...(opts.stripeWebhookSecret ? { STRIPE_WEBHOOK_SECRET: opts.stripeWebhookSecret } : {}),

    // Test seams (dev-only; check-env refuses all three in a prod env file).
    CHAR_VISUAL_SERVER: "1", // next.config.mjs → devIndicators: false (no "N" badge)
    CHAR_BLOB_DIR: VISUAL_BLOB_DIR,
    CHAR_FAKE_NOW: VISUAL_DISPLAY_NOW, // display clock only; business logic stays real
    // The model catalogs, pinned to the COMMITTED examples. The defaults
    // (data/{char,image}-models.yaml) are gitignored per-developer files, so an
    // unpinned server rendered whatever one machine had: model lists and
    // prices differed per host, and a fresh host (or CI) had none, so the seed
    // failed "no standard-tier image model".
    CHAR_MODELS_CONFIG: path.resolve("data", "char-models.example.yaml"),
    CHAR_IMAGE_MODELS_CONFIG: path.resolve("data", "image-models.example.yaml"),
    // The SERVER's zone, pinned: a server-rendered `toLocaleDateString` /
    // `Intl.DateTimeFormat` without a timeZone formats in the process zone, so an
    // unpinned host renders the 00:00Z anchor as "Sep 4" west of UTC. The
    // browser half is pinned by the Playwright context (`timezoneId: 'UTC'`).
    TZ: "UTC",
  };
}

export interface VisualServer {
  base: string;
  port: number;
  /** The server's combined stdout/stderr. */
  logFile: string;
  stop(): Promise<void>;
}

async function answers(base: string): Promise<boolean> {
  try {
    await fetch(`${base}/api/auth/get-session`, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Boot an isolated `next dev` with the pinned env. `extraEnv` wins over it —
 * that is how a later session runs a second instance with the fakes (or the
 * display clock: `CHAR_FAKE_NOW: ""`) off. To switch a flag OFF pass "" (never omit it: an absent key
 * falls back to .env.local). Refuses a port something already answers on, so
 * a capture never silently hits a server booted with other env.
 */
export async function startVisualServer(
  opts: { port?: number; distDir?: string; extraEnv?: Record<string, string>; stripeWebhookSecret?: string } = {},
): Promise<VisualServer> {
  const port = opts.port ?? VISUAL_PORT;
  const distDir = opts.distDir ?? VISUAL_DIST_DIR;
  const base = `http://localhost:${port}`;
  if (await answers(base)) {
    throw new Error(`visual-server: something already answers on :${port} — stop it, or pick another VISUAL_PORT`);
  }
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(LOG_DIR, { recursive: true });
  const logFile = path.join(LOG_DIR, `server-${port}.log`);
  const log = createWriteStream(logFile);

  console.log(`Booting visual next dev on :${port} (NEXT_DIST_DIR=${distDir}, log ${path.relative(process.cwd(), logFile)})…`);
  const child: ChildProcess = spawn("npx", ["next", "dev", "-p", String(port)], {
    env: { ...process.env, ...visualEnv({ port, distDir, stripeWebhookSecret: opts.stripeWebhookSecret }), ...opts.extraEnv },
    detached: true, // own process group, so stop() takes next's workers with it
    stdio: ["ignore", "pipe", "pipe"],
  });
  let tail = "";
  const onData = (d: Buffer): void => {
    log.write(d);
    tail = (tail + d.toString()).slice(-4000);
  };
  child.stdout?.on("data", onData);
  child.stderr?.on("data", onData);
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  let gone = false;
  void exited.then(() => (gone = true));

  const killGroup = (signal: NodeJS.Signals): void => {
    if (gone || !child.pid) return;
    try {
      process.kill(-child.pid, signal);
    } catch {
      /* already gone */
    }
  };
  // Ctrl-C / kill / a crash in the caller must never orphan a server on the port.
  const onSignal = (signal: NodeJS.Signals): void => {
    killGroup("SIGTERM");
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  const onExit = (): void => killGroup("SIGKILL");
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  process.once("exit", onExit);

  const stop = async (): Promise<void> => {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    process.off("exit", onExit);
    killGroup("SIGTERM");
    const timer = setTimeout(() => killGroup("SIGKILL"), STOP_GRACE_MS);
    await exited;
    clearTimeout(timer);
    log.end();
  };

  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  while (Date.now() < deadline && !gone) {
    try {
      const r = await fetch(`${base}/api/auth/get-session`);
      if (r.status < 500) return { base, port, logFile, stop };
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  await stop();
  throw new Error(`visual-server: never came up on :${port}${gone ? " (process exited)" : ""}\n${tail}`);
}
