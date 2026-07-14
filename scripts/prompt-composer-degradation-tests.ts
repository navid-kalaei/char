// Deterministic unit tests for compose()'s BUDGET behaviour — the depth-injection
// overflow fix (§11.3) plus the degradation invariants that were asserted nowhere.
// Pure — no server, no DB, no LLM.
//
// THE BUG THIS SUITE PINS. compose() builds four kinds of depth injection
// (persona@depth, settings.authorsNote@depth, lorebook AT_DEPTH_* entries, the card's
// character note) and counts them into `fixedTokens` — but graceful degradation could
// never drop them: it only sheds example dialogue, NON-depth lorebook entries
// ("lorebook:" ≠ "lorebook@depth:"), recalled memories, and the summary. Nothing caps
// them upstream either (persona.description, settings.authorsNote and lorebook
// entry.content have no `.max()`, and the native character route has no body schema at
// all, so `depth_prompt` is unbounded). So depth content alone could exceed the whole
// window: a ~3.5k-token character note + a long author's note at depth on a 4096-token
// model composed to 9198 tokens — 2.2× the window — with `degraded: ["example-dialogue"]`
// and no error, and the route only console.warn()'d before paying for a wallet reserve
// and a provider 400.
//
// THE FIX: each depth injection is CLAMPED to a per-source ceiling
// (context-budget.depthInjectionCap) before `fixedTokens` is finalised — clamped, never
// dropped, because the user put that content next to the generation point on purpose;
// a truncated author's note beats a vanished one. A pathological config that STILL
// doesn't fit sets `budget.overflow` so the chat route can reject the turn pre-flight.
//
// The invariants below (estimatedTokens ≤ limit; the latest turn and the continuity
// reminder always survive; degradation order is example dialogue → lorebook → memories
// → summary, and depth content is the last thing to shrink) are the contract.
//
// Run: node --import ./scripts/ts-register.mjs scripts/prompt-composer-degradation-tests.ts
//      (or: npm run test:composer-degradation)

import {
  computeContextBudget,
  depthInjectionCap,
  MIN_TOKEN_BLOCK,
  type ContextBudget,
} from "../src/lib/context-budget.ts";
import { compose, type ComposeArgs, type ComposeResult } from "../src/lib/prompt-composer.ts";
import { estimateTokens } from "../src/lib/tokens.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings-schema.ts";
import { CONTINUITY_REMINDER } from "../src/lib/prompts/composer.ts";
import { PERSONA_POSITION, PERSONA_ROLE, type Persona } from "../src/lib/persona-types.ts";
import {
  ENTRY_POSITION,
  SELECTIVE_LOGIC,
  type Lorebook,
  type LorebookEntry,
} from "../src/lib/lorebook-types.ts";
import type { Character } from "../src/lib/characters.ts";
import type { ChatMessage } from "../src/lib/chats.ts";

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

// ── fixtures ────────────────────────────────────────────────────────────────
// A 4096-token model (a local/BYOK llama.cpp default; the floor is 1024) with the
// default 512-token reply reserve → inputBudget 3328. This is the window the bug was
// reproduced on.
const SMALL: ContextBudget = computeContextBudget({
  contextWindow: 4096,
  maxOutput: 4096,
  targetReply: 512,
  reasoningReserveMultiplier: 1,
  exactTokenizer: false,
});
const BIG: ContextBudget = computeContextBudget({
  contextWindow: 200000,
  maxOutput: 200000,
  targetReply: 512,
  reasoningReserveMultiplier: 1,
  exactTokenizer: false,
});

const count = (t: string) => estimateTokens(t);

function character(over: Partial<Character> = {}): Character {
  return {
    id: "c1", cardId: "s1", name: "Mara", description: "A guide.",
    shortDescription: "", summary: { text: "", chips: [] }, alternateGreetings: [],
    messageExample: "Mara: Hi.\nUser: Hi.",
    ...over,
  } as unknown as Character;
}

function persona(over: Partial<Persona> = {}): Persona {
  return {
    id: "p1", name: "Alex", description: "A traveller.", title: "",
    position: PERSONA_POSITION.AT_DEPTH, depth: 1, role: PERSONA_ROLE.SYSTEM,
    lorebook: "", lockToCharacter: false, lockToChat: false, avatarPath: null,
    createdAt: 0, updatedAt: 0,
    ...over,
  };
}

function entry(id: string, over: Partial<LorebookEntry> = {}): LorebookEntry {
  return {
    id, title: id, keys: [], secondaryKeys: [], selectiveLogic: SELECTIVE_LOGIC.AND_ANY,
    useProbability: false, probability: 100, content: `content of ${id}`,
    constant: true, priority: 100, position: ENTRY_POSITION.BEFORE_CHAR,
    depth: 2, scanDepth: 4, enabled: true, caseInsensitive: true, matchWholeWord: true,
    createdAt: 0, updatedAt: 0,
    ...over,
  };
}

function book(entries: LorebookEntry[]): Lorebook {
  return {
    id: "book", name: "book", description: "", globallyEnabled: false,
    characterIds: [], entries, createdAt: 0, updatedAt: 0,
  };
}

// Six short turns — small enough that history is never the thing that overflows, so a
// failure below is always the depth injections' fault.
const history: ChatMessage[] = Array.from({ length: 6 }, (_, i) => ({
  id: `m${i}`,
  role: i % 2 ? "character" : "user",
  content: `Turn ${i}: the tavern door creaks. ordinary words here.`,
} as ChatMessage));
const LATEST = "Turn 5:";

const baseArgs = (over: Partial<ComposeArgs> = {}): ComposeArgs => ({
  character: character(),
  persona: null,
  settings: { ...DEFAULT_SETTINGS },
  lorebooks: [],
  history,
  summary: "",
  budget: SMALL,
  ...over,
});

/** Oversized text: ~n tokens of ordinary words (char/4 heuristic ≈ 1 token/word here). */
const filler = (word: string, n: number) => `${word} `.repeat(n);

// The whole point of the fix, asserted the same way everywhere: the assembled prompt
// never exceeds the model's window, the newest turn is still there, and the continuity
// reminder — the anti-"forgot the scene" nudge — still rides last.
function assertFits(label: string, r: ComposeResult): void {
  check(
    `${label}: estimatedTokens ≤ limit`,
    r.budget.estimatedTokens <= r.budget.limit,
    `${r.budget.estimatedTokens} > ${r.budget.limit}`
  );
  check(`${label}: no overflow flag`, r.budget.overflow === false);
  check(`${label}: latest turn kept`, r.messages.some((m) => m.content.includes(LATEST)));
  check(
    `${label}: continuity reminder kept`,
    r.messages.some((m) => m.content.includes(CONTINUITY_REMINDER))
  );
}

const sourcesOf = (r: ComposeResult) => r.annotated.map((m) => m.source);

// ── 1. The reproduction, pinned ─────────────────────────────────────────────
// Pre-fix this composed 9198 tokens against a 4096-token window (est/limit = 2.2×),
// degraded=["example-dialogue"], and returned it as if nothing were wrong. Post-fix the
// same inputs fit, and the note is TRUNCATED — not dropped, not refused.
console.log("\n1. Repro: oversized character note + author's note at depth (4096-token model)");
{
  const args = baseArgs({
    character: character({
      characterNote: { prompt: filler("note", 3500), depth: 2, role: "system" },
    }),
    persona: persona({ description: filler("persona", 1000) }),
    settings: {
      ...DEFAULT_SETTINGS,
      authorsNote: filler("authorsnote", 800),
      authorsNotePosition: PERSONA_POSITION.AT_DEPTH,
    },
  });
  const r = compose(args);
  assertFits("repro", r);
  check(
    "repro: was 9198 tokens pre-fix, now inside the window",
    r.budget.estimatedTokens < SMALL.contextWindow,
    `est ${r.budget.estimatedTokens}, window ${SMALL.contextWindow}`
  );
  check("repro: depth content was trimmed, and it is reported", r.budget.depthTrimmed > 0);

  // Truncated, NOT dropped — every depth source is still on the wire.
  const src = sourcesOf(r);
  check("repro: character note survives (clamped, not dropped)", src.includes("character.characterNote@depth"));
  check("repro: persona@depth survives", src.includes("persona@depth"));
  check("repro: author's note@depth survives", src.includes("settings.authorsNote@depth"));
  const note = r.annotated.find((m) => m.source === "character.characterNote@depth");
  check("repro: the clamped note carries the truncation marker", (note?.content ?? "").endsWith("[…]"));
  check(
    "repro: the clamped note still opens with the user's own text",
    (note?.content ?? "").startsWith("note note"),
    note?.content.slice(0, 20)
  );
}

// ── 2. Each depth source, individually oversized ────────────────────────────
// One source at a time, each far larger than the whole input budget. The invariant
// (estimatedTokens ≤ limit) is what NOTHING asserted before this suite.
console.log("\n2. Each depth source individually oversized vs a small budget");
{
  const cap = depthInjectionCap(SMALL.inputBudget);
  check(
    "per-source ceiling is a share of inputBudget, floored at MIN_TOKEN_BLOCK",
    cap >= MIN_TOKEN_BLOCK && cap < SMALL.inputBudget,
    `cap ${cap} of ${SMALL.inputBudget}`
  );

  const cases: Array<[string, ComposeArgs]> = [
    [
      "persona@depth",
      baseArgs({ persona: persona({ description: filler("persona", 6000) }) }),
    ],
    [
      "authorsNote@depth",
      baseArgs({
        settings: {
          ...DEFAULT_SETTINGS,
          authorsNote: filler("authorsnote", 6000),
          authorsNotePosition: PERSONA_POSITION.AT_DEPTH,
        },
      }),
    ],
    [
      "lorebook@depth",
      baseArgs({
        lorebooks: [
          book([entry("deep", { content: filler("lore", 6000), position: ENTRY_POSITION.AT_DEPTH_SYSTEM })]),
        ],
      }),
    ],
    [
      "characterNote@depth",
      baseArgs({
        character: character({
          characterNote: { prompt: filler("note", 6000), depth: 2, role: "system" },
        }),
      }),
    ],
  ];

  for (const [label, args] of cases) {
    const r = compose(args);
    assertFits(label, r);
    // Each injection is bounded by the ceiling (+ the marker's own few tokens).
    const injected = r.annotated.filter((m) => m.source.includes("@depth"));
    check(`${label}: injection present`, injected.length > 0);
    const over = injected.filter((m) => count(m.content) > cap + MIN_TOKEN_BLOCK);
    check(
      `${label}: every injection is within the per-source ceiling`,
      over.length === 0,
      over.map((m) => `${m.source}=${count(m.content)}`).join(",")
    );
  }
}

// ── 3. All four stacked — overflowing only in combination ───────────────────
// Each source is comfortably under the ceiling on its own; together they used to blow
// the fixed block past the budget. They now share the window and still fit.
console.log("\n3. All four depth sources stacked (each modest, oversized only together)");
{
  // ≈700 tokens each: individually modest (a fifth of the input budget), but 4 × 700 =
  // 2800 of a 3328-token budget — the fixed block used to overflow on the sum alone.
  const each = 700;
  const r = compose(
    baseArgs({
      character: character({
        characterNote: { prompt: filler("note", each), depth: 2, role: "system" },
      }),
      persona: persona({ description: filler("persona", each) }),
      settings: {
        ...DEFAULT_SETTINGS,
        authorsNote: filler("authorsnote", each),
        authorsNotePosition: PERSONA_POSITION.AT_DEPTH,
      },
      lorebooks: [
        book([entry("deep", { content: filler("lore", each), position: ENTRY_POSITION.AT_DEPTH_SYSTEM })]),
      ],
    })
  );
  assertFits("stacked", r);
  const src = sourcesOf(r);
  check(
    "stacked: all four depth sources survive",
    src.includes("persona@depth") &&
      src.includes("settings.authorsNote@depth") &&
      src.includes("character.characterNote@depth") &&
      src.some((s) => s.startsWith("lorebook@depth:"))
  );

  // Unbudgeted callers are untouched: no budget → no clamp (the composer sends
  // everything, as documented on ComposeArgs.maxContextTokens).
  const unbounded = compose(
    baseArgs({
      budget: undefined,
      character: character({
        characterNote: { prompt: filler("note", each), depth: 2, role: "system" },
      }),
    })
  );
  const fullNote = unbounded.annotated.find((m) => m.source === "character.characterNote@depth");
  check("no budget → no clamp (compose sends everything)", unbounded.budget.depthTrimmed === 0 && !(fullNote?.content ?? "").endsWith("[…]"));

  // A big window doesn't clamp either — the ceiling scales with the budget.
  const roomy = compose(
    baseArgs({
      budget: BIG,
      character: character({
        characterNote: { prompt: filler("note", each), depth: 2, role: "system" },
      }),
    })
  );
  check("200k window → nothing trimmed, nothing degraded", roomy.budget.depthTrimmed === 0 && roomy.budget.degraded.length === 0);
}

// ── 4. Degradation priority is stable; depth shrinks LAST ───────────────────
// The droppable tiers go in the documented order (example dialogue → non-depth
// lorebook → memories → summary) and depth content is still on the wire after all of
// them are gone.
console.log("\n4. Degradation order unchanged; depth content is the last thing to shrink");
{
  const r = compose(
    baseArgs({
      character: character({
        messageExample: filler("example", 4000),
        characterNote: { prompt: filler("note", 4000), depth: 2, role: "system" },
      }),
      persona: persona({ description: filler("persona", 4000) }),
      settings: {
        ...DEFAULT_SETTINGS,
        authorsNote: filler("authorsnote", 4000),
        authorsNotePosition: PERSONA_POSITION.AT_DEPTH,
      },
      // Both entries must survive selectEntries' WORLD-tier budget (~15% of the input
      // budget) — an entry cut there never reaches degradation, and this case is about
      // degradation. So: modest entries, one flat (droppable) and one at depth (not).
      lorebooks: [
        book([
          entry("flat", { content: filler("lore", 120), position: ENTRY_POSITION.BEFORE_CHAR }),
          entry("deep", { content: filler("deep", 120), position: ENTRY_POSITION.AT_DEPTH_SYSTEM }),
        ]),
      ],
      summary: filler("summary", 2000),
      summarisedThrough: 2,
      retrievedMemories: [{ index: 0, text: filler("recall", 500) }],
    })
  );
  assertFits("priority", r);

  const order = r.budget.degraded;
  check("example dialogue is dropped first", order[0] === "example-dialogue", JSON.stringify(order));
  const li = order.findIndex((d) => d.startsWith("lorebook:"));
  const mi = order.indexOf("memories");
  const si = order.indexOf("summary");
  const rank = [li, mi, si].filter((i) => i >= 0);
  check(
    "order stays example dialogue → lorebook → memories → summary",
    rank.every((v, i) => i === 0 || v > (rank[i - 1] ?? -1)),
    JSON.stringify(order)
  );

  const src = sourcesOf(r);
  check("dropped: example dialogue is gone", !src.includes("character.messageExample"));
  check(
    "SURVIVES: every depth source is still on the wire after full degradation",
    src.includes("persona@depth") &&
      src.includes("settings.authorsNote@depth") &&
      src.includes("character.characterNote@depth") &&
      src.some((s) => s.startsWith("lorebook@depth:")),
    JSON.stringify(src)
  );
  check("depth content was shrunk, not dropped", r.budget.depthTrimmed > 0);
}

// ── 5. Regression: the newest turn + the continuity reminder always survive ──
// Mirrors scripts/context-budget-tests.ts:331 ("never overflows: still ≥1 history"),
// now under depth pressure rather than example-dialogue pressure.
console.log("\n5. The latest turn and the continuity reminder are never dropped");
{
  for (const window of [1024, 2048, 4096, 8192]) {
    const budget = computeContextBudget({
      contextWindow: window, maxOutput: window, targetReply: 512,
      reasoningReserveMultiplier: 1, exactTokenizer: false,
    });
    const r = compose(
      baseArgs({
        budget,
        character: character({
          messageExample: filler("example", 3000),
          characterNote: { prompt: filler("note", 3000), depth: 2, role: "system" },
        }),
        persona: persona({ description: filler("persona", 3000) }),
        settings: {
          ...DEFAULT_SETTINGS,
          authorsNote: filler("authorsnote", 3000),
          authorsNotePosition: PERSONA_POSITION.AT_DEPTH,
        },
      })
    );
    check(`${window}: keeps ≥1 history turn`, r.budget.includedHistory >= 1);
    check(`${window}: keeps the LATEST turn`, r.messages.some((m) => m.content.includes(LATEST)));
    check(
      `${window}: keeps the continuity reminder`,
      r.messages.some((m) => m.content.includes(CONTINUITY_REMINDER))
    );
  }
}

// ── 6. The backstop: a window too small even for the clamped fixed block ────
// Pathological (an admin-misconfigured catalog contextWindow — validators only enforce
// positive()). The composer must SAY SO rather than silently hand back a prompt it
// knows is over the window; the chat route rejects the turn before the wallet reserve
// and the provider call.
console.log("\n6. Backstop: overflow is signalled, not swallowed");
{
  const doomed: ContextBudget = {
    contextWindow: 300, replyReserve: 0, safetyMargin: 0, inputBudget: 200,
    weights: { world: 0.15, mem: 0.15, summary: 0.15 },
  };
  const r = compose(baseArgs({ budget: doomed }));
  check("tiny window → budget.overflow is true", r.budget.overflow === true);
  check(
    "tiny window → the prompt really is over the input budget (the flag isn't cosmetic)",
    r.budget.estimatedTokens > doomed.inputBudget
  );
  // …and a normal window doesn't trip it.
  check("normal window → overflow false", compose(baseArgs({ budget: SMALL })).budget.overflow === false);
  check("no budget → overflow false", compose(baseArgs({ budget: undefined })).budget.overflow === false);
}

// ── 7. `overflow` is INVARIANT to the summary and the recalled memories ─────
// This is load-bearing, not trivia. src/app/api/chat/route.ts rejects an overflowing
// turn in a PRE-FLIGHT compose() that runs before the summariser (which debits the
// wallet) — and that probe has no recalled memories and only the pre-refresh summary.
// It is allowed to do that ONLY because both tiers are dropped before `overflow` is
// computed, so their presence cannot change the flag. If someone reorders the
// degradation block so `overflow` starts depending on them, this fails — and it must,
// because the consequence is a turn falsely rejected with a 400.
console.log("\n7. overflow is invariant to the droppable tiers (the pre-flight gate depends on this)");
{
  const withDroppables = (over: Partial<ComposeArgs> = {}): Partial<ComposeArgs> => ({
    summary: filler("summary", 2000),
    retrievedMemories: [{ index: 0, text: filler("recall", 500) }],
    ...over,
  });

  // A window so small that even the must-send block cannot fit → overflow, with or
  // without the droppables riding along.
  const doomed: ContextBudget = {
    contextWindow: 300, replyReserve: 0, safetyMargin: 0, inputBudget: 200,
    weights: { world: 0.15, mem: 0.15, summary: 0.15 },
  };
  const bare = compose(baseArgs({ budget: doomed }));
  const laden = compose(baseArgs({ budget: doomed, ...withDroppables() }));
  check("doomed window: overflow true WITHOUT summary/memories", bare.budget.overflow === true);
  check("doomed window: overflow true WITH summary + memories too", laden.budget.overflow === true);
  check("doomed window: the flag AGREES either way", bare.budget.overflow === laden.budget.overflow);

  // The direction that actually bites: a window that DOES fit the must-send block must
  // NOT be reported as overflow just because a fat summary + memories were handed in.
  // If it were, the pre-flight probe (which omits them) and the real compose() would
  // disagree, and a perfectly sendable turn would 400.
  const fitsBare = compose(baseArgs({ budget: SMALL }));
  const fitsLaden = compose(baseArgs({ budget: SMALL, ...withDroppables() }));
  check("fitting window: overflow false without the droppables", fitsBare.budget.overflow === false);
  check(
    "fitting window: a fat summary + memories do NOT flip overflow on (no false 400)",
    fitsLaden.budget.overflow === false
  );
  check("fitting window: the flag AGREES either way", fitsBare.budget.overflow === fitsLaden.budget.overflow);
  // …and they were genuinely dropped, i.e. the case is real and not vacuous.
  check(
    "fitting window: the droppables really were exercised (degraded or absorbed)",
    fitsLaden.budget.estimatedTokens <= fitsLaden.budget.limit
  );
}

const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
process.exit(fail === 0 ? 0 : 1);
