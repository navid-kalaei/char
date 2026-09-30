// Flow: navigation & shells (prompt 8). The app chrome's open and stored
// states a page-load crawl cannot reach: the guest sheet and collapsed rail,
// the user-collapsed sidebar, the account menu in each of its anchors, the
// mobile More sheet, the forced rail's overlay, a dialog opened inside the
// route overlay (the z-ladder + dialog-stack case) and the app-wide 404,
// captured through the crawl's harness (capture.ts: flowCamera) into
// .visual/flows/navigation-shells/<state>--<viewport>.png.
//
//   npm run test:visual:crawl -- --grep navigation-shells --no-deps
//
// State inventory — state → how it is forced. Each state is its own test (a
// fresh page, so no earlier full-page shot has dropped touch emulation, H-21).
// "lg+" = laptop and desktop (the sidebar); "<lg" = phone-sm, phone, tablet
// (the mobile header + tab bar).
//
// | state               | who, where             | viewports | forced by |
// | ------------------- | ---------------------- | --------- | --------- |
// | guest-more          | guest, /s              | <lg       | the tab bar's More → the guest sheet (browse rows, Create account, Sign in). A viewport shot |
// | guest-collapsed     | guest, /s              | lg+       | `char:sidebar-collapsed=1` set by addInitScript → the guest rail with its Sign in icon |
// | collapsed           | rich, /chats           | lg+       | the same flag → the user-collapsed rail ("Expand sidebar") |
// | collapsed-account   | rich, /chats           | lg+       | the same flag, then the rail's avatar → the account menu anchored above it |
// | account-menu        | rich, /chats           | all       | the visible "Account menu" button: the sidebar's at lg+, the mobile header's below |
// | more-sheet          | rich, /chats           | <lg       | the tab bar's More → the signed-in sheet (browse, My images, WORKSHOP, wallet, Settings, Sign out). A viewport shot |
// | rail-overlay        | rich, the chat room    | lg+       | the forced rail's "Open navigation" → the full sidebar floated over the room. A viewport shot |
// | dialog-over-sheet   | rich, Discover → /c    | all       | the card (a soft navigation: the intercepted overlay, z-overlay), then "Share this character" inside it → the share popover (≥ 640 px) or bottom-sheet Modal (z-dialog). Asserted topmost by elementFromPoint. A viewport shot |
// | dialog-escape       | the same               | all       | ONE Escape: the share closes and the overlay stays (the dialog stack's top-only rule). A viewport shot |
// | not-found           | guest, /u/<no handle>  | all       | a profile that doesn't exist → notFound() → src/app/not-found.tsx in the guest shell (a mistyped non-public path would 307 a guest to /login) |
// | not-found-signed-in | rich, a mistyped path  | all       | an unmatched route → the same page in the full shell |
//
// Nothing here writes: every state opens and closes chrome on the persistent
// fixtures READ-ONLY (Sign out is never clicked). No flow user, no money.

import type { Page } from "@playwright/test";

import { CHATS_PATH } from "../../../src/lib/app-urls.ts";
import { STORIES_PATH } from "../../../src/lib/community/urls.ts";
import { readManifest } from "../../../scripts/lib/visual-manifest.ts";
import { expect, flowCamera, test, viewportOf } from "../capture.ts";
import type { ViewportName } from "../playwright.config.ts";
import { authFile } from "../paths.ts";

const FLOW = "navigation-shells";
/** A cold `next dev` compiles Discover, the overlay and the chat room on
 *  their first hit. */
const FLOW_TIMEOUT_MS = 300_000;

const m = readManifest();
const CHARACTER = m.publicUrls.character ?? "";
const CHAT_ROOM = m.privateUrls.chats[0] ?? "";
if (!CHARACTER || !CHAT_ROOM) throw new Error(`${FLOW}: manifest lacks the character or a chat (run seed:visual)`);
const CHARACTER_NAME = "Seraphina of the Ninth Archive";
/** The mistyped paths: a handle no one holds (public, so a guest reaches the
 *  404 rather than /login), and a route nothing matches. */
const MISSING_PROFILE = "/u/visualnobodyhere";
const MISSING_ROUTE = "/visual-no-such-page";

/** `COLLAPSE_KEY` in src/components/app-nav.tsx (a client module a spec can't
 *  import). A wrong key fails the "Expand sidebar" assertion below. */
const COLLAPSE_KEY = "char:sidebar-collapsed";

/** Below Tailwind's `lg` (1024): no sidebar, the mobile header + tab bar. */
const BELOW_LG: readonly ViewportName[] = ["phone-sm", "phone", "tablet"];
type Only = "lg" | "below-lg" | "all";

const visibleButton = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name }).filter({ visible: true }).first();
const moreButton = (page: Page) => page.locator('[data-attr="nav:more"]');
const accountButton = (page: Page) => page.locator('[data-attr="nav:account"]').filter({ visible: true }).first();

async function collapse(page: Page): Promise<void> {
  await page.addInitScript((key) => window.localStorage.setItem(key, "1"), COLLAPSE_KEY);
}

async function openMore(page: Page): Promise<void> {
  await moreButton(page).click();
  await expect(page.getByRole("dialog", { name: "More" })).toBeVisible();
}

async function openAccountMenu(page: Page): Promise<void> {
  await accountButton(page).click();
  await expect(page.getByRole("menu").filter({ visible: true })).toBeVisible();
}

/** The window scrolled to the top: opening the overlay sometimes leaves
 *  Discover under it scrolled (the community flow's `toTop`). */
async function toTop(page: Page): Promise<void> {
  await expect(async () => {
    const y = await page.evaluate(async () => {
      window.scrollTo(0, 0);
      for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
      return window.scrollY;
    });
    expect(y).toBe(0);
  }).toPass();
}

interface State {
  state: string;
  auth: "guest" | "rich";
  path: string;
  only: Only;
  drive: (page: Page) => Promise<void>;
  /** Set before the first navigation. */
  init?: (page: Page) => Promise<void>;
  viewportOnly?: boolean;
  expectFailed?: RegExp[];
}

const STATES: readonly State[] = [
  { state: "guest-more", auth: "guest", path: STORIES_PATH, only: "below-lg", viewportOnly: true, drive: openMore },
  {
    state: "guest-collapsed",
    auth: "guest",
    path: STORIES_PATH,
    only: "lg",
    init: collapse,
    drive: async (page) => {
      await expect(visibleButton(page, "Expand sidebar")).toBeVisible();
      await expect(page.getByRole("link", { name: "Sign in" }).filter({ visible: true }).first()).toBeVisible();
    },
  },
  {
    state: "collapsed",
    auth: "rich",
    path: CHATS_PATH,
    only: "lg",
    init: collapse,
    drive: async (page) => {
      await expect(visibleButton(page, "Expand sidebar")).toBeVisible();
    },
  },
  {
    state: "collapsed-account",
    auth: "rich",
    path: CHATS_PATH,
    only: "lg",
    init: collapse,
    drive: async (page) => {
      await expect(visibleButton(page, "Expand sidebar")).toBeVisible();
      await openAccountMenu(page);
    },
  },
  { state: "account-menu", auth: "rich", path: CHATS_PATH, only: "all", drive: openAccountMenu },
  { state: "more-sheet", auth: "rich", path: CHATS_PATH, only: "below-lg", viewportOnly: true, drive: openMore },
  {
    state: "rail-overlay",
    auth: "rich",
    path: CHAT_ROOM,
    only: "lg",
    viewportOnly: true,
    drive: async (page) => {
      await visibleButton(page, "Open navigation").click();
      await expect(page.locator("[data-nav-overlay]")).toBeVisible();
      await expect(visibleButton(page, "Close navigation")).toBeVisible();
    },
  },
  {
    state: "not-found",
    auth: "guest",
    path: MISSING_PROFILE,
    only: "all",
    expectFailed: [new RegExp(MISSING_PROFILE)],
    drive: async (page) => {
      await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    },
  },
  {
    state: "not-found-signed-in",
    auth: "rich",
    path: MISSING_ROUTE,
    only: "all",
    expectFailed: [new RegExp(MISSING_ROUTE)],
    drive: async (page) => {
      await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    },
  },
];

function skipFor(only: Only, viewport: ViewportName): boolean {
  const below = BELOW_LG.includes(viewport);
  return (only === "lg" && below) || (only === "below-lg" && !below);
}

test.describe(FLOW, () => {
  test.setTimeout(FLOW_TIMEOUT_MS);
  // A stuck action fails the step instead of eating the whole flow timeout.
  test.use({ actionTimeout: 30_000 });

  for (const s of STATES) {
    test.describe(s.state, () => {
      test.use({ storageState: authFile(s.auth) });

      test(`${FLOW} ${s.state}`, async ({ page }, testInfo) => {
        const viewport = viewportOf(testInfo);
        test.skip(skipFor(s.only, viewport), `${s.state} is ${s.only} only`);
        const cam = flowCamera(page, FLOW, viewport);
        try {
          await test.step(s.state, async () => {
            await s.init?.(page);
            await page.goto(s.path);
            await cam.settle();
            await s.drive(page);
            await cam.shot(s.state, { viewportOnly: s.viewportOnly, expectFailed: s.expectFailed });
          });
        } finally {
          await cam.release();
        }
      });
    });
  }

  test.describe("dialog over the route overlay", () => {
    test.use({ storageState: authFile("rich") });

    test(`${FLOW} dialog-over-sheet`, async ({ page }, testInfo) => {
      const cam = flowCamera(page, FLOW, viewportOf(testInfo));
      const overlay = page.getByRole("dialog", { name: CHARACTER_NAME });
      const share = page.getByRole("dialog", { name: /Share/ });
      try {
        await test.step("dialog-over-sheet", async () => {
          await page.goto("/");
          await cam.settle();
          // The corner, not the centre: at phone-sm the card's "26 images"
          // pill (its own link) sits over the centre.
          await page
            .locator(`a[href="${CHARACTER}"]`)
            .filter({ visible: true })
            .first()
            .click({ position: { x: 16, y: 16 } });
          await expect(overlay).toBeVisible();
          await expect(page).toHaveURL(CHARACTER);
          await overlay.getByRole("button", { name: "Share this character" }).filter({ visible: true }).first().click();
          await expect(share).toBeVisible();
          await toTop(page);
          // The z-ladder, asserted: the share (z-dialog) is what a tap at its
          // centre hits, not the overlay (z-overlay) it was opened from.
          const box = await share.boundingBox();
          if (!box) throw new Error("share dialog has no box");
          const onTop = await share.evaluate(
            (el, p) => el.contains(document.elementFromPoint(p.x, p.y)),
            { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          );
          expect(onTop).toBe(true);
          await cam.shot("dialog-over-sheet", { viewportOnly: true });
        });

        await test.step("dialog-escape", async () => {
          await page.keyboard.press("Escape");
          await expect(share).toHaveCount(0);
          await expect(overlay).toBeVisible();
          await expect(page).toHaveURL(CHARACTER);
          await toTop(page);
          await cam.shot("dialog-escape", { viewportOnly: true });
        });
      } finally {
        await cam.release();
      }
    });
  });
});
