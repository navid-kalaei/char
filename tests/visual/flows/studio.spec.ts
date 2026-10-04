// Flow: studio (prompt 8). The image studio's home finder, its thread states
// and the in-studio top-up sheet, which a page-load crawl cannot reach,
// captured through the crawl's harness (capture.ts: flowCamera) into
// .visual/flows/studio/<state>--<viewport>.png.
//
//   npm run test:visual:crawl -- --grep studio.spec --no-deps
//
// (`--grep studio` would also select the crawl's own studio rows.)
//
// State inventory — state → how it is forced:
//
// | state             | where                                   | forced by |
// | ----------------- | --------------------------------------- | --------- |
// | home              | /studio (rich)                          | load: the finder, the "Try with <name>:" starters (seeded by the display day), My characters, Recent work |
// | finder-mine       | the same                                | a click in the finder, then its "My characters" scope; the window scrolled to the top (the open list makes the page taller, and a run once shot it scrolled to the bottom) |
// | finder-community  | the same                                | the finder's "Community" scope (same scroll pin) |
// | streaming         | the rich hero's studio session          | POST …/turns?stream=1 held in the browser (never answered): the sent bubble + the "…" status, the send spinner |
// | send-failed       | the same                                | that held POST aborted in the browser → "Couldn't reach the studio — your message wasn't sent." with the draft kept |
// | queued            | a $0 flow user's session                | its short id pinned per viewport (the composer's default chips are seeded by it), then a real zero-balance turn (POST …/turns, before the page loads) → ghost tiles + "✦ Top up & generate", and the composer's ✦ Top up. The free-first-image grant is recorded as already spent, so the room's lazy grant can't fund the turn. GET of the session detail is held, so a queue-runner lease can never flip the tiles to spinners |
// | topup-pick        | the same                                | a click on the composer's ✦ Top up: the sheet's amount step ("Pay $12 — generate now") |
// | topup-card        | the same                                | "Pay $12 — generate now": the intent POST answered in the browser and Stripe.js replaced by a stub (nothing reaches Stripe, see below) → the card step's chrome. The Element's wrapper is masked (data-visual="volatile") and given a 780px stand-in of the live Element's measured height; Pay must be fully in the viewport and the action bar flush with the body's bottom edge (VT-127) |
// | topup-confirming  | the same                                | reopened with the saved-cards GET and the intent POST answered in the browser (one test Visa; status "succeeded") and GET /api/billing/balance held: a tap on the card → "Confirming your payment…" that never resolves |
// | first-run         | a funded flow user's new session        | one image per turn (PUT /api/settings: two concurrent renders land in either order, which moved the filmstrip's current ring), the opener POST held until the session detail's first GET answers (VT-126), then load: the opener (fake inference) + the suggestion stack with the free-portrait CTA |
// | thread            | the same                                | a real turn (fake inference, fake images) → the reply, its ✨ chips and delivered tiles |
// | reference         | the same                                | ↪ on a thread image (desktop: hover → "Generate more like this image"; touch: the image's lightbox → "✨ More like this") → the composer's "More like this" chip |
// | image-retry       | the same                                | every POST /api/studio/turns/<turn>/images aborted in the browser, then a real turn → "This one didn't finish" + Retry |
//
// Nothing here writes to a persistent fixture: the rich states only open UI,
// and their one send is held and aborted in the browser. Server work (turns,
// renders, a PaymentIntent) runs on throwaway flow users, deleted in `finally`.
// The one shared row it moves, the free-first-image campaign's total (the
// funded user's claim), is restored from a snapshot after that user is gone.

import type { Page } from "@playwright/test";
import pg from "pg";

import {
  BILLING_BALANCE_API,
  BILLING_PAYMENT_METHODS_API,
  BILLING_TOPUP_INTENT_API,
  SETTINGS_API,
  STUDIO_SESSIONS_API,
  studioSessionApi,
  studioTurnsApi,
} from "../../../src/lib/api-urls.ts";
import { studioUrl } from "../../../src/lib/app-urls.ts";
import { readManifest } from "../../../scripts/lib/visual-manifest.ts";
import { createFlowUser, deleteFlowUser, type FlowUser } from "../../../scripts/lib/visual-flow.ts";
import { visualDatabaseUrl } from "../../../scripts/lib/visual-server.ts";
import { expect, flowCamera, test, viewportOf } from "../capture.ts";
import { VIEWPORTS } from "../playwright.config.ts";
import { authFile } from "../paths.ts";
import { createCharacter, ok, signInAs } from "./flow-users.ts";

const FLOW = "studio";
/** A cold `next dev` compiles the studio on first hit; a funded user also
 *  waits for a Stripe test-mode webhook. */
const FLOW_TIMEOUT_MS = 600_000;
// Unanchored at the start: matched against a pathname(+search) when routing,
// and against the full URL by the shot's `expectFailed`.
const TURNS_STREAM = /\/api\/studio\/sessions\/[^/]+\/turns\?stream=1$/;
const TURN_IMAGES_API = /\/api\/studio\/turns\/[^/]+\/images$/;
const SESSION_DETAIL = /^\/api\/studio\/sessions\/[^/]+$/;
const OPENER = /^\/api\/studio\/sessions\/[^/]+\/opener$/;

const m = readManifest();
/** The rich hero's studio session (its character carries the 26 images). */
const RICH_SESSION = m.privateUrls.studio[1] ?? "";

const tagFor = (kind: "zero" | "fund", viewport: string): string =>
  `stud${kind}${VIEWPORTS.findIndex((v) => v.name === viewport)}`;


const PROMPT = "Ines at the chart table by lamplight, river stones pinning the corners";
/** The top-up sheet's preselected pack (top-up-sheet.tsx PRESELECTED). */
const PAY_CTA = "Pay $12 — generate now";
/** The live Payment Element's height, stood in for on the stub's empty one
 *  (VT-127). Measured against test mode on 2026-10-04: 777px in the laptop
 *  sheet (542px wide), 933px at phone-sm (326px wide). */
const STRIPE_ELEMENT_STANDIN_PX = 780;
/** The studio free-first-image promo's singleton campaign id. */
const STUDIO_FREE_CAMPAIGN = "studio-first-free";

const composer = (page: Page) => page.getByRole("textbox", { name: "Describe the image" });

/** Record the flow user's free-first-image grant as already spent (a 0/0
 *  redemption row, scoped to this user), so opening a room can't credit the
 *  wallet: the $0 user stays at $0 and its turn stays queued. */
async function spendFreeGrant(userId: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: visualDatabaseUrl(), max: 1 });
  try {
    await pool.query(
      `INSERT INTO promo_redemption (id, campaign_id, code_id, user_id, amount_micro, remaining_micro, expires_at, dedupe_key)
       VALUES (gen_random_uuid(), $1, NULL, $2, 0, 0, NULL, $2)`,
      [STUDIO_FREE_CAMPAIGN, userId],
    );
  } finally {
    await pool.end();
  }
}

/** The free-first-image campaign's running total, settled once this test's
 *  user (and its redemption row) is gone: recomputed from the redemptions
 *  that remain — the seed's own rule — and its clock re-pinned to its
 *  created_at, which no claim touches. A funded flow user's first turn claims
 *  the grant for real, which moves this shared singleton (the admin crawl
 *  renders it). The first version restored a snapshot, which raced across
 *  parallel viewports: a snapshot taken while another viewport's claim was in
 *  flight erased that claim on restore, or left a total no redemption backs
 *  (9a). This is order-independent. */
async function settleCampaign(): Promise<void> {
  const pool = new pg.Pool({ connectionString: visualDatabaseUrl(), max: 1 });
  try {
    const r = await pool.query(
      `UPDATE promo_campaign
          SET granted_micro = (SELECT coalesce(sum(amount_micro), 0) FROM promo_redemption WHERE campaign_id = $1),
              updated_at = created_at
        WHERE id = $1`,
      [STUDIO_FREE_CAMPAIGN],
    );
    if (!r.rowCount) throw new Error(`${FLOW}: no ${STUDIO_FREE_CAMPAIGN} campaign (run seed:visual)`);
  } finally {
    await pool.end();
  }
}

async function newSession(u: FlowUser, characterRef: string): Promise<string> {
  const res = await ok(
    await u.fetch(STUDIO_SESSIONS_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ characterRef }),
    }),
    "new studio session",
  );
  const body = (await res.json()) as { session?: { id?: unknown } };
  if (typeof body.session?.id !== "string") throw new Error(`${FLOW}: new session returned no id`);
  return body.session.id;
}

/** Give the flow user's session a fixed short id, scoped to that user: the
 *  room seeds its default composer chips by the session ref, and a random ref
 *  would sample different chips every run. One id per viewport tag, so a
 *  leftover user from a killed run can't collide with another viewport's. */
async function pinSessionRef(userId: string, sessionRef: string, viewport: string): Promise<string> {
  const pinned = `visstudz${"abcde"[VIEWPORTS.findIndex((v) => v.name === viewport)] ?? "a"}zzz`;
  const pool = new pg.Pool({ connectionString: visualDatabaseUrl(), max: 1 });
  try {
    const r = await pool.query(`UPDATE studio_session SET short_id = $1 WHERE user_id = $2 AND short_id = $3`, [
      pinned,
      userId,
      sessionRef,
    ]);
    if (r.rowCount !== 1) throw new Error(`${FLOW}: pinning the session ref matched ${r.rowCount} sessions`);
  } finally {
    await pool.end();
  }
  return pinned;
}

const scrollTop = (page: Page): Promise<void> => page.evaluate(() => window.scrollTo(0, 0));

async function isCoarse(page: Page): Promise<boolean> {
  return page.evaluate(() => window.matchMedia("(pointer: coarse)").matches);
}

test.describe(FLOW, () => {
  test.setTimeout(FLOW_TIMEOUT_MS);
  // A stuck action fails the step instead of eating the whole flow timeout.
  test.use({ actionTimeout: 30_000 });

  test.describe("fixture", () => {
    test.use({ storageState: authFile("rich") });

    test(`${FLOW} fixture`, async ({ page }, testInfo) => {
      const viewport = viewportOf(testInfo);
      const cam = flowCamera(page, FLOW, viewport);
      try {
        await test.step("home", async () => {
          await page.goto(studioUrl());
          await cam.settle();
          await expect(page.getByText(/^Try with .+:$/)).toBeVisible();
          await cam.shot("home");
        });

        const finder = page.getByRole("combobox", { name: "Find a character to create with" });
        const scopes = page.getByRole("group", { name: "Show" });
        await test.step("finder-mine", async () => {
          await finder.click();
          await scopes.getByRole("button", { name: "My characters" }).click();
          await expect(scopes.getByRole("button", { name: "My characters" })).toHaveAttribute("aria-pressed", "true");
          await cam.shot("finder-mine", { settle: scrollTop });
        });

        await test.step("finder-community", async () => {
          await scopes.getByRole("button", { name: "Community" }).click();
          await expect(scopes.getByRole("button", { name: "Community" })).toHaveAttribute("aria-pressed", "true");
          await cam.shot("finder-community", { settle: scrollTop });
          await page.keyboard.press("Escape");
          await expect(finder).toHaveAttribute("aria-expanded", "false");
        });

        await test.step("streaming", async () => {
          await page.goto(RICH_SESSION);
          await cam.settle();
          await composer(page).fill(PROMPT);
          await cam.hold((url) => TURNS_STREAM.test(url.pathname + url.search));
          await page.getByRole("button", { name: "Send message" }).click();
          await expect(page.getByRole("status").filter({ hasText: /^…$/ })).toBeVisible();
          await cam.shot("streaming");
        });

        await test.step("send-failed", async () => {
          await cam.release();
          await expect(page.getByRole("alert").filter({ hasText: "your message wasn't sent" })).toBeVisible();
          await expect(composer(page)).toHaveValue(PROMPT);
          await cam.shot("send-failed", { expectFailed: [TURNS_STREAM] });
        });
      } finally {
        await cam.release();
      }
    });
  });

  test.describe("flow user", () => {
    test(`${FLOW} zero balance`, async ({ page }, testInfo) => {
      const viewport = viewportOf(testInfo);
      const tag = tagFor("zero", viewport);
      const cam = flowCamera(page, FLOW, viewport);
      try {
        const u = await createFlowUser(tag, { onboarded: true });
        await spendFreeGrant(u.userId);
        const characterRef = await createCharacter(u);
        const sessionRef = await pinSessionRef(u.userId, await newSession(u, characterRef), viewport);
        const res = await ok(
          await u.fetch(studioTurnsApi(sessionRef), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: PROMPT }),
          }),
          "queued turn",
        );
        const turn = (await res.json()) as { queued?: unknown };
        if (turn.queued !== true) throw new Error(`${FLOW}: the $0 turn was not queued`);
        await signInAs(page, u);
        // Nothing reaches Stripe (session 9a): the gate's keys are a dummy pair,
        // capture.ts serves Stripe.js as a stub (elements/create/mount are
        // no-ops, so the masked wrapper stays empty) and fails any other
        // *.stripe.com request. The intent POST is answered with a fake client
        // secret and the saved-cards GET with none, so the card step is the
        // sheet's own chrome around an empty Element.
        await page.route((url) => url.pathname === BILLING_TOPUP_INTENT_API, (route) =>
          route.fulfill({ json: { clientSecret: "pi_visual_secret_visual", status: "requires_payment_method" } }));
        await page.route((url) => url.pathname === BILLING_PAYMENT_METHODS_API, (route) =>
          route.fulfill({ json: { cards: [] } }));

        const detail = studioSessionApi(sessionRef);
        await cam.hold((url) => url.pathname === detail, "GET");

        await test.step("queued", async () => {
          await page.goto(studioUrl(characterRef, sessionRef));
          await cam.settle();
          await expect(page.getByRole("button", { name: "✦ Top up & generate" })).toBeVisible();
          await expect(page.getByRole("button", { name: "Top up", exact: true })).toBeVisible();
          await cam.shot("queued");
        });

        const sheet = page.getByRole("dialog", { name: "Add credit" });
        await test.step("topup-pick", async () => {
          await page.getByRole("button", { name: "Top up", exact: true }).click();
          await expect(sheet.getByRole("button", { name: PAY_CTA })).toBeVisible();
          await cam.shot("topup-pick");
        });

        await test.step("topup-card", async () => {
          await sheet.getByRole("button", { name: PAY_CTA }).click();
          // The card step is up once its own chrome (Back) renders; the stub
          // mounts nothing inside the masked wrapper.
          await expect(sheet.getByRole("button", { name: "Back" })).toBeVisible();
          const element = sheet.locator('[data-visual="volatile"]');
          await expect(element).toBeAttached();
          // VT-127: the stub mounts nothing, but the live Element is tall (this
          // account's Dashboard-configured methods) — it filled the sheet and
          // pushed Pay below the fold at four viewports. A STAND-IN of its
          // measured height makes the state show what users get.
          await element.evaluate((el, h) => { el.style.minHeight = `${h}px`; }, STRIPE_ELEMENT_STANDIN_PX);
          // The CTA is always on screen: sticky to the sheet's bottom edge.
          await expect(sheet.getByRole("button", { name: PAY_CTA })).toBeInViewport({ ratio: 1 });
          // …and flush with the scroll body's visible edge. At `bottom-0` the
          // bar stopped above the body's padding and a 16px strip of the live
          // Element scrolled past under it — invisible here, where the stub's
          // Element is empty, so it is measured instead of looked at.
          const gap = await sheet.getByTestId("topup-card-actions").evaluate((bar) => {
            const body = bar.closest(".overflow-y-auto");
            return body ? Math.round(body.getBoundingClientRect().bottom - bar.getBoundingClientRect().bottom) : -1;
          });
          expect(gap, "sticky action bar sits flush with the sheet body's bottom edge").toBe(0);
          await cam.shot("topup-card");
          await sheet.getByRole("button", { name: "Back" }).click();
          await expect(sheet.getByRole("button", { name: PAY_CTA })).toBeVisible();
          await sheet.getByRole("button", { name: "Close" }).click();
          await expect(sheet).toBeHidden();
        });

        await test.step("topup-confirming", async () => {
          // Reaching "confirming" for real needs a card the user saved with a
          // payment, which a $0 user has never made; typing a card number into
          // the Element is ruled out. So the saved-card list and the confirm
          // are answered in the browser, and the credit poll never resolves.
          const cards = (url: URL): boolean => url.pathname === BILLING_PAYMENT_METHODS_API;
          const intent = (url: URL): boolean => url.pathname === BILLING_TOPUP_INTENT_API;
          await page.route(cards, (route) =>
            route.fulfill({ json: { cards: [{ id: "pm_visual", brand: "visa", last4: "4242", expMonth: 12, expYear: 2034 }] } }),
          );
          await page.route(intent, (route) => route.fulfill({ json: { clientSecret: null, status: "succeeded" } }));
          await cam.hold((url) => url.pathname === BILLING_BALANCE_API, "GET");
          try {
            await page.getByRole("button", { name: "Top up", exact: true }).click();
            await sheet.getByRole("button", { name: /^visa ·· 4242/i }).click();
            await expect(sheet.getByText("Confirming your payment…")).toBeVisible();
            await cam.shot("topup-confirming");
          } finally {
            await page.unroute(cards).catch(() => undefined);
            await page.unroute(intent).catch(() => undefined);
          }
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
      const abortImages = (url: URL): boolean => TURN_IMAGES_API.test(url.pathname);
      try {
        // $2 is the top-up floor; the room's free-first-image grant pays the
        // first turn, and two fake turns cost well under it. No balance is on
        // screen in the studio.
        const u = await createFlowUser(tag, { onboarded: true, balanceUsd: 2 });
        const characterRef = await createCharacter(u);
        await ok(
          await u.fetch(SETTINGS_API, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ studioQuality: "standard", studioImagesPerTurn: 1 }),
          }),
          "one image per turn",
        );
        await signInAs(page, u);

        await test.step("first-run", async () => {
          // The opener POST waits for the room's first GET of the session
          // detail: the flow pins the order most loads have. The other order
          // used to lose the first turn (VT-126, fixed in use-studio-thread's
          // `patchDetail`); it now costs one extra GET, so the hold only keeps
          // the request sequence the same from run to run.
          let detailLoaded = (): void => undefined;
          const detailSeen = new Promise<void>((resolve) => (detailLoaded = resolve));
          page.on("response", (r) => {
            if (r.request().method() === "GET" && SESSION_DETAIL.test(new URL(r.url()).pathname)) detailLoaded();
          });
          await page.route(
            (url) => OPENER.test(url.pathname),
            async (route) => {
              await detailSeen;
              await route.continue();
            },
          );
          await page.goto(studioUrl(characterRef));
          await cam.settle();
          await expect(page.getByRole("button", { name: /portrait — free$/ })).toBeVisible();
          await cam.shot("first-run");
        });

        const tiles = page.getByRole("button", { name: "Open image" }).filter({ visible: true });
        await test.step("thread", async () => {
          await composer(page).fill(PROMPT);
          await page.getByRole("button", { name: "Send message" }).click();
          await expect(tiles.first()).toBeVisible({ timeout: 120_000 });
          await expect(page.getByRole("status", { name: "Generating image" })).toHaveCount(0, { timeout: 120_000 });
          await cam.shot("thread");
        });

        await test.step("reference", async () => {
          if (await isCoarse(page)) {
            await tiles.first().click();
            await page.getByRole("button", { name: "✨ More like this" }).click();
          } else {
            await tiles.first().hover();
            await page.getByRole("button", { name: "Generate more like this image" }).first().click();
          }
          await expect(page.getByRole("button", { name: "Remove reference image" })).toBeVisible();
          await cam.shot("reference");
          await page.getByRole("button", { name: "Remove reference image" }).click();
        });

        await test.step("image-retry", async () => {
          await page.route(abortImages, (route) => route.abort());
          await composer(page).fill("The same room, but the storm has reached the windows");
          await page.getByRole("button", { name: "Send message" }).click();
          await expect(page.getByRole("button", { name: "Retry" })).toBeVisible({ timeout: 120_000 });
          await cam.shot("image-retry", { expectFailed: [TURN_IMAGES_API] });
        });
      } finally {
        await page.unroute(abortImages).catch(() => undefined);
        await cam.release();
        await deleteFlowUser(tag);
        await settleCampaign();
      }
    });
  });
});
