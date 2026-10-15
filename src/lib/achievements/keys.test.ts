import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { ACHIEVEMENT_KEYS, ACHIEVEMENTS, AchievementsSeenBodySchema } from "./keys";

// Drift guard: an achievement key is spelled in keys.ts and, typed against the
// union, as the second argument of an `unlockAchievement(userId, "…")` call —
// nowhere else. A page/toast/route that hand-copies a key is a second list
// (fragility rule 5) that the union can no longer protect.

const SRC = path.resolve(__dirname, "../..");
const MODULE = path.join(SRC, "lib/achievements/keys.ts");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(p) && !/\.test\.tsx?$/.test(p)) out.push(p);
  }
  return out;
}

const KEY_LITERAL = new RegExp(`["'](${ACHIEVEMENT_KEYS.join("|")})["']`);
const UNLOCK_CALL = /unlockAchievement\([^)]*\)/g;

describe("achievement keys — one closed set", () => {
  it("every key has display copy", () => {
    for (const key of ACHIEVEMENT_KEYS) {
      const d = ACHIEVEMENTS[key];
      expect(d.title.length, key).toBeGreaterThan(0);
      expect(d.body.length, key).toBeGreaterThan(0);
      expect(d.icon.length, key).toBeGreaterThan(0);
    }
  });

  it("the seen body rejects an unknown key and an empty list", () => {
    expect(AchievementsSeenBodySchema.safeParse({ keys: ["nope"] }).success).toBe(false);
    expect(AchievementsSeenBodySchema.safeParse({ keys: [] }).success).toBe(false);
    expect(AchievementsSeenBodySchema.safeParse({ keys: [ACHIEVEMENT_KEYS[0]] }).success).toBe(true);
  });

  it("no file under src/ but keys.ts spells a key outside an unlockAchievement(…) call", () => {
    const offenders = walk(SRC)
      .filter((p) => p !== MODULE)
      .filter((p) => KEY_LITERAL.test(readFileSync(p, "utf8").replace(UNLOCK_CALL, "")))
      .map((p) => path.relative(SRC, p));
    expect(offenders, "import ACHIEVEMENTS / ACHIEVEMENT_KEYS from lib/achievements/keys instead").toEqual([]);
  });

  it("every key has exactly one unlock call site", () => {
    const calls = walk(SRC)
      .flatMap((p) => readFileSync(p, "utf8").match(UNLOCK_CALL) ?? [])
      .map((call) => KEY_LITERAL.exec(call)?.[1])
      .filter((k): k is string => k !== undefined);
    for (const key of ACHIEVEMENT_KEYS) {
      expect(calls.filter((k) => k === key), key).toHaveLength(1);
    }
  });
});
