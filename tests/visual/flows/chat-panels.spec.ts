// Flow: chat panels (prompt 8). The chat room's side panels, popovers and
// modes, which a page-load crawl cannot open, captured through the crawl's
// harness (capture.ts: flowCamera) into
// .visual/flows/chat-panels/<state>--<viewport>.png.
//
//   npm run test:visual:crawl -- --grep chat-panels --no-deps
//
// State inventory — state → how it is forced:
//
// | state            | chat                                   | forced by |
// | ---------------- | -------------------------------------- | --------- |
// | zen              | fixture hero thread (rich, 26 images)  | Ctrl+. (the room's zen chord); reduced motion keeps the strip shown |
// | zen-cinematic    | the same                               | a click on the strip's cinematic toggle (the blurred portrait backdrop) |
// | sheet            | the same                               | a click on the visible "— view character sheet" door: a bottom sheet below lg, the right-hand slot over the transcript at lg (laptop), the reflowed slot at xl (desktop) |
// | memory           | the same                               | a click on the visible Memory door: the drawer with its Remember / Set scene row |
// | context          | the same                               | ⋯ "Chat menu" → "Context…" (the hint-line readout is hidden below sm) |
// | context-failed   | the same                               | every POST /api/tokens/context aborted in the browser from page load, then ⋯ → "Context…" → "Couldn’t load…" + Retry |
// | history          | the same                               | a click on the "Chat history — current: …" trigger; the menu ends in "+ New chat" (never clicked) |
// | art-header       | a funded flow user's chat              | below lg only (the art header is lg:hidden): a user-set scene (PATCH …/memory/scene) puts the scene chip on the title line where it fits (tablet) |
// | image-mode       | the same                               | a click on the composer's ✨: the bar flips, the wand derives the prompt for real (fake inference) |
// | image-result     | the same                               | Generate, for real (fake image), 3 images (char.image.count=3 via addInitScript): the result grid; at lg+ the filmstrip reads ✨ · 2 thumbs · +1 |
// | image-pending    | the same                               | ✨ again (prompt kept), "Fewer images" ×2, POST /api/images held in the browser, Generate: one pending tile in a second card; at lg+ the filmstrip reads ✨ · pending · 2 thumbs · +1 |
// | notices          | the same                               | a real rename (PATCH /api/characters/<ref>) pins the chat to an older version ("Use latest"), plus a stored summary on the flow user's chat → the lead strip carries "+1 more" |
// | notices-expanded | the same                               | a click on "+1": the folded "Story so far" strip below it |
//
// Nothing here writes to a persistent fixture: the rich states only open and
// close UI (the context probe is a read, and its failure is aborted in the
// browser). Server work (renders, the wand, a rename) runs on a throwaway flow
// user, deleted in `finally`.

import type { Page } from "@playwright/test";
import pg from "pg";

import { chatMemorySceneApi, characterApi, IMAGES_API, TOKENS_CONTEXT_API } from "../../../src/lib/api-urls.ts";
import { chatUrl } from "../../../src/lib/app-urls.ts";
import { readManifest } from "../../../scripts/lib/visual-manifest.ts";
import { createFlowUser, deleteFlowUser } from "../../../scripts/lib/visual-flow.ts";
import { visualDatabaseUrl } from "../../../scripts/lib/visual-server.ts";
import { expect, flowCamera, test, viewportOf } from "../capture.ts";
import { VIEWPORTS, type ViewportName } from "../playwright.config.ts";
import { authFile } from "../paths.ts";
import { createCharacter, newChat, ok, signInAs } from "./flow-users.ts";

const FLOW = "chat-panels";
/** A cold `next dev` compiles the room and the lazy panels on first hit; the
 *  funded user also waits for a Stripe test-mode webhook. */
const FLOW_TIMEOUT_MS = 600_000;
const CONTEXT_API = new RegExp(`${TOKENS_CONTEXT_API}$`);
const IMAGES_POST = new RegExp(`${IMAGES_API}$`);

const m = readManifest();
/** The hero's thread: its character has the fixture's 26 images, so the
 *  filmstrip carries "+24" and the art header its gallery pill. */
const HERO_THREAD = m.privateUrls.chats[0] ?? "";

/** Viewports below lg (1024), where the art header replaces the desktop header. */
const BELOW_LG: readonly ViewportName[] = ["phone-sm", "phone", "tablet"];

const tagFor = (viewport: string): string => `panfund${VIEWPORTS.findIndex((v) => v.name === viewport)}`;

const RENAMED = "Ines Calder, Surveyor";
const SUMMARY =
  "The visitor arrived late with a nine-year-old survey of the northern arm. Ines admitted the soundings stopped halfway and that the harbour office redrew the coast a month later.";

/** The one on-screen copy of a control that the room renders twice (the art
 *  header below lg, the desktop header at lg+). */
const visible = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name }).filter({ visible: true }).first();

async function openContext(page: Page): Promise<void> {
  await visible(page, "Chat menu").click();
  await page.getByRole("menuitem", { name: "Context…" }).click();
  await expect(page.getByTestId("context-token-meter")).toBeVisible();
}

/** The summariser's column, written for the flow user's own chat: no route
 *  sets it, and a real summary needs a thread past the context budget. */
async function storeSummary(userId: string, chatRef: string, summary: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: visualDatabaseUrl(), max: 1 });
  try {
    const r = await pool.query(`UPDATE chat SET summary = $1 WHERE user_id = $2 AND short_id = $3`, [
      summary,
      userId,
      chatRef,
    ]);
    if (r.rowCount !== 1) throw new Error(`${FLOW}: summary matched ${r.rowCount} chats`);
  } finally {
    await pool.end();
  }
}

test.describe(FLOW, () => {
  test.setTimeout(FLOW_TIMEOUT_MS);
  // A stuck action fails the step instead of eating the whole flow timeout.
  test.use({ actionTimeout: 30_000 });

  test.describe("fixture", () => {
    test.use({ storageState: authFile("rich") });

    test(`${FLOW} fixture chat`, async ({ page }, testInfo) => {
      const viewport = viewportOf(testInfo);
      const cam = flowCamera(page, FLOW, viewport);

      await test.step("zen", async () => {
        await page.goto(HERO_THREAD);
        await cam.settle();
        await page.keyboard.press("Control+.");
        await expect(page.getByTestId("zen-strip")).toBeVisible();
        await cam.shot("zen");
      });

      await test.step("zen-cinematic", async () => {
        await page.getByTestId("zen-cinematic").click();
        await expect(page.getByTestId("zen-cinematic-backdrop")).toBeVisible();
        await cam.shot("zen-cinematic");
        await page.keyboard.press("Control+.");
        await expect(page.getByTestId("zen-strip")).toHaveCount(0);
      });

      await test.step("sheet", async () => {
        // Below lg the art header's name door has an inert twin in its
        // collapsed bar, so the labelled About pill is the door there.
        await visible(page, BELOW_LG.includes(viewport) ? /^About / : /— view character sheet$/).click();
        const sheet = page.getByRole("dialog", { name: /— character sheet$/ });
        await expect(sheet).toBeVisible();
        await cam.shot("sheet");
        await page.keyboard.press("Escape");
        await expect(sheet).toBeHidden();
      });

      await test.step("memory", async () => {
        await visible(page, /^Memory/).click();
        const drawer = page.getByRole("dialog", { name: "Memory" });
        await expect(drawer.getByRole("button", { name: "Set scene" }).first()).toBeVisible();
        await cam.shot("memory");
        await visible(page, "Close memory").click();
        await expect(drawer).toBeHidden();
      });

      await test.step("context", async () => {
        await openContext(page);
        await expect(page.getByTestId("context-token-meter").getByText("Reply reserve")).toBeVisible();
        await cam.shot("context");
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("context-token-meter")).toHaveCount(0);
      });

      await test.step("history", async () => {
        await page.getByTestId("history-dropdown-trigger").filter({ visible: true }).click();
        await expect(page.getByRole("menuitem", { name: "+ New chat" })).toBeVisible();
        await cam.shot("history");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);
      });

      await test.step("context-failed", async () => {
        // From page load: the readout's first probe fails too, so the popover
        // has no earlier reading to fall back on.
        const probe = (url: URL): boolean => CONTEXT_API.test(url.pathname);
        const abort = (route: { abort: () => Promise<void> }) => route.abort();
        await page.route(probe, abort);
        try {
          await page.goto(HERO_THREAD);
          await cam.settle();
          await openContext(page);
          await expect(page.getByTestId("context-retry")).toBeVisible();
          await cam.shot("context-failed", { expectFailed: [CONTEXT_API] });
        } finally {
          await page.unroute(probe, abort).catch(() => undefined);
        }
      });
    });
  });

  test.describe("flow user", () => {
    test(`${FLOW} funded`, async ({ page }, testInfo) => {
      const viewport = viewportOf(testInfo);
      const tag = tagFor(viewport);
      const cam = flowCamera(page, FLOW, viewport);
      try {
        // $2 is the top-up floor; the wand and four fake renders cost well
        // under it. No balance is on screen in the chat room.
        const u = await createFlowUser(tag, { onboarded: true, balanceUsd: 2 });
        const characterRef = await createCharacter(u);
        const chatRef = await newChat(u, characterRef);
        await ok(
          await u.fetch(chatMemorySceneApi(chatRef), {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ location: "The chart room", time: "Dusk" }),
          }),
          "set scene",
        );
        await signInAs(page, u);
        await page.addInitScript(() => window.localStorage.setItem("char.image.count", "3"));
        const room = chatUrl(characterRef, chatRef);

        await page.goto(room);
        await cam.settle();

        if (BELOW_LG.includes(viewport)) {
          await test.step("art-header", async () => {
            await cam.shot("art-header");
          });
        }

        const prompt = page.getByRole("textbox", { name: "Image prompt" });
        await test.step("image-mode", async () => {
          await visible(page, "Generate an image").click();
          // The roster and the wand's task route compile on their first hit.
          await expect(prompt).not.toHaveValue("", { timeout: 60_000 });
          await cam.shot("image-mode");
        });

        const cards = page.getByRole("group", { name: /^Generated images of / });
        await test.step("image-result", async () => {
          await page.getByRole("button", { name: "Generate", exact: true }).click();
          await expect(cards.first().getByRole("button", { name: /^View image \d+ of 3$/ })).toHaveCount(3, {
            timeout: 120_000,
          });
          await expect(page.getByRole("status", { name: "Generating image" })).toHaveCount(0);
          await cam.shot("image-result");
        });

        await test.step("image-pending", async () => {
          await visible(page, "Generate an image").click();
          await expect(prompt).not.toHaveValue("");
          await page.getByRole("button", { name: "Fewer images" }).click();
          await page.getByRole("button", { name: "Fewer images" }).click();
          await cam.hold((url) => IMAGES_POST.test(url.pathname));
          await page.getByRole("button", { name: "Generate", exact: true }).click();
          await expect(cards).toHaveCount(2);
          await cam.shot("image-pending");
          await cam.release();
        });

        await test.step("notices", async () => {
          await ok(
            await u.fetch(characterApi(characterRef), {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: RENAMED }),
            }),
            "rename",
          );
          await storeSummary(u.userId, chatRef, SUMMARY);
          await page.goto(room);
          await expect(page.getByRole("button", { name: "1 more notice" })).toBeVisible();
          await cam.shot("notices", { expectFailed: [IMAGES_POST] });
        });

        await test.step("notices-expanded", async () => {
          await page.getByRole("button", { name: "1 more notice" }).click();
          await expect(page.getByText("Story so far (auto-summary)")).toBeVisible();
          await cam.shot("notices-expanded");
        });
      } finally {
        await cam.release();
        await deleteFlowUser(tag);
      }
    });
  });
});
