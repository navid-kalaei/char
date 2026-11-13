// Drift guards for L1 (legal-hold.ts). The hold is only as strong as its
// weakest door, and a door that quietly stops importing the module is a hole
// nothing else would catch: the DB suite proves behaviour on today's call
// sites, this proves the wiring is still there tomorrow.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { HOLD_DAYS_CA, HOLD_DAYS_US, holdUntil } from "@/lib/community/legal-hold";
import { MS_PER_DAY } from "@/lib/now";

const SRC = path.join(process.cwd(), "src");
const MODULE = "src/lib/community/legal-hold.ts";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}
const rel = (p: string) => path.relative(process.cwd(), p);

/** Every door the plan enumerates (§4.1), with the symbol it must call. */
const DOORS: Array<[file: string, symbol: string]> = [
  ["src/lib/auth/account-erasure.ts", "heldUserIdsSubquery("],
  ["src/lib/prompts/run-lifecycle.ts", "heldUserIdsSubquery("],
  ["src/lib/auth/auth.ts", "activeHoldForUser("],
  ["src/lib/images/library.ts", "assertNotHeld("],
  ["src/lib/characters/character-store.ts", "assertNotHeld("],
  ["src/lib/personas/personas.ts", "assertNotHeld("],
  ["src/lib/chat/chats.ts", "assertNotHeld("],
  ["src/lib/chat/chats.ts", 'assertNotHeld(userId, "hardDeleteChat")'],
  ["src/app/api/chats/[id]/make-private/route.ts", "legalHoldResponse("],
  ["src/lib/images/store.ts", "activeHoldForHash("],
  ["src/lib/community/removal.ts", "preserveSessionsIfHeld("],
  ["src/app/api/admin/users/route.ts", "preserveSessionsIfHeld("],
  ["src/lib/auth/current-user.ts", "legalHoldResponse("],
  ["src/lib/images/csam-screen.ts", "placeHold("],
];

describe("legal hold — single-sourced durations", () => {
  it("the two periods are the statutes' values", () => {
    expect(HOLD_DAYS_CA).toBe(21);
    expect(HOLD_DAYS_US).toBe(365);
    expect(holdUntil(HOLD_DAYS_US, 0)).toBe(HOLD_DAYS_US * MS_PER_DAY);
  });

  it("no other module re-types a hold period next to the word 'hold'", () => {
    const offenders = walk(SRC)
      .filter((p) => rel(p) !== MODULE)
      .filter((p) => /hold[^\n]{0,80}\b(21|365)\b|\b(21|365)\b[^\n]{0,80}hold/i.test(readFileSync(p, "utf8")))
      .map(rel);
    expect(offenders, `import HOLD_DAYS_CA / HOLD_DAYS_US from ${MODULE} instead`).toEqual([]);
  });

  it("no module but legal-hold.ts reads or writes the legal_hold table", () => {
    // Access = the Drizzle handle, or SQL against the table. Naming it (the
    // ERASURE_COVERAGE manifest must) is not access.
    const ACCESS = /\blegalHold\b(?!Error|Response)|\b(FROM|INTO|UPDATE|JOIN)\s+"?legal_hold\b/i;
    const offenders = walk(SRC)
      .filter((p) => rel(p) !== MODULE && !rel(p).startsWith("src/db/schema/"))
      .filter((p) => ACCESS.test(readFileSync(p, "utf8")))
      .map(rel);
    expect(offenders).toEqual([]);
  });
});

describe("legal hold — every door is still wired", () => {
  for (const [file, symbol] of DOORS) {
    it(`${file} imports the hold module and calls ${symbol}…)`, () => {
      const src = readFileSync(path.join(process.cwd(), file), "utf8");
      expect(src).toContain('from "@/lib/community/legal-hold"');
      expect(src).toContain(symbol);
    });
  }
});
