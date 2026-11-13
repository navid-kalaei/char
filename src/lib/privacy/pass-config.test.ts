// Drift guard (CLAUDE.md hygiene rule 3): the Privacy Pass price and period are
// declared ONCE, in pass-config.ts. A bare copy anywhere else in src/ (UI copy
// included — "$5.99" must be formatted from PRIVACY_PASS_PRICE_MICRO) fails here.

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  PASS_GRACE_DAYS,
  PASS_GRACE_MS,
  PASS_PERIOD_DAYS,
  PASS_PERIOD_MS,
  PASS_RENEWAL_WARNING_DAYS,
  PRIVACY_PASS_PRICE_MICRO,
} from "@/lib/privacy/pass-config";

const HOME = "src/lib/privacy/pass-config.ts";

// Whole-file patterns: the price is distinctive enough to match anywhere.
const FORBIDDEN: Array<[string, RegExp]> = [
  ["the price in µUSD", /\b5_?990_?000\b/],
  ["the price in dollars", /\$?\b5\.99\b/],
];
// Per-LINE patterns, only on a line that also talks about the pass — a bare
// "30 days" or "5 * DAY" is too common to ban outright.
const PASS_LINE = /pass|private|grace/i;
const FORBIDDEN_ON_PASS_LINE: Array<[string, RegExp]> = [
  ["a 30-day period", /\b30\s*(?:\*\s*(?:DAY_MS|86_?400_?000|24\b)|-?\s*days?\b)/i],
  ["a 5-day grace", /\b5\s*(?:\*\s*(?:DAY_MS|86_?400_?000|24\b)|-?\s*days?\b)/i],
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

describe("Privacy Pass constants", () => {
  it("hold the decided values", () => {
    expect(PRIVACY_PASS_PRICE_MICRO).toBe(5_990_000);
    expect(PASS_PERIOD_DAYS).toBe(30);
    expect(PASS_GRACE_DAYS).toBe(5);
    expect(PASS_RENEWAL_WARNING_DAYS).toBe(3);
    expect(PASS_PERIOD_MS).toBe(PASS_PERIOD_DAYS * DAY_MS);
    expect(PASS_GRACE_MS).toBe(PASS_GRACE_DAYS * DAY_MS);
  });

  it("are not re-typed anywhere else in src/", () => {
    const hits: string[] = [];
    for (const file of walk("src")) {
      if (file === HOME) continue;
      const text = readFileSync(file, "utf8");
      for (const [what, re] of FORBIDDEN) {
        if (re.test(text)) hits.push(`${file}: ${what} (${re})`);
      }
      // Code only — a comment may describe the product ("a 30-day pass").
      text.split("\n").forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, "").replace(/^\s*\*.*$/, "");
        if (!PASS_LINE.test(code)) return;
        for (const [what, re] of FORBIDDEN_ON_PASS_LINE) {
          if (re.test(code)) hits.push(`${file}:${i + 1}: ${what} (${re})`);
        }
      });
    }
    expect(hits).toEqual([]);
  });
});
