// rich's /inbox, captured after EVERY other capture (the `<viewport>:last`
// projects depend on all five viewport projects). The page calls markAllRead()
// in its own render, which zeroes the bell badge everywhere after it (§2).
//
// It converges on the READ state at every viewport: the first render marks the
// rows read and RefreshBadge re-renders it (router.refresh) with nothing
// unread; a later render starts read. So every capture waits for the "N new"
// chip to be gone.

import { INBOX_LAST } from "./crawl.urls.ts";
import { capture, expect, test, viewportOf } from "./capture.ts";
import { authFile } from "./paths.ts";

test.use({ storageState: authFile("rich") });

test(`rich ${INBOX_LAST.name}`, async ({ page }, testInfo) => {
  await capture(page, {
    state: "rich",
    row: INBOX_LAST,
    viewport: viewportOf(testInfo),
    settle: async (p) => {
      await expect(p.getByText(/^\d+ new$/)).toHaveCount(0);
    },
  });
});
