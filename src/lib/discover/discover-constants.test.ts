import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DISCOVER_PRIVACY_MIN_USERS,
  DISCOVER_REVALIDATE_SEC,
} from "@/lib/discover/discover-constants";

// ── Single-source drift guards (fragility sweep 2026-07-19 #6/#10/#13) ───────
// These pin the extraction, not just today's values: the bare literals used to
// be re-typed per module with comments claiming they "match the others", which
// is exactly how the k-anonymity floor or the usage_event wire string drifts.
// File-content checks (not imports) because the query modules pull in the db
// client, which this jsdom harness must not load.

const SRC = join(__dirname, "..", "..");
const read = (rel: string): string => readFileSync(join(SRC, rel), "utf8");
/** Drop `//` and block-comment lines so prose mentioning a literal can't trip
 * the guard — only code counts. */
const codeOnly = (source: string): string =>
  source
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line.trim()))
    .join("\n");

// Every module that filters usage_event by kind in raw SQL.
const KIND_SQL_FILES = [
  "lib/discover/discover-trending.ts",
  "lib/discover/discover-popularity.ts",
  "lib/discover/discover-engaging.ts",
  "lib/analytics/admin-analytics.ts",
];

describe("usage_event kind = 'chat' single-sourcing (#6)", () => {
  it("usage-log.ts pins USAGE_KIND_CHAT to the union member", () => {
    expect(read("lib/billing/usage-log.ts")).toContain(
      'export const USAGE_KIND_CHAT = "chat" satisfies UsageEvent["kind"]'
    );
  });

  for (const file of KIND_SQL_FILES) {
    it(`${file} interpolates the constant, never the bare literal`, () => {
      const code = codeOnly(read(file));
      // A reappearing `kind = 'chat'` would silently empty the Discover
      // shelves / zero admin turn counts if the union member is ever renamed.
      expect(code).not.toMatch(/kind\s*=\s*'chat'/);
      expect(code).toContain("${USAGE_KIND_CHAT}");
    });
  }
});

describe("k-anonymity privacy floor (#10)", () => {
  it("is the value the shelves were shipped with", () => {
    expect(DISCOVER_PRIVACY_MIN_USERS).toBe(3);
  });

  for (const file of ["lib/discover/discover-segments.ts", "lib/discover/discover-engaging.ts"]) {
    it(`${file} imports the shared floor instead of declaring its own`, () => {
      const code = codeOnly(read(file));
      expect(code).not.toMatch(/MIN_USERS\s*=\s*\d/);
      expect(code).toContain("${DISCOVER_PRIVACY_MIN_USERS}");
    });
  }

  it("trending keeps its DELIBERATELY different velocity noise floor", () => {
    // MIN_RECENT_USERS = 2 is a trend noise floor, not the privacy floor — a
    // well-meant "unification" of it into DISCOVER_PRIVACY_MIN_USERS should fail
    // here and be reconsidered.
    expect(codeOnly(read("lib/discover/discover-trending.ts"))).toMatch(
      /MIN_RECENT_USERS\s*=\s*2/
    );
  });
});

describe("shared revalidate window (#13)", () => {
  it("is the value the shelves were shipped with", () => {
    expect(DISCOVER_REVALIDATE_SEC).toBe(300);
  });

  for (const file of [
    "lib/discover/discover-trending.ts",
    "lib/discover/discover-popularity.ts",
    "lib/discover/discover-engaging.ts",
    "lib/discover/discover-segments.ts",
    "lib/characters/public-library.ts",
  ]) {
    it(`${file} uses DISCOVER_REVALIDATE_SEC, not a numeric literal`, () => {
      const code = codeOnly(read(file));
      expect(code).not.toMatch(/revalidate:\s*\d/);
      expect(code).toContain("DISCOVER_REVALIDATE_SEC");
    });
  }
});
