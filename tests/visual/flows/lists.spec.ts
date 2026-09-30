// Flow: lists (prompt 8). The client- and URL-state of the four list pages —
// /chats' tabs, sort, "Active" window and search; the /s toolbar's q, sort and
// time; /characters' sort chips; /ideas' sort — which a page-load crawl only
// sees through the URLs it loads, captured through the crawl's harness
// (capture.ts: flowCamera) into .visual/flows/lists/<state>--<viewport>.png.
//
//   npm run test:visual:crawl -- --grep lists.spec --no-deps
//
// State inventory — state → how it is forced. Each state is its own test: it
// loads the URL the previous state left (the view state IS the URL) and makes
// the one interaction that state is about. A fresh page per state keeps touch
// emulation on for the machine checks, which a full-page shot drops for the
// rest of its test (H-21).
//
// | state              | loads                          | forced by |
// | ------------------ | ------------------------------ | --------- |
// | chats-drafts       | /chats (rich)                  | a click on the Drafts tab → ?view=drafts (replaceState) |
// | chats-archived     | /chats?view=drafts             | a click on the Archived tab → ?view=archived (rich has none: "Nothing archived.") |
// | chats-sort         | /chats?view=archived           | the Conversations tab, then Sort → "Most messages" → ?sort=messages |
// | chats-time         | /chats?sort=messages           | Active → "Past week" → &time=week: "1 of 2 · Clear filters" (the window is measured from the display clock) |
// | chats-no-match     | /chats?sort=messages&time=week | "Clear filters", then a search for a word no chat holds → "No chats match “…”." (the text stays out of the URL, asserted) |
// | stories-sort       | /s (rich)                      | Sort → "Most viewed" → ?sort=viewed (a router.replace: the server re-queries) |
// | stories-time-empty | /s?sort=viewed                 | Published → "Past 24 hours": the one story is 48 h older than the display clock → "No stories in that time range." |
// | stories-search     | /s?sort=viewed&time=day        | Published → "Past month", then the story's title words + Enter → &q= |
// | stories-no-match   | /s?sort=viewed&time=month&q=…  | a search for a word no story holds + Enter |
// | characters-chatted | /characters (rich)             | a click on the "Last chatted" chip (a link: a soft navigation) → ?sort=chatted |
// | characters-az      | /characters?sort=chatted       | a click on the "A–Z" chip → ?sort=az |
// | ideas-opened       | /ideas (rich)                  | Sort → "Recently opened" → ?sort=opened (replaceState) |
// | ideas-cast         | /ideas?sort=opened             | Sort → "Biggest cast" → ?sort=cast |
//
// Nothing here writes: every state runs on the persistent visual-rich fixture
// READ-ONLY. The chats and ideas lists arrange rows they already hold; /s and
// /characters re-render from GETs. No flow user, no money.

import type { Page } from "@playwright/test";

import { CHARACTERS_PATH, CHATS_PATH, creatorIdeasUrl } from "../../../src/lib/app-urls.ts";
import { STORY_INDEX_SORT_LABELS } from "../../../src/lib/community/types.ts";
import { STORIES_PATH, storiesIndexUrl } from "../../../src/lib/community/urls.ts";
import { expect, flowCamera, test, viewportOf } from "../capture.ts";
import { authFile } from "../paths.ts";

const FLOW = "lists";
/** A cold `next dev` compiles each list page on its first hit. */
const FLOW_TIMEOUT_MS = 180_000;

/** A word no fixture chat, story or character holds. */
const NO_MATCH = "quokka";
/** Words from the one published story's title. */
const STORY_WORDS = "blank quarter";

/** A toolbar select, by its analytics hook: its accessible name also carries
 *  the selected option ("Sort Recent activity"). */
const select = (page: Page, attr: string) => page.locator(`select[data-attr="${attr}"]`);
const tab = (page: Page, name: RegExp) => page.getByRole("tab", { name });
const storySearch = (page: Page) => page.getByRole("searchbox", { name: "Search stories" });

async function searchStories(page: Page, words: string): Promise<void> {
  await storySearch(page).fill(words);
  await storySearch(page).press("Enter");
  await expect(page).toHaveURL(new RegExp(`\\?q=${words.replace(" ", "\\+")}&`));
  // The inputs are re-keyed by the server's value: this is the new render.
  await expect(storySearch(page)).toHaveValue(words);
}

const STATES: ReadonlyArray<{ state: string; path: string; drive: (page: Page) => Promise<void> }> = [
  {
    state: "chats-drafts",
    path: CHATS_PATH,
    drive: async (page) => {
      await tab(page, /^Drafts/).click();
      await expect(page).toHaveURL(/\?view=drafts$/);
    },
  },
  {
    state: "chats-archived",
    path: `${CHATS_PATH}?view=drafts`,
    drive: async (page) => {
      await tab(page, /^Archived/).click();
      await expect(page).toHaveURL(/\?view=archived$/);
      await expect(page.getByText("Nothing archived.")).toBeVisible();
    },
  },
  {
    state: "chats-sort",
    path: `${CHATS_PATH}?view=archived`,
    drive: async (page) => {
      await tab(page, /^Conversations/).click();
      await select(page, "chats:sort").selectOption("messages");
      await expect(page).toHaveURL(/\?sort=messages$/);
    },
  },
  {
    state: "chats-time",
    path: `${CHATS_PATH}?sort=messages`,
    drive: async (page) => {
      await select(page, "chats:timeframe").selectOption("week");
      await expect(page).toHaveURL(/\?sort=messages&time=week$/);
      await expect(page.getByRole("button", { name: "Clear filters" })).toBeVisible();
    },
  },
  {
    state: "chats-no-match",
    path: `${CHATS_PATH}?sort=messages&time=week`,
    drive: async (page) => {
      await page.getByRole("button", { name: "Clear filters" }).click();
      await page.getByRole("searchbox", { name: "Search chats" }).fill(NO_MATCH);
      await expect(page.getByText(`No chats match “${NO_MATCH}”.`)).toBeVisible();
      // The search text is the user's own words: never in the URL.
      await expect(page).toHaveURL(/\?sort=messages$/);
    },
  },
  {
    state: "stories-sort",
    path: STORIES_PATH,
    drive: async (page) => {
      await select(page, "stories:sort").selectOption({ label: STORY_INDEX_SORT_LABELS.viewed });
      await expect(page).toHaveURL(/\?sort=viewed$/);
    },
  },
  {
    state: "stories-time-empty",
    path: storiesIndexUrl({ sort: "viewed" }),
    drive: async (page) => {
      await select(page, "stories:timeframe").selectOption("day");
      await expect(page).toHaveURL(/\?sort=viewed&time=day$/);
      await expect(page.getByText("No stories in that time range.")).toBeVisible();
    },
  },
  {
    state: "stories-search",
    path: storiesIndexUrl({ sort: "viewed", time: "day" }),
    drive: async (page) => {
      await select(page, "stories:timeframe").selectOption("month");
      await expect(page).toHaveURL(/\?sort=viewed&time=month$/);
      await searchStories(page, STORY_WORDS);
    },
  },
  {
    state: "stories-no-match",
    path: storiesIndexUrl({ q: STORY_WORDS, sort: "viewed", time: "month" }),
    drive: async (page) => {
      await expect(storySearch(page)).toHaveValue(STORY_WORDS);
      await searchStories(page, NO_MATCH);
    },
  },
  ...(
    [
      ["characters-chatted", CHARACTERS_PATH, "Last chatted", "chatted"],
      ["characters-az", `${CHARACTERS_PATH}?sort=chatted`, "A–Z", "az"],
    ] as const
  ).map(([state, path, name, sort]) => ({
    state,
    path,
    drive: async (page: Page) => {
      await page.getByRole("link", { name, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`\\?sort=${sort}$`));
    },
  })),
  ...(
    [
      ["ideas-opened", creatorIdeasUrl(), "opened"],
      ["ideas-cast", `${creatorIdeasUrl()}?sort=opened`, "cast"],
    ] as const
  ).map(([state, path, sort]) => ({
    state,
    path,
    drive: async (page: Page) => {
      await select(page, "ideas:sort").selectOption(sort);
      await expect(page).toHaveURL(new RegExp(`\\?sort=${sort}$`));
    },
  })),
];

test.describe(FLOW, () => {
  test.setTimeout(FLOW_TIMEOUT_MS);
  // A stuck action fails the step instead of eating the whole flow timeout.
  test.use({ actionTimeout: 30_000, storageState: authFile("rich") });

  for (const { state, path, drive } of STATES) {
    test(`${FLOW} ${state}`, async ({ page }, testInfo) => {
      const cam = flowCamera(page, FLOW, viewportOf(testInfo));
      try {
        await test.step(state, async () => {
          await page.goto(path);
          await cam.settle();
          await drive(page);
          await cam.shot(state);
        });
      } finally {
        await cam.release();
      }
    });
  }
});
