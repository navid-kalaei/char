// The ONE per-capture function (docs/testing/visual-regression.md §4.4), and
// the test fixture every visual spec uses. Every capture also runs the machine
// checks (checks.ts, §4.4.2) and appends its row to .visual/crawl/report.json;
// keep every capture going through it.

import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { test as base, type CDPSession, type Page, type Request, type Route, type TestInfo } from "@playwright/test";
import sharp from "sharp";

import { ANALYTICS_EVENTS_API } from "../../src/lib/api-urls.ts";
import { readManifest } from "../../scripts/lib/visual-manifest.ts";
import { isGateMode } from "../../scripts/lib/visual-server.ts";
import type { CrawlRow, State } from "./crawl.urls.ts";
import { appendRow, collectEvents, domChecks, flagsOf, gateFlagsOf, type CheckName, type CheckRow } from "./checks.ts";
import { VIEWPORTS, type ViewportName } from "./playwright.config.ts";
import { CRAWL_DIR, FLOWS_DIR, KNOWN_FLAGS_PATH, VISUAL_DIR, knownFlagsKey, readKnownFlags } from "./paths.ts";

export const MASK_CSS_PATH = path.resolve("tests", "visual", "mask.css");
const MASK_CSS = readFileSync(MASK_CSS_PATH, "utf8");
const DISPLAY_NOW = readManifest().displayNow.iso;
const GATE = isGateMode();
/** The machine-check flags each capture is KNOWN to carry (§4.4.2), committed
 *  beside the baselines and regenerated only by an update run. In gate mode a
 *  capture's flags must equal its entry exactly: a new overflow or console
 *  error fails the run even when the pixels match, and a flag that went away
 *  fails too, until the file is regenerated. */
const KNOWN_FLAGS: Record<string, CheckName[]> = GATE ? readKnownFlags() : {};
/** `--update-snapshots` was given: the run that (re)writes baselines. Read
 *  from the config, because a WORKER's process.argv is Playwright's own, not
 *  the CLI's — an argv check here silently read "compare" on the first update
 *  run and failed every flagged capture (9a). */
const updating = (): boolean => {
  const mode = test.info().config.updateSnapshots;
  return mode === "all" || mode === "changed";
};
/** Every `<section>/<state>/<name>--<viewport>` this worker has shot → the
 *  test that shot it. The baseline template carries no project suffix, so a
 *  second capture under one name from ANOTHER test would silently overwrite
 *  the first's baseline; the same test shooting it again is a retry. One
 *  worker (the config's default); with `--workers=N` the check is per worker. */
const SHOT_KEYS = new Map<string, string>();

/** Served in place of Stripe.js (any js.stripe.com script). The studio room
 *  loads it on EVERY page view — `top-up-sheet.tsx` imports `@stripe/stripe-js`,
 *  whose loadStripe injects the script at import time (the `/pure` entry is the
 *  lazy one) — so without this, every studio capture made a live request to
 *  Stripe. The stub satisfies @stripe/react-stripe-js (`isStripe`) and the
 *  methods Elements/PaymentElement call, all no-ops; it renders nothing. */
const STRIPE_JS_STUB = `window.Stripe = function () {
  const el = { mount() {}, unmount() {}, destroy() {}, on() { return el; }, off() { return el; }, once() { return el; },
    update() {}, focus() {}, blur() {}, clear() {}, collapse() {} };
  const elements = { create() { return el; }, getElement() { return null; }, update() {}, on() {}, off() {},
    fetchUpdates() { return Promise.resolve({}); }, submit() { return Promise.resolve({}); } };
  return { elements() { return elements; }, createToken() {}, createPaymentMethod() {}, confirmCardPayment() {},
    confirmPayment() { return Promise.resolve({ error: { message: "visual stub" } }); },
    handleNextAction() { return Promise.resolve({}); }, _registerWrapper() {}, registerAppInfo() {} };
};`;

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
      // Nothing may reach Stripe (session 9a): the gate's keys are a dummy
      // pair, and a real key would make local and CI baselines differ. Stripe.js
      // itself is served as a stub (above); a spec answers the API calls it
      // needs in the browser (a route registered later runs first); anything
      // else to *.stripe.com is aborted and fails the test.
      const stripeLeaks: string[] = [];
      await page.route(
        (url) => /(^|\.)stripe\.com$/.test(url.hostname),
        (route) => {
          if (route.request().url().startsWith("https://js.stripe.com/")) {
            void route.fulfill({ contentType: "application/javascript", body: STRIPE_JS_STUB });
            return;
          }
          stripeLeaks.push(`${route.request().method()} ${route.request().url()}`);
          void route.abort();
        },
      );
      await page.route(
        (url) => url.pathname === ANALYTICS_EVENTS_API,
        (route) => route.fulfill({ status: 204 }),
      );
      await use();
      expect(stripeLeaks, "requests that would have reached Stripe").toEqual([]);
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

/** The requests in flight, from the moment it is attached. Keyed by the
 *  Request itself: two identical GETs in flight are two entries. A hard
 *  navigation (a reload, a goto, a `window.location` hand-off) swaps the
 *  document, and every request still pending when the NEW document commits
 *  (`framenavigated` on the main frame, after its navigation request) was
 *  issued by the old one — including what it issued AFTER the navigation
 *  request, while it still ran — and is cut with it: Chromium reports neither
 *  `requestfinished` nor `requestfailed` for those, so they used to stay
 *  pending for the rest of the test (9a: a cast page's member-detail and
 *  portrait polls, issued 10 ms after `page.reload()` began, failed network
 *  quiet on every later shot; a trace showed them at status −1 beside their
 *  completed twins from the new document). A soft navigation issues no
 *  navigation request, so its RSC fetches stay tracked. */
function trackRequests(page: Page): Set<Request> {
  const pending = new Set<Request>();
  let navigating = false;
  page.on("request", (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) navigating = true;
    pending.add(r);
  });
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame() || !navigating) return;
    navigating = false;
    pending.clear();
  });
  page.on("requestfinished", (r) => pending.delete(r));
  page.on("requestfailed", (r) => pending.delete(r));
  return pending;
}

/** `held` are requests a flow deliberately never answers (an in-flight state):
 *  they are in flight by design, so they do not count against quiet. */
async function networkQuiet(page: Page, pending: Set<Request>, held: ReadonlySet<Request> = new Set()): Promise<void> {
  const busy = (): Request[] => [...pending].filter((r) => !held.has(r));
  const deadline = Date.now() + QUIET_CAP_MS;
  let quietSince = busy().length === 0 ? Date.now() : 0;
  while (Date.now() < deadline) {
    if (busy().length === 0) {
      if (!quietSince) quietSince = Date.now();
      if (Date.now() - quietSince >= QUIET_MS) return;
    } else {
      quietSince = 0;
    }
    await page.waitForTimeout(50);
  }
  throw new Error(
    `network never went quiet for ${QUIET_MS} ms within ${QUIET_CAP_MS} ms: ${busy()
      .map((r) => `${r.method()} ${r.url()}`)
      .join(", ")}`,
  );
}

/** An <img> React detaches mid-load fires neither `load` nor `error`: without
 *  a cap, waiting on it hangs the test until its timeout (seen in a flow). */
const IMAGE_WAIT_CAP_MS = 15_000;

/** Load every image, below the fold included (a full-page shot does not
 *  scroll, so `loading=lazy` would stay unloaded), and wait until decoded.
 *  Fails, naming the images, if any is still loading after the cap. */
async function loadImages(page: Page): Promise<void> {
  const stuck = await page.evaluate(async (capMs) => {
    const imgs = [...document.images];
    for (const img of imgs) if (img.loading === "lazy") img.loading = "eager";
    const settled = Promise.all(
      imgs.map((img) =>
        img.complete
          ? img.decode().catch(() => undefined)
          : new Promise<void>((resolve) => {
              img.addEventListener("load", () => resolve(), { once: true });
              img.addEventListener("error", () => resolve(), { once: true });
            }),
      ),
    ).then(() => true);
    const capped = new Promise<false>((resolve) => setTimeout(() => resolve(false), capMs));
    if (await Promise.race([settled, capped])) return [];
    return imgs.filter((img) => img.isConnected && !img.complete).map((img) => img.currentSrc || img.src);
  }, IMAGE_WAIT_CAP_MS);
  if (stuck.length) throw new Error(`images still loading after ${IMAGE_WAIT_CAP_MS} ms: ${stuck.join(", ")}`);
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
  const pending = trackRequests(page);
  const events = collectEvents(page);

  const res = await page.goto(row.path, { waitUntil: "load" });
  const final = new URL(page.url());
  const finalPath = `${final.pathname}${final.search}`;
  const redirected = Boolean(res?.request().redirectedFrom());
  const status = res?.status() ?? null;
  const navigation =
    status === null || status >= 400 || redirected || finalPath !== row.path ? { status, finalPath, redirected } : null;

  try {
    await settlePage(page, pending, new Set(), opts.settle, navigation ? 10_000 : undefined);
  } catch (err) {
    // A wrong page (an error page may never hydrate) is still captured as-is.
    if (!navigation) throw err;
  }

  const result = await shoot(page, { dir: CRAWL_DIR, state, name: row.name, path: row.path, viewport, events, navigation });

  if (navigation) {
    throw new Error(`${row.path}: HTTP ${status ?? "no response"}, ended at ${finalPath}${redirected ? " (redirected)" : ""}`);
  }
  return result;
}

/** Hydration marker → network quiet → images → quiet → fonts → the caller's
 *  settle → quiet. */
async function settlePage(
  page: Page,
  pending: Set<Request>,
  held: ReadonlySet<Request>,
  settle: ((page: Page) => Promise<void>) | undefined,
  hydrationTimeout?: number,
): Promise<void> {
  await page.locator('html[data-hydrated="1"]').waitFor({ state: "attached", timeout: hydrationTimeout });
  // Quiet BEFORE touching the DOM: the marker fires when the root layout
  // hydrates, and a Suspense boundary can still be hydrating after it. Flipping
  // `loading` on an <img> React has not hydrated yet is an attribute mismatch
  // (measured: a hydration warning plus a dev-overlay request that never ends).
  await networkQuiet(page, pending, held);
  await loadImages(page);
  await networkQuiet(page, pending, held);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  if (settle) {
    await settle(page);
    await networkQuiet(page, pending, held);
  }
}

/** A full-page screenshot drops Chromium's touch emulation for the REST of the
 *  page (H-21; measured: `(pointer: coarse)` true → false, a `pointer-coarse:`
 *  24px link → 16px), and Playwright re-applying its viewport doesn't bring it
 *  back. So the next shot's checks ran as a mouse and flagged every S6 fix as a
 *  small target. Re-enabled here through a CDP session that stays attached —
 *  an emulation override lives only as long as its session. The PNG just taken
 *  still renders `(pointer: fine)`; that half of H-21 is `viewportOnly`'s. */
const touchSessions = new WeakMap<Page, CDPSession>();
async function restoreTouch(page: Page): Promise<void> {
  let cdp = touchSessions.get(page);
  if (!cdp) {
    cdp = await page.context().newCDPSession(page);
    touchSessions.set(page, cdp);
  }
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
}

/** Machine checks, the full-page PNG `<dir>/<state>/<name>--<viewport>.png`,
 *  tiles for a page taller than 3 viewports, and the report row. */
async function shoot(
  page: Page,
  o: {
    dir: string;
    state: string;
    name: string;
    path: string;
    viewport: ViewportName;
    events: Pick<CheckRow, "console" | "requests">;
    navigation: CheckRow["navigation"];
    /** The viewport only, not the full page (a flow's `viewportOnly`). */
    viewportOnly?: boolean;
  },
): Promise<CaptureResult> {
  const { dir: root, state, name, viewport } = o;
  const key = knownFlagsKey(root, state, name, viewport);
  const owner = SHOT_KEYS.get(key);
  if (owner !== undefined && owner !== test.info().testId) {
    throw new Error(`visual: ${key} was already captured by another test in this run — two captures, one baseline`);
  }
  SHOT_KEYS.set(key, test.info().testId);
  const vpDef = VIEWPORTS.find((v) => v.name === viewport);
  const touch = Boolean(vpDef && "hasTouch" in vpDef.use && vpDef.use.hasTouch);
  const dom = await domChecks(page, touch);

  const dir = path.join(root, state);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}--${viewport}.png`);
  let png = await page.screenshot({
    path: file,
    fullPage: !o.viewportOnly,
    animations: "disabled",
    caret: "hide",
    style: MASK_CSS,
  });
  if (touch && !o.viewportOnly) await restoreTouch(page);
  // An update run stores the baseline re-encoded losslessly (measured 9a: 26 %
  // smaller, decoded pixels identical; `palette` would quantise, so it stays
  // off). A compare run passes Chromium's bytes straight to the comparator.
  if (GATE && updating()) {
    png = await sharp(png).png({ compressionLevel: 9, adaptiveFiltering: false, palette: false }).toBuffer();
  }

  const vp = page.viewportSize();
  const meta = await sharp(png).metadata();
  const scale = vp && meta.width ? meta.width / vp.width : 1;
  const tileH = vp ? Math.round(vp.height * scale) : 0;
  const fullH = meta.height ?? 0;
  const tiles: string[] = [];
  const tileDir = path.join(root, "tiles", state);
  mkdirSync(tileDir, { recursive: true });
  // A filtered run overwrites crawl/ in place, so this capture's tiles from an
  // earlier run go first: a page that got shorter (fewer tiles, or none) would
  // otherwise keep stale ones beside its new full-page PNG (H-24).
  const tilePrefix = `${name}--${viewport}--`;
  for (const f of readdirSync(tileDir)) if (f.startsWith(tilePrefix)) rmSync(path.join(tileDir, f));
  if (tileH > 0 && fullH > TILE_THRESHOLD * tileH) {
    for (let top = 0, i = 1; top < fullH; top += tileH, i++) {
      const tile = path.join(tileDir, `${name}--${viewport}--${String(i).padStart(2, "0")}.png`);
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
    name,
    viewport,
    viewportWidth: vp?.width ?? 0,
    path: o.path,
    file: path.relative(root, file),
    height,
    tiles: tiles.length,
    ...o.events,
    ...dom,
    navigation: o.navigation,
  };
  const flags = flagsOf(report);
  appendRow({ ...report, flags }, root);

  // The gate (§6): the baseline, then the flags as an assertion of their own.
  // A wrong page (check f) is reported by capture() itself, more readably than
  // a pixel diff of whatever it landed on.
  if (GATE && !o.navigation) {
    expect(png).toMatchSnapshot([state, `${name}--${viewport}.png`]);
    if (!updating()) {
      expect(gateFlagsOf(report), `machine checks vs ${path.relative(VISUAL_DIR, KNOWN_FLAGS_PATH)} (${key})`).toEqual(
        KNOWN_FLAGS[key] ?? [],
      );
    }
  }
  return { file, height, tiles };
}

// ── Flow specs (prompt 8) ────────────────────────────────────────────────────

export interface FlowShotOpts {
  /** Extra state-specific settling, after the network is quiet. */
  settle?: (page: Page) => Promise<void>;
  /** Failures this state provokes on purpose (an aborted send, a real 402):
   *  dropped from check (c) for THIS shot only. */
  expectFailed?: RegExp[];
  /** Capture the viewport, not the full page. For a pointer-dependent state
   *  on a touch viewport: a full-page capture of a page taller than the
   *  viewport drops Chromium's touch emulation, so the PNG renders
   *  `(pointer: fine)` and a coarse-only sheet re-renders as its popover (H-21). */
  viewportOnly?: boolean;
}

export interface FlowCamera {
  /** Settle the page as it is now (no navigation) and capture it as
   *  `.visual/flows/<flow>/<state>--<viewport>.png`, with the machine checks.
   *  Events (console, failed requests) are those since the previous shot. */
  shot(state: string, opts?: FlowShotOpts): Promise<CaptureResult>;
  /** The same settle a shot does, without the shot: call it after a `goto`
   *  and before driving the page, or input can land before hydration and be
   *  wiped by it. */
  settle(): Promise<void>;
  /** Intercept matching requests in the browser and never answer them: the
   *  in-flight state. The server never sees the call. */
  hold(match: (url: URL) => boolean, method?: string): Promise<void>;
  /** Abort every held request (the failure state it leads to is the caller's
   *  next shot) and stop holding, for every `hold` since the last release. Always called before the test ends. */
  release(): Promise<void>;
}

/**
 * One per flow test, created BEFORE the first navigation (it listens from
 * then on). The flow drives the page; each `shot` captures one pinned state
 * through the same settle, checks, mask CSS and report rows as the crawl.
 */
export function flowCamera(page: Page, flow: string, viewport: ViewportName): FlowCamera {
  const pending = trackRequests(page);
  const events = collectEvents(page);
  const held = new Set<Request>();
  const routes: Route[] = [];
  const unroutes: Array<() => Promise<void>> = [];

  return {
    async shot(state, opts = {}) {
      await settlePage(page, pending, held, opts.settle);
      const url = new URL(page.url());
      const expected = opts.expectFailed ?? [];
      const current = {
        console: events.console,
        requests: events.requests.filter((r) => !expected.some((re) => re.test(r.url))),
      };
      const result = await shoot(page, {
        dir: FLOWS_DIR,
        state: flow,
        name: state,
        path: `${url.pathname}${url.search}`,
        viewport,
        events: current,
        navigation: null,
        viewportOnly: opts.viewportOnly,
      });
      // The next shot reports only what happens after this one.
      events.console.errors.length = 0;
      events.console.pageErrors.length = 0;
      events.console.hydration.length = 0;
      events.requests.length = 0;
      return result;
    },
    async settle() {
      await settlePage(page, pending, held, undefined);
    },
    async hold(match, method = "POST") {
      const handler = (route: Route): void => {
        const req = route.request();
        if (req.method() !== method) {
          void route.fallback();
          return;
        }
        held.add(req);
        routes.push(route);
      };
      await page.route(match, handler);
      unroutes.push(() => page.unroute(match, handler));
    },
    async release() {
      for (const r of routes.splice(0)) await r.abort().catch(() => undefined);
      held.clear();
      for (const u of unroutes.splice(0)) await u();
    },
  };
}
