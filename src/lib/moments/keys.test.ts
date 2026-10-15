import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { ASK_MAX_SHOWS, ASK_RESHOW_DAYS, MOMENT_KEYS, MomentActionBodySchema, MomentsResponseSchema } from "./keys";

// Drift guard (the shape of lib/achievements/keys.test.ts): a moment key is
// spelled in keys.ts and, typed against the union, as the first argument of a
// `stampMoment("…", …)` call — nowhere else. The server's value gate and the
// client's requester are maps keyed by the union (unquoted property names), so
// a key that is added without them is a compile error, not a silent no-show.

const SRC = path.resolve(__dirname, "../..");
const MODULE = path.join(SRC, "lib/moments/keys.ts");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(p) && !/\.test\.tsx?$/.test(p)) out.push(p);
  }
  return out;
}

const KEY_LITERAL = new RegExp(`["'](${MOMENT_KEYS.join("|")})["']`);
const STAMP_CALL = /stampMoment\([^)]*\)/g;

describe("moment keys — one closed set", () => {
  it("keeps the approved ask policy (reshow after 7 days, at most 2 shows)", () => {
    expect(ASK_RESHOW_DAYS).toBe(7);
    expect(ASK_MAX_SHOWS).toBe(2);
  });

  it("the action body rejects an unknown action and the response rejects an unknown key", () => {
    expect(MomentActionBodySchema.safeParse({ action: "seen" }).success).toBe(false);
    expect(MomentActionBodySchema.safeParse({ action: "shown" }).success).toBe(true);
    expect(MomentsResponseSchema.safeParse({ achievements: [], asks: [{ key: "nope" }] }).success).toBe(false);
    expect(MomentsResponseSchema.safeParse({ achievements: [], asks: [{ key: MOMENT_KEYS[0] }] }).success).toBe(true);
  });

  it("no file under src/ but keys.ts spells a key outside a stampMoment(…) call", () => {
    const offenders = walk(SRC)
      .filter((p) => p !== MODULE)
      .filter((p) => KEY_LITERAL.test(readFileSync(p, "utf8").replace(STAMP_CALL, "")))
      .map((p) => path.relative(SRC, p));
    expect(offenders, "key a map by MomentKey or import MOMENT_KEYS from lib/moments/keys instead").toEqual([]);
  });
});
