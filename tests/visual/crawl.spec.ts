// Phase 1 — the crawl (docs/testing/visual-regression.md §2, §4.4): every row
// of crawl.urls.ts, in each of its auth states, at the project's viewport, as a
// PNG under .visual/crawl/. No assertions against baselines; a capture fails
// only when the page cannot be captured as itself (redirect, 4xx/5xx, never
// quiet). rich's /inbox is NOT here — inbox-last.spec.ts runs it after
// everything else.
//
//   npm run test:visual:crawl                                 # everything
//   npm run test:visual:crawl -- --grep "rich chat" --no-deps # a page, a state
//   npm run test:visual:crawl -- --project=phone              # one viewport

import { CRAWL, STATES } from "./crawl.urls.ts";
import { capture, test, viewportOf } from "./capture.ts";
import { authFile } from "./paths.ts";

for (const state of STATES) {
  test.describe(state, () => {
    test.use({ storageState: authFile(state) });
    for (const row of CRAWL.filter((r) => r.states.includes(state))) {
      test(`${state} ${row.name}`, async ({ page }, testInfo) => {
        await capture(page, { state, row, viewport: viewportOf(testInfo) });
      });
    }
  });
}
