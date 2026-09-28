// Static guard: every page the app has is either crawled by the visual
// crawl or deliberately excluded — so a new page gets a crawl row (or a stated
// reason not to) in the same change (docs/testing/visual-regression.md §4.4.2).
//
//   npm run test:visual-crawl-guard     (part of test:guards)
//
// It walks src/app/**/page.{tsx,ts,jsx,js,mdx} and fails when a page appears in
// neither CRAWL/INBOX_LAST nor EXCLUDED in tests/visual/crawl.urls.ts, or when
// that file names a page that no longer exists. It reads crawl.urls.ts as TEXT
// (every `"…page.tsx"` literal — the `page:` field and rowsOf()'s argument):
// importing it would need the seed's .visual/fixtures.json, which a fresh
// checkout or CI does not have.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const APP = path.join(ROOT, "src", "app");
const URLS = path.join(ROOT, "tests", "visual", "crawl.urls.ts");

const pages = readdirSync(APP, { recursive: true })
  .map((f) => String(f).split(path.sep).join("/"))
  .filter((f) => /(^|\/)page\.(tsx|ts|jsx|js|mdx)$/.test(f));
const listed = new Set([...readFileSync(URLS, "utf8").matchAll(/"([^"\n]*page\.(?:tsx|ts|jsx|js|mdx))"/g)].map((m) => m[1]));

const missing = pages.filter((p) => !listed.has(p));
const stale = [...listed].filter((p) => !pages.includes(p));

assert.ok(pages.length > 0, "found no page files under src/app — is the walk broken?");
assert.deepEqual(
  missing,
  [],
  `pages neither crawled nor excluded — add a row to CRAWL (or an EXCLUDED entry with a reason) in tests/visual/crawl.urls.ts:\n  ${missing.join("\n  ")}`,
);
assert.deepEqual(stale, [], `tests/visual/crawl.urls.ts names pages that no longer exist:\n  ${stale.join("\n  ")}`);
console.log(`visual-crawl-guard: all ${pages.length} pages are crawled or excluded`);
