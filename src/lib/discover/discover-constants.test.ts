import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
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

/** Every .ts/.tsx under src/, as paths relative to SRC (the form `read` takes). */
function walkSrc(dir = SRC): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkSrc(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(relative(SRC, full));
  }
  return out;
}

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

  // #21: the guard above only ever looked at the RAW-SQL form, so the
  // query-builder spelling survived the sweep meant to catch it. The FIRST fix
  // for that was itself scoped to one file (usage-log.ts) — and promptly missed a
  // third site in admin-analytics.ts. Third time: scan ALL of src, like the µUSD
  // guard below. A file list can only catch what someone remembered to list.
  it("no bare query-builder kind literal anywhere in src (#21)", () => {
    const offenders = walkSrc().filter(
      (f) => !f.endsWith(".test.ts") && /eq\(\s*usageEvent\.kind\s*,\s*["']chat["']\s*\)/.test(codeOnly(read(f)))
    );
    expect(offenders, `use USAGE_KIND_CHAT in: ${offenders.join(", ")}`).toEqual([]);
  });

  it("the query-builder sites that exist use the constant", () => {
    // Non-vacuity: if a refactor removes every `eq(usageEvent.kind, …)` call the
    // scan above passes trivially, so assert the real call sites are still there.
    const users = walkSrc().filter(
      (f) => !f.endsWith(".test.ts") && /eq\(usageEvent\.kind, USAGE_KIND_CHAT\)/.test(codeOnly(read(f)))
    );
    expect(users.length).toBeGreaterThanOrEqual(2);
  });
});

// ── µUSD → USD single-sourcing (#21) ─────────────────────────────────────────
// `1_000_000` means THREE unrelated things in this codebase and only one of them
// is MICRO_PER_USD:
//   1. micro-dollars per dollar      → must import MICRO_PER_USD
//   2. per-MILLION-TOKEN price math  → usage-pricing.ts, unrelated to currency
//   3. count formatting ("1.2M")     → display sugar, unrelated to money
// A blanket replace would be a worse bug than the drift, so this scans every
// division by the literal and requires each one to be a KNOWN non-currency use.
// Anything new fails until it either imports the constant or is added here with
// a reason — which is the part the file-list-based #6 guard was missing, and why
// two display paths drifted unnoticed.
const MICRO_DIVISION_ALLOWLIST: Record<string, string> = {
  "lib/billing/usage-pricing.ts": "per-MILLION-TOKEN pricing math, not a currency conversion",
  // The two admin formatters used to be listed here as well — they were
  // character-identical, so slice 8 folded both (and its own OG stat line) into
  // ONE `compactCount` in lib/utils.ts rather than adding a third copy.
  "lib/utils.ts": "compactCount: count formatting — renders 1_200_000 as '1.2M'",
};

describe("µUSD→USD conversions single-source MICRO_PER_USD (#21)", () => {
  it("MICRO_PER_USD is the one definition", () => {
    expect(read("lib/billing/usage-pricing.ts")).toContain("export const MICRO_PER_USD = 1_000_000");
  });

  it("no unaccounted division by the bare literal anywhere in src", () => {
    const offenders: string[] = [];
    for (const file of walkSrc()) {
      if (file.endsWith(".test.ts") || file.endsWith(".test.tsx")) continue;
      const code = codeOnly(read(file));
      if (!/\/\s*1_?000_?000/.test(code)) continue;
      if (!(file in MICRO_DIVISION_ALLOWLIST)) offenders.push(file);
    }
    expect(offenders, `divide by MICRO_PER_USD, or allowlist with a reason: ${offenders.join(", ")}`).toEqual([]);
  });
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
    "lib/discover/discover-stories.ts",
    "lib/characters/public-library.ts",
  ]) {
    it(`${file} uses DISCOVER_REVALIDATE_SEC, not a numeric literal`, () => {
      const code = codeOnly(read(file));
      expect(code).not.toMatch(/revalidate:\s*\d/);
      expect(code).toContain("DISCOVER_REVALIDATE_SEC");
    });
  }
});
