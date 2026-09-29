// The ONE per-capture function (docs/testing/visual-regression.md §4.4), and
// the test fixture every visual spec uses. Every capture also runs the machine
// checks (checks.ts, §4.4.2) and appends its row to .visual/crawl/report.json;
// keep every capture going through it.

import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { test as base, type Page, type TestInfo } from "@playwright/test";
import sharp from "sharp";

import { ANALYTICS_EVENTS_API } from "../../src/lib/api-urls.ts";
import { readManifest } from "../../scripts/lib/visual-manifest.ts";
import type { CrawlRow, State } from "./crawl.urls.ts";
import { appendRow, collectEvents, domChecks, flagsOf, type CheckRow } from "./checks.ts";
import { VIEWPORTS, type ViewportName } from "./playwright.config.ts";
import { CRAWL_DIR } from "./paths.ts";

export const MASK_CSS_PATH = path.resolve("tests", "visual", "mask.css");
const MASK_CSS = readFileSync(MASK_CSS_PATH, "utf8");
const DISPLAY_NOW = readManifest().displayNow.iso;

/** Network quiet = no request in flight for this long… */
const QUIET_MS = 500;
/** …within this cap. A page that never goes quiet is a poller, i.e.
 *  nondeterminism, and fails rather than being captured mid-poll. */
const QUIET_CAP_MS = 20_000;
/** Pages taller than this many viewports also get viewport-height tiles: a tall
 *  full-page PNG is downscaled when viewed and small defects vanish. */
const TILE_THRESHOLD = 3;

/**
 * Every visual test's page, before its first navigation:
 *  - the browser clock frozen at the display instant the server renders
 *    against (CHAR_FAKE_NOW) — `Date` is fixed, timers still run;
 *  - the analytics beacon answered locally, so a crawl writes no
 *    `analytics_event` rows that /admin/analytics would then count.
 */
export const test = base.extend<{ visualPage: void }>({
  visualPage: [
    async ({ page }, use) => {
      await page.clock.setFixedTime(DISPLAY_NOW);
      await page.route(
        (url) => url.pathname === ANALYTICS_EVENTS_API,
        (route) => route.fulfill({ status: 204 }),
      );
      await use();
    },
    { auto: true },
  ],
});

export const expect = test.expect;

/** The §1 viewport a project renders at (`metadata.viewport` in the config). */
export function viewportOf(testInfo: TestInfo): ViewportName {
  const name: unknown = testInfo.project.metadata.viewport;
  const v = VIEWPORTS.find((x) => x.name === name);
  if (!v) throw new Error(`project ${testInfo.project.name} has no known metadata.viewport`);
  return v.name;
}

/** Counts in-flight requests from the moment it is attached. */
function trackRequests(page: Page): { pending: Set<string> } {
  const pending = new Set<string>();
  const key = (r: { url(): string; method(): string }): string => `${r.method()} ${r.url()}`;
  page.on("request", (r) => pending.add(key(r)));
  page.on("requestfinished", (r) => pending.delete(key(r)));
  page.on("requestfailed", (r) => pending.delete(key(r)));
  return { pending };
}

async function networkQuiet(page: Page, pending: Set<string>): Promise<void> {
  const deadline = Date.now() + QUIET_CAP_MS;
  let quietSince = pending.size === 0 ? Date.now() : 0;
  while (Date.now() < deadline) {
    if (pending.size === 0) {
      if (!quietSince) quietSince = Date.now();
      if (Date.now() - quietSince >= QUIET_MS) return;
    } else {
      quietSince = 0;
    }
    await page.waitForTimeout(50);
  }
  throw new Error(`network never went quiet for ${QUIET_MS} ms within ${QUIET_CAP_MS} ms: ${[...pending].join(", ")}`);
}

/** Load every image, below the fold included (a full-page shot does not
 *  scroll, so `loading=lazy` would stay unloaded), and wait until decoded. */
async function loadImages(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const imgs = [...document.images];
    for (const img of imgs) if (img.loading === "lazy") img.loading = "eager";
    await Promise.all(
      imgs.map((img) =>
        img.complete
          ? img.decode().catch(() => undefined)
          : new Promise<void>((resolve) => {
              img.addEventListener("load", () => resolve(), { once: true });
              img.addEventListener("error", () => resolve(), { once: true });
            }),
      ),
    );
  });
}

export interface CaptureOpts {
  state: State;
  row: Pick<CrawlRow, "name" | "path">;
  viewport: ViewportName;
  /** Extra page-specific settling, after the network is quiet. */
  settle?: (page: Page) => Promise<void>;
}

export interface CaptureResult {
  file: string;
  /** Full-page height in CSS px. */
  height: number;
  tiles: string[];
}

/**
 * Navigate, wait (hydration marker → images → network quiet → fonts), run the
 * machine checks, then write the full-page PNG —
 * `.visual/crawl/<state>/<name>--<viewport>.png` — plus viewport-height tiles
 * for a page taller than 3 viewports, and append the capture's report row.
 * Checks (a)–(e) are data only. An unexpected redirect, 4xx or 5xx (check f)
 * is recorded and captured too, then throws: a capture of the wrong page is a
 * failure, never a skip.
 */
export async function capture(page: Page, opts: CaptureOpts): Promise<CaptureResult> {
  const { state, row, viewport } = opts;
  const { pending } = trackRequests(page);
  const events = collectEvents(page);

  const res = await page.goto(row.path, { waitUntil: "load" });
  const final = new URL(page.url());
  const finalPath = `${final.pathname}${final.search}`;
  const redirected = Boolean(res?.request().redirectedFrom());
  const status = res?.status() ?? null;
  const navigation =
    status === null || status >= 400 || redirected || finalPath !== row.path ? { status, finalPath, redirected } : null;

  try {
    await page.locator('html[data-hydrated="1"]').waitFor({ state: "attached", timeout: navigation ? 10_000 : undefined });
    // Quiet BEFORE touching the DOM: the marker fires when the root layout
    // hydrates, and a Suspense boundary can still be hydrating after it. Flipping
    // `loading` on an <img> React has not hydrated yet is an attribute mismatch
    // (measured: a hydration warning plus a dev-overlay request that never ends).
    await networkQuiet(page, pending);
    await loadImages(page);
    await networkQuiet(page, pending);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    if (opts.settle) {
      await opts.settle(page);
      await networkQuiet(page, pending);
    }
  } catch (err) {
    // A wrong page (an error page may never hydrate) is still captured as-is.
    if (!navigation) throw err;
  }

  const vpDef = VIEWPORTS.find((v) => v.name === viewport);
  const touch = Boolean(vpDef && "hasTouch" in vpDef.use && vpDef.use.hasTouch);
  const dom = await domChecks(page, touch);

  const dir = path.join(CRAWL_DIR, state);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${row.name}--${viewport}.png`);
  const png = await page.screenshot({
    path: file,
    fullPage: true,
    animations: "disabled",
    caret: "hide",
    style: MASK_CSS,
  });

  const vp = page.viewportSize();
  const meta = await sharp(png).metadata();
  const scale = vp && meta.width ? meta.width / vp.width : 1;
  const tileH = vp ? Math.round(vp.height * scale) : 0;
  const fullH = meta.height ?? 0;
  const tiles: string[] = [];
  const tileDir = path.join(CRAWL_DIR, "tiles", state);
  mkdirSync(tileDir, { recursive: true });
  // A filtered run overwrites crawl/ in place, so this capture's tiles from an
  // earlier run go first: a page that got shorter (fewer tiles, or none) would
  // otherwise keep stale ones beside its new full-page PNG (H-24).
  const tilePrefix = `${row.name}--${viewport}--`;
  for (const f of readdirSync(tileDir)) if (f.startsWith(tilePrefix)) rmSync(path.join(tileDir, f));
  if (tileH > 0 && fullH > TILE_THRESHOLD * tileH) {
    for (let top = 0, i = 1; top < fullH; top += tileH, i++) {
      const tile = path.join(tileDir, `${row.name}--${viewport}--${String(i).padStart(2, "0")}.png`);
      await sharp(png)
        .extract({ left: 0, top, width: meta.width ?? 0, height: Math.min(tileH, fullH - top) })
        .png()
        .toFile(tile);
      tiles.push(tile);
    }
  }
  const height = Math.round(fullH / scale);

  const report: Omit<CheckRow, "flags"> = {
    state,
    name: row.name,
    viewport,
    viewportWidth: vp?.width ?? 0,
    path: row.path,
    file: path.relative(CRAWL_DIR, file),
    height,
    tiles: tiles.length,
    ...events,
    ...dom,
    navigation,
  };
  appendRow({ ...report, flags: flagsOf(report) });

  if (navigation) {
    throw new Error(`${row.path}: HTTP ${status ?? "no response"}, ended at ${finalPath}${redirected ? " (redirected)" : ""}`);
  }
  return { file, height, tiles };
}
