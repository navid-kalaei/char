// Flow: private chats, slice 4 — crossing the line. The "Make private" dialog,
// the "Copy to a normal chat" dialog and the publish confirm's copy line,
// through the crawl harness into .visual/flows/private-chats-crossing/.
//
//   npm run test:visual:crawl -- --grep private-chats-crossing --no-deps
//
// NEEDS: the visual server with CHAR_PRIVATE_CHATS=on, and the user holding an
// active Privacy pass (`setPass(userId, "active")`, a fixture row).
//
// What is real and what is answered in the browser. The dialog's PREFLIGHT
// states (too long, published, images, blocked images) are the GET's body
// stubbed with `page.route` — the dialog renders whatever the server says, so
// the copy lines are the state; the server sees none of those GETs. The
// RUNNING and FAILED states drive the real sequence (real private copy, real
// sealing) and intercept only the call that decides the state: the messages
// POST held open (saving), the finalize POST held (removing), the finalize
// answered 500 (outcome unknown) or 409 `copy_mismatch` (a definite refusal).
// The real finalize is never allowed through, so the seed chat survives.
//
// | state                          | forced by |
// | ------------------------------ | --------- |
// | make-private-plain             | ⋯ → "Make private…" on a normal chat with no images, unpublished |
// | make-private-failed-preflight  | the preflight GET aborted → "Couldn’t check this chat" + Retry |
// | make-private-too-long          | the preflight GET answered `eligible:false, reason:too_long` |
// | make-private-published         | the preflight GET answered `published:true` (the unpublish line) |
// | make-private-images            | the GET answered `imageCount:2, blockedImageCount:1` (image + moderation lines, unticked checkbox) |
// | make-private-images-ticked     | the same, "Also delete these images" ticked |
// | make-private-saving            | the real run, the private messages POST held → "Saving…" |
// | make-private-removing          | the real run, the finalize POST held → "Removing the old version…" |
// | make-private-failed-500        | finalize answered 500 → the reason, NOT "Your original chat was not changed.", Retry |
// | make-private-failed-409        | finalize answered 409 copy_mismatch → the reason AND "Your original chat was not changed."; the button is "Discard copy" (a retry of a stale copy would be refused again) |
// | copy-to-normal                 | a PRIVATE chat (made in the browser) → ⋯ → "Copy to a normal chat…" |
// | publish-private                | a private chat → ⋯ → "Publish chat…" → the confirm with "This creates a public copy…" |

import { chatMakePrivateApi } from "../../../src/lib/api-urls.ts";
import { chatUrl } from "../../../src/lib/app-urls.ts";
import { createFlowUser, deleteFlowUser, setPass } from "../../../scripts/lib/visual-flow.ts";
import { expect, flowCamera, test, viewportOf } from "../capture.ts";
import { VIEWPORTS } from "../playwright.config.ts";
import { createCharacter, enrolInBrowser, newChat, newPrivateChatInBrowser, signInAs } from "./flow-users.ts";

const FLOW = "private-chats-crossing";
const FLOW_TIMEOUT_MS = 600_000;
const tagFor = (viewport: string): string => `privcross${VIEWPORTS.findIndex((v) => v.name === viewport)}`;
/** `COPY_MISMATCH_CODE` (lib/chat/private-chat.ts), spelled out: that module is server-heavy. */
const COPY_MISMATCH = "copy_mismatch";

test.describe(FLOW, () => {
  test.setTimeout(FLOW_TIMEOUT_MS);
  test.use({ actionTimeout: 30_000 });

  test(`${FLOW} flow user`, async ({ page }, testInfo) => {
    const viewport = viewportOf(testInfo);
    const cam = flowCamera(page, FLOW, viewport);
    const menu = async () => {
      await page.getByRole("button", { name: "Chat menu" }).filter({ visible: true }).first().click();
    };
    const openMakePrivate = async () => {
      await menu();
      await page.getByRole("menuitem", { name: "Make private…" }).click();
      await expect(page.getByRole("dialog", { name: "Make this chat private?" })).toBeVisible();
    };
    let u: Awaited<ReturnType<typeof createFlowUser>> | undefined;
    try {
      u = await createFlowUser(tagFor(viewport), { onboarded: true });
      await setPass(u.userId, "active");
      const character = await createCharacter(u);
      const seedRef = await newChat(u, character);
      await signInAs(page, u);
      await enrolInBrowser(page);
      const finalizeUrl = `**${chatMakePrivateApi(seedRef)}`;
      const isFinalize = (url: URL) => url.pathname === chatMakePrivateApi(seedRef);

      /** Answer the preflight GET with `body` (the POST is left alone). */
      const stubPreflight = async (body: Record<string, unknown>) => {
        await page.route(finalizeUrl, (route) => {
          if (route.request().method() !== "GET") return route.fallback();
          return route.fulfill({ json: { messageCount: 1, imageCount: 0, blockedImageCount: 0, published: false, ...body } });
        });
      };
      const unstub = async () => {
        await page.unroute(finalizeUrl);
      };
      const cancel = async () => {
        await page.getByRole("button", { name: "Cancel" }).click();
        await expect(page.getByRole("dialog", { name: "Make this chat private?" })).toHaveCount(0);
      };

      await page.goto(chatUrl(character, seedRef));
      await cam.settle();

      await test.step("make-private-plain", async () => {
        await openMakePrivate();
        await expect(page.getByText(/no longer build long-term memory/)).toBeVisible();
        await cam.shot("make-private-plain");
        await cancel();
      });

      await test.step("make-private-failed-preflight", async () => {
        await page.route(finalizeUrl, (route) => route.abort());
        await menu();
        await page.getByRole("menuitem", { name: "Make private…" }).click();
        await expect(page.getByText("Couldn’t check this chat. Try again.")).toBeVisible();
        await cam.shot("make-private-failed-preflight", { expectFailed: [/make-private/] });
        await cancel();
        await unstub();
      });

      await test.step("make-private-too-long", async () => {
        await stubPreflight({ eligible: false, reason: "too_long", messageCount: 5001 });
        await openMakePrivate();
        await expect(page.getByText(/This chat is too long to make private/)).toBeVisible();
        await cam.shot("make-private-too-long");
        await page.getByRole("button", { name: "Close" }).click();
        await unstub();
      });

      await test.step("make-private-published", async () => {
        await stubPreflight({ eligible: true, published: true });
        await openMakePrivate();
        await expect(page.getByText(/published copy is taken down/)).toBeVisible();
        await cam.shot("make-private-published");
        await cancel();
        await unstub();
      });

      await test.step("make-private-images", async () => {
        await stubPreflight({ eligible: true, imageCount: 2, blockedImageCount: 1 });
        await openMakePrivate();
        await expect(page.getByText(/2 images from this chat/)).toBeVisible();
        await expect(page.getByText(/blocked are kept as a moderation record/)).toBeVisible();
        await cam.shot("make-private-images");
        await page.getByLabel("Also delete these images").check();
        await cam.shot("make-private-images-ticked");
        await cancel();
        await unstub();
      });

      await test.step("make-private-saving", async () => {
        // The copy's sealed-messages POST (…/private/messages) never answers.
        await cam.hold((url) => url.pathname.endsWith("/private/messages"), "POST");
        await openMakePrivate();
        await page.getByRole("button", { name: "Make private" }).click();
        await expect(page.getByRole("status").filter({ hasText: /Saving/ })).toBeVisible();
        await cam.shot("make-private-saving");
        // Release → the held call aborts → a failure; Cancel then discards the half-made copy.
        await cam.release();
        await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
        await cancel();
      });

      await test.step("make-private-removing", async () => {
        await cam.hold(isFinalize, "POST");
        await openMakePrivate();
        await page.getByRole("button", { name: "Make private" }).click();
        await expect(page.getByRole("status").filter({ hasText: /Removing the old version/ })).toBeVisible();
        await cam.shot("make-private-removing");
        await cam.release();
        await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
      });

      await test.step("make-private-failed-500", async () => {
        await page.reload();
        await cam.settle();
        await page.route(finalizeUrl, (route) =>
          route.request().method() === "POST"
            ? route.fulfill({ status: 500, json: { error: "Something went wrong." } })
            : route.fallback(),
        );
        await openMakePrivate();
        await page.getByRole("button", { name: "Make private" }).click();
        await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
        await expect(page.getByRole("dialog").getByRole("alert").filter({ hasText: /original/ })).toBeVisible();
        await cam.shot("make-private-failed-500", { expectFailed: [/make-private/] });
        await unstub();
      });

      await test.step("make-private-failed-409", async () => {
        await page.reload();
        await cam.settle();
        await page.route(finalizeUrl, (route) =>
          route.request().method() === "POST"
            ? route.fulfill({ status: 409, json: { error: "The chat changed.", code: COPY_MISMATCH } })
            : route.fallback(),
        );
        await openMakePrivate();
        await page.getByRole("button", { name: "Make private" }).click();
        await expect(page.getByRole("button", { name: "Discard copy" })).toBeVisible();
        await cam.shot("make-private-failed-409", { expectFailed: [/make-private/] });
        await unstub();
      });

      const privateRef = await newPrivateChatInBrowser(page, character, seedRef);
      await page.goto(chatUrl(character, privateRef));
      await cam.settle();

      await test.step("copy-to-normal", async () => {
        await menu();
        await page.getByRole("menuitem", { name: "Copy to a normal chat…" }).click();
        await expect(page.getByRole("dialog", { name: "Copy to a normal chat?" })).toBeVisible();
        await cam.shot("copy-to-normal");
        await page.getByRole("button", { name: "Cancel" }).click();
      });

      await test.step("publish-private", async () => {
        await menu();
        await page.getByRole("menuitem", { name: /Publish chat/ }).click();
        await expect(page.getByText("This creates a public copy. Your original chat stays private.")).toBeVisible();
        await cam.shot("publish-private");
      });
    } finally {
      await cam.release().catch(() => undefined);
      if (u) await deleteFlowUser(tagFor(viewport));
    }
  });
});
