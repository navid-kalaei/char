// Proves buildSearchParams (src/lib/hooks/use-url-search-state.ts): the
// omit-on-default serializer reproduces the exact query strings both filterable
// tables produce — admin-users-table (omit defaults for a clean bookmarkable
// URL) and usage-table (always emit page). Pure; no DB / no React.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/url-search-state-tests.ts

import { buildSearchParams } from "../src/lib/hooks/use-url-search-state.ts";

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
  { key: "chats", default: false, serialize: () => "1" },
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
  admin({ q: "", chats: false, online: false, sort: DEFAULT_SORT, dir: "desc", page: 1, size: DEFAULT_PAGE_SIZE }),
  "",
);
eq(
  "query only",
  admin({ q: "ada", chats: false, online: false, sort: DEFAULT_SORT, dir: "desc", page: 1, size: DEFAULT_PAGE_SIZE }),
  "q=ada",
);
eq(
  "boolean filters emit as 1",
  admin({ q: "", chats: true, online: true, sort: DEFAULT_SORT, dir: "desc", page: 1, size: DEFAULT_PAGE_SIZE }),
  "chats=1&online=1",
);
eq(
  "non-default sort/dir/page/size",
  admin({ q: "", chats: false, online: false, sort: "name", dir: "asc", page: 3, size: 50 }),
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
  { key: "from" },
  { key: "to" },
  { key: "page" },
];
const usage = (v: Record<string, unknown>) => buildSearchParams(USAGE_SPECS, v);

console.log("\nbuildSearchParams — usage (page always emitted)");
eq(
  "empty filters still send page=1",
  usage({ q: "", provider: "", model: "", user: "", from: "", to: "", page: 1 }),
  "page=1",
);
eq(
  "provider + range + page",
  usage({ q: "", provider: "openai", model: "", user: "", from: "2026-01-01T00:00:00.000Z", to: "", page: 2 }),
  "provider=openai&from=2026-01-01T00%3A00%3A00.000Z&page=2",
);
eq(
  "user only included when present",
  usage({ q: "gpt", provider: "", model: "", user: "u1", from: "", to: "", page: 1 }),
  "q=gpt&user=u1&page=1",
);

console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${pass} passed, ${fail} failed\x1b[0m\n`);
process.exit(fail === 0 ? 0 : 1);
