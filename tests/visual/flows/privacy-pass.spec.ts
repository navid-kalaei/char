// Flow: the Privacy pass UI (Settings → Privacy card, the purchase dialog, the
// Billing line, the private room's grace banner / lapsed panel, the "no pass"
// start door), captured through the crawl harness into
// .visual/flows/privacy-pass/<state>--<viewport>.png.
//
//   npm run test:visual:crawl -- --grep privacy-pass --no-deps
//
// NEEDS: the visual server with CHAR_PRIVATE_CHATS=on (scripts/lib/visual-server.ts).
//
// ONE flow user per viewport, walked through the pass lifecycle in order; the
// pass is moved by writing its `privacy_pass` row (`setPass` in
// scripts/lib/visual-flow.ts: active / grace / lapsed / none) and the money by
// a direct wallet credit (`fundUser(…, { rail: "direct" })` — a PAID credit,
// never Stripe). The purchase at step 8 is REAL: the real POST debits the real
// wallet and writes the row.
//
// Two-factor is a fixture shortcut: `setTwoFactorFlag` sets
// "user"."twoFactorEnabled" = true. VERIFIED against the server: `GET/POST
// /api/privacy/pass` read exactly that column (pass.ts `twoFactorEnabledFor`,
// `PassView.twoFactorEnabled` and the POST's `two_factor_required` gate), not
// the `twoFactor` table — no secret or backup codes are needed to reach the
// buy path. Nothing here signs in again, so no 2FA challenge appears.
//
// What is answered in the browser (page.route; the server never sees it):
//   * promo-only dialog — the real GET /api/privacy/pass, rewritten to
//     `paidAvailableMicro: 0` (the user really holds $10 paid; a real promo
//     grant would need a promo_redemption row);
//   * the 500 on the purchase POST;
//   * the aborted pass GET (failed-load) on the card and on the Billing line.
//
// | state                       | where / forced by |
// | --------------------------- | ----------------- |
// | card-none                   | /settings/privacy, no row |
// | dialog-no-2fa               | "Get Private" with twoFactorEnabled=false → "Set up two-factor" step |
// | dialog-short                | 2FA on, paid balance < price → "Add funds" |
// | dialog-promo-only           | the GET rewritten to paid=0 while the real balance covers it |
// | dialog-ready                | $10 paid, consent unticked → confirm disabled |
// | dialog-ready-ticked         | consent ticked → "Get Private for $5.99" |
// | dialog-error-500            | the POST answered 500 → inline error, dialog open, confirm = retry |
// | card-active                 | after the REAL purchase |
// | billing-active              | /settings/billing, "Private" line with a pass |
// | cancel-confirm              | "Cancel renewal" → the confirm |
// | card-cancelled              | confirmed → "Ends on …" + "Turn renewal back on" |
// | card-grace / card-lapsed    | setPass grace / lapsed |
// | card-failed-load            | the pass GET aborted → its own state with Retry |
// | billing-none / billing-failed-load | no row / the GET aborted |
// | room-grace                  | private room, grace → the banner |
// | room-lapsed(+menu)          | private room, lapsed → composer replaced by the panel |
// | room-renew-dialog / room-copy-dialog | the panel's two buttons |
// | room-lapsed-readfail        | lapsed room, pass GET aborted, a send refused 403 → panel + inline "Couldn’t load your pass — Retry" after Renew Private |
// | make-private-nopass(+buy) / make-private-lapsed(+buy) | NORMAL chat ⋯ → Make private…, real preflight refusal, "Get Private" / "Renew" → purchase dialog |
// | start-door-nopass          | empty normal chat, "Private" door, no pass → purchase dialog first |
// | start-history-nopass        | the history dropdown's "New private chat", no pass |

import type { Page, TestInfo } from "@playwright/test";

import { BILLING_PATH, PRIVACY_SETTINGS_PATH, chatUrl } from "../../../src/lib/app-urls.ts";
import { PRIVACY_PASS_API } from "../../../src/lib/api-urls.ts";
import { createFlowUser, deleteFlowUser, fundUser, setPass, setTwoFactorFlag } from "../../../scripts/lib/visual-flow.ts";
import { expect, flowCamera, test, viewportOf } from "../capture.ts";
import { VIEWPORTS } from "../playwright.config.ts";
import { createCharacter, enrolInBrowser, newChat, newPrivateChatInBrowser, signInAs } from "./flow-users.ts";

const FLOW = "privacy-pass";
const FLOW_TIMEOUT_MS = 900_000;
const tagFor = (viewport: string): string => `privpass${VIEWPORTS.findIndex((v) => v.name === viewport)}`;
const PASS_ROUTE = `**${PRIVACY_PASS_API}`;

/** Record how the open dialog sits in the viewport: does it fit, does it scroll
 *  sideways, is the confirm reachable, and the smallest button it holds. The
 *  numbers land in the test's annotations (the report reads them). */
async function measureDialog(page: Page, testInfo: TestInfo, state: string): Promise<void> {
  const m = await page.evaluate(() => {
    const d = document.querySelector('[role="dialog"]');
    if (!d) return null;
    const r = d.getBoundingClientRect();
    const buttons = [...d.querySelectorAll("button")].map((b) => ({ t: (b.textContent ?? "").trim().slice(0, 24), h: Math.round(b.getBoundingClientRect().height), bottom: Math.round(b.getBoundingClientRect().bottom) }));
    return {
      vw: window.innerWidth,
      vh: window.innerHeight,
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      dialogOverflowX: d.scrollWidth > d.clientWidth,
      dialogScrolls: d.scrollHeight > d.clientHeight,
      buttons,
    };
  });
  testInfo.annotations.push({ type: `measure:${state}`, description: JSON.stringify(m) });
}

test.describe(FLOW, () => {
  test.setTimeout(FLOW_TIMEOUT_MS);
  test.use({ actionTimeout: 30_000 });

  test(`${FLOW} flow user`, async ({ page }, testInfo) => {
    const viewport = viewportOf(testInfo);
    const tag = tagFor(viewport);
    const cam = flowCamera(page, FLOW, viewport);
    const dialog = (name: string | RegExp) => page.getByRole("dialog", { name });
    const gotoPrivacy = async () => {
      await page.goto(PRIVACY_SETTINGS_PATH);
      await cam.settle();
      await expect(page.getByText("Loading…")).toHaveCount(0);
    };
    const shotDialog = async (state: string, name: string | RegExp) => {
      await expect(dialog(name)).toBeVisible();
      await measureDialog(page, testInfo, state);
      // The viewport, not the full page: a portal dialog's clipping is the finding.
      await cam.shot(state, { viewportOnly: true });
    };
    try {
      const u = await createFlowUser(tag, { onboarded: true });
      await signInAs(page, u);

      // ── 1. the card ─────────────────────────────────────────────────────
      await test.step("card-none", async () => {
        await gotoPrivacy();
        await expect(page.getByText("You don’t have Private yet.")).toBeVisible();
        await cam.shot("card-none");
      });

      await test.step("dialog-no-2fa", async () => {
        await page.getByRole("button", { name: "Get Private" }).click();
        await shotDialog("dialog-no-2fa", "Two-factor is required for Private");
        await expect(dialog("Two-factor is required for Private").getByRole("button", { name: "Set up two-factor" })).toBeEnabled();
        await page.getByRole("button", { name: "Cancel" }).click();
      });

      // ── 2. 2FA on (fixture shortcut), too little paid money ─────────────
      await setTwoFactorFlag(u.userId, true);

      await test.step("dialog-short", async () => {
        await gotoPrivacy();
        await page.getByRole("button", { name: "Get Private" }).click();
        await expect(dialog("Get Private").getByRole("button", { name: "Add funds" })).toBeVisible();
        await shotDialog("dialog-short", "Get Private");
        await page.getByRole("button", { name: "Cancel" }).click();
      });

      // ── 3. $10 of PAID money (direct wallet credit, no Stripe) ──────────
      await fundUser(u.userId, 10, { rail: "direct" });

      await test.step("dialog-promo-only", async () => {
        await page.route(PASS_ROUTE, async (route) => {
          if (route.request().method() !== "GET") return route.fallback();
          const res = await route.fetch();
          const view = (await res.json()) as Record<string, unknown>;
          return route.fulfill({ response: res, json: { ...view, paidAvailableMicro: 0, coversRenewal: false } });
        });
        await gotoPrivacy();
        await page.getByRole("button", { name: "Get Private" }).click();
        await expect(dialog("Get Private").getByText(/Promotional credit can’t be used/)).toBeVisible();
        await shotDialog("dialog-promo-only", "Get Private");
        await page.getByRole("button", { name: "Cancel" }).click();
        await page.unroute(PASS_ROUTE);
      });

      await test.step("dialog-ready", async () => {
        await gotoPrivacy();
        await page.getByRole("button", { name: "Get Private" }).click();
        const confirm = dialog("Get Private").getByRole("button", { name: /Get Private for/ });
        await expect(confirm).toBeDisabled();
        await shotDialog("dialog-ready", "Get Private");
      });

      await test.step("dialog-ready-ticked", async () => {
        await dialog("Get Private").getByRole("checkbox").check();
        await expect(dialog("Get Private").getByRole("button", { name: /Get Private for/ })).toBeEnabled();
        await shotDialog("dialog-ready-ticked", "Get Private");
      });

      await test.step("dialog-error-500", async () => {
        await page.route(PASS_ROUTE, (route) =>
          route.request().method() === "POST"
            ? route.fulfill({ status: 500, json: { error: "Something went wrong on our side." } })
            : route.fallback(),
        );
        await dialog("Get Private").getByRole("button", { name: /Get Private for/ }).click();
        await expect(dialog("Get Private").getByRole("alert")).toBeVisible();
        await expect(dialog("Get Private").getByRole("button", { name: /Get Private for/ })).toBeEnabled();
        await shotDialog("dialog-error-500", "Get Private");
        await page.unroute(PASS_ROUTE);
      });

      await test.step("card-active", async () => {
        // The REAL purchase: the same button, now the real POST.
        await dialog("Get Private").getByRole("button", { name: /Get Private for/ }).click();
        await expect(dialog("Get Private")).toHaveCount(0);
        await expect(page.getByText(/Private is active until/)).toBeVisible();
        await cam.shot("card-active");
      });

      await test.step("billing-active", async () => {
        await page.goto(BILLING_PATH);
        await cam.settle();
        await expect(page.getByText(/Active\. Renews/)).toBeVisible();
        await cam.shot("billing-active");
      });

      await test.step("cancel-confirm", async () => {
        await gotoPrivacy();
        await page.getByRole("button", { name: "Cancel renewal" }).click();
        await shotDialog("cancel-confirm", "Cancel renewal?");
      });

      await test.step("card-cancelled", async () => {
        await dialog("Cancel renewal?").getByRole("button", { name: "Cancel renewal" }).click();
        await expect(page.getByText(/^Ends on /)).toBeVisible();
        await cam.shot("card-cancelled");
      });

      // Top up so the later renew/purchase dialogs are the "ready" body.
      await fundUser(u.userId, 5, { rail: "direct" });

      await test.step("card-grace", async () => {
        await setPass(u.userId, "grace");
        await gotoPrivacy();
        await expect(page.getByText(/Your renewal didn’t go through/)).toBeVisible();
        await cam.shot("card-grace");
      });

      await test.step("card-lapsed", async () => {
        await setPass(u.userId, "lapsed");
        await gotoPrivacy();
        await expect(page.getByText(/Private has ended/)).toBeVisible();
        await cam.shot("card-lapsed");
      });

      await test.step("card-failed-load", async () => {
        await page.route(PASS_ROUTE, (route) => route.abort());
        await gotoPrivacy();
        await expect(page.getByText(/Couldn’t load your Private pass/)).toBeVisible();
        await expect(page.getByText("You don’t have Private yet.")).toHaveCount(0);
        await cam.shot("card-failed-load", { expectFailed: [/\/api\/privacy\/pass/] });
      });

      await test.step("billing-failed-load", async () => {
        await page.goto(BILLING_PATH);
        await cam.settle();
        await expect(page.getByText(/Couldn’t load your Private pass/)).toBeVisible();
        await cam.shot("billing-failed-load", { expectFailed: [/\/api\/privacy\/pass/] });
        await page.unroute(PASS_ROUTE);
      });

      await test.step("billing-none", async () => {
        await setPass(u.userId, "none");
        await page.goto(BILLING_PATH);
        await cam.settle();
        await expect(page.getByText("No Private pass.")).toBeVisible();
        await cam.shot("billing-none");
      });

      // ── 4. the private room ─────────────────────────────────────────────
      await setPass(u.userId, "active");
      // An alternate greeting, so the opener has a swipe to read when lapsed.
      const character = await createCharacter(u, ["*Ines nods at the second chair.* Back again, are you?"]);
      const seedRef = await newChat(u, character);
      await enrolInBrowser(page);
      const privateRef = await newPrivateChatInBrowser(page, character, seedRef);
      const room = chatUrl(character, privateRef);

      await test.step("room-grace", async () => {
        await setPass(u.userId, "grace");
        await page.goto(room);
        await cam.settle();
        await expect(page.getByTestId("pass-grace-banner")).toBeVisible();
        await cam.shot("room-grace");
      });

      await test.step("room-lapsed", async () => {
        await setPass(u.userId, "lapsed");
        await page.goto(room);
        await cam.settle();
        await expect(page.getByTestId("pass-lapsed-panel")).toBeVisible();
        await cam.shot("room-lapsed");
        // Which message actions survive: the hover bar's buttons (present in
        // the DOM even where `pointer-coarse:hidden` hides them) and the
        // desktop ⋯ / long-press owner. Recorded, not asserted: the finding is the list.
        const actions = await page.evaluate(() =>
          [...document.querySelectorAll('button[aria-label], [data-testid="hover-action-bar"] button')].map((b) => ({
            label: b.getAttribute("aria-label") ?? (b.textContent ?? "").trim(),
            disabled: (b as HTMLButtonElement).disabled,
          })).filter((b) => /edit|hide|show in story|delete|regenerate|continue|more actions|copy|swipe|previous|next|reply|alternate/i.test(b.label)),
        );
        testInfo.annotations.push({ type: "room-lapsed:message-actions", description: JSON.stringify(actions) });
      });

      await test.step("room-lapsed-menu", async () => {
        await page.getByRole("button", { name: "Chat menu" }).filter({ visible: true }).first().click();
        const items = await page.getByRole("menuitem").evaluateAll((els) =>
          els.map((e) => ({ t: (e.textContent ?? "").trim(), disabled: e.getAttribute("aria-disabled") === "true" })),
        );
        testInfo.annotations.push({ type: "room-lapsed:menu-items", description: JSON.stringify(items) });
        await cam.shot("room-lapsed-menu");
        await page.keyboard.press("Escape");
      });

      await test.step("room-renew-dialog", async () => {
        await page.getByRole("button", { name: "Renew Private" }).click();
        await shotDialog("room-renew-dialog", "Get Private");
        await page.getByRole("button", { name: "Cancel" }).click();
      });

      await test.step("room-copy-dialog", async () => {
        await page.getByRole("button", { name: "Copy to a normal chat" }).click();
        await shotDialog("room-copy-dialog", "Copy to a normal chat?");
        await page.getByRole("button", { name: "Cancel" }).click();
      });

      await test.step("room-lapsed-readfail", async () => {
        // The pass GET fails from the first load, so the room is not "lapsed" by
        // the read; a send is refused 403 private_pass_lapsed by the server, which
        // flips the room to lapsed inline. Renew Private then has no view to
        // buy against: it must say so next to the button (which stays the retry).
        await page.route(PASS_ROUTE, (route) => route.abort());
        await page.goto(room);
        await cam.settle();
        const box = page.getByRole("textbox").last();
        await box.fill("hello");
        // The button, not Enter: on a touch device Enter is a newline, not a send.
        await page.getByRole("button", { name: "Send message" }).filter({ visible: true }).first().click();
        const panel = page.getByTestId("pass-lapsed-panel");
        const flipped = await panel.waitFor({ timeout: 8_000 }).then(() => true, () => false);
        if (!flipped) {
          // FINDING (recorded, not asserted): the server refused the send 403
          // private_pass_lapsed, but the private turn reports it as a generic
          // "Couldn’t save your message" and the room never flips to lapsed.
          await cam.shot("room-lapsed-send-refused", { expectFailed: [/\/api\/privacy\/pass/, /\/messages/] });
          testInfo.annotations.push({ type: "FINDING", description: "private send refused 403 pass-lapsed did not flip the room to the lapsed panel" });
          // Second door: regenerate streams through the chat route, which carries the code.
          await page.getByRole("button", { name: "regenerate" }).filter({ visible: true }).first().click().catch(() => undefined);
          await panel.waitFor({ timeout: 8_000 }).catch(() => undefined);
        }
        if (await panel.isVisible()) {
          await page.getByRole("button", { name: "Renew Private" }).click();
          await expect(panel.getByRole("alert")).toBeVisible();
          await cam.shot("room-lapsed-readfail", { expectFailed: [/\/api\/privacy\/pass/, /\/messages/, /\/api\/chats/] });
        } else {
          testInfo.annotations.push({ type: "FINDING", description: "room-lapsed-readfail unreachable: no write flips the room to lapsed while the pass read fails" });
        }
        await page.unroute(PASS_ROUTE);
      });

      // ── 5. starting a private chat with no pass ─────────────────────────
      await setPass(u.userId, "none");

      // Make private on a NORMAL chat: the preflight is the real one (refused
      // `private_pass_lapsed`); the dialog words never-had vs lapsed and its
      // button opens the purchase dialog.
      await test.step("make-private-nopass", async () => {
        await page.goto(chatUrl(character, seedRef));
        await cam.settle();
        await page.getByRole("button", { name: "Chat menu" }).filter({ visible: true }).first().click();
        await page.getByRole("menuitem", { name: "Make private…" }).click();
        await expect(dialog("Make this chat private?").getByRole("button", { name: "Get Private" })).toBeVisible();
        await shotDialog("make-private-nopass", "Make this chat private?");
        await dialog("Make this chat private?").getByRole("button", { name: "Get Private" }).click();
        await shotDialog("make-private-nopass-buy", "Get Private");
        // The purchase dialog stacks over the make-private one: close both.
        await page.getByRole("button", { name: "Cancel" }).last().click();
        await page.getByRole("button", { name: "Cancel" }).last().click();
      });

      await test.step("make-private-lapsed", async () => {
        await setPass(u.userId, "lapsed");
        await page.goto(chatUrl(character, seedRef));
        await cam.settle();
        await page.getByRole("button", { name: "Chat menu" }).filter({ visible: true }).first().click();
        await page.getByRole("menuitem", { name: "Make private…" }).click();
        await expect(dialog("Make this chat private?").getByRole("button", { name: "Renew" })).toBeVisible();
        await shotDialog("make-private-lapsed", "Make this chat private?");
        await dialog("Make this chat private?").getByRole("button", { name: "Renew" }).click();
        await shotDialog("make-private-lapsed-buy", "Get Private");
        await page.getByRole("button", { name: "Cancel" }).last().click();
        await page.getByRole("button", { name: "Cancel" }).last().click();
        await setPass(u.userId, "none");
      });

      await test.step("start-door-nopass", async () => {
        await page.goto(chatUrl(character, seedRef));
        await cam.settle();
        await page.getByTestId("private-start").getByRole("button").first().click();
        await shotDialog("start-door-nopass", "Get Private");
        await page.getByRole("button", { name: "Cancel" }).click();
      });

      await test.step("start-history-nopass", async () => {
        await page.getByTestId("history-dropdown-trigger").filter({ visible: true }).click();
        await page.getByTestId("history-new-private-chat").click();
        await shotDialog("start-history-nopass", "Get Private");
      });
    } finally {
      await cam.release().catch(() => undefined);
      await deleteFlowUser(tag);
    }
  });
});
