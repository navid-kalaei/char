// Flow: images (prompt 8). My images' client-side view state, the private
// viewer's rail and popovers, the gallery's six sorts, the signed-in lightbox
// reached from the gallery, and the pending / +N tiles, which a page-load crawl
// cannot reach, captured through the crawl's harness (capture.ts: flowCamera)
// into .visual/flows/images/<state>--<viewport>.png.
//
//   npm run test:visual:crawl -- --grep images.spec --no-deps
//
// State inventory — state → how it is forced:
//
// | state              | where                                        | forced by |
// | ------------------ | -------------------------------------------- | --------- |
// | images-sort        | /images (rich)                               | a click on the "Oldest" chip → ?sort=oldest (replaceState) |
// | images-subject     | the same                                     | the Character select → the hero (27 images) → &subject=<ref> |
// | images-status      | the same                                     | the "Not published" chip → &status=unpublished: the hero's one private image. A reload then re-seeds all three from the URL (asserted, not shot) |
// | images-no-match    | the same                                     | the select → a character with one private image, then "Published" → "Nothing matches these filters" + Clear filters |
// | viewer-unpublished | /images/<ref> of the hero's private image    | load: the rail's Publish door and "Comments appear here once…" |
// | viewer-publish     | the same                                     | a click on Publish → the irreversibility modal (never confirmed) |
// | viewer-sheet       | /images/<ref> of a published image, below lg | a click on the sheet's handle ("Expand comments") → the rail as a 72dvh sheet with the comment thread. At lg+ the rail is static (a crawl capture) |
// | viewer-react       | the same                                     | "Add a reaction" → the palette (a popover menu on a fine pointer, a sheet on touch); never picked |
// | viewer-share       | the same                                     | "Share this image" → the popover (≥ 640 px) or the bottom-sheet Modal (< 640 px: phone-sm, phone) |
// | gallery-<sort>     | /i (rich), ×6                                | a click on each sort chip (a link: a soft navigation) → ?sort=<sort>; Trending is the default, shot from the load |
// | lightbox           | /i/<id>?from=…, the signed-in lightbox       | a click on the first tile of the last sort (Most commented): the gallery's shelf in the filmstrip |
// | lightbox-sheet     | the same, below lg                           | the handle → the sheet up, the comment thread under it |
// | library-grid       | the hero's studio session                    | a click on the filmstrip's "+N" OverflowTile ("Show all N images") → the library grid |
// | pending            | a character editor's portrait modal          | "Generate or pick…" → Generate: the wand's POST /api/tasks/generations answered in the browser with a fixed prompt (its outcome PATCH too), then Generate with POST /api/images held → the modal's pending tile, and at desktop the sidebar's "YOUR LATEST" leading pending tile |
//
// Nothing here writes: every state runs on the persistent visual-rich fixture
// READ-ONLY. The only calls that would write (the wand, the render, its
// outcome) are answered or held in the browser, so the server never sees them;
// the reaction palette, the share sheet and the publish modal are opened and
// closed, never used. No flow user, no money.
//
// Not pinned — My images' own pending tile (`pending={inflight}` on its grid):
// every surface that starts a render (chat image mode, the portrait modal)
// aborts its requests on unmount, so the counter is back to 0 before /images
// can render. See the session log.

import type { Page } from "@playwright/test";

import { IMAGES_API, TASK_GENERATIONS_API } from "../../../src/lib/api-urls.ts";
import { MY_IMAGES_PATH } from "../../../src/lib/app-urls.ts";
import { GALLERY_SORTS, GALLERY_SORT_LABELS } from "../../../src/lib/community/types.ts";
import { GALLERY_PATH } from "../../../src/lib/community/urls.ts";
import { readManifest } from "../../../scripts/lib/visual-manifest.ts";
import { expect, flowCamera, test, viewportOf } from "../capture.ts";
import type { ViewportName } from "../playwright.config.ts";
import { authFile } from "../paths.ts";

const FLOW = "images";
/** A cold `next dev` compiles the viewer, the lightbox, the studio and the
 *  character editor on first hit. */
const FLOW_TIMEOUT_MS = 600_000;

const m = readManifest();
const byRef = (urls: readonly string[], ref: string): string => {
  const hit = urls.find((u) => u.endsWith(`/${ref}`));
  if (!hit) throw new Error(`${FLOW}: no manifest URL for ${ref}`);
  return hit;
};
/** The hero character: 27 images, 26 of them published. */
const HERO = "vischaraazzz";
/** A character with one private image and nothing published. */
const LONE = "vischarabzzz";
const PUBLISHED_IMAGE = byRef(m.privateUrls.images, "visgimgaazzz");
/** The hero's one private image. */
const PRIVATE_IMAGE = byRef(m.privateUrls.images, "visaimgaazzz");
const HERO_SESSION = m.privateUrls.studio[1] ?? "";
const LONE_EDITOR = byRef(m.privateUrls.characters, LONE);

/** Viewports below lg (1024), where the rail is a bottom sheet. */
const BELOW_LG: readonly ViewportName[] = ["phone-sm", "phone", "tablet"];

/** The wand's derived prompt, answered in the browser (never metered). */
const WAND_PROMPT =
  "A tide-surveyor at a chart table by lamplight, river stones pinning the corners, rain on a tall window, three-quarter portrait";

const chip = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function expandSheet(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Expand comments" }).click();
  await expect(page.getByRole("button", { name: "Collapse details" })).toBeVisible();
}

/** Back to peek: the position persists in sessionStorage across pages. */
async function collapseSheet(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Collapse details" }).click();
  await expect(page.getByRole("button", { name: "Expand comments" })).toBeVisible();
}

test.describe(FLOW, () => {
  test.setTimeout(FLOW_TIMEOUT_MS);
  // A stuck action fails the step instead of eating the whole flow timeout.
  test.use({ actionTimeout: 30_000, storageState: authFile("rich") });

  test(`${FLOW} my images`, async ({ page }, testInfo) => {
    const cam = flowCamera(page, FLOW, viewportOf(testInfo));
    const subject = page.getByRole("combobox", { name: "Filter by character" });
    try {
      await page.goto(MY_IMAGES_PATH);
      await cam.settle();

      await test.step("images-sort", async () => {
        await chip(page, "Oldest").click();
        await expect(page).toHaveURL(/\?sort=oldest$/);
        await expect(chip(page, "Oldest")).toHaveAttribute("aria-pressed", "true");
        await cam.shot("images-sort");
      });

      await test.step("images-subject", async () => {
        await subject.selectOption(HERO);
        await expect(page).toHaveURL(new RegExp(`[?&]subject=${HERO}(&|$)`));
        await cam.shot("images-subject");
      });

      await test.step("images-status", async () => {
        await chip(page, "Not published").click();
        await expect(page).toHaveURL(/[?&]status=unpublished(&|$)/);
        await cam.shot("images-status");
        // The URL is the state: a reload re-seeds all three.
        await page.reload();
        await cam.settle();
        await expect(chip(page, "Oldest")).toHaveAttribute("aria-pressed", "true");
        await expect(chip(page, "Not published")).toHaveAttribute("aria-pressed", "true");
        await expect(subject).toHaveValue(HERO);
      });

      await test.step("images-no-match", async () => {
        await subject.selectOption(LONE);
        await chip(page, "Published").click();
        await expect(page.getByText("Nothing matches these filters")).toBeVisible();
        await cam.shot("images-no-match");
      });
    } finally {
      await cam.release();
    }
  });

  test(`${FLOW} viewer`, async ({ page }, testInfo) => {
    const viewport = viewportOf(testInfo);
    const cam = flowCamera(page, FLOW, viewport);
    try {
      await test.step("viewer-unpublished", async () => {
        await page.goto(PRIVATE_IMAGE);
        await cam.settle();
        await expect(page.getByText("Comments appear here once the image is published.")).toBeAttached();
        await cam.shot("viewer-unpublished");
      });

      await test.step("viewer-publish", async () => {
        await page.getByRole("button", { name: /^Publish/ }).first().click();
        const modal = page.getByRole("dialog");
        await expect(modal).toBeVisible();
        await cam.shot("viewer-publish");
        await page.keyboard.press("Escape");
        await expect(modal).toBeHidden();
      });

      await page.goto(PUBLISHED_IMAGE);
      await cam.settle();

      if (BELOW_LG.includes(viewport)) {
        await test.step("viewer-sheet", async () => {
          await expandSheet(page);
          await cam.shot("viewer-sheet");
        });
      }

      await test.step("viewer-react", async () => {
        await page.getByRole("button", { name: "Add a reaction" }).first().click();
        const palette = page.getByRole("button", { name: /^React with / }).or(page.getByRole("menuitem", { name: /^React with / }));
        await expect(palette.first()).toBeVisible();
        // VT-133: the whole palette is on screen, its last glyph included.
        await expect(palette.last()).toBeInViewport({ ratio: 1 });
        await cam.shot("viewer-react");
        await page.keyboard.press("Escape");
        await expect(palette).toHaveCount(0);
      });

      await test.step("viewer-share", async () => {
        await page.getByRole("button", { name: "Share this image" }).click();
        await expect(page.getByRole("dialog", { name: /Share/ })).toBeVisible();
        await cam.shot("viewer-share");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog", { name: /Share/ })).toHaveCount(0);
      });

      if (BELOW_LG.includes(viewport)) await collapseSheet(page);
    } finally {
      await cam.release();
    }
  });

  test(`${FLOW} gallery`, async ({ page }, testInfo) => {
    const viewport = viewportOf(testInfo);
    const cam = flowCamera(page, FLOW, viewport);
    const sorts = page.getByRole("navigation", { name: "Sort" });
    try {
      await page.goto(GALLERY_PATH);
      await cam.settle();

      for (const sort of GALLERY_SORTS) {
        await test.step(`gallery-${sort}`, async () => {
          if (sort !== "trending") {
            await sorts.getByRole("link", { name: GALLERY_SORT_LABELS[sort], exact: true }).click();
            await expect(page).toHaveURL(new RegExp(`\\?sort=${sort}$`));
          }
          await cam.shot(`gallery-${sort}`);
        });
      }

      await test.step("lightbox", async () => {
        await page.locator('[data-attr="gallery:image-tile"]').first().click();
        await expect(page).toHaveURL(/\/i\/[a-z0-9]+\?/);
        await cam.shot("lightbox");
      });

      if (BELOW_LG.includes(viewport)) {
        await test.step("lightbox-sheet", async () => {
          await expandSheet(page);
          await cam.shot("lightbox-sheet");
          await collapseSheet(page);
        });
      }
    } finally {
      await cam.release();
    }
  });

  test(`${FLOW} tiles`, async ({ page }, testInfo) => {
    const cam = flowCamera(page, FLOW, viewportOf(testInfo));
    try {
      await test.step("library-grid", async () => {
        await page.goto(HERO_SESSION);
        await cam.settle();
        await page
          .getByRole("button", { name: /^Show all \d+ images$/ })
          .filter({ visible: true })
          .first()
          .click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await cam.shot("library-grid");
      });

      await test.step("pending", async () => {
        // The wand: its derive and the outcome PATCH at Generate are answered
        // here, so the metered task never runs on the fixture's wallet.
        await page.route(
          (url) => url.pathname === TASK_GENERATIONS_API,
          (route) =>
            route.fulfill({
              json:
                route.request().method() === "POST"
                  ? { runRef: "visual", groupId: "visual", attempt: 1, model: "visual", output: WAND_PROMPT }
                  : {},
            }),
        );
        await cam.hold((url) => url.pathname === IMAGES_API);
        await page.goto(LONE_EDITOR);
        await cam.settle();
        await page.getByRole("button", { name: "Generate or pick…" }).click();
        const modal = page.getByRole("dialog");
        await modal.getByRole("tab", { name: "Generate" }).click();
        const prompt = modal.getByRole("textbox").first();
        await expect(prompt).toHaveValue(WAND_PROMPT);
        await modal.getByRole("button", { name: /^Generate/ }).last().click();
        await expect(modal.getByRole("status").first()).toBeVisible();
        await cam.shot("pending");
      });
    } finally {
      await cam.release();
    }
  });
});
