// Flow: private chats, slice 1 (the no-plaintext posture). The room, its menus,
// the list row, the picker and the admin row for a PRIVATE chat, captured
// through the crawl's harness (capture.ts: flowCamera) into
// .visual/flows/private-chats/<state>--<viewport>.png.
//
//   npm run test:visual:crawl -- --grep private-chats --no-deps
//
// NEEDS: the visual server booted with CHAR_PRIVATE_CHATS=on (add it beside
// CHAR_GALLERY in scripts/lib/visual-server.ts) — without it the private chat
// cannot be created (403 private_unavailable) and every state here is moot.
// The one state that also depends on the catalog is `model-picker`: its
// unavailable row appears only if a managed catalog row carries
// privateEligible === false (otherwise the shot is the picker with no greyed
// row, and the spec says so in its annotation instead of failing).
//
// Slice 2: the flow user ENROLS in the browser (real setup page, fixed passphrase)
// and creates the private chat through the real "New private chat" row, so the
// room opens UNLOCKED and decrypted; the lock/unlock states live in
// private-chats-security.spec.ts.
//
// State inventory — state → how it is forced. Everything runs on ONE throwaway
// flow user (no money, no balance on screen), deleted in `finally`; the
// persistent fixtures are never touched, so no baseline of an existing page
// moves.
//
// | state            | where                           | forced by |
// | ---------------- | ------------------------------- | --------- |
// | note             | the private room, first open    | the one-time "Private chats don't use long-term memory. Why?" strip under the header, with the header lock + "Private" and the disabled Memory / Gallery / ✨ |
// | room             | the same                        | the strip dismissed (stored in localStorage) |
// | memory-off       | the same                        | a tap on the disabled Memory door: the "Off in private chats" popover |
// | image-off        | the same                        | a tap on the disabled ✨ in the composer: "Images aren't available in private chats." |
// | menu-private     | the same                        | ⋯ "Chat menu": Rename and Download available again, no Context… row |
// | model-picker     | the same                        | ⋯ → "Connection & model…" opened from a private chat (an ineligible managed model greyed with its reason, when the catalog has one) |
// | new-chat-empty   | an EMPTY normal chat            | the quiet "Private" door under the opening, with "No long-term memory. Why?" |
// | new-chat-menu    | the same                        | the history trigger: "New chat" and "New private chat" rows (never clicked) |
// | list             | /chats?view=drafts (flow user)  | the empty private chat's row: lock badge, "Private chat" + the character, no preview line |
// | admin-list       | admin → the flow user's chats   | the private row reads "Private — content not available"; its pane says the same, never a transcript |
// | privacy          | /privacy                        | (the public page itself is a crawl row, `privacy`) |

import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import pg from "pg";

import { adminUserChatsUrl, chatUrl, CHATS_PATH } from "../../../src/lib/app-urls.ts";
import { createFlowUser, deleteFlowUser, setPass } from "../../../scripts/lib/visual-flow.ts";
import { visualDatabaseUrl } from "../../../scripts/lib/visual-server.ts";
import { expect, flowCamera, test, viewportOf } from "../capture.ts";
import { VIEWPORTS } from "../playwright.config.ts";
import { authFile } from "../paths.ts";
import { createCharacter, enrolInBrowser, newChat, newPrivateChatInBrowser, signInAs } from "./flow-users.ts";

const FLOW = "private-chats";
const FLOW_TIMEOUT_MS = 600_000;
const tagFor = (viewport: string): string => `privchat${VIEWPORTS.findIndex((v) => v.name === viewport)}`;

/** The one on-screen copy of a control the room renders twice (art header below
 *  lg, desktop header at lg+). */
const visible = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name }).filter({ visible: true }).first();

async function userRef(userId: string): Promise<string> {
  const pool = new pg.Pool({ connectionString: visualDatabaseUrl(), max: 1 });
  try {
    const r = await pool.query<{ short_id: string }>(`SELECT short_id FROM "user" WHERE id = $1`, [userId]);
    const ref = r.rows[0]?.short_id;
    if (!ref) throw new Error(`${FLOW}: no short_id for the flow user`);
    return ref;
  } finally {
    await pool.end();
  }
}

/** Swap the page's session to the fixture admin's (the stored auth state). */
async function signInAsAdmin(page: Page): Promise<void> {
  const state = JSON.parse(readFileSync(authFile("admin"), "utf8")) as {
    cookies: Parameters<ReturnType<Page["context"]>["addCookies"]>[0];
  };
  await page.context().clearCookies();
  await page.context().addCookies(state.cookies);
}

test.describe(FLOW, () => {
  test.setTimeout(FLOW_TIMEOUT_MS);
  test.use({ actionTimeout: 30_000 });

  test(`${FLOW} flow user`, async ({ page }, testInfo) => {
    const viewport = viewportOf(testInfo);
    const tag = tagFor(viewport);
    const cam = flowCamera(page, FLOW, viewport);
    try {
      const u = await createFlowUser(tag, { onboarded: true });
      // Creating a private chat needs an ACTIVE Privacy pass (fixture row).
      await setPass(u.userId, "active");
      // Two characters: "new" reuses an untouched draft, so one character
      // would not reliably hold both a private and a normal empty chat.
      const privateCharacter = await createCharacter(u);
      const normalCharacter = await createCharacter(u);
      const privateSeedRef = await newChat(u, privateCharacter);
      const normalRef = await newChat(u, normalCharacter);
      await signInAs(page, u);
      // Enrol the way a user does (the real setup page), then start the private
      // chat through the real "New private chat" row — a private chat needs a
      // key wrapped in the browser, so the API alone can no longer create one.
      // The session is unlocked afterwards, so every state below is decrypted.
      await enrolInBrowser(page);
      const privateRef = await newPrivateChatInBrowser(page, privateCharacter, privateSeedRef);

      await page.goto(chatUrl(privateCharacter, privateRef));
      await cam.settle();
      await expect(page.getByTestId("private-mark").filter({ visible: true }).first()).toBeVisible();

      await test.step("note", async () => {
        await expect(page.getByText(/Private chats don’t use long-term memory\./)).toBeVisible();
        await cam.shot("note");
      });

      await test.step("room", async () => {
        await page.getByRole("button", { name: "Dismiss" }).click();
        await expect(page.getByText(/Private chats don’t use long-term memory\./)).toHaveCount(0);
        await cam.shot("room");
      });

      await test.step("memory-off", async () => {
        // The control is `aria-disabled` (unavailable) but still opens its
        // reason on tap — Playwright refuses to click a disabled control, so
        // force it, as a real pointer would.
        await visible(page, "Memory — off in private chats").click({ force: true });
        await expect(page.getByRole("status").filter({ hasText: "Off in private chats" })).toBeVisible();
        await cam.shot("memory-off");
        await page.keyboard.press("Escape");
      });

      await test.step("image-off", async () => {
        await visible(page, "Generate an image").click({ force: true });
        await expect(page.getByRole("status").filter({ hasText: "Images aren’t available in private chats." })).toBeVisible();
        await cam.shot("image-off");
        await page.keyboard.press("Escape");
      });

      await test.step("menu-private", async () => {
        await visible(page, "Chat menu").click();
        // Rename and Download are available again for a private chat (slice 2).
        await expect(page.getByRole("menuitem", { name: /Download chat/ })).not.toHaveAttribute("aria-disabled", "true");
        await expect(page.getByRole("menuitem", { name: "Context…" })).toHaveCount(0);
        await cam.shot("menu-private");
      });

      await test.step("model-picker", async () => {
        await page.getByRole("menuitem", { name: /Connection & model/ }).click();
        await expect(page.getByRole("dialog", { name: "Switch model" })).toBeVisible();
        // The visual server forces one managed model ineligible
        // (CHAR_FAKE_ZDR_INELIGIBLE in scripts/lib/visual-server.ts). Auto-wait:
        // the managed list arrives after the dialog opens.
        await expect(
          page.getByText("No zero-retention provider — unavailable in private chats").first(),
        ).toBeVisible();
        await cam.shot("model-picker");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog", { name: "Switch model" })).toHaveCount(0);
      });

      await test.step("new-chat-empty", async () => {
        await page.goto(chatUrl(normalCharacter, normalRef));
        await cam.settle();
        await expect(page.getByTestId("private-start")).toBeVisible();
        await cam.shot("new-chat-empty");
      });

      await test.step("new-chat-menu", async () => {
        await page.getByTestId("history-dropdown-trigger").filter({ visible: true }).click();
        await expect(page.getByTestId("history-new-private-chat")).toBeVisible();
        await cam.shot("new-chat-menu");
        await page.keyboard.press("Escape");
      });

      await test.step("list", async () => {
        await page.goto(`${CHATS_PATH}?view=drafts`);
        await cam.settle();
        await expect(page.getByText("Private chat").first()).toBeVisible();
        // A private row never renders the empty-preview line (the normal draft
        // beside it shows its character greeting, so the line appears nowhere).
        await expect(page.getByText("No messages yet.")).toHaveCount(0);
        await cam.shot("list");
      });

      await test.step("admin-list", async () => {
        const ref = await userRef(u.userId);
        await signInAsAdmin(page);
        await page.goto(adminUserChatsUrl(ref, privateRef));
        await cam.settle();
        await expect(page.getByTestId("admin-private-chat")).toBeVisible();
        await cam.shot("admin-list");
      });
    } finally {
      await cam.release();
      await deleteFlowUser(tag);
    }
  });
});
