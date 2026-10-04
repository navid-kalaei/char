// Flow: chat core (prompt 8). Pinned states of the chat room that a page-load
// crawl cannot reach, captured through the crawl's harness (capture.ts:
// flowCamera) into .visual/flows/chat-core/<state>--<viewport>.png.
//
//   npm run test:visual:crawl -- --grep chat-core --no-deps
//
// State inventory — state → how it is forced:
//
// | state                | chat                                  | forced by |
// | -------------------- | ------------------------------------- | --------- |
// | base                 | fixture short thread (rich)           | load; empty localStorage, so the composer hint shows at sm+ ("Enter to send…" / "Tap Send to send.") |
// | message-menu         | fixture short thread (rich)           | desktop only (fine pointer): hover the last reply, click its ⋯ "More actions" |
// | long-press           | fixture short thread (rich)           | touch viewports (coarse pointer): a `touchstart` on the last reply's row, held; the 450 ms timer opens "Message actions" |
// | scrolled-mid         | fixture long thread (rich)            | transcript scrolled to 0, then to half its range: a downward scroll inside history, so the header collapses |
// | typing               | fixture short thread (rich)           | POST /api/chats/<ref>/messages held in the browser (never answered) → "<name> is writing…" |
// | error                | fixture short thread (rich)           | that held POST aborted in the browser → "The connection was interrupted…" + Try again |
// | sent-once            | fixture short thread (rich)           | addInitScript sets char.chat.sentOnce=true, reload → no keyboard hint |
// | credit-notice        | a flow user's fresh chat, $0 wallet   | real server state: managed connection, no BYOK, balance below one turn's reserve |
// | insufficient         | the same chat                         | a real send → the server's 402 insufficient_credit → "Add funds →" |
// | openings             | a funded flow user's fresh chat       | the character has 2 alternate greetings → the "Opening 1 2 3" picker |
// | swipe-pill           | a funded flow user's chat             | 6 real turns + a real swipe (fake inference) → "2 / 2" on the last reply |
// | collapsed-no-persona | the same chat                         | as scrolled-mid, for a user with NO persona (the persona door is an icon; VT-099) |
// | no-avatar            | the $0 user's second character        | a card created through the API with NO avatar, then its fresh chat → the initials placeholder in the portrait / art header (VT-120) |
//
// Nothing here writes to a persistent fixture: the rich chat's send is held
// and aborted in the browser, so the server never sees it. Server work (a 402,
// replies, a swipe) runs on throwaway flow users, deleted in `finally`.

import type { Locator, Page } from "@playwright/test";

import { chatMessagesApi } from "../../../src/lib/api-urls.ts";
import { chatUrl } from "../../../src/lib/app-urls.ts";
import { readManifest } from "../../../scripts/lib/visual-manifest.ts";
import { createFlowUser, deleteFlowUser, type FlowUser } from "../../../scripts/lib/visual-flow.ts";
import { expect, flowCamera, test, viewportOf } from "../capture.ts";
import { VIEWPORTS } from "../playwright.config.ts";
import { authFile } from "../paths.ts";
import { createCharacter, newChat, ok, signInAs } from "./flow-users.ts";

const FLOW = "chat-core";
/** A cold `next dev` compiles the chat room on its first hit; a funded user
 *  also waits for a Stripe test-mode webhook. */
const FLOW_TIMEOUT_MS = 600_000;
const MESSAGES_API = /\/api\/chats\/[^/]+\/messages$/;

const m = readManifest();
const SHORT_THREAD = m.privateUrls.chats[1] ?? "";
const LONG_THREAD = m.privateUrls.chats[0] ?? "";

/** One tag per viewport, so a `--workers=N` run never recreates another
 *  viewport's user mid-flow. Fits the tag's 10 chars. */
const tagFor = (kind: "zero" | "fund", viewport: string): string =>
  `chat${kind}${VIEWPORTS.findIndex((v) => v.name === viewport)}`;

// Long enough that a phone- and desktop-sized transcript both scroll well past
// the header's 280 px collapse threshold.
const USER_TURNS = [
  "*I set the lamp down on the chart table and unroll the survey sheet between us, pinning its corners with whatever is closest — a teacup, a brass rule, two river stones.* This is the coast as it was drawn nine years ago. The soundings along the northern arm stop halfway, as if whoever took them simply walked away mid-line. Tell me what you remember about the week they stopped.",
  "*I trace the broken line of soundings with one finger, then tap the blank water past it.* Someone logged a depth here, crossed it out, and wrote it again deeper. Twice. Surveyors don't do that unless the bottom moved under them or they stopped trusting their own lead line. Which was it?",
  "Then walk me through it slowly — the tide, the weather, who was on the boat, and what you told the harbour office when you came back without the rest of the line.",
  "*I pull the second sheet from the tube — the one stamped REVISED in red — and lay it over the first so the lamp shines through both.* The harbour office redrew the northern arm a month later. It doesn't match yours, and it doesn't match the water either.",
  "Who signed the revision? The initials are smudged, but the hand is careful, like someone who expected the sheet to be read by people looking for mistakes.",
  "*I wait, turning the brass rule over in my fingers.* You can tell me it was the weather. Everyone else has. I'd rather hear the version you haven't told anyone.",
];

/** One real turn (fake inference), read to the end of its stream. */
async function turn(u: FlowUser, chatRef: string, body: { message: string } | { swipe: true }): Promise<void> {
  const res = await ok(
    await u.fetch(chatMessagesApi(chatRef), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    "turn",
  );
  const text = await res.text();
  if (text.includes("\0\0CHAR_ERROR\0\0")) throw new Error(`${FLOW}: turn streamed an error: ${text.slice(-300)}`);
}

/** The transcript's scroller (chat-panel.tsx): the one overflow-y-auto that
 *  holds the reading column. */
const transcript = (page: Page): Locator =>
  page.locator("div.overflow-y-auto").filter({ has: page.locator(":scope > div.space-y-4") });

/** The header collapses only on a downward scroll that ends more than 280 px
 *  above the bottom (use-chat-scroll.ts COLLAPSE_BEYOND_PX). */
const COLLAPSE_CLEARANCE_PX = 320;
/** useChatScroll's COLLAPSE_BEYOND_PX (280) plus a margin: the header only
 *  collapses once the reader is that far from the bottom. "mid" is capped to
 *  keep that distance — at tablet in the pinned Linux browser the long thread's
 *  scroll range is under 560 px, so its exact midpoint never collapsed (9a). */
const COLLAPSE_MIN_DIST_PX = 300;

/** Scroll to the top, then down to `target` — half the range, or just past
 *  the collapse point for a short thread. A downward move inside history, which collapses the header. Retried until the
 *  header has collapsed: the hook ignores direction for up to 800 ms after its
 *  own pin-to-bottom, so a first attempt can land inside that window. */
async function scrollDown(page: Page, target: "mid" | "collapse"): Promise<void> {
  const scroller = transcript(page);
  const topAtRest = await scroller.evaluate((el) => el.getBoundingClientRect().top);
  await expect(async () => {
    await scroller.evaluate(async (el, { to, clearance, minDist }) => {
      const scrolled = (): Promise<void> =>
        new Promise((resolve) => el.addEventListener("scroll", () => resolve(), { once: true }));
      const frames = (): Promise<void> =>
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      if (el.scrollTop !== 0) {
        const s = scrolled();
        el.scrollTop = 0;
        await s;
        await frames();
      }
      const range = el.scrollHeight - el.clientHeight;
      const top = to === "mid" ? Math.min(Math.round(range / 2), range - minDist) : range - clearance;
      // No move, no scroll event: fail here rather than wait forever.
      if (top < 1) throw new Error(`thread too short to scroll: range ${range}px`);
      const s = scrolled();
      el.scrollTop = top;
      await s;
      await frames();
    }, { to: target, clearance: COLLAPSE_CLEARANCE_PX, minDist: COLLAPSE_MIN_DIST_PX });
    // The collapsed header gives the transcript its height: its top moves up.
    expect(await scroller.evaluate((el) => el.getBoundingClientRect().top)).toBeLessThan(topAtRest - 20);
  }).toPass({ timeout: 10_000 });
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
      const coarse = viewport !== "desktop";
      try {
        await test.step("base", async () => {
          await page.goto(SHORT_THREAD);
          await cam.shot("base"); // settles: the menu and long-press steps drive this page
        });

        if (!coarse) {
          await test.step("message-menu", async () => {
            const lastReply = page.getByTestId("hover-action-bar").last();
            await lastReply.locator("xpath=..").hover();
            await page.getByTestId("message-overflow").last().click();
            await expect(page.getByRole("menu")).toBeVisible();
            await cam.shot("message-menu");
            await page.keyboard.press("Escape");
            await expect(page.getByRole("menu")).toHaveCount(0);
          });
        } else {
          await test.step("long-press", async () => {
            const row = page.locator("div.group.flex.items-start").last();
            const box = await row.boundingBox();
            if (!box) throw new Error(`${FLOW}: the last reply has no box`);
            const at = { identifier: 0, clientX: Math.round(box.x + box.width / 2), clientY: Math.round(box.y + 20) };
            // Held, never lifted: the hook's timer fires at 450 ms of contact.
            await row.dispatchEvent("touchstart", { touches: [at], changedTouches: [at], targetTouches: [at] });
            await expect(page.getByRole("dialog", { name: "Message actions" })).toBeVisible();
            await cam.shot("long-press");
          });
        }

        await test.step("scrolled-mid", async () => {
          await page.goto(LONG_THREAD);
          await cam.shot("scrolled-mid", { settle: (p) => scrollDown(p, "mid") });
        });

        await test.step("typing", async () => {
          await page.goto(SHORT_THREAD);
          await cam.settle();
          await cam.hold((url) => MESSAGES_API.test(url.pathname));
          await page.getByRole("textbox").first().fill("Did the harbourmaster ever sign the second survey?");
          await page.getByRole("button", { name: "Send message" }).click();
          await expect(page.getByText(/ is writing…$/)).toBeVisible();
          await cam.shot("typing");
        });

        await test.step("error", async () => {
          await cam.release();
          await expect(page.getByText(/^The connection was interrupted/)).toBeVisible();
          await cam.shot("error", { expectFailed: [MESSAGES_API] });
        });

        await test.step("sent-once", async () => {
          await page.addInitScript(() => window.localStorage.setItem("char.chat.sentOnce", "true"));
          await page.goto(SHORT_THREAD);
          await cam.shot("sent-once");
        });
      } finally {
        await cam.release();
      }
    });
  });

  test.describe("flow users", () => {
    test(`${FLOW} zero balance`, async ({ page }, testInfo) => {
      const viewport = viewportOf(testInfo);
      const tag = tagFor("zero", viewport);
      const cam = flowCamera(page, FLOW, viewport);
      try {
        const u = await createFlowUser(tag, { onboarded: true });
        const characterRef = await createCharacter(u, []);
        const chatRef = await newChat(u, characterRef);
        await signInAs(page, u);

        await test.step("credit-notice", async () => {
          await page.goto(chatUrl(characterRef, chatRef));
          await cam.settle();
          await expect(page.getByText(/is waiting for you — add credit/)).toBeVisible();
          await cam.shot("credit-notice");
        });

        await test.step("insufficient", async () => {
          await page.getByRole("textbox").first().fill("Which part of the coast moved first?");
          await page.getByRole("button", { name: "Send message" }).click();
          await expect(page.getByRole("link", { name: "Add funds →" })).toBeVisible();
          await cam.shot("insufficient", { expectFailed: [MESSAGES_API] });
        });

        await test.step("no-avatar", async () => {
          const bareRef = await createCharacter(u, [], { avatar: false });
          const bareChat = await newChat(u, bareRef);
          await page.goto(chatUrl(bareRef, bareChat));
          await cam.settle();
          // The initials placeholder, and no request for an avatar that 404s.
          await expect(page.getByText("IN", { exact: true }).first()).toBeAttached();
          await cam.shot("no-avatar");
        });
      } finally {
        await cam.release();
        await deleteFlowUser(tag);
      }
    });

    test(`${FLOW} funded`, async ({ page }, testInfo) => {
      const viewport = viewportOf(testInfo);
      const tag = tagFor("fund", viewport);
      const cam = flowCamera(page, FLOW, viewport);
      try {
        // $2 is the top-up floor; six fake turns and a swipe cost well under
        // it. No balance is on screen in the chat room.
        const u = await createFlowUser(tag, { onboarded: true, balanceUsd: 2 });
        const characterRef = await createCharacter(u, [
          "*Ines doesn't look up.* If you've come about the northern arm, the answer is still no.",
          "*The door bangs in the wind before Ines can reach it.* Shut that — the charts don't like weather.",
        ]);
        const played = await newChat(u, characterRef);
        for (const message of USER_TURNS) await turn(u, played, { message });
        await turn(u, played, { swipe: true });
        // After the turns: "new" reuses an untouched draft chat rather than
        // opening a second one.
        const fresh = await newChat(u, characterRef);
        await signInAs(page, u);

        await test.step("openings", async () => {
          await page.goto(chatUrl(characterRef, fresh));
          await expect(page.getByRole("group", { name: "Choose an opening" })).toBeVisible();
          await cam.shot("openings");
        });

        await test.step("swipe-pill", async () => {
          await page.goto(chatUrl(characterRef, played));
          await expect(page.getByTestId("swipe-counter")).toHaveText("2 / 2");
          await cam.shot("swipe-pill");
        });

        await test.step("collapsed-no-persona", async () => {
          // A short thread: the collapse point, not the middle, is what it can reach.
          await cam.shot("collapsed-no-persona", { settle: (p) => scrollDown(p, "collapse") });
        });
      } finally {
        await cam.release();
        await deleteFlowUser(tag);
      }
    });
  });
});
