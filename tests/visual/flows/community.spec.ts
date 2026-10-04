// Flow: community (prompt 8). The public character surfaces a page-load crawl
// cannot reach: the Discover → /c overlay (and its loading frame), the hero
// strip's viewer, the reaction palette, the share sheet, a failed comment, the
// report modal, the remix confirm and its hand-off, and the character publish
// flow up to the irreversibility modal, captured through the crawl's harness
// (capture.ts: flowCamera) into .visual/flows/community/<state>--<viewport>.png.
//
//   npm run test:visual:crawl -- --grep community.spec --no-deps
//
// State inventory — state → how it is forced:
//
// | state           | who / where                               | forced by |
// | --------------- | ----------------------------------------- | --------- |
// | overlay-loading | rich, Discover → the card (soft nav)      | the navigation's RSC payload cut in the browser just before the overlay page's row, and the stream left open (see `cutOverlay`): the real `(.)c/…/loading.tsx` frame |
// | overlay         | the same, uncut                           | a click on the card → the intercepted /c sheet over Discover |
// | react           | rich, /c/<id> (page)                      | "Add a reaction" → the palette (a popover menu on a fine pointer, a sheet on touch); never picked. A VIEWPORT shot, taken first (H-21) |
// | hero-viewer     | the same, sm and up                       | the hero strip's "+N" ("+21", "View all 24 gallery images") → the lightbox on the 4th image. Below sm the strip is not rendered (the art is the hero) |
// | share           | the same                                  | "Share this character" → the popover (≥ 640 px) or the bottom-sheet Modal |
// | comment-error   | the same                                  | a typed comment, Post with POST /api/community/comments aborted → the composer's alert, the text kept |
// | report          | a verified flow user (a non-owner), /c    | ⋯ "More options for this character" → "Report character" → the modal, never submitted |
// | remix           | the same                                  | Remix → the confirm modal |
// | remix-handoff   | the same                                  | "Remix & edit →" with an untouched copy already made through the real route → "You already have a copy…" + "Open my copy →" (a real `reused` answer) |
// | publish-portrait| the same, /characters                     | its own character's ⋯ → "Publish…": an uploaded portrait opens the flow at the picker ("Publishing needs a generated portrait.") |
// | publish-confirm | the same                                  | "Create a portrait" for real (fake image, $2 funded) → the IrreversibilityModal |
// | publish-agreed  | the same                                  | its "I understand…" box ticked; never confirmed |
//
// visual-rich is READ-ONLY here: its states open and close things, and the one
// write (the comment) is aborted in the browser. Rich is the character's
// author, so its views never count. The flow user's are real, so the test puts
// the character's view_count back once its user is gone (§4.4.3). Its remix
// notifies rich; the wipe takes that row with the user (last_actor_user_id).
// Nothing is published: a publish would enter Discover's cache.

import type { Page } from "@playwright/test";
import pg from "pg";

import { COMMUNITY_COMMENTS_API, communityCharacterRemixApi } from "../../../src/lib/api-urls.ts";
import { CHARACTERS_PATH } from "../../../src/lib/app-urls.ts";
import { ogImageUrl } from "../../../src/lib/community/urls.ts";
import { readManifest } from "../../../scripts/lib/visual-manifest.ts";
import { createFlowUser, deleteFlowUser } from "../../../scripts/lib/visual-flow.ts";
import { visualDatabaseUrl } from "../../../scripts/lib/visual-server.ts";
import { expect, flowCamera, test, viewportOf } from "../capture.ts";
import { VIEWPORTS, type ViewportName } from "../playwright.config.ts";
import { authFile } from "../paths.ts";
import { createCharacter, ok, signInAs } from "./flow-users.ts";

const FLOW = "community";
/** A cold `next dev` compiles Discover, the overlay, /c and the portrait route
 *  on first hit. */
const FLOW_TIMEOUT_MS = 600_000;

const m = readManifest();
const CHARACTER = m.publicUrls.character ?? "";
if (!CHARACTER) throw new Error(`${FLOW}: no published character in the manifest (run seed:visual)`);
const PUBLIC_ID = CHARACTER.split("/")[2] ?? "";
const CHARACTER_NAME = "Seraphina of the Ninth Archive";
/** createCharacter's name. */
const OWN_NAME = "Ines Calder of the Salt Road";

/** Below Tailwind's `sm` (640): no hero strip, the art header instead. */
const BELOW_SM: readonly ViewportName[] = ["phone-sm", "phone"];

const tagFor = (viewport: string): string => `commfund${VIEWPORTS.findIndex((v) => v.name === viewport)}`;
const visible = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name }).filter({ visible: true }).first();

/** The window scrolled to the top. Opening the overlay or a dialog sometimes
 *  leaves the page under it scrolled (measured: 155 px on Discover, 62 px on
 *  /characters, run to run: the router's scroll-into-view races the dialog's
 *  scroll lock), and a full-page PNG paints the fixed layer at that offset.
 *  So the flaky states reset it once their dialog is up. */
async function toTop(page: Page): Promise<void> {
  await expect(async () => {
    const y = await page.evaluate(async () => {
      window.scrollTo(0, 0);
      // Two frames: a scroll the router queued after its commit lands first.
      for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
      return window.scrollY;
    });
    expect(y).toBe(0);
  }).toPass();
}

/**
 * The overlay's loading frame. `next dev` never prefetches (`createPrefetchURL`
 * returns null in development), so the frame production shows from a prefetch
 * only exists here while the navigation's RSC stream is still arriving — and
 * holding the request whole renders nothing at all. So, in the browser: the
 * real response is read, and everything before the overlay PAGE's row (the
 * RouteModal carrying the character's name; the loading one is keyed "l") is
 * handed to the router on a stream that never closes. The tree and the
 * loading boundary arrive; the page never does.
 */
async function cutOverlay(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __visualCut?: boolean; __visualCutAt?: number };
    const real = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(href, location.href);
      if (!w.__visualCut || !url.pathname.startsWith("/c/") || !url.searchParams.has("_rsc")) return real(input, init);
      const res = await real(input, init);
      const text = await res.text();
      const at = text.search(/^[0-9a-f]+:\["\$","\$L[0-9a-f]+",null,\{"label":"(?!Loading character")/m);
      w.__visualCutAt = at;
      const head = new TextEncoder().encode(at < 0 ? text : text.slice(0, at));
      const body = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(head) });
      return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
    };
  });
}

/** The character's view counter, put back after the flow user's real views. */
async function viewCountSnapshot(): Promise<() => Promise<void>> {
  const pool = new pg.Pool({ connectionString: visualDatabaseUrl(), max: 1 });
  try {
    const r = await pool.query<{ view_count: number }>(
      `SELECT view_count FROM published_character WHERE public_id = $1`,
      [PUBLIC_ID],
    );
    const row = r.rows[0];
    if (!row) throw new Error(`${FLOW}: no published character ${PUBLIC_ID} (run seed:visual)`);
    return async () => {
      const p = new pg.Pool({ connectionString: visualDatabaseUrl(), max: 1 });
      try {
        await p.query(`UPDATE published_character SET view_count = $2 WHERE public_id = $1`, [PUBLIC_ID, row.view_count]);
      } finally {
        await p.end();
      }
    };
  } finally {
    await pool.end();
  }
}

test.describe(FLOW, () => {
  test.setTimeout(FLOW_TIMEOUT_MS);
  // A stuck action fails the step instead of eating the whole flow timeout.
  test.use({ actionTimeout: 30_000 });

  test.describe("rich", () => {
    test.use({ storageState: authFile("rich") });

    test(`${FLOW} overlay`, async ({ page }, testInfo) => {
      const cam = flowCamera(page, FLOW, viewportOf(testInfo));
      const card = page.locator(`a[href="${CHARACTER}"]`).filter({ visible: true }).first();
      // The corner, not the centre: at phone-sm the card's "26 images" pill
      // (its own link, to #gallery) sits over the centre.
      const openCard = () => card.click({ position: { x: 16, y: 16 } });
      await cutOverlay(page);
      try {
        await test.step("overlay-loading", async () => {
          await page.goto("/");
          await cam.settle();
          await page.evaluate(() => {
            (window as unknown as { __visualCut: boolean }).__visualCut = true;
          });
          await openCard();
          await expect(page.getByRole("dialog", { name: "Loading character" })).toBeVisible();
          await toTop(page);
          expect(await page.evaluate(() => (window as unknown as { __visualCutAt?: number }).__visualCutAt)).toBeGreaterThan(0);
          await cam.shot("overlay-loading");
        });

        await test.step("overlay", async () => {
          await page.goto("/");
          await cam.settle();
          await openCard();
          await expect(page.getByRole("dialog", { name: CHARACTER_NAME })).toBeVisible();
          await toTop(page);
          await expect(page).toHaveURL(CHARACTER);
          await cam.shot("overlay");
        });
      } finally {
        await cam.release();
      }
    });

    test(`${FLOW} character page`, async ({ page }, testInfo) => {
      const viewport = viewportOf(testInfo);
      const cam = flowCamera(page, FLOW, viewport);
      try {
        // The share sheet's preview is `<img src="/og/c/<id>">`, a satori
        // ImageResponse route that no crawl row warms: on a cold `next dev` its
        // compile + first render outlived the 20 s network-quiet cap (D17's
        // "/og/c/… never settles" flake). Rendered once here, off-page, so the
        // sheet's own request is served warm. The route is public (guest).
        await page.request.get(ogImageUrl("c", PUBLIC_ID), { timeout: 180_000 });
        await page.goto(CHARACTER);
        await cam.settle();

        // FIRST, and viewport-only: the touch sheet exists only while Chromium's
        // touch emulation does, and any full-page capture of this (tall) page
        // drops it for the rest of the page (H-21).
        await test.step("react", async () => {
          await visible(page, "Add a reaction").click();
          const palette =
            viewport === "desktop"
              ? page.getByRole("menu").filter({ has: page.getByRole("menuitem", { name: /^React with / }) })
              : page.getByRole("dialog", { name: "React" });
          await expect(palette).toBeVisible();
          await cam.shot("react", { viewportOnly: true });
          await page.keyboard.press("Escape");
          await expect(palette).toHaveCount(0);
        });

        if (!BELOW_SM.includes(viewport)) {
          await test.step("hero-viewer", async () => {
            await visible(page, /^View all \d+ gallery images$/).click();
            const viewer = page.getByRole("dialog", { name: /full image$/i });
            await expect(viewer).toBeVisible();
            await cam.shot("hero-viewer");
            await page.keyboard.press("Escape");
            await expect(viewer).toHaveCount(0);
          });
        }

        await test.step("share", async () => {
          await visible(page, "Share this character").click();
          const sheet = page.getByRole("dialog", { name: /Share/ });
          await expect(sheet).toBeVisible();
          // The preview image, decoded, before the shot (the OG route above).
          await expect(sheet.locator("img").first()).toHaveJSProperty("complete", true);
          await cam.shot("share");
          await page.keyboard.press("Escape");
          await expect(sheet).toHaveCount(0);
        });

        await test.step("comment-error", async () => {
          const isPost = (url: URL) => url.pathname === COMMUNITY_COMMENTS_API;
          await page.route(isPost, (route) =>
            route.request().method() === "POST" ? route.abort() : route.fallback(),
          );
          const comments = page.getByRole("region", { name: "Comments" });
          await comments.getByRole("textbox", { name: "Add a comment…" }).fill("The ninth archive's index is the best part.");
          await comments.getByRole("button", { name: "Post", exact: true }).click();
          // VT-135: our sentence (never the browser's "Failed to fetch"), draft kept.
          await expect(comments.getByRole("alert")).toHaveText(/reach the server/);
          await expect(comments.getByRole("alert")).not.toHaveText(/fetch|load failed/i);
          await expect(comments.getByRole("textbox", { name: "Add a comment…" })).toHaveValue("The ninth archive's index is the best part.");
          await cam.shot("comment-error", { expectFailed: [/\/api\/community\/comments/] });
          await page.unroute(isPost);
        });
      } finally {
        await cam.release();
      }
    });
  });

  test(`${FLOW} flow user`, async ({ page }, testInfo) => {
    const viewport = viewportOf(testInfo);
    const tag = tagFor(viewport);
    const cam = flowCamera(page, FLOW, viewport);
    const restoreViews = await viewCountSnapshot();
    try {
      // Verified: remix sits behind the email gate. $2: the one-click portrait.
      const u = await createFlowUser(tag, { onboarded: true, verified: true, balanceUsd: 2 });
      await createCharacter(u);
      // The untouched copy the hand-off finds (a real remix, through the route).
      await ok(await u.fetch(communityCharacterRemixApi(PUBLIC_ID), { method: "POST" }), "remix");
      await signInAs(page, u);

      await page.goto(CHARACTER);
      await cam.settle();

      await test.step("report", async () => {
        await visible(page, "More options for this character").click();
        await page.getByRole("menuitem", { name: "Report character" }).click();
        const modal = page.getByRole("dialog", { name: "Report this character" });
        await expect(modal).toBeVisible();
        await cam.shot("report");
        await modal.getByRole("button", { name: "Cancel" }).click();
        await expect(modal).toHaveCount(0);
      });

      const remix = page.getByRole("dialog", { name: `Remix ${CHARACTER_NAME}` });
      await test.step("remix", async () => {
        await visible(page, /^Remix/).click();
        await expect(remix).toBeVisible();
        await cam.shot("remix");
      });

      await test.step("remix-handoff", async () => {
        await remix.getByRole("button", { name: "Remix & edit →" }).click();
        await expect(remix.getByRole("status")).toContainText("You already have a copy");
        await cam.shot("remix-handoff");
        await remix.getByRole("button", { name: "Cancel" }).click();
        await expect(remix).toHaveCount(0);
      });

      await page.goto(CHARACTERS_PATH);
      await cam.settle();

      await test.step("publish-portrait", async () => {
        await page.getByRole("button", { name: `Actions for ${OWN_NAME}` }).click();
        await page.getByRole("menuitem", { name: "Publish…" }).click();
        await expect(page.getByRole("dialog", { name: `A portrait for ${OWN_NAME}` })).toBeVisible();
        await toTop(page);
        await cam.shot("publish-portrait");
      });

      const confirm = page.getByRole("dialog", { name: "Publish this character — permanently" });
      await test.step("publish-confirm", async () => {
        await page.getByRole("button", { name: /^Create a portrait/ }).click();
        await expect(confirm).toBeVisible({ timeout: 60_000 });
        await toTop(page);
        await cam.shot("publish-confirm");
      });

      await test.step("publish-agreed", async () => {
        await confirm.getByRole("checkbox", { name: "I understand publishing is permanent." }).check();
        await expect(confirm.getByRole("button", { name: "Publish character" })).toBeEnabled();
        await cam.shot("publish-agreed");
        await page.keyboard.press("Escape");
        await expect(confirm).toHaveCount(0);
      });
    } finally {
      await cam.release();
      await deleteFlowUser(tag);
      await restoreViews();
    }
  });
});
