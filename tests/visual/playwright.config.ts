// The visual-regression Playwright config (docs/testing/visual-regression.md
// §1 viewports, §4.4 capture settings, §7 layout). Phase 1 — the crawl — runs
// through it today (`npm run test:visual:crawl`); the Phase-3 assertion suite
// reuses the same projects and `use`, so a crawl PNG and a baseline render
// under identical settings.
//
// The server is NOT a `webServer` entry: global-setup.ts boots it through the
// ONE helper (scripts/lib/visual-server.ts), seeds, signs in, and warms every
// route before the first capture.

import { defineConfig, devices, type Project } from "@playwright/test";

import { VISUAL_PORT } from "../../scripts/lib/visual-server.ts";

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

/** Specs that must run after EVERY other capture. `/inbox` calls
 *  markAllRead() in its own render, which zeroes the bell badge on anything
 *  captured after it (§2). */
const LAST = /inbox-last\.spec\.ts$/;
/** The flow specs (prompt 8): scripted states a page-load crawl can't reach.
 *  They run after the crawl and before `/inbox` — so, like every crawl
 *  capture, they see the seeded UNREAD state whether they run in a full crawl
 *  or alone after global setup's reseed (`--grep <flow> --no-deps`). */
const FLOWS = /flows\/[^/]+\.spec\.ts$/;

const viewportProjects: Project[] = VIEWPORTS.map((v) => ({
  name: v.name,
  testIgnore: [LAST, FLOWS],
  // WebKit is iPhone's default engine; the program is Chromium-only (§6).
  use: { ...v.use, browserName: "chromium" },
  metadata: { viewport: v.name },
}));

const flowProjects: Project[] = VIEWPORTS.map((v) => ({
  name: `${v.name}:flows`,
  testMatch: FLOWS,
  dependencies: VIEWPORTS.map((d) => d.name),
  use: { ...v.use, browserName: "chromium" },
  metadata: { viewport: v.name },
}));

const lastProjects: Project[] = VIEWPORTS.map((v) => ({
  name: `${v.name}:last`,
  testMatch: LAST,
  dependencies: [...VIEWPORTS.map((d) => d.name), ...VIEWPORTS.map((d) => `${d.name}:flows`)],
  use: { ...v.use, browserName: "chromium" },
  metadata: { viewport: v.name },
}));

export default defineConfig({
  testDir: ".",
  // Baselines carry no platform suffix: they are only ever written inside the
  // pinned Linux container (§6, §7).
  snapshotPathTemplate: "{testDir}/__screenshots__/{testFilePath}/{arg}-{projectName}{ext}",
  // Everything a run writes lands in the gitignored .visual/ (§7).
  outputDir: "../../.visual/test-results",
  reporter: [["list"]],
  globalSetup: "./global-setup.ts",
  fullyParallel: true,
  // ONE worker: `next dev` plus several Chromiums OOM-reaped a 16 GB dev box
  // (session 5a). Raise it with `--workers=N` on a bigger machine; ordering
  // does not matter — every side effect is settled in global setup.
  workers: 1,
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
  projects: [...viewportProjects, ...flowProjects, ...lastProjects],
});
