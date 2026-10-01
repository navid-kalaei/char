// The visual-regression Playwright config (docs/testing/visual-regression.md
// §1 viewports, §4.4 capture settings, §7 layout). Phase 1 — the crawl — runs
// through it today (`npm run test:visual:crawl`); the Phase-3 assertion suite
// reuses the same projects and `use`, so a crawl PNG and a baseline render
// under identical settings.
//
// The server is NOT a `webServer` entry: global-setup.ts boots it through the
// ONE helper (scripts/lib/visual-server.ts), seeds, signs in, and warms every
// route before the first capture.
//
// CI shards the gate by viewport (session 9b, §6.3): `VISUAL_VIEWPORTS=phone`
// narrows the PROJECTS to one viewport's chain (crawl → flows → the serial
// community flow → /inbox), a fresh world per shard. `VIEWPORTS` itself never
// narrows: the flow specs derive their flow-user tags from its index, and
// `viewportOf` resolves a project's metadata against it.

import { defineConfig, devices, type Project } from "@playwright/test";

import { numEnv } from "../../src/lib/env-flags.ts";
import { VISUAL_PORT } from "../../scripts/lib/visual-server.ts";

/** The gate's browser server (session 9a, §6): `ws://…` of the pinned Linux
 *  container, set by scripts/visual-gate.mjs. Unset = the local Chromium (the
 *  crawl, the macOS iteration path — never a baseline). */
export const VISUAL_BROWSER_WS = process.env.VISUAL_BROWSER_WS?.trim() || undefined;

/**
 * Screenshot tolerance (D15), measured on x86 in session 9a — §6.1 has the
 * numbers. A full compare run's raw captures against the update run's: 1246
 * of 1272 byte-identical in decoded pixels; the rest differed on at most 366
 * pixels by at most 6/255 on one channel, and NOT ONE pixel crossed
 * `threshold` 0.2 (the per-pixel YIQ distance below which a pixel counts as
 * equal; Playwright's default, and it absorbs the ±3/255 raster noise of
 * §4.4.1). So the comparator's noise on x86 is zero. `maxDiffPixels` is the
 * bound that decides: a 10×10 block still fails, a 24×24 icon at DPR 1
 * (576 px) by a wide margin. `maxDiffPixelRatio` is only tighter for a
 * capture under 500 000 px (a 360×800 viewport shot: 58 px).
 */
export const SNAPSHOT_TOLERANCE = { threshold: 0.2, maxDiffPixels: 100, maxDiffPixelRatio: 0.0002 } as const;

/** The five §1 viewports — the ONE list. Phones are full device descriptors
 *  (isMobile, hasTouch, deviceScaleFactor, mobile UA) with only the viewport
 *  overridden; tablet and laptop are touch but not mobile; desktop is plain. */
export const VIEWPORTS = [
  { name: "phone-sm", use: { ...devices["Pixel 7"], viewport: { width: 360, height: 800 } } },
  { name: "phone", use: { ...devices["iPhone 15 Pro Max"], viewport: { width: 430, height: 932 } } },
  { name: "tablet", use: { viewport: { width: 744, height: 1133 }, hasTouch: true, isMobile: false } },
  { name: "laptop", use: { viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: false } },
  { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
] as const;

export type ViewportName = (typeof VIEWPORTS)[number]["name"];

/** The viewports this run defines projects for: `VISUAL_VIEWPORTS` as a comma
 *  list (CI's shard seam), in `VIEWPORTS` order; blank or unset is all five.
 *  An unknown name THROWS — a typo must not pass as a run with zero tests. */
export function activeViewports(raw: string | undefined = process.env.VISUAL_VIEWPORTS): readonly (typeof VIEWPORTS)[number][] {
  const wanted = (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!wanted.length) return VIEWPORTS;
  const known = new Set<string>(VIEWPORTS.map((v) => v.name));
  const unknown = wanted.filter((w) => !known.has(w));
  if (unknown.length) {
    throw new Error(`VISUAL_VIEWPORTS names no viewport of §1: ${unknown.join(", ")} (known: ${[...known].join(", ")})`);
  }
  return VIEWPORTS.filter((v) => wanted.includes(v.name));
}
const ACTIVE = activeViewports();

/** Specs that must run after EVERY other capture. `/inbox` calls
 *  markAllRead() in its own render, which zeroes the bell badge on anything
 *  captured after it (§2). */
const LAST = /inbox-last\.spec\.ts$/;
/** The flow specs (prompt 8): scripted states a page-load crawl can't reach.
 *  They run after the crawl and before `/inbox` — so, like every crawl
 *  capture, they see the seeded UNREAD state whether they run in a full crawl
 *  or alone after global setup's reseed (`--grep <flow> --no-deps`). */
const FLOWS = /flows\/[^/]+\.spec\.ts$/;
/** The ONE flow whose user's writes are visible on the FIXTURES' pages while
 *  it runs (9a, §4.4.3): its remix notifies visual-rich (the bell badge on
 *  every full-shell capture) and its real views move the published
 *  character's `view_count` (the "N views" stat on the /c overlay and page),
 *  both until the test's teardown. It therefore runs after every other flow
 *  and one viewport at a time (`<viewport>:flows-serial`), never beside a
 *  rich capture. */
const SERIAL_FLOWS = /flows\/community\.spec\.ts$/;

const viewportProjects: Project[] = ACTIVE.map((v) => ({
  name: v.name,
  testIgnore: [LAST, FLOWS],
  // The dev Postgres goes into crash recovery about once per full run (9a),
  // and the captures in that window fail on network quiet. A retry finds it
  // back; a pass on retry is reported as FLAKY, never as green.
  retries: 1,
  // WebKit is iPhone's default engine; the program is Chromium-only (§6).
  use: { ...v.use, browserName: "chromium" },
  metadata: { viewport: v.name },
}));

const flowProjects: Project[] = ACTIVE.map((v) => ({
  name: `${v.name}:flows`,
  testMatch: FLOWS,
  testIgnore: SERIAL_FLOWS,
  dependencies: ACTIVE.map((d) => d.name),
  // The tests of ONE flow file run in order, in one worker: they share a flow
  // user per viewport (`createFlowUser` starts by deleting that tag's user, so
  // a parallel sibling would lose its session mid-state), and a later state
  // often loads what an earlier one left. Files still spread across workers.
  fullyParallel: false,
  // A flow's own routes (the OG image, a studio opener, an idea's ?watch=1)
  // are not in the crawl's warm-up, so the first project to run a flow pays
  // their cold compiles — and on `next dev` a compile can outlast the 20 s
  // network-quiet cap (measured 9a: 5 of 6 flow failures in a full run, all
  // in the first flow project). The retry finds the route compiled. A pass on
  // retry is reported as FLAKY, never as green, so a real flake stays visible.
  retries: 1,
  // A flow's assertions wait on the server: a soft navigation's RSC payload, a
  // real POST, a compiled route. Right after a 720-capture crawl the dev server
  // answers in seconds, not the default 5 s (measured 9a: the overlay's
  // loading frame at phone-sm, the onboarding handle step).
  expect: { timeout: 20_000 },
  // A flow that fails leaves its trace under .visual/test-results/<test>/: a
  // scripted state's failure is rarely legible from the assertion alone.
  use: { ...v.use, browserName: "chromium", trace: "retain-on-failure" },
  metadata: { viewport: v.name },
}));

/** SERIAL_FLOWS, one ACTIVE viewport after another, after EVERY `<viewport>:flows`.
 *  Playwright SKIPS a project whose dependency had a failure, so one failed
 *  flow test skips the community flow and `/inbox` for every viewport — the
 *  run is red anyway, but their captures are neither compared nor, in an
 *  update run, written (9a: three full runs with one ideas failure each left
 *  both without baselines until a filtered update,
 *  `-- --grep community --no-deps --workers=1`, then `--grep "rich inbox"`). */
const serialFlowProjects: Project[] = ACTIVE.map((v, i) => ({
  name: `${v.name}:flows-serial`,
  testMatch: SERIAL_FLOWS,
  dependencies: [...ACTIVE.map((d) => `${d.name}:flows`), ...(i > 0 ? [`${ACTIVE[i - 1]?.name}:flows-serial`] : [])],
  fullyParallel: false,
  retries: 1,
  expect: { timeout: 20_000 },
  use: { ...v.use, browserName: "chromium", trace: "retain-on-failure" },
  metadata: { viewport: v.name },
}));

const lastProjects: Project[] = ACTIVE.map((v) => ({
  name: `${v.name}:last`,
  testMatch: LAST,
  dependencies: [
    ...ACTIVE.map((d) => d.name),
    ...ACTIVE.map((d) => `${d.name}:flows`),
    ...ACTIVE.map((d) => `${d.name}:flows-serial`),
  ],
  use: { ...v.use, browserName: "chromium" },
  metadata: { viewport: v.name },
}));

export default defineConfig({
  testDir: ".",
  // Baselines carry no platform or project suffix: they are only ever written
  // inside the pinned Linux container (§6, §7), and the viewport is already in
  // the name (`<state>/<name>--<viewport>.png`, mirroring .visual/). shoot()
  // refuses a duplicate name within a run, so nothing can overwrite a baseline.
  snapshotPathTemplate: "{testDir}/__screenshots__/{testFilePath}/{arg}{ext}",
  expect: { toMatchSnapshot: SNAPSHOT_TOLERANCE },
  // Everything a run writes lands in the gitignored .visual/ (§7).
  outputDir: "../../.visual/test-results",
  reporter: [["list"]],
  globalSetup: "./global-setup.ts",
  fullyParallel: true,
  // ONE worker by default: `next dev` plus several Chromiums OOM-reaped a
  // 16 GB dev box (session 5a). `VISUAL_WORKERS=N` (what `test:visual --
  // --workers=N` sets, so the gate can size the browser container to match)
  // or `--workers=N` raises it. The crawl's order does not matter — every
  // side effect is settled in global setup; the flows are ordered above.
  workers: numEnv(process.env.VISUAL_WORKERS, 1),
  retries: 0,
  // A first-hit compile can land here if a route was missed by the warm-up;
  // generous, so that shows up as a slow capture rather than a flake.
  timeout: 120_000,
  use: {
    baseURL: `http://localhost:${VISUAL_PORT}`,
    browserName: "chromium",
    colorScheme: "dark",
    // Load-bearing: animate-aura (the Discover hero) branches on it (§4.4).
    reducedMotion: "reduce",
    // formatRelativeTime's fallback uses the runtime locale; the server's TZ is
    // pinned by the helper, the browser's here (§6).
    locale: "en-US",
    timezoneId: "UTC",
    trace: "off",
    // The gate's browser lives in the container; the tests, the server, the
    // cookies and baseURL stay on the host. `<loopback>` tunnels the browser's
    // localhost requests back to the host's (§6).
    ...(VISUAL_BROWSER_WS ? { connectOptions: { wsEndpoint: VISUAL_BROWSER_WS, exposeNetwork: "<loopback>" } } : {}),
    // Raster determinism. Without these, repeated captures of one unchanged
    // page differed by ±1–3 levels on a few dozen anti-aliased pixels (text
    // edges, borders): measured 3 of 5 captures distinct on /settings at
    // laptop, 1 of 5 with them (session 5a). Test-side only.
    launchOptions: {
      args: [
        "--disable-gpu",
        "--disable-partial-raster",
        "--num-raster-threads=1",
        "--disable-skia-runtime-opts",
        "--force-color-profile=srgb",
        "--disable-threaded-animation",
        "--disable-checker-imaging",
        "--disable-lcd-text",
      ],
    },
  },
  projects: [...viewportProjects, ...flowProjects, ...serialFlowProjects, ...lastProjects],
});
