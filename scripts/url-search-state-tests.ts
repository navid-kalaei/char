// Proves buildSearchParams (src/lib/url-params.ts): the
// omit-on-default serializer reproduces the exact query strings both filterable
// tables produce — admin-users-table (omit defaults for a clean bookmarkable
// URL) and usage-table (always emit page). Pure; no DB / no React.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/url-search-state-tests.ts

import { buildSearchParams, queryString, withParam } from "../src/lib/url-params.ts";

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

// ── usage-table spec (page has no default → always emitted) ──────────────────
const USAGE_SPECS = [
  { key: "q" },
  { key: "provider" },
  { key: "model" },
  { key: "user" },
  { key: "since" },
  { key: "until" },
  { key: "page" },
];
const usage = (v: Record<string, unknown>) => buildSearchParams(USAGE_SPECS, v);

console.log("\nbuildSearchParams — usage (page always emitted)");
eq(
  "empty filters still send page=1",
  usage({ q: "", provider: "", model: "", user: "", since: "", until: "", page: 1 }),
  "page=1",
);
eq(
  "provider + range + page",
  usage({ q: "", provider: "openai", model: "", user: "", since: "2026-01-01T00:00:00.000Z", until: "", page: 2 }),
  "provider=openai&since=2026-01-01T00%3A00%3A00.000Z&page=2",
);
eq(
  "user only included when present",
  usage({ q: "gpt", provider: "", model: "", user: "u1", since: "", until: "", page: 1 }),
  "q=gpt&user=u1&page=1",
);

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
