// Flow: billing (prompt 8). The client states of /settings/billing and its
// payments record that a page-load crawl can't reach — a top-up started,
// refused or failed, the post-Checkout banner, the redeem outcomes, the
// rule-13 load failures, an expanded payment — captured through the crawl's
// harness (capture.ts: flowCamera) into
// .visual/flows/billing/<state>--<viewport>.png.
//
//   npm run test:visual:crawl -- --grep billing.spec --no-deps
//
// State inventory — state → how it is forced. One test per state (a fresh page
// keeps touch emulation on for the machine checks, H-21).
//
// | state             | account | forced by |
// | ----------------- | ------- | --------- |
// | rich-overview     | rich    | /settings/billing as loaded: the spend overview's 30 days end at the display clock (asserted "$3.10 spent") |
// | empty-overview    | empty   | the same page at $0: "$0.00", "No spending in this period.", "No transactions yet." — and no "Couldn't load" anywhere |
// | load-failed       | rich    | GET balance, ledger and spend aborted in the browser → each card's own "Couldn't load…" + Retry (rule 13) |
// | topup-starting    | rich    | the $50 preset, then Add funds with POST /api/billing/topups HELD: "Starting…", disabled. Never answered, so hosted Checkout is never reached |
// | topup-failed      | rich    | the same POST aborted → "Couldn't start the payment." |
// | topup-min-error   | rich    | a custom amount of 1 → the client's "Minimum top-up is $2.00." (no request) |
// | topup-cancelled   | rich    | ?topup=cancelled → the return banner (the ?topup=success twin polls the balance for 2 min: never quiet) |
// | topup-offers      | rich    | GET /api/promo/offers answered in the browser with two offers (STAND-IN: no topup_bonus campaign is seeded, see below) |
// | redeem-failed     | rich    | a code, then POST /api/promo/redeem aborted → "Couldn't reach the server…" (never "invalid code") |
// | redeem-invalid    | flow    | a code no campaign holds, redeemed for real → the server's uniform "That code isn't valid or has expired." |
// | payments-expanded | rich    | /settings/billing/payments, a click on the Top-up row → its detail |
//
// Read-only: rich and empty write nothing — every write-shaped request above
// is held or aborted in the browser, so the server never sees it. The one real
// redeem runs on a verified, onboarded, UNFUNDED flow user (a refused redeem
// still records a per-user rate-limit hit, which would change rich's rows);
// it is deleted in teardown, with the per-IP hit the same redeem records
// (`next dev` forwards the client IP; that row keys on no user, so the user
// wipe can't reach it, and the IP's daily cap of 60 would otherwise turn this
// state into "rate limited" after a dozen runs). No money: nothing is funded or charged.
//
// Why offers are a stand-in: offers are live `topup_bonus` promo campaigns,
// which are instance-wide — seeding one would put the box on every billing
// crawl capture and in the studio top-up sheet. The answer below is the
// route's own response type, so a shape change fails typecheck.

import type { Page, Route } from "@playwright/test";
import pg from "pg";

import type { PromoOffersResponse } from "../../../src/app/api/promo/offers/route.ts";
import {
  BILLING_BALANCE_API,
  BILLING_LEDGER_API,
  BILLING_SPEND_API,
  BILLING_TOPUPS_API,
  PROMO_OFFERS_API,
  PROMO_REDEEM_API,
} from "../../../src/lib/api-urls.ts";
import { BILLING_PATH, BILLING_PAYMENTS_PATH } from "../../../src/lib/app-urls.ts";
import { createFlowUser, deleteFlowUser } from "../../../scripts/lib/visual-flow.ts";
import { visualDatabaseUrl } from "../../../scripts/lib/visual-server.ts";
import { expect, flowCamera, test, viewportOf } from "../capture.ts";
import { VIEWPORTS } from "../playwright.config.ts";
import { authFile } from "../paths.ts";
import { signInAs } from "./flow-users.ts";

const FLOW = "billing";
/** A cold `next dev` compiles the billing pages on first hit. */
const FLOW_TIMEOUT_MS = 180_000;
const CODE = "NOTACODE42";

const is = (pathname: string) => (url: URL) => url.pathname === pathname;
const abort = (route: Route) => route.abort();
/** The window back at the top before a shot: a click low on the page scrolls
 *  it, and a full-page PNG then paints the sticky sidebar at that offset
 *  (measured: 21 px after Redeem at desktop). */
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
const addFunds = (page: Page) => page.getByRole("button", { name: /^(Add funds|Starting…)$/ });

const OFFERS: PromoOffersResponse = {
  offers: [
    { name: "welcome", minTopupUsd: 10, bonusPercent: 20, maxBonusUsd: 10, everyTopup: false, expiresDays: 30, endsAt: "2026-10-31T00:00:00Z" },
    { name: "big-topup", minTopupUsd: 50, bonusUsd: 5, everyTopup: true, endsAt: null },
  ],
};

type Drive = (page: Page) => Promise<{ expectFailed?: RegExp[] } | void>;

const RICH: ReadonlyArray<{ state: string; path: string; before?: (page: Page) => Promise<void>; drive: Drive }> = [
  {
    state: "rich-overview",
    path: BILLING_PATH,
    drive: async (page) => {
      await expect(page.getByText("$3.10", { exact: true })).toBeVisible();
    },
  },
  {
    state: "load-failed",
    path: BILLING_PATH,
    before: async (page) => {
      for (const p of [BILLING_BALANCE_API, BILLING_LEDGER_API, BILLING_SPEND_API]) await page.route(is(p), abort);
    },
    drive: async (page) => {
      for (const what of ["your balance", "your spending summary", "your recent activity"]) {
        await expect(page.getByText(`Couldn't load ${what}.`)).toBeVisible();
      }
      return { expectFailed: [/\/api\/billing\/(balance|ledger|spend)/] };
    },
  },
  {
    state: "topup-starting",
    path: BILLING_PATH,
    drive: async (page) => {
      await page.getByRole("button", { name: "$50.00" }).click();
      await addFunds(page).click();
      await expect(page.getByRole("button", { name: "Starting…" })).toBeDisabled();
    },
  },
  {
    state: "topup-failed",
    path: BILLING_PATH,
    before: async (page) => {
      await page.route(is(BILLING_TOPUPS_API), abort);
    },
    drive: async (page) => {
      await addFunds(page).click();
      await expect(page.getByText("Couldn't start the payment.")).toBeVisible();
      return { expectFailed: [/\/api\/billing\/topups/] };
    },
  },
  {
    state: "topup-min-error",
    path: BILLING_PATH,
    drive: async (page) => {
      await page.getByLabel("Custom amount (USD)").fill("1");
      await addFunds(page).click();
      await expect(page.getByText("Minimum top-up is $2.00.")).toBeVisible();
    },
  },
  {
    state: "topup-cancelled",
    path: `${BILLING_PATH}?topup=cancelled`,
    drive: async (page) => {
      await expect(page.getByText("Top-up cancelled — no charge was made.")).toBeVisible();
    },
  },
  {
    state: "topup-offers",
    path: BILLING_PATH,
    before: async (page) => {
      await page.route(is(PROMO_OFFERS_API), (route) => route.fulfill({ json: OFFERS }));
    },
    drive: async (page) => {
      await expect(page.getByText(/^Top up \$50\.00\+/)).toBeVisible();
    },
  },
  {
    state: "redeem-failed",
    path: BILLING_PATH,
    before: async (page) => {
      await page.route(is(PROMO_REDEEM_API), abort);
    },
    drive: async (page) => {
      await page.getByLabel("Promo code").fill(CODE);
      await page.getByRole("button", { name: "Redeem" }).click();
      await expect(page.getByText(/^Couldn't reach the server/)).toBeVisible();
      return { expectFailed: [/\/api\/promo\/redeem/] };
    },
  },
  {
    state: "payments-expanded",
    path: BILLING_PAYMENTS_PATH,
    drive: async (page) => {
      const row = page.getByRole("button", { name: /Top-up/ });
      await row.click();
      await expect(row).toHaveAttribute("aria-expanded", "true");
    },
  },
];

test.describe(FLOW, () => {
  test.setTimeout(FLOW_TIMEOUT_MS);
  // A stuck action fails the step instead of eating the whole flow timeout.
  test.use({ actionTimeout: 30_000 });

  test.describe("rich", () => {
    test.use({ storageState: authFile("rich") });
    for (const { state, path, before, drive } of RICH) {
      test(`${FLOW} ${state}`, async ({ page }, testInfo) => {
        const cam = flowCamera(page, FLOW, viewportOf(testInfo));
        try {
          await test.step(state, async () => {
            // topup-starting's POST is held from the start: nothing may reach Checkout.
            await cam.hold(is(BILLING_TOPUPS_API));
            await before?.(page);
            await page.goto(path);
            await cam.settle();
            const opts = await drive(page);
            await toTop(page);
            await cam.shot(state, opts ?? {});
          });
        } finally {
          await cam.release();
        }
      });
    }
  });

  test.describe("empty", () => {
    test.use({ storageState: authFile("empty") });
    test(`${FLOW} empty-overview`, async ({ page }, testInfo) => {
      const cam = flowCamera(page, FLOW, viewportOf(testInfo));
      try {
        await test.step("empty-overview", async () => {
          await page.goto(BILLING_PATH);
          await cam.settle();
          await expect(page.getByText("No spending in this period.")).toBeVisible();
          await expect(page.getByText("No transactions yet.")).toBeVisible();
          await expect(page.getByText("$0.00", { exact: true }).filter({ visible: true }).first()).toBeVisible();
          await expect(page.getByText(/Couldn't load/)).toHaveCount(0);
          await cam.shot("empty-overview");
        });
      } finally {
        await cam.release();
      }
    });
  });

  test.describe("flow user", () => {
    test(`${FLOW} redeem-invalid`, async ({ page }, testInfo) => {
      const viewport = viewportOf(testInfo);
      const tag = `billred${VIEWPORTS.findIndex((v) => v.name === viewport)}`;
      const cam = flowCamera(page, FLOW, viewport);
      try {
        // Verified: an unverified account is refused before the code is looked at.
        const u = await createFlowUser(tag, { onboarded: true, verified: true });
        await signInAs(page, u);
        await test.step("redeem-invalid", async () => {
          await page.goto(BILLING_PATH);
          await cam.settle();
          await page.getByLabel("Promo code").fill(CODE);
          await page.getByRole("button", { name: "Redeem" }).click();
          await expect(page.getByText("That code isn't valid or has expired.")).toBeVisible();
          await toTop(page);
          await cam.shot("redeem-invalid", { expectFailed: [/\/api\/promo\/redeem/] });
        });
      } finally {
        await cam.release();
        await deleteFlowUser(tag);
        // char_visual is the program's own database, and only this flow redeems.
        const pool = new pg.Pool({ connectionString: visualDatabaseUrl(), max: 1 });
        try {
          await pool.query(`DELETE FROM chat_rate_hit WHERE bucket = 'promo_redeem' AND user_id LIKE 'ip:%'`);
        } finally {
          await pool.end();
        }
      }
    });
  });
});
