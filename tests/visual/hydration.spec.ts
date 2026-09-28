// Permanent proofs behind two capture-contract rules (visual-regression.md §1):
//
// 1. `(pointer: coarse)` matches on every touch viewport and not on desktop —
//    `useCoarsePointer` reads it, and tablet/laptop get it from hasTouch alone.
// 2. Hydration changes what a phone shows. useCoarsePointer's server snapshot is
//    false, so the SSR HTML is the hover/desktop branch. On `/` at phone-sm the
//    Discover search placeholder reads "Search N characters — try …" in the SSR
//    HTML (what a capture taken before the marker shows) and "Search
//    characters…" once hydrated. Both shots land in .visual/proof/.

import path from "node:path";
import type { Page } from "@playwright/test";

import { expect, test, viewportOf } from "./capture.ts";
import { PROOF_DIR, authFile } from "./paths.ts";

test.use({ storageState: authFile("guest") });

test("proof: (pointer: coarse) matches the viewport kind", async ({ page }, testInfo) => {
  await page.goto("/terms");
  const coarse = await page.evaluate(() => window.matchMedia("(pointer: coarse)").matches);
  expect(coarse).toBe(viewportOf(testInfo) !== "desktop");
});

const search = (p: Page) => p.locator('[data-attr="discover:search"]');

test.describe("proof: SSR vs hydrated on a phone", () => {
  test.describe("before hydration (SSR HTML, JS off)", () => {
    test.use({ javaScriptEnabled: false });
    test("hover branch", async ({ page }, testInfo) => {
      test.skip(viewportOf(testInfo) !== "phone-sm", "phone-sm only");
      await page.goto("/");
      await expect(search(page)).toHaveAttribute("placeholder", /^Search \d+ characters — try/);
      await page.screenshot({ path: path.join(PROOF_DIR, "discover-ssr--phone-sm.png") });
    });
  });

  test("after hydration: touch branch", async ({ page }, testInfo) => {
    test.skip(viewportOf(testInfo) !== "phone-sm", "phone-sm only");
    await page.goto("/");
    await page.locator('html[data-hydrated="1"]').waitFor({ state: "attached" });
    await expect(search(page)).toHaveAttribute("placeholder", "Search characters…");
    await page.screenshot({ path: path.join(PROOF_DIR, "discover-hydrated--phone-sm.png") });
  });
});
