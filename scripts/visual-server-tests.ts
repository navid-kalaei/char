// Pins the guards around scripts/lib/visual-server.ts:
//  1. visualDatabaseUrl() must REFUSE the dev database, however it is spelled —
//     the one guard that protects the user's data.
//  2. check:env refuses every visual-program seam in a prod env file
//     (CHAR_FAKE_NOW, CHAR_VISUAL_SERVER, CHAR_BLOB_DIR), and passes without them.
//  3. The helper pins the display clock to the program's one instant.
// No database, no server; check-env runs on a temp file.
//
//   npm run test:visual-server

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { isFilteredRun, titleFilter } from "../tests/visual/global-setup.ts";
import { VIEWPORTS, activeViewports } from "../tests/visual/playwright.config.ts";
import { VISUAL_DISPLAY_NOW, browserMemoryGiB, visualDatabaseUrl, visualEnv } from "./lib/visual-server.ts";

const DEV = "postgresql://char:pw@127.0.0.1:55432/char";
let n = 0;
const refuses = (visual: string | undefined, dev: string | undefined, why: string): void => {
  assert.throws(() => visualDatabaseUrl({ visualUrl: visual, devUrl: dev }), /refusing the dev database/, why);
  n++;
};
const allows = (visual: string | undefined, dev: string | undefined, expected: string): void => {
  assert.equal(visualDatabaseUrl({ visualUrl: visual, devUrl: dev }), expected);
  n++;
};

// Derived from the dev URL: same server, the program's own database.
allows(undefined, DEV, "postgresql://char:pw@127.0.0.1:55432/char_visual");
allows("", DEV, "postgresql://char:pw@127.0.0.1:55432/char_visual");
// CI: no .env.local, an explicit URL.
allows("postgresql://u:p@db:5432/char_visual", undefined, "postgresql://u:p@db:5432/char_visual");
// Another database, or the same name on another server, is fine.
allows("postgresql://char:pw@127.0.0.1:55432/other", DEV, "postgresql://char:pw@127.0.0.1:55432/other");
allows("postgresql://char:pw@127.0.0.1:55433/char", DEV, "postgresql://char:pw@127.0.0.1:55433/char");

// The dev database, however it is spelled: verbatim, loopback alias, other
// credentials, query string.
refuses(DEV, DEV, "verbatim");
refuses("postgresql://char:pw@localhost:55432/char", DEV, "localhost alias");
refuses("postgres://someone:else@[::1]:55432/char?sslmode=disable", DEV, "::1 + other creds + query");
refuses("postgresql://x@localhost/char", "postgresql://y@127.0.0.1:5432/char", "default port");

// No way to derive a URL at all.
assert.throws(() => visualDatabaseUrl({ visualUrl: undefined, devUrl: undefined }), /set VISUAL_DATABASE_URL/);
n++;

// ── check:env refuses the seams in a prod env file ───────────────────────────
const dir = mkdtempSync(path.join(tmpdir(), "visual-check-env-"));
const checkEnv = (body: string): string => {
  const file = path.join(dir, ".env.production");
  writeFileSync(file, body);
  const r = spawnSync(process.execPath, ["scripts/check-env.mjs", file], { encoding: "utf8" });
  return `${r.stdout}${r.stderr}`;
};
try {
  const SEAMS = { CHAR_FAKE_NOW: VISUAL_DISPLAY_NOW, CHAR_VISUAL_SERVER: "1", CHAR_BLOB_DIR: "/tmp/blobs" };
  for (const [name, value] of Object.entries(SEAMS)) {
    const out = checkEnv(`${name}=${value}\n`);
    assert.match(out, new RegExp(`✗ ${name} is set — dev/test-only .*NEVER be set in production`), `${name} refused`);
    n++;
  }
  const clean = checkEnv("CHAR_ENV=production\n");
  for (const name of Object.keys(SEAMS)) {
    assert.match(clean, new RegExp(`✓ ${name} not set \\(correct for prod\\)`), `${name} absent → OK`);
    n++;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// ── The helper pins the display clock to the one instant (D4) ────────────────
assert.equal(VISUAL_DISPLAY_NOW, "2026-09-15T12:00:00Z");
// CI has no .env.local to derive the DB URL from; any non-dev URL will do here.
process.env.VISUAL_DATABASE_URL ||= "postgresql://ci@localhost:5432/char_visual";
assert.equal(visualEnv().CHAR_FAKE_NOW, VISUAL_DISPLAY_NOW);
n += 2;

// ── A --grep crawl warms only what it captures ───────────────────────────────
const t = (state: string, row: string): string => `crawl.spec.ts ${state} ${state} ${row}`;
const all = titleFilter([]);
assert.ok(all(t("admin", "admin-users")), "no filter warms everything");
const some = titleFilter(["--grep", " (discover|usage)$", "--no-deps"]);
assert.ok(some(t("guest", "discover")) && some(t("rich", "usage")), "matches warm");
assert.ok(!some(t("rich", "discover-sort")) && !some(t("rich", "usage-7d")), "anchored non-matches don't");
assert.ok(titleFilter(["--grep=guest ", "--no-deps"])(t("guest", "terms")), "--grep=… form");
assert.ok(!titleFilter(["-g", "guest ", "--grep-invert", "terms", "--no-deps"])(t("guest", "terms")), "--grep-invert wins");
assert.ok(titleFilter(["--grep", "/RICH CHAT/i", "--no-deps"])(t("rich", "chat")), "/…/flags literal");
assert.ok(titleFilter(["--grep", "rich "])(t("admin", "admin-users")), "without --no-deps (H-7) everything warms");
n += 7;

// ── The gate sizes the browser container by worker count (9a, §6.1) ─────────
assert.equal(browserMemoryGiB(1), 3, "one worker keeps the measured 3 GiB");
assert.equal(browserMemoryGiB(4), 6, "one GiB per extra worker");
assert.equal(browserMemoryGiB(0), 3, "never below one worker's cap");
n += 3;

// ── CI's shard seam: VISUAL_VIEWPORTS narrows the projects, never VIEWPORTS (9b, §6.3)
assert.equal(VIEWPORTS.length, 5, "the §1 five");
assert.deepEqual(activeViewports(undefined), VIEWPORTS, "unset → all");
assert.deepEqual(activeViewports(" "), VIEWPORTS, "blank → all");
assert.deepEqual(activeViewports("phone-sm").map((v) => v.name), ["phone-sm"], "one shard");
assert.deepEqual(activeViewports("desktop, phone").map((v) => v.name), ["phone", "desktop"], "VIEWPORTS order, spaces tolerated");
assert.throws(() => activeViewports("nope"), /names no viewport/, "a typo must not pass as zero tests");
assert.ok(isFilteredRun([], "phone"), "a shard never rotates crawl-prev");
assert.ok(!isFilteredRun([], undefined) && !isFilteredRun([], " "), "unset/blank: an unfiltered run");
assert.ok(isFilteredRun(["--grep", "x"], undefined), "a CLI filter still counts");
n += 9;

console.log(`✓ visual-server: ${n} database-URL, check-env, display-clock, warm-filter, container-memory and viewport-shard checks pass`);
