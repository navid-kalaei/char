// Flow: private chats, slice 2 (passphrase, lock, settings). Captured through
// the crawl's harness into .visual/flows/private-chats-security/<state>--<viewport>.png.
//
//   npm run test:visual:crawl -- --grep private-chats-security --no-deps
//
// NEEDS: the visual server booted with CHAR_PRIVATE_CHATS=on (already set in
// scripts/lib/visual-server.ts) — without it setup shows "not available yet"
// and the enrolled states cannot be reached. A real ~1 s PBKDF2 derivation runs
// per enrolment (the flow drives the real setup page, so the stored record is
// genuine); the throwaway user is deleted in `finally`. The recovery key is
// random: it carries data-visual="volatile", so the mask hides it.
//
// Two tests, because the second depends on code outside this slice's UI:
//
//  Every private chat here is made the way a user makes one: enrol through the
//  real setup page (fixed strong passphrase, "I saved this", Continue), then
//  "New private chat" (`enrolInBrowser` / `newPrivateChatInBrowser` in
//  flow-users.ts) — the API alone cannot create one (it needs a browser-wrapped key).
//
//  1. `settings` — only the pages built here (`/settings/privacy`, the setup page).
//  2. `lock`     — the lock panel and the unlock dialog, which render where the
//     private chat room / "New private chat" door mount them. It assumes the room
//     shows <PrivateLockPanel/> while locked and the history "New private chat"
//     row opens <PrivateUnlockDialog/> (title "Unlock private chats"); if the
//     chat-side wiring names things differently, adjust the two locators below.
//
// | state                 | forced by |
// | --------------------- | --------- |
// | privacy-not-enrolled  | /settings/privacy, fresh user |
// | setup-weak            | setup page: "short" + a different confirmation (meter + mismatch line) |
// | setup-key             | step 2: the recovery key shown (masked), Continue disabled |
// | setup-leave           | step 2 → Back: the "leave without finishing?" confirm |
// | privacy-unlocked      | after Continue: enrolled, session unlocked on this device (Lock now visible) |
// | privacy-locked        | the same page after "Lock now" |
// | lock-empty            | private room while locked: the panel, empty |
// | lock-wrong            | a wrong passphrase: inline error, value kept |
// | lock-recovery         | "Use recovery key" mode |
// | lock-load-failed      | the key-record GET aborted: own state with Retry |
// | unlock-dialog         | "New private chat" while locked |

import type { Page } from "@playwright/test";

import { PRIVACY_PASSPHRASE_PATH, PRIVACY_SETTINGS_PATH, chatUrl } from "../../../src/lib/app-urls.ts";
import { PRIVACY_CRYPTO_API } from "../../../src/lib/api-urls.ts";
import { createFlowUser, deleteFlowUser, setPass } from "../../../scripts/lib/visual-flow.ts";
import { expect, flowCamera, test, viewportOf } from "../capture.ts";
import { VIEWPORTS } from "../playwright.config.ts";
import {
  FLOW_PASSPHRASE, createCharacter, enrolInBrowser, newChat, newPrivateChatInBrowser, signInAs,
} from "./flow-users.ts";

const FLOW = "private-chats-security";
const FLOW_TIMEOUT_MS = 600_000;
const PASSPHRASE = FLOW_PASSPHRASE;
const tagFor = (viewport: string): string => `privsec${VIEWPORTS.findIndex((v) => v.name === viewport)}`;

test.describe(FLOW, () => {
  test.setTimeout(FLOW_TIMEOUT_MS);
  test.use({ actionTimeout: 30_000 });

  test(`${FLOW} settings`, async ({ page }, testInfo) => {
    const viewport = viewportOf(testInfo);
    const tag = tagFor(viewport);
    const cam = flowCamera(page, FLOW, viewport);
    try {
      const u = await createFlowUser(tag, { onboarded: true });
      await signInAs(page, u);

      await test.step("privacy-not-enrolled", async () => {
        await page.goto(PRIVACY_SETTINGS_PATH);
        await cam.settle();
        await expect(page.getByRole("link", { name: "Set passphrase" })).toBeVisible();
        await cam.shot("privacy-not-enrolled");
      });

      await test.step("setup-weak", async () => {
        await page.goto(PRIVACY_PASSPHRASE_PATH);
        await cam.settle();
        await page.getByLabel("Passphrase", { exact: true }).fill("short");
        await page.getByLabel("Confirm passphrase", { exact: true }).fill("shirt");
        await expect(page.getByText("The two passphrases don’t match.")).toBeVisible();
        await cam.shot("setup-weak");
      });

      await test.step("setup-key", async () => {
        await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
        await page.getByLabel("Confirm passphrase", { exact: true }).fill(PASSPHRASE);
        await page.getByRole("button", { name: "Continue" }).click();
        await expect(page.getByTestId("recovery-key")).toBeVisible();
        await cam.shot("setup-key");
      });

      await test.step("setup-leave", async () => {
        await page.getByRole("button", { name: "Back" }).click();
        await expect(page.getByRole("dialog", { name: "Leave without finishing?" })).toBeVisible();
        await cam.shot("setup-leave");
        await page.getByRole("button", { name: "Stay" }).click();
      });

      await test.step("privacy-unlocked", async () => {
        await page.getByLabel("I saved this. Char cannot recover it.").check();
        await page.getByRole("button", { name: "Continue" }).click();
        await page.waitForURL(`**${PRIVACY_SETTINGS_PATH}`);
        await cam.settle();
        await expect(page.getByRole("button", { name: "Lock now" })).toBeVisible();
        await cam.shot("privacy-unlocked");
      });

      await test.step("privacy-locked", async () => {
        await page.getByRole("button", { name: "Lock now" }).click();
        await expect(page.getByText("Locked on this device.")).toBeVisible();
        await cam.shot("privacy-locked");
      });
    } finally {
      await cam.release();
      await deleteFlowUser(tag);
    }
  });

  test(`${FLOW} lock`, async ({ page }, testInfo) => {
    const viewport = viewportOf(testInfo);
    // Own tag so this and the settings test never share (and delete) one user.
    const tag = `privlock${VIEWPORTS.findIndex((v) => v.name === viewport)}`;
    const cam = flowCamera(page, `${FLOW}-lock`, viewport);
    try {
      const u = await createFlowUser(tag, { onboarded: true });
      // Creating a private chat needs an ACTIVE Privacy pass (fixture row).
      await setPass(u.userId, "active");
      const character = await createCharacter(u);
      await signInAs(page, u);
      const seedRef = await newChat(u, character);
      // Enrol in the browser (session ends unlocked), make the private chat
      // through the real control, THEN lock: the room below opens locked.
      await enrolInBrowser(page);
      const ref = await newPrivateChatInBrowser(page, character, seedRef);
      await page.goto(PRIVACY_SETTINGS_PATH);
      await page.getByRole("button", { name: "Lock now" }).click();
      await expect(page.getByText("Locked on this device.")).toBeVisible();

      await test.step("lock-empty", async () => {
        await page.goto(chatUrl(character, ref));
        await cam.settle();
        await expect(page.getByLabel("Passphrase", { exact: true })).toBeVisible();
        await cam.shot("lock-empty");
      });

      await test.step("lock-wrong", async () => {
        await page.getByLabel("Passphrase", { exact: true }).fill("not the passphrase");
        await page.getByRole("button", { name: "Unlock" }).click();
        await expect(page.getByRole("alert").filter({ hasText: "doesn’t unlock your private chats" })).toBeVisible();
        await cam.shot("lock-wrong");
      });

      await test.step("lock-recovery", async () => {
        await page.getByRole("button", { name: "Use recovery key" }).click();
        await expect(page.getByLabel("Recovery key", { exact: true })).toBeVisible();
        await cam.shot("lock-recovery");
      });

      await test.step("lock-load-failed", async () => {
        await page.route(`**${PRIVACY_CRYPTO_API}`, (route) => route.abort());
        await page.reload();
        await cam.settle();
        await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
        await cam.shot("lock-load-failed", { expectFailed: [/\/api\/privacy\/crypto/] });
        await page.unroute(`**${PRIVACY_CRYPTO_API}`);
      });

      await test.step("unlock-dialog", async () => {
        await page.goto(chatUrl(character, seedRef));
        await cam.settle();
        await page.getByTestId("history-dropdown-trigger").filter({ visible: true }).click();
        await page.getByTestId("history-new-private-chat").click();
        await expect(page.getByRole("dialog", { name: "Unlock private chats" })).toBeVisible();
        await cam.shot("unlock-dialog");
      });
    } finally {
      await cam.release();
      await deleteFlowUser(tag);
    }
  });
});
