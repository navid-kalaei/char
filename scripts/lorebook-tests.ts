// Deterministic unit tests for the pure lorebook merge logic
// (lib/lorebook-types · mergePersonaLorebook). No server, no DB, no LLM.
//
// This is the shared seam that both the inference path (/api/chat) and the
// chat UI's "World / lorebooks" panel route through to decide which books are
// active. They used to compute it separately and the UI silently dropped the
// persona-bound book — these cases pin the behaviour so they can't drift again:
//   • a persona book the character/global set doesn't already have is appended
//     and reported as personaOnly (so the UI can label it "· persona");
//   • a book already pulled in by character linkage / global-enable is NOT
//     duplicated and is NOT mis-labelled as persona-only;
//   • no persona binding is a no-op;
//   • the input array is never mutated.
//
// Run: node --import ./scripts/ts-register.mjs scripts/lorebook-tests.ts
//      (or: npm run test:lorebooks)

import type { Lorebook } from "../src/lib/lorebooks/lorebook-types.ts";

const { mergePersonaLorebook } = await import("../src/lib/lorebooks/lorebook-types.ts");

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

// Minimal Lorebook fixture — only the fields the merge touches (id) matter.
function book(id: string, name = id): Lorebook {
  return {
    id,
    name,
    description: "",
    globallyEnabled: false,
    characterRefs: [],
    entries: [],
    createdAt: 0,
    updatedAt: 0,
  };
}

function ids(list: Lorebook[]): string {
  return list.map((b) => b.id).join(",");
}

const charA = book("a");
const charB = book("b");

// 1 — no persona binding (null) is a no-op.
{
  const r = mergePersonaLorebook([charA, charB], null);
  check("null persona book → list unchanged", ids(r.lorebooks) === "a,b");
  check("null persona book → personaOnlyId null", r.personaOnlyId === null);
}

// 2 — undefined behaves like null (persona?.lorebook can be undefined).
{
  const r = mergePersonaLorebook([charA], undefined);
  check("undefined persona book → no-op", ids(r.lorebooks) === "a" && r.personaOnlyId === null);
}

// 3 — a fresh persona book is appended and flagged persona-only.
{
  const persona = book("p");
  const r = mergePersonaLorebook([charA, charB], persona);
  check("fresh persona book → appended at end", ids(r.lorebooks) === "a,b,p");
  check("fresh persona book → personaOnlyId is its id", r.personaOnlyId === "p");
}

// 4 — a persona book already in the set (character-linked / global) is not
//     duplicated and is NOT labelled persona-only (it's shown on its own merit).
{
  const r = mergePersonaLorebook([charA, charB], charB);
  check("persona book already present → no duplicate", ids(r.lorebooks) === "a,b");
  check("persona book already present → personaOnlyId null", r.personaOnlyId === null);
}

// 5 — empty character set + persona book → list is just the persona book.
{
  const persona = book("p");
  const r = mergePersonaLorebook([], persona);
  check("empty char set → list is [persona]", ids(r.lorebooks) === "p");
  check("empty char set → personaOnlyId set", r.personaOnlyId === "p");
}

// 6 — the input array is never mutated.
{
  const input = [charA, charB];
  mergePersonaLorebook(input, book("p"));
  check("input array not mutated", input.length === 2 && ids(input) === "a,b");
}

const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
process.exit(fail === 0 ? 0 : 1);
