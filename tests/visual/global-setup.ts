// Global setup for the visual crawl (docs/testing/visual-regression.md §4.4):
//   1. rotate .visual/crawl → .visual/crawl-prev (unfiltered runs only);
//   2. boot the ONE visual server and converge the fixtures (`seed:visual`
//      against it, so there is one boot);
//   3. sign each account in once → .visual/auth/<state>.json, every one
//      carrying char_consent=1 (D8);
//   4. warm every crawl route this run captures (next dev compiles on first hit;
//      a --grep run warms only its matches) and settle the side effects a first
//      visit has, so no capture depends on crawl order;
//   5. snapshot the rows a crawl must NOT write; the teardown re-reads them and
//      fails the run if any moved (analytics beacons, view counts, the wallet).
// The teardown also compiles the captures' machine-check rows into
// .visual/crawl/report.json (checks.ts).
// Playwright runs this BEFORE it loads the spec files (1.63: global-setup
// tasks precede the load task), so the specs read the manifest this run wrote.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, request, type APIRequestContext, type Browser } from "@playwright/test";
import pg from "pg";

import { numEnv } from "../../src/lib/env-flags.ts";
// Preloaded for its `@/` imports: Playwright maps tsconfig paths only while it
// loads this file, so warmUp's later `import("./crawl.urls.ts")` (which reaches
// this module) would fail to resolve them. Cached here, it never has to.
import "../../src/lib/community/urls.ts";
import { totp } from "../../scripts/totp.mjs";
import { readManifest } from "../../scripts/lib/visual-manifest.ts";
import { visualStripeWebhookSecret } from "../../scripts/lib/visual-flow.ts";
import {
  PINNED_BROWSER,
  ensureVisualDatabase,
  isGateMode,
  resetVisualDatabase,
  startVisualServer,
  visualDatabaseUrl,
} from "../../scripts/lib/visual-server.ts";
import { compileReport, gateFlagsOf, type CheckName, type CheckRow } from "./checks.ts";
import { VISUAL_BROWSER_WS } from "./playwright.config.ts";
import {
  AUTH_DIR,
  CRAWL_DIR,
  CRAWL_PREV_DIR,
  FLOWS_DIR,
  FLOWS_PREV_DIR,
  KNOWN_FLAGS_PATH,
  authFile,
  isUpdateRun,
  knownFlagsKey,
  readKnownFlags,
} from "./paths.ts";

const TOTP_PERIOD_MS = 30_000;
/** Per request; a cold route compiles in 2–60 s on `next dev`. */
const WARM_TIMEOUT_MS = 180_000;
/** A warm-up GET past this is a wedged server, not a slow compile: after the
 *  dev Postgres's crash recovery (9a saw two, minutes apart), the app's pool
 *  holds half-open sockets through Colima's port forward that never error, so
 *  every request on them hangs. The server is rebooted once, for a fresh pool.
 *  Calibrated on the 16-vCPU x86 host (slowest cold compile 14 s, 9a); a
 *  2-vCPU CI runner raises it through `VISUAL_WEDGED_MS` (§6.3), or a slow
 *  compile reads as a wedge and the warm-up restarts from nothing. */
const WEDGED_MS = numEnv(process.env.VISUAL_WEDGED_MS, 90_000);
/** How many times one run may reboot the server for that. The dev Postgres
 *  crashed twice inside one warm-up (9a, compare run 2). */
const MAX_REBOOTS = 3;
/** `next dev` restarts its own server process when the V8 heap passes 80 % of
 *  its limit (start-server.js, every request's `finally`). The restarted
 *  server serves 404 for deep routes — the cast portrait API, the admin chat
 *  page (9b; open item 23's symptom) — so every later capture diffs for no
 *  reason the diff images show. The teardown names it instead. The limit is
 *  50 % of the host's RAM unless NODE_OPTIONS sets `--max-old-space-size`
 *  (next-dev.js): 9a ran under ~15 GB on a 30 GB host and never restarted;
 *  the 4 GiB cap CI's nightly uses restarts within one viewport's crawl. */
const NEXT_RESTART_LINE = "Server is approaching the used memory threshold, restarting";

/** A run narrowed by a CLI filter — or to one viewport's projects by
 *  `VISUAL_VIEWPORTS` (CI's shard, §6.3) — overwrites only its own files in
 *  crawl/, so rotating would leave crawl/ partial and crawl-prev/ misleading. */
export function isFilteredRun(argv: readonly string[], viewports: string | undefined = process.env.VISUAL_VIEWPORTS): boolean {
  if (viewports?.trim()) return true;
  return argv.some((a) =>
    /^(-g|--grep|--grep-invert|--project|--last-failed|--only-changed)(=|$)/.test(a),
  );
}

/** The CLI's --grep / --grep-invert as a predicate over a test title, so a
 *  `--no-deps` filtered crawl warms only the pages it will capture. Playwright matches the
 *  full title (`crawl.spec.ts <state> <state> <row>`); a pattern that also names
 *  a project matches nothing here, and those pages compile on first capture. */
export function titleFilter(argv: readonly string[]): (title: string) => boolean {
  const arg = (...names: string[]): string | undefined => {
    for (let i = 0; i < argv.length; i++) {
      for (const n of names) {
        if (argv[i] === n) return argv[i + 1];
        if (argv[i]?.startsWith(`${n}=`)) return argv[i]?.slice(n.length + 1);
      }
    }
    return undefined;
  };
  // Playwright's own parsing: `/src/flags` literal, else case-insensitive.
  const re = (s: string): RegExp => {
    const m = /^\/(.*)\/([gi]*)$/.exec(s);
    return m ? new RegExp(m[1] ?? "", (m[2] ?? "").replace("g", "")) : new RegExp(s, "i");
  };
  // H-7: --grep does not filter DEPENDENCY projects, so without --no-deps the
  // five viewport projects still capture every row, and every row must warm.
  if (!argv.includes("--no-deps")) return () => true;
  const grep = arg("--grep", "-g");
  const invert = arg("--grep-invert");
  const g = grep === undefined ? null : re(grep);
  const gi = invert === undefined ? null : re(invert);
  return (title) => (!g || g.test(title)) && !gi?.test(title);
}

/** The crawl's own Chromium, or — in the gate — the pinned one in the
 *  container, which is the only browser a clean checkout has. */
async function launchBrowser(): Promise<Browser> {
  return VISUAL_BROWSER_WS ? chromium.connect(VISUAL_BROWSER_WS, { exposeNetwork: "<loopback>" }) : chromium.launch();
}

/**
 * The gate's guard (§6 rule 3): baselines are compared and written ONLY
 * against the pinned Linux Chromium. It asks the connected browser, never
 * process.platform: a macOS run with a remote browser is fine, a Linux host
 * running its own Chromium is not.
 */
async function requirePinnedBrowser(): Promise<void> {
  if (!VISUAL_BROWSER_WS) {
    throw new Error("visual gate: VISUAL_BROWSER_WS is unset — the gate only runs against the pinned browser server (npm run test:visual)");
  }
  const browser = await launchBrowser();
  try {
    const version = browser.version();
    const page = await browser.newPage();
    const platform = await page.evaluate(() => navigator.platform);
    await page.close();
    if (version !== PINNED_BROWSER.chromium || !platform.startsWith("Linux")) {
      throw new Error(
        `visual gate: the browser at ${VISUAL_BROWSER_WS} is Chromium ${version} on "${platform}", not the pinned ${PINNED_BROWSER.chromium} on Linux (${PINNED_BROWSER.image})`,
      );
    }
    console.log(`Gate browser: Chromium ${version} on ${platform} — the pinned ${PINNED_BROWSER.image}`);
  } finally {
    await browser.close();
  }
}

/** Regenerate known-flags.json from this run's report rows, merged over the
 *  existing entries so a filtered update run keeps the rest. Non-empty flag
 *  lists only; the file is reviewed in the PR beside the baselines. */
function writeKnownFlags(): void {
  const known = readKnownFlags();
  for (const dir of [CRAWL_DIR, FLOWS_DIR]) {
    const report = path.join(dir, "report.json");
    if (!existsSync(report)) continue;
    const rows = JSON.parse(readFileSync(report, "utf8")) as CheckRow[];
    for (const r of rows) {
      const key = knownFlagsKey(dir, r.state, r.name, r.viewport);
      const flags = gateFlagsOf(r);
      if (flags.length) known[key] = flags;
      else delete known[key];
    }
  }
  const sorted: Record<string, CheckName[]> = {};
  for (const k of Object.keys(known).sort()) sorted[k] = known[k] ?? [];
  writeFileSync(KNOWN_FLAGS_PATH, `${JSON.stringify(sorted, null, 2)}\n`);
  console.log(`Known flags: ${Object.keys(sorted).length} flagged captures → ${path.relative(process.cwd(), KNOWN_FLAGS_PATH)}`);
}

function rotate(dir: string, prev: string): void {
  if (!existsSync(dir)) return;
  rmSync(prev, { recursive: true, force: true });
  renameSync(dir, prev);
}

const CONSENT = {
  name: "char_consent",
  value: "1",
  domain: "localhost",
  path: "/",
  expires: -1,
  httpOnly: false,
  secure: false,
  sameSite: "Lax" as const,
};

async function expectOk(res: { ok(): boolean; status(): number; text(): Promise<string> }, what: string): Promise<void> {
  if (!res.ok()) throw new Error(`visual setup: ${what} failed: ${res.status()} ${(await res.text()).slice(0, 300)}`);
}

/** Sign one account in and write its storageState, plus the consent cookie. */
async function signIn(
  base: string,
  state: "rich" | "empty" | "admin",
  creds: { email: string; password: string; totpSecret?: string },
): Promise<void> {
  const ctx = await request.newContext({ baseURL: base, extraHTTPHeaders: { Origin: base } });
  try {
    await expectOk(
      await ctx.post("/api/auth/sign-in/email", { data: { email: creds.email, password: creds.password } }),
      `sign-in ${state}`,
    );
    if (state === "admin") {
      if (!creds.totpSecret) throw new Error("visual setup: manifest has no admin totpSecret — re-run `npm run seed:visual`");
      let vr = await ctx.post("/api/auth/two-factor/verify-totp", { data: { code: totp(creds.totpSecret) } });
      if (!vr.ok()) {
        // The seed may have just spent this window's code: try the next one.
        await new Promise((r) => setTimeout(r, TOTP_PERIOD_MS - (Date.now() % TOTP_PERIOD_MS) + 500));
        vr = await ctx.post("/api/auth/two-factor/verify-totp", { data: { code: totp(creds.totpSecret) } });
      }
      await expectOk(vr, "admin verify-totp");
    }
    const session = await ctx.get("/api/auth/get-session");
    const body: unknown = await session.json().catch(() => null);
    if (!body || typeof body !== "object" || !("user" in body)) {
      throw new Error(`visual setup: ${state} has no session after sign-in`);
    }
    const storage = await ctx.storageState();
    writeFileSync(authFile(state), JSON.stringify({ ...storage, cookies: [...storage.cookies, CONSENT] }, null, 2));
  } finally {
    await ctx.dispose();
  }
}

async function withVisualDb<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: visualDatabaseUrl() });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** The rows a crawl must leave untouched. Read before and after; any change
 *  means a capture wrote something a later capture could render. */
async function sideEffectSnapshot(): Promise<Record<string, string>> {
  return withVisualDb(async (client) => {
    const r = await client.query<Record<string, string>>(`SELECT
      (SELECT count(*) FROM analytics_event)::text AS analytics_events,
      (SELECT count(*) FROM entity_view)::text AS entity_views,
      (SELECT coalesce(sum(view_count), 0) FROM published_character)::text AS character_views,
      (SELECT coalesce(sum(view_count), 0) FROM published_chat)::text AS story_views,
      (SELECT coalesce(sum(view_count), 0) FROM published_image)::text AS image_views,
      (SELECT count(*) || ':' || coalesce(sum(amount_micro), 0) FROM wallet_ledger)::text AS wallet_ledger,
      (SELECT count(*) FROM wallet_reserve)::text AS wallet_reserves,
      (SELECT count(*) FROM usage_event)::text AS usage_events,
      (SELECT count(*) || ':' || coalesce(max("updatedAt")::text, '') FROM session)::text AS sessions`);
    return r.rows[0] ?? {};
  });
}

/** A deep route every healthy boot serves: `withUser` answers 401 JSON before
 *  any lookup. Twice on 2026-09-30 (2 of 8 boots, x86, Next 16 dev) a fresh
 *  `next dev` came up serving its HTML 404 page for every route below a
 *  certain depth — `/c/<id>/<slug>`, `/u/<handle>`, `/settings/billing/
 *  payments` (static!), `/admin/prompts/flows`, `POST /api/ideas/<ref>/deal`
 *  — while their parents and the shallow routes were fine, and stayed that
 *  way for the boot's life (open item 23). A reboot cleared it. */
const DEEP_ROUTE_PROBE = "/api/ideas/__visual_probe__/deal";
async function deepRoutesAlive(base: string): Promise<boolean> {
  try {
    const r = await fetch(`${base}${DEEP_ROUTE_PROBE}`, { method: "POST", signal: AbortSignal.timeout(WARM_TIMEOUT_MS) });
    return r.status === 401 && (r.headers.get("content-type") ?? "").includes("json");
  } catch {
    return false;
  }
}

/** GET every crawl URL this run will capture, once in its state: compiles the
 *  route, and fails fast on a redirect, 404 or 5xx — naming the row, before a
 *  single capture runs. */
async function warmUp(
  base: string,
  wanted: (title: string) => boolean,
  reboot: () => Promise<void>,
  reboots = 0,
): Promise<number> {
  if (!(await deepRoutesAlive(base))) {
    if (reboots >= MAX_REBOOTS) throw new Error(`visual setup: ${DEEP_ROUTE_PROBE} is not served after ${reboots} reboots — the dev server's deep routes are dead`);
    console.log(`  ${DEEP_ROUTE_PROBE} is not served (the boot lost its deep routes) — rebooting the visual server (${reboots + 1}/${MAX_REBOOTS})`);
    await reboot();
    return warmUp(base, wanted, reboot, reboots + 1);
  }
  // Imported here, after the seed: crawl.urls reads the manifest at load.
  const { CRAWL } = await import("./crawl.urls.ts");
  const captured = (state: string, name: string): boolean => wanted(`crawl.spec.ts ${state} ${state} ${name}`);
  const contexts = new Map<string, APIRequestContext>();
  const failures: string[] = [];
  let warmed = 0;
  try {
    for (const row of CRAWL) {
      for (const state of row.states.filter((s) => captured(s, row.name))) {
        warmed++;
        let ctx = contexts.get(state);
        if (!ctx) {
          ctx = await request.newContext({ baseURL: base, storageState: authFile(state) });
          contexts.set(state, ctx);
        }
        // One retry: under memory pressure a first-hit Turbopack compile has
        // stalled past the timeout, then served the next request normally
        // (measured on /admin/promo, session 5a). A request past WEDGED_MS
        // gets the server rebooted (once) and the warm-up started over: the
        // new server has compiled nothing, and every page warmed before the
        // reboot would otherwise pay its cold compile inside a capture
        // (measured 9a: 40–56 s captures, and two network-quiet failures).
        const get = (c: APIRequestContext, timeout: number) => c.get(row.path, { maxRedirects: 0, timeout });
        let res: Awaited<ReturnType<typeof get>>;
        try {
          res = await get(ctx, WEDGED_MS);
        } catch {
          if (reboots < MAX_REBOOTS) {
            console.log(`  ${state} ${row.path} hung ${WEDGED_MS / 1000} s — rebooting the visual server and warming again (${reboots + 1}/${MAX_REBOOTS})`);
            for (const c of contexts.values()) await c.dispose();
            contexts.clear();
            await reboot();
            return warmUp(base, wanted, reboot, reboots + 1);
          }
          res = await get(ctx, WARM_TIMEOUT_MS);
        }
        if (res.status() >= 300) {
          failures.push(`${state} ${row.name} ${row.path} → ${res.status()} ${res.headers()["location"] ?? ""}`);
        }
      }
    }
    // rich's /inbox (captured last) compiles through empty's row above.
  } finally {
    for (const ctx of contexts.values()) await ctx.dispose();
  }
  // Every failure a 404: the same dead-deep-routes boot, caught past the probe
  // (a real missing page fails again after the reboot, with the same list).
  if (failures.length && failures.every((f) => /→ 404 /.test(f)) && reboots < MAX_REBOOTS) {
    console.log(`  ${failures.length} warm-up rows 404 — rebooting the visual server and warming again (${reboots + 1}/${MAX_REBOOTS})`);
    await reboot();
    return warmUp(base, wanted, reboot, reboots + 1);
  }
  if (failures.length) throw new Error(`visual setup: warm-up found non-200 pages:\n  ${failures.join("\n  ")}`);

  // Guest view counts: /c, /s and /i/<id> count one view per viewer per 24 h in
  // their own render. The captures are real Chromium, so the first one must not
  // be the one that counts — a Chromium visit here takes that view first.
  // In the gate every public page gets its first view whatever the filter: a
  // /c overlay's stats row renders "1 VIEW" in a full run, and a filtered run
  // that skipped the visit would capture the row without it (measured 9a).
  const guestRows = CRAWL.filter(
    (r) =>
      r.states.includes("guest") && (isGateMode() || captured("guest", r.name)) && /^\/(c|s|i)\/[^/?]+/.test(r.path),
  );
  if (!guestRows.length) return warmed;
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ baseURL: base, storageState: authFile("guest") });
    // The first page load also compiles the client bundles: the warm timeout, not 30 s.
    for (const row of guestRows) await page.goto(row.path, { waitUntil: "load", timeout: WARM_TIMEOUT_MS });
  } finally {
    await browser.close();
  }
  return warmed;
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  const gate = isGateMode();
  if (!isFilteredRun(process.argv)) {
    rotate(CRAWL_DIR, CRAWL_PREV_DIR);
    rotate(FLOWS_DIR, FLOWS_PREV_DIR);
  }
  mkdirSync(CRAWL_DIR, { recursive: true });
  mkdirSync(AUTH_DIR, { recursive: true });

  if (gate) {
    // The gate (§6, §4.3): the pinned browser, then a FRESH world — a baseline
    // never depends on a database's history. The direct rail is the one CI has.
    await requirePinnedBrowser();
    process.env.VISUAL_FUND_RAIL ??= "direct";
    await resetVisualDatabase();
  } else {
    await ensureVisualDatabase();
  }
  // The flow specs fund throwaway users through the real test-mode top-up,
  // whose credit lands only through `stripe listen`'s signed webhook.
  const boot = () => startVisualServer({ stripeWebhookSecret: visualStripeWebhookSecret() });
  let server = await boot();
  try {
    const seed = spawnSync("npm", ["run", "seed:visual"], {
      env: { ...process.env, CHAR_BASE: server.base },
      stdio: "inherit",
    });
    if (seed.status !== 0) throw new Error(`visual setup: seed:visual failed (exit ${seed.status})`);

    const m = readManifest();
    const fixtureEmails = [m.accounts.rich.email, m.accounts.empty.email, m.accounts.admin.email];
    await withVisualDb((c) =>
      c.query(`DELETE FROM session WHERE "userId" IN (SELECT id FROM "user" WHERE email = ANY($1))`, [fixtureEmails]),
    );
    writeFileSync(authFile("guest"), JSON.stringify({ cookies: [CONSENT], origins: [] }, null, 2));
    await signIn(server.base, "rich", { email: m.accounts.rich.email, password: m.password });
    await signIn(server.base, "empty", { email: m.accounts.empty.email, password: m.password });
    await signIn(server.base, "admin", {
      email: m.accounts.admin.email,
      password: m.password,
      totpSecret: m.accounts.admin.totpSecret,
    });

    // One session per account, stamped at the anchor. /settings/account lists
    // "Signed in <createdAt>" (toLocaleString, seconds included) and the admin
    // user pages show "Last seen" = the latest session's updatedAt — real-clock
    // values of THIS run's sign-in, so every crawl rendered a new time (and each
    // sign-in added a row: the list grew by one per run). expiresAt stays real,
    // so Better Auth's refresh check (keyed on expiresAt) does not fire.
    await withVisualDb((c) =>
      c.query(
        `UPDATE session SET "createdAt" = $2, "updatedAt" = $2
          WHERE "userId" IN (SELECT id FROM "user" WHERE email = ANY($1))`,
        [fixtureEmails, m.anchor.iso],
      ),
    );

    console.log("Warming the crawl routes this run captures…");
    const t0 = Date.now();
    const warmed = await warmUp(server.base, titleFilter(process.argv), async () => {
      await server.stop();
      server = await boot();
    });
    console.log(`  warm in ${Math.round((Date.now() - t0) / 1000)} s (${warmed} page-states)`);

    const before = await sideEffectSnapshot();
    return async () => {
      try {
        console.log(`Machine checks: ${compileReport()} rows → .visual/crawl/report.json`);
        const flowRows = compileReport(FLOWS_DIR);
        if (flowRows) console.log(`Machine checks: ${flowRows} rows → .visual/flows/report.json`);
        const after = await sideEffectSnapshot();
        const moved = Object.keys(before).filter((k) => before[k] !== after[k]);
        if (moved.length) {
          throw new Error(
            `visual crawl wrote rows it must not: ${moved.map((k) => `${k} ${before[k]} → ${after[k]}`).join(", ")}`,
          );
        }
        console.log(`Side-effect check: unchanged (${Object.entries(after).map(([k, v]) => `${k}=${v}`).join(" ")})`);
        const restarts = readFileSync(server.logFile, "utf8").split(NEXT_RESTART_LINE).length - 1;
        if (restarts) {
          throw new Error(
            `visual server: next dev restarted itself ${restarts}× on its memory threshold (${path.relative(process.cwd(), server.logFile)}) — every capture after it is suspect; raise --max-old-space-size (NODE_OPTIONS) or lower the worker count`,
          );
        }
        if (gate && isUpdateRun()) writeKnownFlags();
      } finally {
        await server.stop();
      }
    };
  } catch (err) {
    await server.stop();
    throw err;
  }
}

