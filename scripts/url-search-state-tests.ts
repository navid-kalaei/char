// Proves buildSearchParams (src/lib/url-params.ts): the
// omit-on-default serializer reproduces the exact query strings both filterable
// tables produce — admin-users-table (omit defaults for a clean bookmarkable
// URL) and usage-table (always emit page). Pure; no DB / no React.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/url-search-state-tests.ts

import { buildSearchParams, queryString, withParam } from "../src/lib/url-params.ts";
import {
  EMPTY_USAGE_FILTERS,
  parseUsageUrlState,
  usageApiQuery,
  usageUrlQuery,
  type UsageFilters,
} from "../src/components/usage/usage-filters.ts";

let pass = 0;
let fail = 0;
function eq(name: string, got: string, want: string) {
  if (got === want) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m — got \`${got}\` want \`${want}\``);
  }
}

// ── admin-users-table spec (omit-on-default) ────────────────────────────────
const DEFAULT_PAGE_SIZE = 25;
const DEFAULT_SORT = "joined";
const ADMIN_SPECS = [
  { key: "q" },
  { key: "has", default: false, serialize: () => "chats" },
  { key: "online", default: false, serialize: () => "1" },
  { key: "sort", default: DEFAULT_SORT },
  { key: "dir", default: "desc" },
  { key: "page", default: 1 },
  { key: "size", default: DEFAULT_PAGE_SIZE },
];
const admin = (v: Record<string, unknown>) => buildSearchParams(ADMIN_SPECS, v);

console.log("\nbuildSearchParams — admin (omit-on-default)");
eq(
  "all defaults → empty",
  admin({ q: "", has: false, online: false, sort: DEFAULT_SORT, dir: "desc", page: 1, size: DEFAULT_PAGE_SIZE }),
  "",
);
eq(
  "query only",
  admin({ q: "ada", has: false, online: false, sort: DEFAULT_SORT, dir: "desc", page: 1, size: DEFAULT_PAGE_SIZE }),
  "q=ada",
);
eq(
  "boolean filters emit their predicate value",
  admin({ q: "", has: true, online: true, sort: DEFAULT_SORT, dir: "desc", page: 1, size: DEFAULT_PAGE_SIZE }),
  "has=chats&online=1",
);
eq(
  "non-default sort/dir/page/size",
  admin({ q: "", has: false, online: false, sort: "name", dir: "asc", page: 3, size: 50 }),
  "sort=name&dir=asc&page=3&size=50",
);
eq("page 1 omitted", admin({ page: 1 }), "");
eq("page 2 emitted", admin({ page: 2 }), "page=2");

// ── usage-table: the REAL serializer, not a re-typed spec ────────────────────
// This block used to hand-copy `USAGE_SPECS` out of usage-filters.ts, so adding
// a filter there left the test green while the new param never reached the URL
// (fragility rule 3 — two hand-maintained copies of one list always drift).
// It now imports `usageUrlQuery`/`parseUsageUrlState` and round-trips them, so
// a filter that is not carried through the URL fails HERE.
const usage = (v: Partial<UsageFilters>, page = 1) =>
  usageUrlQuery({ ...EMPTY_USAGE_FILTERS, ...v }, page);

console.log("\nusageUrlQuery — the PAGE url (omit-on-default)");
eq("all defaults → empty query", usage({}), "");
eq(
  "provider + custom range + page",
  usage({ provider: "openai", range: "custom", since: "2026-01-01" }, 2),
  "provider=openai&range=custom&since=2026-01-01&page=2",
);
eq("user only included when present", usage({ q: "gpt", user: "u1" }), "q=gpt&user=u1");
eq(
  "the character/chat filters reach the URL as humane short refs",
  usage({ character: "abcdefghijkm", chat: "nnnnpppqqqrr" }),
  "character=abcdefghijkm&chat=nnnnpppqqqrr",
);
eq(
  "since/until are dropped outside a custom range",
  usage({ range: "7d", since: "2026-01-01", until: "2026-02-01" }),
  "range=7d",
);

// ── the API query the table actually FETCHES — a different serialization ─────
// (limit/offset instead of page, the range preset resolved to an instant, and
// the two mode-exclusive filters gated). Same module, so it cannot drift from
// the page URL above the way the hand-copied spec list did.
const api = (v: Partial<UsageFilters>, page = 1, mode: "user" | "admin" = "user") =>
  usageApiQuery({ ...EMPTY_USAGE_FILTERS, ...v }, page, { mode, pageSize: 50 });

console.log("\nusageApiQuery — the fetched query (limit/offset always emitted)");
eq("all defaults → just the window", api({}), "limit=50&offset=0");
eq("page 3 becomes an offset", api({}, 3), "limit=50&offset=100");
eq(
  "character/chat ride along in user mode",
  api({ character: "abcdefghijkm", chat: "nnnnpppqqqrr" }),
  "character=abcdefghijkm&chat=nnnnpppqqqrr&limit=50&offset=0",
);
eq(
  "🔒 admin mode drops character/chat and keeps user (they are mode-exclusive)",
  api({ user: "u1", character: "abcdefghijkm", chat: "nnnnpppqqqrr" }, 1, "admin"),
  "user=u1&limit=50&offset=0",
);
eq(
  "🔒 user mode drops the admin-only user filter",
  api({ user: "u1" }),
  "limit=50&offset=0",
);
eq(
  "a custom until is pushed to end-of-day (the API's until is exclusive)",
  api({ range: "custom", since: "2026-01-01", until: "2026-02-01" }),
  "since=2026-01-01&until=2026-02-01T23%3A59%3A59.999&limit=50&offset=0",
);
eq(
  "a relative preset resolves to a concrete instant",
  /(^|&)since=\d{4}-/.test(api({ range: "7d" })) ? "resolved" : api({ range: "7d" }),
  "resolved",
);

console.log("\nparseUsageUrlState ⇄ usageUrlQuery round-trip");
{
  // EVERY field, so a filter added to UsageFilters without a parse or a
  // serialize entry fails here rather than silently vanishing from the URL.
  const full: UsageFilters = {
    q: "gpt",
    provider: "openai",
    model: "gpt-5",
    user: "u1",
    character: "abcdefghijkm",
    chat: "nnnnpppqqqrr",
    range: "custom",
    since: "2026-01-01",
    until: "2026-02-01",
  };
  const round = parseUsageUrlState(
    Object.fromEntries(new URLSearchParams(usageUrlQuery(full, 3))),
  );
  for (const key of Object.keys(full) as (keyof UsageFilters)[]) {
    eq(`round-trips ${key}`, String(round.filters[key]), String(full[key]));
  }
  eq("round-trips page", String(round.page), "3");
}
eq("junk range falls back to the default", parseUsageUrlState({ range: "sideways" }).filters.range, "all");
eq("junk page falls back to 1", String(parseUsageUrlState({ page: "-4" }).page), "1");

// ── queryString: the §11.9 canonical-308 policy (carry EVERYTHING) ───────────
console.log("\nqueryString — canonical 308s carry the whole query");
eq("no params → no suffix", queryString({}), "");
eq("undefined values are skipped", queryString({ tab: undefined }), "");
eq("one param", queryString({ stories: "new" }), "?stories=new");
eq(
  "every param, not a hand-listed subset",
  queryString({ stories: "new", comments: "new", highlights: "viewed", tab: "images" }),
  "?stories=new&comments=new&highlights=viewed&tab=images",
);
eq("repeated params survive", queryString({ tag: ["a", "b"] }), "?tag=a&tag=b");
eq("values are encoded", queryString({ q: "a b&c" }), "?q=a+b%26c");

// ── withParam: set/replace/drop ONE param on a path that may carry a query ───
console.log("\nwithParam — one param, any base");
eq("adds to a bare path", withParam("/c/abc", "stories", "new"), "/c/abc?stories=new");
eq("appends to an existing query", withParam("/c/abc?comments=new", "stories", "new"), "/c/abc?comments=new&stories=new");
eq("replaces its own value", withParam("/c/abc?stories=top", "stories", "new"), "/c/abc?stories=new");
eq("null drops it", withParam("/c/abc?stories=new&comments=new", "stories", null), "/c/abc?comments=new");
eq("dropping the last param drops the ?", withParam("/c/abc?stories=new", "stories", null), "/c/abc");
eq("empty string drops it too", withParam("/c/abc?stories=new", "stories", ""), "/c/abc");
eq("a #fragment stays last", withParam("/c/abc#gallery", "stories", "new"), "/c/abc?stories=new#gallery");
eq(
  "query + fragment together",
  withParam("/c/abc?comments=new#comments", "stories", "new"),
  "/c/abc?comments=new&stories=new#comments",
);
eq("values are encoded", withParam("/t/scifi", "q", "a b"), "/t/scifi?q=a+b");

console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${pass} passed, ${fail} failed\x1b[0m\n`);
process.exit(fail === 0 ? 0 : 1);
