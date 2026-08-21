// Deterministic unit tests for the pure lorebook MATCHING engine
// (lib/lorebook-matching · selectEntries). No server, no DB, no LLM.
//
// selectEntries runs on every chat turn — it decides which world-info entries
// reach the model — and had no direct coverage until this suite. The cases pin
// each gate it applies, in the order it applies them:
//   • primary keys only match inside the entry's scanDepth window of messages;
//   • whole-word vs substring matching, and case (in)sensitivity;
//   • ST-style `/pattern/flags` regex keys — including a MALFORMED one, which
//     must degrade to a literal match instead of throwing;
//   • secondary-key gating under all four SELECTIVE_LOGIC branches;
//   • constant entries bypass the primary-key requirement (but not enabled /
//     probability);
//   • the probability gate at 0 / 100 / mid (with an injected roll);
//   • the token budget keeps highest-priority entries first.
//
// Run: node --import ./scripts/ts-register.mjs scripts/lorebook-matching-tests.ts
//      (or: npm run test:lorebook-matching)

import {
  ENTRY_POSITION,
  SELECTIVE_LOGIC,
  type Lorebook,
  type LorebookEntry,
} from "../src/lib/lorebooks/lorebook-types.ts";
import { selectEntries } from "../src/lib/lorebooks/lorebook-matching.ts";
import { estimateTokens } from "../src/lib/prompts/tokens.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

// Entry fixture — defaults mirror the store's `defaultEntry` (enabled, whole-word,
// case-insensitive, scanDepth 4, priority 100), so a test only states what it
// exercises.
function entry(id: string, over: Partial<LorebookEntry> = {}): LorebookEntry {
  return {
    id,
    title: id,
    keys: [],
    secondaryKeys: [],
    selectiveLogic: SELECTIVE_LOGIC.AND_ANY,
    useProbability: false,
    probability: 100,
    content: `content of ${id}`,
    constant: false,
    priority: 100,
    position: ENTRY_POSITION.BEFORE_CHAR,
    depth: 4,
    scanDepth: 4,
    enabled: true,
    caseInsensitive: true,
    matchWholeWord: true,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

function book(entries: LorebookEntry[]): Lorebook {
  return {
    id: "book",
    name: "book",
    description: "",
    globallyEnabled: false,
    characterRefs: [],
    entries,
    createdAt: 0,
    updatedAt: 0,
  };
}

/** Ids of the entries selectEntries fired, in the order it returned them. */
function fired(entries: LorebookEntry[], texts: string[], opts = {}): string {
  return selectEntries([book(entries)], texts, opts)
    .map((e) => e.id)
    .join(",");
}

// ── 1. Primary key + the scanDepth window ──────────────────────────────────
console.log("\nPrimary keys + scanDepth window");
{
  const e = entry("dragon", { keys: ["dragon"], scanDepth: 2 });
  check("key in the newest message → fires", fired([e], ["hello", "a dragon appears"]) === "dragon");
  check(
    "key in the 2nd-newest message (scanDepth 2) → fires",
    fired([e], ["a dragon appears", "hello"]) === "dragon"
  );
  check(
    "key 3 messages back (outside scanDepth 2) → does NOT fire",
    fired([e], ["a dragon appears", "hello", "goodbye"]) === ""
  );
  check("no key anywhere → does NOT fire", fired([e], ["hello", "goodbye"]) === "");
  check("no messages at all → does NOT fire", fired([e], []) === "");
  check(
    "disabled entry never fires even on a direct hit",
    fired([entry("off", { keys: ["dragon"], enabled: false })], ["a dragon appears"]) === ""
  );
}

// ── 2. Whole-word vs substring ─────────────────────────────────────────────
console.log("\nWhole-word vs substring");
{
  const whole = entry("whole", { keys: ["cat"], matchWholeWord: true });
  const sub = entry("sub", { keys: ["cat"], matchWholeWord: false });
  check("whole-word: 'the cat sat' → fires", fired([whole], ["the cat sat"]) === "whole");
  check("whole-word: 'concatenate' → does NOT fire", fired([whole], ["concatenate this"]) === "");
  check("substring: 'concatenate' → fires", fired([sub], ["concatenate this"]) === "sub");
  check(
    "whole-word boundary is punctuation-tolerant ('cat.') → fires",
    fired([whole], ["look, a cat."]) === "whole"
  );
}

// ── 3. Case sensitivity ────────────────────────────────────────────────────
console.log("\nCase sensitivity");
{
  const ci = entry("ci", { keys: ["cat"], caseInsensitive: true });
  const cs = entry("cs", { keys: ["cat"], caseInsensitive: false });
  check("caseInsensitive: 'A CAT' matches key 'cat'", fired([ci], ["A CAT!"]) === "ci");
  check("case-sensitive: 'A CAT' does NOT match key 'cat'", fired([cs], ["A CAT!"]) === "");
  check("case-sensitive: exact-case 'a cat' matches", fired([cs], ["a cat!"]) === "cs");
}

// ── 4. Regex keys (/pattern/flags), incl. a malformed one ──────────────────
console.log("\nRegex keys");
{
  const rx = entry("rx", { keys: ["/lord \\w+/i"] });
  check("regex key matches 'Lord Marra'", fired([rx], ["Lord Marra bows"]) === "rx");
  check("regex key honours its own /i flag ('LORD MARRA')", fired([rx], ["LORD MARRA bows"]) === "rx");
  check("regex key does not match unrelated text", fired([rx], ["the docks are quiet"]) === "");

  // Anchored regex proves the key is used as a REGEX, not escaped to a literal.
  const anchored = entry("anchored", { keys: ["/^ahoy/"] });
  check("anchored regex fires at the start of the window", fired([anchored], ["ahoy there"]) === "anchored");
  check("anchored regex does not fire mid-string", fired([anchored], ["well ahoy there"]) === "");

  // Malformed regex (unclosed character class) → the engine must not throw; it
  // falls back to matching the key LITERALLY.
  const bad = entry("bad", { keys: ["/[unclosed/"] });
  check(
    "malformed regex key → literal match on the raw key text",
    fired([bad], ["the rune reads /[unclosed/ on the wall"]) === "bad"
  );
  check(
    "malformed regex key → does not fire on the pattern's inner text alone",
    fired([bad], ["unclosed door"]) === ""
  );
}

// ── 5. Secondary-key logic ─────────────────────────────────────────────────
console.log("\nSecondary-key logic (SELECTIVE_LOGIC)");
{
  const withLogic = (logic: LorebookEntry["selectiveLogic"]) =>
    entry("sec", { keys: ["dragon"], secondaryKeys: ["fire", "ice"], selectiveLogic: logic });

  const anyLogic = withLogic(SELECTIVE_LOGIC.AND_ANY);
  check("AND_ANY: primary + one secondary → fires", fired([anyLogic], ["the dragon breathes fire"]) === "sec");
  check("AND_ANY: primary + no secondary → does NOT fire", fired([anyLogic], ["the dragon sleeps"]) === "");
  check(
    "AND_ANY: a secondary without the primary → does NOT fire",
    fired([anyLogic], ["a campfire, fire everywhere"]) === ""
  );

  const allLogic = withLogic(SELECTIVE_LOGIC.AND_ALL);
  check("AND_ALL: only one secondary → does NOT fire", fired([allLogic], ["the dragon breathes fire"]) === "");
  check(
    "AND_ALL: both secondaries → fires",
    fired([allLogic], ["the dragon breathes fire and ice"]) === "sec"
  );

  const notAny = withLogic(SELECTIVE_LOGIC.NOT_ANY);
  check("NOT_ANY: no secondary present → fires", fired([notAny], ["the dragon sleeps"]) === "sec");
  check("NOT_ANY: one secondary present → does NOT fire", fired([notAny], ["the dragon breathes fire"]) === "");

  const notAll = withLogic(SELECTIVE_LOGIC.NOT_ALL);
  check(
    "NOT_ALL: only one secondary present → fires",
    fired([notAll], ["the dragon breathes fire"]) === "sec"
  );
  check(
    "NOT_ALL: both secondaries present → does NOT fire",
    fired([notAll], ["the dragon breathes fire and ice"]) === ""
  );

  check(
    "no secondary keys → the gate is a no-op",
    fired([entry("plain", { keys: ["dragon"] })], ["the dragon sleeps"]) === "plain"
  );
}

// ── 6. Constant entries ────────────────────────────────────────────────────
console.log("\nConstant entries");
{
  const konst = entry("konst", { keys: [], constant: true });
  check("constant with no keys → fires on unrelated text", fired([konst], ["totally unrelated"]) === "konst");
  check("constant → fires even with an empty scan window", fired([konst], []) === "konst");
  check(
    "constant ignores secondary keys too (primary path is skipped wholesale)",
    fired(
      [entry("konst2", { constant: true, secondaryKeys: ["fire"], selectiveLogic: SELECTIVE_LOGIC.AND_ALL })],
      ["no keywords here"]
    ) === "konst2"
  );
  check(
    "constant but disabled → does NOT fire",
    fired([entry("koff", { constant: true, enabled: false })], ["anything"]) === ""
  );
}

// ── 7. Probability gate (deterministic roll) ───────────────────────────────
console.log("\nProbability gate");
{
  const roll = (v: number) => () => v;
  const p = (probability: number) =>
    entry("p", { keys: ["dragon"], useProbability: true, probability });

  check("probability 100 → always fires", fired([p(100)], ["a dragon"], { roll: roll(0.99) }) === "p");
  check("probability 0 → never fires", fired([p(0)], ["a dragon"], { roll: roll(0) }) === "");
  check("probability 50, roll 0.40 → fires", fired([p(50)], ["a dragon"], { roll: roll(0.4) }) === "p");
  check("probability 50, roll 0.60 → does NOT fire", fired([p(50)], ["a dragon"], { roll: roll(0.6) }) === "");
  check(
    "useProbability off → the roll is ignored entirely",
    fired([entry("np", { keys: ["dragon"], probability: 0 })], ["a dragon"], { roll: roll(0.99) }) === "np"
  );
  check(
    "out-of-range probability is clamped (150 → 100, always fires)",
    fired([p(150)], ["a dragon"], { roll: roll(0.99) }) === "p"
  );
  check(
    "the gate applies to constant entries too",
    fired(
      [entry("kp", { constant: true, useProbability: true, probability: 10 })],
      ["anything"],
      { roll: roll(0.5) }
    ) === ""
  );
  check(
    "a non-matching entry is never rolled for (no key hit → out before the gate)",
    fired([p(100)], ["nothing here"], { roll: roll(0) }) === ""
  );
}

// ── 8. Priority ordering + token budget ────────────────────────────────────
console.log("\nPriority ordering + token budget");
{
  // Costs come from the real tokenizer seam, so the budget arithmetic below can't
  // drift if the estimator changes.
  const big = "lore ".repeat(200); // clearly the expensive entry
  const small = "brief lore";
  const bigCost = estimateTokens(big);
  const smallCost = estimateTokens(small);

  const hi = entry("hi", { constant: true, priority: 200, content: small });
  const mid = entry("mid", { constant: true, priority: 150, content: big });
  const lo = entry("lo", { constant: true, priority: 50, content: small });

  check(
    "unbudgeted → all matched entries, highest priority first",
    fired([lo, hi, mid], ["anything"]) === "hi,mid,lo"
  );
  check(
    "budgetTokens 0 → unlimited (same as unbudgeted)",
    fired([lo, hi, mid], ["anything"], { budgetTokens: 0 }) === "hi,mid,lo"
  );
  check(
    "budget fits everything → nothing dropped",
    fired([lo, hi, mid], ["anything"], { budgetTokens: bigCost + smallCost * 2 }) === "hi,mid,lo"
  );
  check(
    "tight budget → the expensive mid-priority entry is dropped, the cheap low one still fits",
    fired([lo, hi, mid], ["anything"], { budgetTokens: smallCost * 2 + 1 }) === "hi,lo"
  );
  check(
    "budget smaller than any entry → the single highest-priority entry is still kept",
    fired([lo, hi, mid], ["anything"], { budgetTokens: 1 }) === "hi"
  );
  check(
    "the budget prefers priority, not arrival order (lo listed first, dropped first)",
    fired([lo, mid], ["anything"], { budgetTokens: bigCost }) === "mid"
  );
  check("budget sanity: the big entry really is the expensive one", bigCost > smallCost * 2);
}

// ── 9. Multiple books are scanned together ─────────────────────────────────
console.log("\nMultiple books");
{
  const b1: Lorebook = { ...book([entry("b1e", { keys: ["dragon"], priority: 10 })]), id: "b1" };
  const b2: Lorebook = { ...book([entry("b2e", { keys: ["dragon"], priority: 90 })]), id: "b2" };
  const out = selectEntries([b1, b2], ["a dragon"]).map((e) => e.id).join(",");
  check("entries from every book compete on priority", out === "b2e,b1e");
}

const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
process.exit(fail === 0 ? 0 : 1);
