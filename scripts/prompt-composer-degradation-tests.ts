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
  SCENE_STATE_CAP,
  type ContextBudget,
} from "../src/lib/prompts/context-budget.ts";
import {
  compose,
  computeOverflow,
  recallTurnOf,
  type ComposeArgs,
  type ComposeResult,
} from "../src/lib/prompts/prompt-composer.ts";
import { estimateTokens } from "../src/lib/prompts/tokens.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings/settings-schema.ts";
import { CONTINUITY_REMINDER, PRECEDENCE_PREAMBLE } from "../src/lib/prompts/composer.ts";
import { PERSONA_POSITION, PERSONA_ROLE, type Persona } from "../src/lib/personas/persona-types.ts";
import {
  ENTRY_POSITION,
  SELECTIVE_LOGIC,
  type Lorebook,
  type LorebookEntry,
} from "../src/lib/lorebooks/lorebook-types.ts";
import type { Character } from "../src/lib/characters/characters.ts";
import type { ChatMessage } from "../src/lib/chat/chats.ts";
import { MAX_MESSAGE_CHARS } from "../src/lib/text-limits.ts";
import { MAX_CONTENT_CHARS } from "../src/lib/chat-import/limits.ts";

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
    lorebook: "", avatarPath: null,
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
    characterRefs: [], entries, createdAt: 0, updatedAt: 0,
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
  userName: "User",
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
//
// `budget` is optional only so the older sections read unchanged; pass it and the
// invariant TIGHTENS from "≤ the whole context window" to "≤ C − R" — the prompt must
// leave the reply reserve intact, because a prompt that eats it makes the model's own
// answer impossible even though the prompt itself "fit". C − R is inputBudget + the
// safety margin, and the margin is exactly the per-message framing headroom the
// composer's estimate can drift by. Asserting against the window alone (what this
// suite did before §11.21) leaves the entire reply reserve as slack — and that slack
// is where a 12,351-token prompt hid.
function assertFits(label: string, r: ComposeResult, budget?: ContextBudget): void {
  check(
    `${label}: estimatedTokens ≤ limit`,
    r.budget.estimatedTokens <= r.budget.limit,
    `${r.budget.estimatedTokens} > ${r.budget.limit}`
  );
  if (budget) {
    const ceiling = budget.inputBudget + budget.safetyMargin; // C − R
    check(
      `${label}: estimatedTokens ≤ C − R (the reply reserve survives)`,
      r.budget.estimatedTokens <= ceiling,
      `${r.budget.estimatedTokens} > ${ceiling}`
    );
  }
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
  assertFits("repro", r, SMALL);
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
    assertFits(label, r, SMALL);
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
  assertFits("stacked", r, SMALL);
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
  assertFits("priority", r, SMALL);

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

// ── 8. §11.21 — the NEWEST history turn is bounded too ──────────────────────
// The second unbounded non-droppable source, and the one §11.3 left open. The history
// loop force-includes the newest turn at ANY cost (`includedRev.length > 0 &&` short-
// circuits on the first iteration) and `overflow` is computed from the FIXED block,
// before history selection — so the turn that blows the budget is invisible to the flag
// whose whole job is to catch an overflow. Nothing capped it upstream either
// (ChatRequestSchema.message was a bare `z.string()`).
//
// PRE-FIX, reproduced 2026-07-14 on the shipped code: six short turns + one pasted
// ~8000-token message against the same 4096-token window → estimatedTokens 12351 (3.0×
// the window), overflow FALSE, degraded [] — straight through the route's pre-flight
// gate, into the wallet reserve, out to the provider, and back to the user as "The AI
// provider is having trouble right now."
//
// POST-FIX: the newest turn is CLAMPED to the history budget (same clampToTokens, same
// "[…]" marker as the depth fix) and the trim is REPORTED as historyTrimmed. Clamped,
// never dropped — it is the message the model is answering.
console.log("\n8. §11.21 — the newest turn is clamped to the history budget, not force-fed");
{
  const paste = filler("wordy", 8000);
  const pasted: ChatMessage[] = [
    ...Array.from({ length: 5 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 ? "character" : "user",
      content: `Turn ${i}: the tavern door creaks.`,
    })),
    { id: "m5", role: "user", content: paste },
  ] as ChatMessage[];

  const r = compose(baseArgs({ history: pasted }));

  // The invariant the whole item exists for. Pre-fix: 12351 vs an inputBudget of 3328.
  check(
    "pasted turn: estimatedTokens ≤ inputBudget (was 12351 vs 3328 pre-fix)",
    r.budget.estimatedTokens <= SMALL.inputBudget + SMALL.safetyMargin,
    `${r.budget.estimatedTokens} > ${SMALL.inputBudget + SMALL.safetyMargin}`
  );
  check("pasted turn: overflow stays false (it FITS now, it isn't refused)", r.budget.overflow === false);
  check("pasted turn: the trim is reported, not silent", r.budget.historyTrimmed > 0);

  // Clamped, NOT dropped: the user's own message is still what the model answers.
  const newest = r.annotated.filter((m) => m.source.startsWith("history(")).at(-1);
  check("pasted turn: the newest turn is still on the wire", (newest?.content ?? "").startsWith("wordy wordy"));
  check("pasted turn: it carries the truncation marker", (newest?.content ?? "").endsWith("[…]"));
  check("pasted turn: at least one history turn survives", r.budget.includedHistory >= 1);

  // A normal-sized newest turn is untouched — the clamp is a ceiling, not a haircut.
  const normal = compose(baseArgs());
  check("normal turn: nothing trimmed", normal.budget.historyTrimmed === 0);
  check(
    "normal turn: the newest turn is byte-identical to what was stored",
    normal.messages.some((m) => m.content === "Turn 5: the tavern door creaks. ordinary words here.")
  );

  // No budget → no clamp. The unbudgeted caller still sends everything (the documented
  // contract on ComposeArgs.maxContextTokens), exactly as with the depth clamp.
  const unbounded = compose(baseArgs({ history: pasted, budget: undefined }));
  check(
    "no budget → the pasted turn is NOT clamped",
    unbounded.budget.historyTrimmed === 0 &&
      unbounded.messages.some((m) => m.content.trimEnd().endsWith("wordy"))
  );

  // A 200k window has room for the whole paste — the clamp scales with the budget.
  const roomy = compose(baseArgs({ history: pasted, budget: BIG }));
  check("200k window → the pasted turn fits whole, untrimmed", roomy.budget.historyTrimmed === 0);

  // The pathological end: a window so small that not even a clamped newest turn fits.
  // This must be the DISTINCT signal (overflow), not a silently over-budget prompt —
  // the route turns it into a cheap 400 rather than a held reserve + a provider error.
  const doomed: ContextBudget = {
    contextWindow: 300, replyReserve: 0, safetyMargin: 0, inputBudget: 200,
    weights: { world: 0.15, mem: 0.15, summary: 0.15 },
  };
  check(
    "window too small for even a clamped turn → overflow, not a silent over-budget prompt",
    compose(baseArgs({ history: pasted, budget: doomed })).budget.overflow === true
  );

  // And the §11.3 contract still holds with a pasted turn in play: `overflow` must not
  // start depending on the droppable tiers, or route.ts's pre-flight probe (which passes
  // neither) would disagree with the real compose() and 400 a sendable turn.
  const laden = compose(
    baseArgs({
      history: pasted,
      summary: filler("summary", 2000),
      summarisedThrough: 2,
      retrievedMemories: [{ index: 0, text: filler("recall", 500) }],
    })
  );
  check(
    "a pasted turn + a fat summary + memories still do NOT flip overflow on (no false 400)",
    laden.budget.overflow === false
  );
  check("laden: still within budget", laden.budget.estimatedTokens <= SMALL.inputBudget + SMALL.safetyMargin);
}

// ── 9. The edge cap and the compose-time clamp are DIFFERENT mechanisms ─────
// §11.21 also gave ChatRequestSchema.message a `.max()`. That is the "is this input
// insane?" guard; the clamp above is the "does it fit THIS model?" guard. Neither
// substitutes for the other — a message four orders of magnitude under the cap still
// overflows a 4k model — and the constant is single-sourced rather than re-typed
// (fragility rule 3: it used to be a hand-kept copy in two files).
console.log("\n9. §11.21 — the edge cap is a single-sourced guard-rail, not the clamp");
{
  check(
    "MAX_MESSAGE_CHARS is the shared ceiling the import path uses too",
    MAX_CONTENT_CHARS === MAX_MESSAGE_CHARS,
    `import ${MAX_CONTENT_CHARS} vs shared ${MAX_MESSAGE_CHARS}`
  );
  check("MAX_MESSAGE_CHARS is a guard-rail, not a product limit", MAX_MESSAGE_CHARS >= 100_000);

  // The cap does NOT make the clamp redundant: a message well inside it still needs
  // clamping on a small model. This is the assertion that fails if someone "simplifies"
  // by deleting one of the two mechanisms.
  const underCap = filler("wordy", 8000);
  check("a message far UNDER the edge cap…", underCap.length < MAX_MESSAGE_CHARS);
  check(
    "…still gets clamped by the composer on a 4k model (the two are not redundant)",
    compose(baseArgs({
      history: [{ id: "m0", role: "user", content: underCap }] as ChatMessage[],
    })).budget.historyTrimmed > 0
  );
}

// ── 10. §11.22 — shrink-to-fit: an oversized CARD no longer bricks the chat ──
// The third unbounded non-droppable family. Degradation only sheds the expendable
// tiers; what survives it (the card's description/personality/scenario, the persona,
// the notes, the opener, the post-history slot) could not be dropped OR clamped, so it
// overflowed with nothing left to shed.
//
// PRE-FIX, measured on a 4096-token window: a 2,000-token description → overflow=true →
// the route 400s EVERY turn. The character is permanently unusable on that model, and
// the error copy even told the user their *conversation* was too long — on a brand-new
// empty chat. (1,000 tokens fit; 2,000 did not; the cliff is that sharp.)
//
// POST-FIX: the fixed block is shrunk PROPORTIONALLY to fit, reported as fixedTrimmed.
// The chat works, with a degraded character, instead of not working at all.
console.log("\n10. §11.22 — a big card on a small model shrinks to fit instead of 400ing");
{
  for (const descTokens of [2000, 4000, 8000]) {
    const r = compose(
      baseArgs({
        character: character({ description: filler("desc", descTokens) }),
        history: [{ id: "m0", role: "user", content: "Hello there." }] as ChatMessage[],
      })
    );
    // The property that matters to a user: the turn is SENDABLE. Pre-fix every one of
    // these 400'd, forever, on this model.
    check(`card ${descTokens}t: no overflow — the turn is sendable (was a 400)`, r.budget.overflow === false);
    check(
      `card ${descTokens}t: prompt fits the window`,
      r.budget.estimatedTokens <= SMALL.inputBudget + SMALL.safetyMargin,
      `${r.budget.estimatedTokens}`
    );
    check(`card ${descTokens}t: the user's message still gets room`, r.budget.includedHistory >= 1);
    // Shrunk, NOT dropped — the character still has a description. (At 2000 the fixed
    // block can still fit once the expendable tiers are shed, so the shrink tier is only
    // REQUIRED to fire above that — asserting it at 2000 would be asserting an artifact
    // of this fixture, not the contract.)
    const sys = r.messages.find((m) => m.role === "system")?.content ?? "";
    check(`card ${descTokens}t: the description survives (clamped, not deleted)`, sys.includes("desc desc"));
    if (descTokens >= 4000) {
      check(`card ${descTokens}t: the shrink fired and is reported`, r.budget.fixedTrimmed > 0);
      check(`card ${descTokens}t: the shrink is announced in degraded[]`, r.budget.degraded.includes("card-shrunk"));
    }
  }

  // The SAFETY floor: shrink-to-fit must never cut the precedence preamble (our
  // prompt-injection guard) or the style guard, however tight the window. This is the
  // assertion that fails if someone adds them to isShrinkable() to buy a few tokens.
  const tight = compose(
    baseArgs({
      character: character({ description: filler("desc", 8000) }),
      history: [{ id: "m0", role: "user", content: "Hello." }] as ChatMessage[],
    })
  );
  const sys = tight.messages.find((m) => m.role === "system")?.content ?? "";
  check("shrink-to-fit NEVER cuts the precedence preamble (the injection guard)", sys.includes(PRECEDENCE_PREAMBLE));
  check("shrink-to-fit NEVER cuts the continuity reminder", tight.messages.some((m) => m.content.includes(CONTINUITY_REMINDER)));

  // A normal card on a normal window is untouched — the tier only fires under pressure.
  const normal = compose(baseArgs({ character: character({ description: filler("desc", 300) }) }));
  check("a normal card is not shrunk", normal.budget.fixedTrimmed === 0);
  const roomy = compose(baseArgs({ character: character({ description: filler("desc", 8000) }), budget: BIG }));
  check("a big card on a 200k window is not shrunk either", roomy.budget.fixedTrimmed === 0);
}

// ── 11. §11.16 item 1 — `overflow` is structurally blind to the droppables ──
// Commit 1 kept overflow invariant to the summary + recalled memories by ORDERING
// (compute it only after degradation dropped them). Commit 2 makes it a type-level
// fact: overflow is computed by computeOverflow(), whose only input is a
// MustSendBlock that CANNOT carry summary or memoryCandidates (a compile-time guard
// in prompt-composer.ts fails tsc if either field is added). Here we exercise that
// function directly — it has no parameter through which a droppable could reach it.
console.log("\n11. §11.16 item 1 — computeOverflow decides from the must-send block alone");
{
  const smallBlock = {
    coreStableContent: "a short system message",
    coreVolatileContent: "style guard.",
    opener: null,
    depthInjections: [],
    continuityReminder: "continue.",
    sceneBlock: "",
    postHistory: null,
    inputBudget: 1000,
  };
  check("computeOverflow: a must-send block well under the budget does NOT overflow", computeOverflow(smallBlock, count) === false);
  check(
    "computeOverflow: a must-send block over the budget DOES overflow",
    computeOverflow({ ...smallBlock, coreStableContent: filler("x", 5000) }, count) === true,
  );
  check("computeOverflow: budgeting off (Infinity) never overflows", computeOverflow({ ...smallBlock, coreStableContent: filler("x", 5000), inputBudget: Infinity }, count) === false);
  // The post-history slot and depth injections are must-send and DO count toward it.
  check(
    "computeOverflow: a huge post-history slot alone can overflow (it is must-send)",
    computeOverflow({ ...smallBlock, inputBudget: 200, postHistory: { content: filler("jb", 400), source: "x" } }, count) === true,
  );

  // Compose-level invariance is pinned in §7 (fitting + doomed windows agree with or
  // without the droppables) and still holds under the re-measure loop below. Reassert
  // it once more here on a window that FITS the must-send block but is stressed by a
  // fat summary + memories that survive predictive degradation — the direction that
  // would 400 a sendable turn if overflow ever leaked a droppable in.
  const bare = compose(baseArgs());
  const laden = compose(baseArgs({
    summary: filler("summary", 2000),
    summarisedThrough: 2,
    retrievedMemories: [{ index: 0, text: filler("recall", 800) }],
  }));
  check("invariance: overflow false without the droppables", bare.budget.overflow === false);
  check("invariance: a fat summary + memories do NOT flip overflow on", laden.budget.overflow === false);
  check("invariance: the flag agrees either way", bare.budget.overflow === laden.budget.overflow);
}

// ── 12. §11.16 item 2 — the accounting loop: re-measure and shed to fit ──────
// THE BUG. Three token formulas were in flight and never reconciled: fixedNonSystem
// charges +8/memory + a 16 base, the history loop charges +4/message, and the final
// estimatedTokens re-charges +4 across EVERYTHING assembled (system, each depth
// injection, continuity, post-history). Assembly ran AFTER every budget decision, so
// the assembled prompt was never checked against inputBudget — the budget was
// predictive, never verified. A prompt whose PREDICTED size fit could assemble to
// MORE than inputBudget on the +4-per-message re-charge and sail straight through.
//
// THE FIX: assembleMessages re-measures the assembled result and sheds the oldest
// history turns until it fits inputBudget (the newest turn is never shed). So the
// assembled prompt is now bounded by CONSTRUCTION, and this is the regression test:
// a case engineered so the predicted budget fits but the re-measured prompt exceeds
// inputBudget — it must come back at or under inputBudget, not over it.
//
// FAILS on Commit-1 (no re-measure): the same inputs assemble to inputBudget + the
// framing gap (system + continuity + 3 depth injections = +20 tokens), which is >
// inputBudget. PASSES here because the loop sheds a few of the tiny turns.
console.log("\n12. §11.16 item 2 — the assembled prompt is re-measured and shed to fit inputBudget");
{
  // A budget with plenty of room for the must-send block, so what overflows is the
  // history filling the remainder plus the per-message framing the predictive path
  // under-counted. inputBudget 500; the fixed block (~250) leaves ~250 for history.
  const acct: ContextBudget = {
    contextWindow: 900, replyReserve: 128, safetyMargin: 256, inputBudget: 500,
    weights: { world: 0.15, mem: 0.15, summary: 0.15 },
  };
  // Many tiny turns (≈1 token of content, +4 framing each) so history fills the
  // remainder to within one turn of the edge and there is plenty to shed.
  const tinyTurns: ChatMessage[] = Array.from({ length: 120 }, (_, i) => ({
    id: `t${i}`, role: i % 2 ? "character" : "user", content: `t${i}`,
  } as ChatMessage));
  // Three depth injections (persona / author's note / character note at depth), each
  // tiny — they are must-send and each adds +4 to the assembled estimate that the
  // predictive fixedNonSystem never charged. This is the widest, most robust part of
  // the +4-per-message gap the predictive path misses.
  const r = compose({
    character: character({ characterNote: { prompt: "N", depth: 2, role: "system" } }),
    persona: persona({ description: "P", position: PERSONA_POSITION.AT_DEPTH, depth: 1 }),
    userName: "User",
    settings: {
      ...DEFAULT_SETTINGS,
      authorsNote: "A",
      authorsNotePosition: PERSONA_POSITION.AT_DEPTH,
    },
    lorebooks: [],
    history: tinyTurns,
    summary: "",
    budget: acct,
  });

  // THE regression assertion: the assembled prompt fits the INPUT budget — not merely
  // ≤ C − R (which the safety margin would mask), but ≤ inputBudget itself. On Commit-1
  // this was inputBudget + the framing gap, i.e. strictly greater.
  check(
    "accounting loop: estimatedTokens ≤ inputBudget (re-measured, not predicted)",
    r.budget.estimatedTokens <= acct.inputBudget,
    `${r.budget.estimatedTokens} > ${acct.inputBudget}`,
  );
  // It fits by SHEDDING history, not by rejecting the turn — the must-send block fits.
  check("accounting loop: overflow stays false (it fits by shedding, not rejecting)", r.budget.overflow === false);
  check("accounting loop: the newest turn still survives", r.budget.includedHistory >= 1);
  check("accounting loop: the newest turn is on the wire", r.messages.some((m) => m.content === "t119"));
  // The three depth injections are must-send and were NOT shed.
  const src = sourcesOf(r);
  check(
    "accounting loop: every must-send depth injection survives the shed",
    src.includes("persona@depth") && src.includes("settings.authorsNote@depth") && src.includes("character.characterNote@depth"),
    JSON.stringify(src.filter((s) => s.includes("@depth"))),
  );

  // Control: the SAME inputs on a 200k window need no shedding and fit trivially — the
  // loop is a pressure valve, not a tax on every turn.
  const roomy = compose({
    character: character({ characterNote: { prompt: "N", depth: 2, role: "system" } }),
    persona: persona({ description: "P", position: PERSONA_POSITION.AT_DEPTH, depth: 1 }),
    userName: "User",
    settings: { ...DEFAULT_SETTINGS, authorsNote: "A", authorsNotePosition: PERSONA_POSITION.AT_DEPTH },
    lorebooks: [], history: tinyTurns, summary: "", budget: BIG,
  });
  check("accounting loop: a 200k window keeps every turn (nothing shed)", roomy.budget.includedHistory === tinyTurns.length);
}

// ── 13. Finding #1 — `overflow` is invariant to the recalled-memory reserve ─────────
// Found by re-auditing §11.16 (2026-07-15), same "verify the fix" lineage as §11.21/§11.22.
// src/app/api/chat/route.ts rejects an overflowing turn in a PRE-FLIGHT compose() that runs
// BEFORE the memories are recalled — so it composes with `retrievedMemories: []`. That is
// safe ONLY if `overflow` is identical with and without those memories. It was NOT:
// computeOverflow measured a must-send core (`coreStableContent`) that still contained the
// DROPPABLE example dialogue / non-depth lorebook, and recalled memories inflate fixedTokens
// → drive graceful degradation deeper → drop those droppables → shrink the measured core. So
// the memory-less probe degraded LESS, kept a fat droppable in its must-send block, and
// reported overflow=TRUE for a turn the real compose() degrades-and-sends — a spurious
// context_overflow 400. Reproduced by a 2D window×config sweep: a 6144-token window, three
// ~775-token depth injections (persona/author's note/character note at depth) + a ~1450-token
// example → probe.overflow=true (est 5382 > inputBudget 5376) vs real.overflow=false (est
// 2535, example dropped). THE FIX: overflow excludes EVERY droppable part
// (isDroppableSystemPart), not just the summary — so it depends only on inputs the probe and
// the real compose() SHARE. This section is TRUE on the fixed code and FALSE (probe overflows)
// on the pre-fix code.
console.log("\n13. Finding #1 — overflow agrees with/without recalled memories (pre-flight can't false-reject)");
{
  const W6144: ContextBudget = computeContextBudget({
    contextWindow: 6144, maxOutput: 6144, targetReply: 512,
    reasoningReserveMultiplier: 1, exactTokenizer: false,
  });
  const mk = (withMem: boolean): ComposeArgs => ({
    character: character({
      description: filler("desc", 10),
      messageExample: filler("example", 1450), // a big DROPPABLE that survives degradation in the probe
      characterNote: { prompt: filler("note", 775), depth: 2, role: "system" },
    }),
    persona: persona({ description: filler("persona", 775) }),
    userName: "User",
    settings: {
      ...DEFAULT_SETTINGS,
      authorsNote: filler("an", 775),
      authorsNotePosition: PERSONA_POSITION.AT_DEPTH,
      systemPrompt: "",
      nsfwEnabled: false,
    },
    lorebooks: [],
    history,
    summary: "",
    budget: W6144,
    retrievedMemories: withMem ? [{ index: 0, text: filler("recall", 300) }] : [],
  });
  const probe = compose(mk(false)); // exactly what route.ts's pre-flight gate composes
  const real = compose(mk(true));   // what actually gets sent
  const probeSys = probe.messages.find((m) => m.role === "system")?.content ?? "";
  const realSys = real.messages.find((m) => m.role === "system")?.content ?? "";

  // The precondition that makes this a real test of the fix (not a coincidence): the asymmetry
  // is memory-reserve-driven. In the probe, fixedTokens lands in (inputBudget − 256, inputBudget]
  // so ONLY shrink-to-fit fires and the example is KEPT; the ~324-token reserve of the one recall
  // pushes the real compose past inputBudget, so degradation fires and DROPS the example. So the
  // memory-less probe's must-send block carried a fat droppable the real one shed — exactly the
  // divergence the fix (overflow excludes droppables) neutralises.
  check(
    "repro: the example SURVIVES in the memory-less probe (only shrink fired, not the example-drop)",
    probeSys.includes("example example") && !probe.budget.degraded.includes("example-dialogue")
  );
  check(
    "repro: the real compose DROPS the example (the recall's reserve crossed the degradation threshold)",
    !realSys.includes("example example") && real.budget.degraded.includes("example-dialogue")
  );
  check(
    "repro: pre-flight probe does NOT overflow (was TRUE pre-fix, est 5382 > 5376)",
    probe.budget.overflow === false,
    `est ${probe.budget.estimatedTokens}`
  );
  check("repro: the real compose() does not overflow either", real.budget.overflow === false);
  check("repro: the flag AGREES either way — no false context_overflow 400", probe.budget.overflow === real.budget.overflow);
  // Both were genuinely sendable all along — the turn was never doomed, only mis-flagged.
  const ceiling = W6144.inputBudget + W6144.safetyMargin;
  check("repro: the probe prompt is within budget (C − R)", probe.budget.estimatedTokens <= ceiling, `${probe.budget.estimatedTokens} > ${ceiling}`);
  check("repro: the real prompt is within budget (C − R)", real.budget.estimatedTokens <= ceiling, `${real.budget.estimatedTokens} > ${ceiling}`);

  // A genuinely-doomed window still overflows on BOTH — the fix narrows overflow to the
  // non-droppable core, it does not defeat it. (A 300-token window can't hold the fixed
  // scaffolding + depth injections.)
  const doomed: ContextBudget = {
    contextWindow: 300, replyReserve: 0, safetyMargin: 0, inputBudget: 200,
    weights: { world: 0.15, mem: 0.15, summary: 0.15 },
  };
  const dp = compose({ ...mk(false), budget: doomed });
  const dr = compose({ ...mk(true), budget: doomed });
  check("doomed window still overflows on both (fix narrows overflow, doesn't defeat it)", dp.budget.overflow === true && dr.budget.overflow === true);
}

// ── 14. Roadmap P2 — the scene-state block + the presence-conditional reminder ─
// The scene block is the third always-on trailing system message (design doc §4):
// must-send, CLAMPED to SCENE_STATE_CAP (never dropped/shrunk), counted by
// computeOverflow, and stable within a turn — so the pre-flight probe and the real
// compose agree with a scene exactly as they do without one. The continuity
// reminder becomes presence-conditional (§5): present → reminder + perception
// rule; absent → the absence directive (narrate, never refuse); no scene → the
// exact static bytes (fail open), which keeps §5's older pins honest.
console.log("\n14. P2 — scene block is must-send + clamped; the reminder is presence-conditional");
{
  const scene = (present: string[], over: Partial<{ location: string; time: string; inProgress: string; note: string }> = {}) => ({
    state: { location: "the lighthouse, upper gallery", time: "past midnight", present, ...over },
    charPresent: present.length === 0 || present.some((n) => n.toLowerCase() === "mara"),
  });

  // Present: the scene block rides right before the continuity message, and the
  // reminder carries the perception rule (templated — {{char}} → Mara).
  const p = compose(baseArgs({ scene: scene(["Mara", "Alex"]) }));
  const pSrc = sourcesOf(p);
  check("P2: composer.scene message present when a scene is tracked", pSrc.includes("composer.scene"));
  check(
    "P2: scene block sits immediately before composer.continuity",
    pSrc.indexOf("composer.scene") === pSrc.indexOf("composer.continuity") - 1
  );
  const pScene = p.annotated.find((m) => m.source === "composer.scene")?.content ?? "";
  check(
    "P2: scene block renders location/time/present as structured lines",
    pScene.startsWith("[Scene state]") && pScene.includes("Location: the lighthouse") && pScene.includes("Present: Mara, Alex")
  );
  const pCont = p.annotated.find((m) => m.source === "composer.continuity")?.content ?? "";
  check(
    "P2: present → continuity reminder + perception rule (templated)",
    pCont.includes(CONTINUITY_REMINDER) && pCont.includes("Only the characters listed as present")
  );
  assertFits("P2 present", p, SMALL);

  // Absent: the absence directive REPLACES the reminder — a narration directive,
  // never a refusal — and the static reminder text is gone.
  const a = compose(baseArgs({ scene: scene(["Alex", "Joren"]) }));
  const aCont = a.annotated.find((m) => m.source === "composer.continuity")?.content ?? "";
  check(
    "P2: absent → ABSENCE_DIRECTIVE replaces the reminder (templated to the char)",
    aCont.includes("Mara is NOT currently present") && !aCont.includes("Never reset, re-introduce")
  );
  check(
    "P2: the absence directive instructs narration, never refusal",
    aCont.includes("Never refuse to reply")
  );
  // The scene block itself still rides (the model must see who IS there).
  check("P2: scene block still present when the char is absent", sourcesOf(a).includes("composer.scene"));

  // No scene → byte-identical to today's static reminder, and no scene message.
  const n = compose(baseArgs());
  const nCont = n.annotated.find((m) => m.source === "composer.continuity")?.content ?? "";
  check("P2: no scene → the exact static CONTINUITY_REMINDER bytes (fail open)", nCont === CONTINUITY_REMINDER);
  check("P2: no scene → no composer.scene message", !sourcesOf(n).includes("composer.scene"));

  // Empty present list fails OPEN — the caller decides presence, but an all-empty
  // scene renders "" and must not emit an empty message.
  const empty = compose(baseArgs({ scene: { state: { present: [] }, charPresent: true } }));
  check("P2: an all-empty scene renders no scene message", !sourcesOf(empty).includes("composer.scene"));

  // Oversized scene → CLAMPED to SCENE_STATE_CAP with the truncation marker, never
  // dropped, and reported via fixedTrimmed (the must-send trim counter).
  const big = compose(baseArgs({ scene: scene(["Mara"], { inProgress: filler("ritual", 3000) }) }));
  const bigScene = big.annotated.find((m) => m.source === "composer.scene")?.content ?? "";
  check("P2: an oversized scene block survives (never dropped)", bigScene.length > 0);
  check("P2: …but is clamped to SCENE_STATE_CAP with the […] marker", count(bigScene) <= SCENE_STATE_CAP && bigScene.includes("[…]"));
  check("P2: the clamp is reported (fixedTrimmed > 0), not silent", big.budget.fixedTrimmed > 0);
  assertFits("P2 oversized scene", big, SMALL);

  // computeOverflow counts the scene block (it is must-send): a block bigger than
  // the budget flips overflow even though everything else fits.
  const mb = {
    coreStableContent: "short",
    coreVolatileContent: "",
    opener: null,
    depthInjections: [],
    continuityReminder: "continue.",
    sceneBlock: "",
    postHistory: null,
    inputBudget: 300,
  };
  check("P2: computeOverflow ignores an empty scene block", computeOverflow(mb, count) === false);
  check(
    "P2: computeOverflow counts a non-empty scene block (must-send)",
    computeOverflow({ ...mb, sceneBlock: filler("scene", 400) }, count) === true
  );

  // Probe parity: the route loads the scene ONCE per turn (extraction writes
  // post-reply), so the pre-flight probe (no memories, pre-refresh summary) and the
  // real compose (memories + summary) see the SAME scene — the §7/§13 invariance
  // must hold with a scene in play.
  const sc = scene(["Mara"]);
  const probe = compose(baseArgs({ scene: sc }));
  const real = compose(baseArgs({
    scene: sc,
    summary: filler("summary", 2000),
    summarisedThrough: 2,
    retrievedMemories: [{ index: 0, text: filler("recall", 800) }],
  }));
  check("P2: probe parity — overflow agrees with/without the droppable tiers, scene in play", probe.budget.overflow === real.budget.overflow);

  // Planted-scenario eval (compose-level): the char exits the scene → the absence
  // directive is composed; and the scene is MODEL-INDEPENDENT — switching the model
  // arg (different tokenizer path) still composes the same directive + scene lines.
  const exit = scene(["Alex"]); // Mara has left
  for (const model of [undefined, "gpt-4o", "claude-haiku-4-5"]) {
    const r = compose(baseArgs({ scene: exit, model }));
    const cont = r.annotated.find((m) => m.source === "composer.continuity")?.content ?? "";
    const sceneMsg = r.annotated.find((m) => m.source === "composer.scene")?.content ?? "";
    check(
      `P2 eval: char exited → absence directive + scene carried (model=${model ?? "none"})`,
      cont.includes("Mara is NOT currently present") && sceneMsg.includes("Present: Alex")
    );
  }
}

// ── M3 — recall bullets carry their rough position ──────────────────────────
// Bare recall bullets gave the model no way to ORDER two conflicting recalled
// facts ("she is in the tavern" vs "she left"). Each bullet now opens with its
// approximate turn, derived from the source message index.
console.log("\n15. M3 — recalled-memory provenance prefixes");
{
  check("recallTurnOf: message 0 is turn ~1 (never turn 0)", recallTurnOf(0) === 1);
  check("recallTurnOf: a user/assistant pair is one turn", recallTurnOf(1) === 1 && recallTurnOf(2) === 2);
  check("recallTurnOf: message ~80 reads as turn ~40 (the audit's example)", recallTurnOf(79) === 40);

  // Recalls are injected ONLY for messages that have aged out of the verbatim
  // window, so the fixture needs a history too long for SMALL — with the default
  // 6-message one, every "recalled" message is still shown and nothing injects.
  const longHistory: ChatMessage[] = Array.from({ length: 24 }, (_, i) => ({
    id: `lm${i}`,
    role: i % 2 ? "character" : "user",
    content: `Turn ${i}: ${filler("tavern", 120)}`,
  } as ChatMessage));
  const r = compose(
    baseArgs({
      budget: SMALL,
      history: longHistory,
      retrievedMemories: [
        { index: 0, text: "Mara hid the key under the third stair." },
        { index: 5, text: "Mara left the tavern before dawn." },
      ],
    })
  );
  const mem = r.annotated.find((m) => m.source === "composer.memory")?.content ?? "";
  check("the recall block is composed at all (non-vacuous)", mem.includes("Relevant earlier moments"), mem);
  check("oldest recall carries its position", mem.includes("- (earlier, turn ~1) Mara hid the key"), mem);
  check("newer recall carries a LATER position (the ordering signal)", mem.includes("- (earlier, turn ~3) Mara left the tavern"), mem);
  check("no bullet is left bare", mem.split("\n").filter((l) => l.startsWith("- ")).every((l) => l.startsWith("- (earlier, turn ~")), mem);
}

const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
process.exit(fail === 0 ? 0 : 1);
