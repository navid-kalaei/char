// Flow: auth & onboarding (prompt 8). The entry pages' submitted and
// mid-sign-in states a page-load crawl cannot reach: each auth form submitted
// with an error, the reset form's two failures, the /two-factor challenge on a
// real password-verified admin sign-in, the onboarding steps of a
// not-onboarded flow user with every inline handle state, the consent modal,
// and the 18+ exit page reached through a real gate redirect — captured
// through the crawl's harness (capture.ts: flowCamera) into
// .visual/flows/auth-onboarding/<state>--<viewport>.png.
//
//   npm run test:visual:crawl -- --grep auth-onboarding --no-deps
//
// State inventory — state → how it is forced. Every state is its own test (a
// fresh page, so no earlier full-page shot has dropped touch emulation, H-21),
// at all five viewports.
//
// | state                | who                         | forced by |
// | -------------------- | --------------------------- | --------- |
// | login-error          | guest                       | /login submitted with an address no account has → the real 401 → "Invalid email or password" |
// | signup-error         | guest                       | /signup submitted with visual-rich's address → the real 422 ("User already exists…"); nothing is written |
// | forgot-sent          | guest                       | /forgot-password submitted with an address no account has → the neutral "Check your inbox" panel (no mail: there is no account) |
// | reset-mismatch       | guest                       | /reset-password?token=<not a token>, two different passwords, submitted → "Passwords don't match." (client-side; no request) |
// | reset-invalid-token  | guest                       | the same form, matching passwords → the real 400 for the bogus token |
// | two-factor           | guest → visual-admin        | a real password sign-in (HTTP, on the page's context) → Better Auth withholds the session, sets the two-factor cookie → /two-factor (the challenge; the code box focused) |
// | two-factor-error     | the same                    | then a code that is none of the current ±1 TOTP windows → the real 401's banner |
// | onboarding-dob       | flow user, not onboarded    | /onboarding → the date-of-birth step (then filled and continued, asserting the handle step follows; no second shot) |
// | handle-checking      | flow user, dob saved        | the handle step, the availability GET held → "Checking availability…" + spinner |
// | handle-available     | the same                    | a free handle, the real GET → "✓ @… is available", Confirm enabled |
// | handle-unavailable   | the same                    | "visualrich" (visual-rich's handle), the real GET → taken + the suggestion chips, Confirm disabled |
// | handle-uncheckable   | the same                    | the GET aborted in the browser → the neutral line, Confirm stays ENABLED (rule 13) |
// | consent              | a context without char_consent | /login → the root layout's 18+ consent modal (a viewport shot: a fixed layer) |
// | eighteen-plus        | flow user, stored minor     | a real sign-in (HTTP), then /chats → its layout's isMinor gate redirects to /eighteen-plus |
//
// The persistent fixtures are read-only here: no sign-in completes for them
// (the admin's stops at the challenge, whose half-session Better Auth deletes;
// rich's address only meets the sign-up duplicate check). Onboarding and the
// minor run on throwaway flow users, wiped in `finally`. No money.

import type { Page } from "@playwright/test";
import pg from "pg";

import { totp } from "../../../scripts/totp.mjs";
import { readManifest } from "../../../scripts/lib/visual-manifest.ts";
import { FLOW_PASSWORD, createFlowUser, deleteFlowUser, type FlowUser } from "../../../scripts/lib/visual-flow.ts";
import { VISUAL_PORT, visualDatabaseUrl } from "../../../scripts/lib/visual-server.ts";
import { CHATS_PATH } from "../../../src/lib/app-urls.ts";
import { AGE_RESTRICTED_PATH } from "../../../src/lib/auth/auth-paths.ts";
import { COMMUNITY_HANDLE_API, ONBOARDING_API } from "../../../src/lib/api-urls.ts";
import { expect, flowCamera, test, viewportOf, type FlowCamera } from "../capture.ts";
import { VIEWPORTS, type ViewportName } from "../playwright.config.ts";
import { authFile } from "../paths.ts";
import { ok, signInAs } from "./flow-users.ts";

const FLOW = "auth-onboarding";
/** A cold `next dev` compiles each auth page and /onboarding on first hit. */
const FLOW_TIMEOUT_MS = 300_000;

const m = readManifest();
const BASE = `http://localhost:${VISUAL_PORT}`;
const NO_ACCOUNT = "visual-nobody@local.dev";
const WRONG_PASSWORD = "not-the-password-9";
const BOGUS_RESET = "/reset-password?token=visual-not-a-token";
/** A handle nobody holds, and one the seed holds (visual-rich's). */
const FREE_HANDLE = "ines_calder";
const TAKEN_HANDLE = m.accounts.rich.handle;
/** Before the display clock's year minus 18, whatever the real clock says. */
const ADULT_DOB = { month: "3", day: "21", year: "1990" };
const MINOR_BIRTHDATE = "2015-06-01";

const tagFor = (prefix: string, viewport: ViewportName): string =>
  `${prefix}${VIEWPORTS.findIndex((v) => v.name === viewport)}`;

const isHandleCheck = (url: URL): boolean => url.pathname === COMMUNITY_HANDLE_API && url.searchParams.has("handle");

/** A 6-digit code that none of the server's accepted TOTP windows (the
 *  current one ±1) would take. */
function wrongTotp(secret: string): string {
  const now = Date.now();
  const valid = new Set([-30_000, 0, 30_000].map((d) => totp(secret, { t: now + d })));
  for (let n = 0; ; n++) {
    const code = String(n).padStart(6, "0");
    if (!valid.has(code)) return code;
  }
}

async function signInWithForm(page: Page, email: string, password: string): Promise<void> {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** A real password sign-in on the page's context, over HTTP. Not through the
 *  form: its hand-off (a hard `window.location` to /two-factor, or a soft push
 *  the gate redirects) leaves a request the tracker never sees end — a
 *  get-session cut by the navigation, or RSC bodies the router abandons — so
 *  network quiet timed out on some runs. */
async function apiSignIn(page: Page, email: string, password: string): Promise<unknown> {
  const res = await page.request.post("/api/auth/sign-in/email", {
    data: { email, password },
    headers: { Origin: BASE },
  });
  if (!res.ok()) throw new Error(`${FLOW}: sign-in ${email} failed: ${res.status()} ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

async function adminAtChallenge(page: Page, cam: FlowCamera): Promise<void> {
  const body = await apiSignIn(page, m.accounts.admin.email, m.password);
  // Better Auth withheld the session: only the two-factor cookie is set.
  expect(body).toMatchObject({ twoFactorRedirect: true });
  await page.goto("/two-factor");
  await cam.settle();
  await expect(title(page, "Two-factor verification")).toBeVisible();
}

/** A flow user past the date-of-birth step, signed in on the page, at the
 *  handle step. */
async function atHandleStep(page: Page, cam: FlowCamera, tag: string): Promise<FlowUser> {
  const u = await createFlowUser(tag, { onboarded: false });
  await ok(
    await u.fetch(ONBOARDING_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ birthdate: `${ADULT_DOB.year}-03-21`, gender: "female" }),
    }),
    "onboarding",
  );
  await signInAs(page, u);
  await page.goto("/onboarding");
  await cam.settle();
  await expect(title(page, "Choose your handle")).toBeVisible();
  return u;
}

/** A CardTitle is a div, not a heading. */
const title = (page: Page, text: string) => page.getByText(text, { exact: true });
/** The form's ErrorBanner — not Next's (empty) route announcer, also role=alert. */
const banner = (page: Page) => page.getByRole("alert").filter({ hasText: /\S/ });
const confirmButton = (page: Page) => page.getByRole("button", { name: "Confirm handle" });
const handleStatus = (page: Page) => page.locator("#handle-status");

interface Ctx {
  page: Page;
  cam: FlowCamera;
  viewport: ViewportName;
  /** Flow-user tags this test created; each is wiped in `finally`. */
  tags: string[];
}

interface State {
  state: string;
  auth: "guest" | "no-consent";
  drive: (c: Ctx) => Promise<void>;
  /** After the shot: a transition proved, not captured. */
  after?: (page: Page) => Promise<void>;
  viewportOnly?: boolean;
  expectFailed?: RegExp[];
}

const STATES: readonly State[] = [
  {
    state: "login-error",
    auth: "guest",
    expectFailed: [/\/api\/auth\/sign-in\/email/],
    drive: async ({ page, cam }) => {
      await page.goto("/login");
      await cam.settle();
      await signInWithForm(page, NO_ACCOUNT, WRONG_PASSWORD);
      await expect(banner(page)).toContainText(/invalid email or password/i);
    },
  },
  {
    state: "signup-error",
    auth: "guest",
    expectFailed: [/\/api\/auth\/sign-up\/email/],
    drive: async ({ page, cam }) => {
      await page.goto("/signup");
      await cam.settle();
      await page.getByLabel("Email").fill(m.accounts.rich.email);
      await page.getByLabel("Password", { exact: true }).fill(WRONG_PASSWORD);
      await page.getByRole("button", { name: "Create account" }).click();
      await expect(banner(page)).toContainText(/already exists/i);
    },
  },
  {
    state: "forgot-sent",
    auth: "guest",
    drive: async ({ page, cam }) => {
      await page.goto("/forgot-password");
      await cam.settle();
      await page.getByLabel("Email").fill(NO_ACCOUNT);
      await page.getByRole("button", { name: "Send reset link" }).click();
      await expect(page.getByText("Reset link on its way")).toBeVisible();
    },
  },
  {
    state: "reset-mismatch",
    auth: "guest",
    drive: async ({ page, cam }) => {
      await page.goto(BOGUS_RESET);
      await cam.settle();
      await page.getByLabel("New password").fill("visual-password-1");
      await page.getByLabel("Confirm password").fill("visual-password-2");
      await page.getByRole("button", { name: "Reset password" }).click();
      await expect(banner(page)).toContainText("Passwords don't match.");
    },
  },
  {
    state: "reset-invalid-token",
    auth: "guest",
    expectFailed: [/\/api\/auth\/reset-password/],
    drive: async ({ page, cam }) => {
      await page.goto(BOGUS_RESET);
      await cam.settle();
      await page.getByLabel("New password").fill("visual-password-1");
      await page.getByLabel("Confirm password").fill("visual-password-1");
      await page.getByRole("button", { name: "Reset password" }).click();
      await expect(banner(page)).toBeVisible();
    },
  },
  {
    state: "two-factor",
    auth: "guest",
    drive: async ({ page, cam }) => {
      await adminAtChallenge(page, cam);
      await expect(page.getByLabel("Authenticator code")).toBeFocused();
    },
  },
  {
    state: "two-factor-error",
    auth: "guest",
    expectFailed: [/\/api\/auth\/two-factor\/verify-totp/],
    drive: async ({ page, cam }) => {
      await adminAtChallenge(page, cam);
      const secret = m.accounts.admin.totpSecret;
      if (!secret) throw new Error(`${FLOW}: manifest has no admin totpSecret (run seed:visual)`);
      await page.getByLabel("Authenticator code").fill(wrongTotp(secret));
      await page.getByRole("button", { name: "Verify" }).click();
      await expect(banner(page)).toBeVisible();
      await expect(page).toHaveURL(/\/two-factor/);
    },
  },
  {
    state: "consent",
    auth: "no-consent",
    viewportOnly: true,
    drive: async ({ page, cam }) => {
      await page.goto("/login");
      await cam.settle();
      await expect(page.getByRole("dialog", { name: /Char is for adults only/ })).toBeVisible();
    },
  },
  {
    state: "eighteen-plus",
    auth: "guest",
    drive: async ({ page, cam, viewport, tags }) => {
      const tag = tagFor("authmin", viewport);
      tags.push(tag);
      const u = await createFlowUser(tag, { onboarded: false });
      // A stored minor can't be written through any route (validateBirthdate
      // guards every write path), so the throwaway row is set directly. The
      // sign-in below reads it fresh (no cached session).
      const client = new pg.Client({ connectionString: visualDatabaseUrl() });
      await client.connect();
      try {
        await client.query(`UPDATE "user" SET birthdate = $2 WHERE id = $1`, [u.userId, MINOR_BIRTHDATE]);
      } finally {
        await client.end();
      }
      await apiSignIn(page, u.email, FLOW_PASSWORD);
      // A gated page: its layout's isMinor check (the first gate) redirects.
      await page.goto(CHATS_PATH);
      await expect(page).toHaveURL((url) => url.pathname === AGE_RESTRICTED_PATH);
      await cam.settle();
      await expect(title(page, "Char is for adults only")).toBeVisible();
    },
  },
  {
    state: "onboarding-dob",
    auth: "guest",
    drive: async ({ page, cam, viewport, tags }) => {
      const tag = tagFor("authonb", viewport);
      tags.push(tag);
      const u = await createFlowUser(tag, { onboarded: false });
      // /onboarding is deliberately outside the crawl (its gate redirects the
      // fixtures), so this is the first test to load it AND the first to POST
      // its API: Continue then paid the route's cold compile plus the
      // router's refresh + replace against a 20 s assertion (D17's
      // "onboarding-dob" flake). Both compile here, over HTTP: a GET on the
      // POST-only API is a 405 that still compiles the module, and changes
      // nothing.
      await u.fetch("/onboarding");
      await u.fetch(ONBOARDING_API);
      await signInAs(page, u);
      await page.goto("/onboarding");
      await cam.settle();
      await expect(title(page, "Confirm your date of birth")).toBeVisible();
    },
    after: async (page) => {
      // The step transition (the handle states are its captures).
      await page.getByLabel("Month of birth").selectOption(ADULT_DOB.month);
      await page.getByLabel("Day of birth").selectOption(ADULT_DOB.day);
      await page.getByLabel("Year of birth").selectOption(ADULT_DOB.year);
      await page.getByLabel("Gender").selectOption("female");
      const saved = page.waitForResponse(
        (r) => new URL(r.url()).pathname === ONBOARDING_API && r.request().method() === "POST",
        { timeout: 120_000 },
      );
      await page.getByRole("button", { name: "Continue" }).click();
      expect((await saved).ok()).toBe(true);
      await expect(title(page, "Choose your handle")).toBeVisible({ timeout: 120_000 });
    },
  },
  {
    state: "handle-checking",
    auth: "guest",
    drive: async ({ page, cam, viewport, tags }) => {
      const tag = tagFor("authonb", viewport);
      tags.push(tag);
      await atHandleStep(page, cam, tag);
      await cam.hold(isHandleCheck, "GET");
      const held = page.waitForRequest((r) => isHandleCheck(new URL(r.url())));
      await page.getByLabel("Handle").fill(FREE_HANDLE);
      await held;
      await expect(handleStatus(page)).toHaveText("Checking availability…");
      await expect(confirmButton(page)).toBeDisabled();
    },
  },
  {
    state: "handle-available",
    auth: "guest",
    drive: async ({ page, cam, viewport, tags }) => {
      const tag = tagFor("authonb", viewport);
      tags.push(tag);
      await atHandleStep(page, cam, tag);
      await page.getByLabel("Handle").fill(FREE_HANDLE);
      await expect(handleStatus(page)).toContainText(`@${FREE_HANDLE} is available`);
      await expect(confirmButton(page)).toBeEnabled();
    },
  },
  {
    state: "handle-unavailable",
    auth: "guest",
    drive: async ({ page, cam, viewport, tags }) => {
      const tag = tagFor("authonb", viewport);
      tags.push(tag);
      await atHandleStep(page, cam, tag);
      await page.getByLabel("Handle").fill(TAKEN_HANDLE);
      await expect(handleStatus(page)).toContainText("✕");
      await expect(handleStatus(page).getByRole("button").first()).toBeVisible();
      await expect(confirmButton(page)).toBeDisabled();
    },
  },
  {
    state: "handle-uncheckable",
    auth: "guest",
    expectFailed: [/\/api\/community\/handle\?/],
    drive: async ({ page, cam, viewport, tags }) => {
      const tag = tagFor("authonb", viewport);
      tags.push(tag);
      await atHandleStep(page, cam, tag);
      await page.route(isHandleCheck, (route) => route.abort());
      await page.getByLabel("Handle").fill(FREE_HANDLE);
      await expect(handleStatus(page)).toContainText("You can still confirm");
      // Rule 13: an unreachable check must not disable the only way forward.
      await expect(confirmButton(page)).toBeEnabled();
    },
  },
];

test.describe(FLOW, () => {
  test.setTimeout(FLOW_TIMEOUT_MS);
  // A stuck action fails the step instead of eating the whole flow timeout.
  test.use({ actionTimeout: 30_000 });

  for (const s of STATES) {
    test.describe(s.state, () => {
      test.use({ storageState: s.auth === "guest" ? authFile("guest") : { cookies: [], origins: [] } });

      test(`${FLOW} ${s.state}`, async ({ page }, testInfo) => {
        const viewport = viewportOf(testInfo);
        const cam = flowCamera(page, FLOW, viewport);
        const tags: string[] = [];
        try {
          await test.step(s.state, async () => {
            await s.drive({ page, cam, viewport, tags });
            await cam.shot(s.state, {
              viewportOnly: s.viewportOnly,
              expectFailed: s.expectFailed,
            });
          });
          await s.after?.(page);
        } finally {
          await cam.release();
          for (const t of tags) await deleteFlowUser(t);
        }
      });
    });
  }
});
