// Flow: ideas / creator (prompt 8). The spark page, the suggestion deck, the
// cast page's build states and the ideas shelf's client-side view state, which
// a page-load crawl cannot reach, captured through the crawl's harness
// (capture.ts: flowCamera) into .visual/flows/ideas-creator/<state>--<viewport>.png.
//
//   npm run test:visual:crawl -- --grep ideas-creator --no-deps
//
// State inventory — state → how it is forced:
//
// | state                | where                                  | forced by |
// | -------------------- | -------------------------------------- | --------- |
// | spark                | /ideas/new, a $0 flow user             | load: the "Try:" chips (the published example ideas, then the fallback list, in a fixed order) and the priced buttons once the estimate lands |
// | spark-chip           | the same                               | a click on the first "Try:" chip: the sentence fills the box |
// | insufficient         | the same                               | "See N suggestions first": a real POST /api/ideas, then a real deal → 402 → "1 suggestion needs $… — you have $0.00" + Top up |
// | insufficient-build   | the same                               | the mode menu → "Create directly", then "Create N characters": the same idea reopened, then a real autoBuild deal → 402 → "N characters need $…" |
// | suggestions          | /ideas/<ref>, a funded flow user       | a real deal (fake inference, 6 cards) made over HTTP before the page loads; the cards' created_at pinned by their fake index (scoped to the user), because parallel cards land in any order and the deck sorts by it |
// | suggestions-arriving | the same                               | POST …/deal held in the browser, then "6 more suggestions": the 6 optimistic "writing…" cards under the dealt ones |
// | deal-failed          | the same                               | that held POST aborted → the "Couldn't reach the server" notice |
// | building             | /ideas/<ref>/cast                      | a real build (over HTTP, run to ready first); GET …?watch=1 answered in the browser from the REAL read, its member rewound to mid-build (identity + description done, personality running, the rest queued, status draft, charge held, no avatar) |
// | painting             | the same                               | the same rewrite with every text section done and the portrait running → "Painting the portrait…" (the section's `at` is the real clock, after the pinned browser clock, so the 60 s "slow" sentence never shows) |
// | ready                | the same                               | the rewrite dropped and the page reloaded: the real Ready card |
// | ready-expanded       | the same                               | "read more" → the sheet expanded in place (description, Personality, Story & scenario) |
// | section-failed       | a second idea's cast                   | a real build of a sentence carrying FAKE_IMAGE_FAIL (the fake image provider throws on it) → "The portrait didn't render." + Retry. The text sections can't be failed per user: CHAR_FAKE_BUILD_FAIL is read from the shared server's env |
// | shelf-search         | /ideas (the funded user's two ideas)   | the "Recently opened" chip (?sort=opened) and a search that matches one idea |
// | shelf-no-match       | the same                               | a search that matches none → "No ideas match …" |
//
// Nothing here touches a persistent fixture: every state runs on a throwaway
// flow user, deleted in `finally`. The funded user's balance is on screen (the
// sidebar), so it is funded by the exact-amount path.

import type { Page } from "@playwright/test";
import pg from "pg";

import { IDEAS_API, ideaApi, ideaCastApi, ideaDealApi } from "../../../src/lib/api-urls.ts";
import { IDEA_NEW_PATH, creatorIdeaCastUrl, creatorIdeaUrl, creatorIdeasUrl } from "../../../src/lib/app-urls.ts";
import { createFlowUser, deleteFlowUser, type FlowUser } from "../../../scripts/lib/visual-flow.ts";
import { visualDatabaseUrl } from "../../../scripts/lib/visual-server.ts";
import { expect, flowCamera, test, viewportOf } from "../capture.ts";
import { VIEWPORTS } from "../playwright.config.ts";
import { ok, signInAs } from "./flow-users.ts";

const FLOW = "ideas-creator";
/** A cold `next dev` compiles the creator pages on first hit; the funded
 *  user waits for a Stripe test-mode webhook and two fake builds. */
const FLOW_TIMEOUT_MS = 600_000;
const BUILD_WAIT_MS = 120_000;
// Unanchored at the start: matched against the full URL by `expectFailed`.
const DEAL_API = /\/api\/ideas\/[^/]+\/deal$/;

const IDEA = "a tide-surveyor who keeps the only honest chart of a coast that keeps moving";
/** The fake image provider throws on this marker (images/providers/dispatch.ts);
 *  the fake blueprint carries the idea's marker into the portrait prompt. */
const FAILING_IDEA = "a lighthouse keeper whose lamp will not light FAKE_IMAGE_FAIL";

const tagFor = (kind: "zero" | "fund", viewport: string): string =>
  `idea${kind}${VIEWPORTS.findIndex((v) => v.name === viewport)}`;

type Section = { state: string; error?: string | null; at: number; ms?: number | null };
type Member = {
  memberRef: string;
  status: string;
  charge: string | null;
  avatarHash: string | null;
  avatarPath: string | null;
  sections: Record<string, Section | undefined>;
};
type IdeaDetail = {
  idea: { ref: string; dealing: boolean };
  suggestions: Array<{ id: string; name: string; status: string }>;
  cast: Member[];
};

const TEXT_SECTIONS = ["identity", "description", "personality", "story", "lore", "voice"] as const;

async function readIdea(u: FlowUser, ref: string): Promise<IdeaDetail> {
  const res = await ok(await u.fetch(ideaApi(ref)), "idea read");
  return (await res.json()) as IdeaDetail;
}

async function postJson(u: FlowUser, path: string, body: unknown, what: string): Promise<unknown> {
  const res = await ok(
    await u.fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    what,
  );
  return res.json();
}

async function newIdea(u: FlowUser, text: string): Promise<string> {
  const body = (await postJson(u, IDEAS_API, { text }, "new idea")) as { idea?: { ref?: unknown } };
  if (typeof body.idea?.ref !== "string") throw new Error(`${FLOW}: new idea returned no ref`);
  return body.idea.ref;
}

/** The member's build has settled: every text section done and the portrait
 *  done or failed (the ready gate), with nothing running. */
function settled(m: Member | undefined): boolean {
  if (!m || m.status !== "ready") return false;
  const p = m.sections.portrait?.state;
  return (p === "done" || p === "failed") && TEXT_SECTIONS.every((k) => m.sections[k]?.state === "done");
}

async function buildAndWait(u: FlowUser, ref: string, picks: unknown): Promise<Member> {
  await postJson(u, ideaCastApi(ref), picks, "build");
  let member: Member | undefined;
  await expect
    .poll(async () => ((member = (await readIdea(u, ref)).cast[0]), settled(member)), { timeout: BUILD_WAIT_MS })
    .toBe(true);
  if (!member) throw new Error(`${FLOW}: no cast member after the build`);
  return member;
}

/** A deal's cards land in parallel and the deck sorts by created_at, so the
 *  order would differ run to run. Pin it by the fake card's index (its hook is
 *  "fake hook <i>"), scoped to this user: card 0 (Maren Voss) first. */
async function pinSuggestionOrder(userId: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: visualDatabaseUrl(), max: 1 });
  try {
    const r = await pool.query(
      `UPDATE creator_suggestion
          SET created_at = (EXTRACT(EPOCH FROM now()) * 1000)::bigint - (substring(hook FROM '[0-9]+$'))::bigint * 1000
        WHERE user_id = $1 AND hook ~ '^fake hook [0-9]+$'`,
      [userId],
    );
    if (!r.rowCount) throw new Error(`${FLOW}: no fake suggestions to pin`);
  } finally {
    await pool.end();
  }
}

/** The cast page's idea read (GET …?watch=1), answered in the browser from
 *  ONE real read with its member rewound to a build still in flight. The build
 *  itself ran for real and finished; only what this page is told is pinned.
 *  The page polls every 3 s while the rewound member says work is pending —
 *  forever, by construction — so every poll is fulfilled from memory in
 *  milliseconds. The first version did a `route.fetch()` per poll (a real
 *  server hop with two DB writes) and an uncaught `res.json()`: a slow hop or
 *  a thrown parse left that GET pending, and network quiet never came (D17's
 *  "?watch=1 poller" flake). */
async function rewindCast(
  page: Page,
  real: IdeaDetail,
  ref: string,
  stage: () => "building" | "painting" | "ready",
): Promise<() => Promise<void>> {
  const match = (url: URL): boolean => url.pathname === ideaApi(ref) && url.searchParams.get("watch") === "1";
  const rewound = (): IdeaDetail => {
    // "ready" answers the real payload unchanged, still from memory: the route
    // stays on through the reload into the ready state, because dropping it
    // first let a 3 s poll reach the server and be cut by the reload — a
    // request the tracker never sees end, so quiet never came (measured 9a
    // at tablet). The failed idea's page is another ref, unmatched: it polls
    // the server at the idle interval, and nothing navigates away from it.
    if (stage() === "ready") return real;
    const painting = stage() === "painting";
    return {
      ...real,
      cast: real.cast.map((m) => {
        const at = m.sections.identity?.at ?? 0;
        const s = (state: string): Section => ({ state, error: null, at, ms: null });
        const text = painting
          ? Object.fromEntries(TEXT_SECTIONS.map((k) => [k, s("done")]))
          : {
              identity: s("done"),
              description: s("done"),
              personality: s("running"),
              story: s("pending"),
              lore: s("pending"),
              voice: s("pending"),
            };
        return {
          ...m,
          status: "draft",
          charge: "held",
          avatarHash: null,
          avatarPath: null,
          sections: { ...text, portrait: s(painting ? "running" : "pending") },
        };
      }),
    };
  };
  const handler = async (route: Parameters<Parameters<Page["route"]>[1]>[0]): Promise<void> => {
    try {
      await route.fulfill({ status: 200, json: rewound() });
    } catch {
      // The page is navigating away or closing: never leave the GET pending.
      await route.fallback().catch(() => undefined);
    }
  };
  await page.route(match, handler);
  // Only this route: `unrouteAll` would also drop the capture fixture's Stripe
  // stub and analytics 204. An in-flight handler completes on its own (its
  // catch falls back, never leaves the GET pending).
  return () => page.unroute(match, handler);
}

test.describe(FLOW, () => {
  test.setTimeout(FLOW_TIMEOUT_MS);
  // A stuck action fails the step instead of eating the whole flow timeout.
  test.use({ actionTimeout: 30_000 });

  test(`${FLOW} zero balance`, async ({ page }, testInfo) => {
    const viewport = viewportOf(testInfo);
    const tag = tagFor("zero", viewport);
    const cam = flowCamera(page, FLOW, viewport);
    try {
      const u = await createFlowUser(tag, { onboarded: true });
      await signInAs(page, u);
      const suggest = page.getByRole("button", { name: /^See \d suggestions first/ });
      const create = page.getByRole("button", { name: /^Create \d characters/ });
      const box = page.getByRole("textbox", { name: "Your idea" });

      await test.step("spark", async () => {
        await page.goto(IDEA_NEW_PATH);
        await cam.settle();
        await expect(page.getByText("Try:", { exact: true })).toBeVisible();
        await expect(suggest).toBeEnabled();
        await cam.shot("spark");
      });

      await test.step("spark-chip", async () => {
        const chip = page.getByText("Try:", { exact: true }).locator("xpath=..").getByRole("button").first();
        const sentence = await chip.getAttribute("title");
        await chip.click();
        await expect(box).toHaveValue(sentence ?? "");
        await expect(suggest).toBeEnabled();
        await cam.shot("spark-chip");
      });

      await test.step("insufficient", async () => {
        await suggest.click();
        await expect(page.getByText(/^1 suggestion needs/)).toBeVisible();
        await cam.shot("insufficient", { expectFailed: [DEAL_API] });
      });

      await test.step("insufficient-build", async () => {
        await page.getByRole("button", { name: "Choose what this button does" }).click();
        await page.getByRole("menuitemradio", { name: /Create directly/ }).click();
        await create.click();
        await expect(page.getByText(/^\d characters? needs?/)).toBeVisible();
        await cam.shot("insufficient-build", { expectFailed: [DEAL_API] });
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
    let unrewind = async (): Promise<void> => undefined;
    try {
      // $2 is the top-up floor: a fake deal of 6 cards and two fake builds
      // (each held at $0.12) fit well under it. The balance is on screen, so
      // this is the exact-amount path.
      const u = await createFlowUser(tag, { onboarded: true, balanceUsd: 2 });
      const ref = await newIdea(u, IDEA);
      await postJson(u, ideaDealApi(ref), {}, "deal");
      await expect.poll(async () => (await readIdea(u, ref)).idea.dealing, { timeout: BUILD_WAIT_MS }).toBe(false);
      await pinSuggestionOrder(u.userId);
      await signInAs(page, u);

      await test.step("suggestions", async () => {
        await page.goto(creatorIdeaUrl(ref));
        await cam.settle();
        await expect(page.getByText("Pick who to create")).toBeVisible();
        await cam.shot("suggestions");
      });

      const writing = page.getByLabel("suggestion writing");
      await test.step("suggestions-arriving", async () => {
        await cam.hold((url) => url.pathname === ideaDealApi(ref));
        await page.getByRole("button", { name: /^\d+ more suggestions/ }).click();
        await expect(writing.first()).toBeVisible();
        await cam.shot("suggestions-arriving");
      });

      await test.step("deal-failed", async () => {
        await cam.release();
        await expect(writing).toHaveCount(0);
        await expect(page.getByText(/nothing was charged/i)).toBeVisible();
        await cam.shot("deal-failed", { expectFailed: [DEAL_API] });
      });

      const detail = await readIdea(u, ref);
      const pick = detail.suggestions.find((s) => s.name === "Maren Voss");
      if (!pick) throw new Error(`${FLOW}: the deal dealt no Maren Voss`);
      const built = await buildAndWait(u, ref, { suggestionRefs: [pick.id] });
      // The ready states are THE portrait done: settled() also accepts a
      // failed one (the failing idea below needs that), and a failed portrait
      // here rendered "The portrait didn't render" as `ready` and dropped the
      // sidebar's "Your latest" card from every later shot (9a, once at
      // desktop). Fail loud, naming the reason, instead of baselining it.
      const portrait = built.sections.portrait;
      if (portrait?.state !== "done") {
        throw new Error(`${FLOW}: the build's portrait ${portrait?.state ?? "missing"} (${portrait?.error ?? "no error"})`);
      }

      let stage: "building" | "painting" | "ready" = "building";
      unrewind = await rewindCast(page, await readIdea(u, ref), ref, () => stage);
      await test.step("building", async () => {
        await page.goto(creatorIdeaCastUrl(ref));
        await cam.settle();
        await expect(page.getByRole("progressbar", { name: "Build progress" })).toBeVisible();
        await cam.shot("building");
      });

      await test.step("painting", async () => {
        stage = "painting";
        await page.reload();
        await cam.settle();
        await expect(page.getByText("Painting the portrait…")).toBeVisible();
        await cam.shot("painting");
      });

      await test.step("ready", async () => {
        stage = "ready";
        await page.reload();
        await cam.settle();
        await expect(page.getByRole("link", { name: /^Start chat/ })).toBeVisible();
        await cam.shot("ready");
      });

      await test.step("ready-expanded", async () => {
        await page.getByRole("button", { name: "read more", exact: true }).click();
        await expect(page.getByRole("button", { name: "collapse", exact: true })).toBeVisible();
        await cam.shot("ready-expanded");
      });

      await test.step("section-failed", async () => {
        const failing = await newIdea(u, FAILING_IDEA);
        const member = await buildAndWait(u, failing, { asWritten: true });
        if (member.sections.portrait?.state !== "failed") throw new Error(`${FLOW}: the portrait did not fail`);
        await page.goto(creatorIdeaCastUrl(failing));
        await cam.settle();
        await expect(page.getByRole("alert").filter({ hasText: "The portrait didn’t render." })).toBeVisible();
        await cam.shot("section-failed");
      });

      const search = page.getByRole("searchbox", { name: "Search ideas" });
      await test.step("shelf-search", async () => {
        await page.goto(creatorIdeasUrl());
        await cam.settle();
        await page.getByRole("button", { name: "Recently opened", exact: true }).click();
        await expect(page).toHaveURL(/[?&]sort=opened/);
        await search.fill("coast");
        await expect(page.getByText(/No ideas match/)).toHaveCount(0);
        await cam.shot("shelf-search");
      });

      await test.step("shelf-no-match", async () => {
        await search.fill("zeppelin");
        await expect(page.getByText(/No ideas match/)).toBeVisible();
        await cam.shot("shelf-no-match");
      });
    } finally {
      await unrewind().catch(() => undefined);
      await cam.release();
      await deleteFlowUser(tag);
    }
  });
});
