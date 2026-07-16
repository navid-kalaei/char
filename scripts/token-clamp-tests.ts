// The shared input-bounding helpers (src/lib/token-clamp.ts) + the two call sites that
// were force-feeding a model more than it can accept. Pure — no server, no DB, no LLM.
//
// THE BUG CLASS. Four places independently decided some content was non-droppable and
// then sent it at ANY size. Two were fixed in compose() (§11.3 depth injections, §11.21
// the newest turn). These are the other two, and they live one layer over — in the
// MEMORY pipeline, where a failure is quieter because both callers are best-effort:
//
//  1. THE EXTRACTOR. planChunkRanges packs messages up to a slice budget but must still
//     emit a chunk for a message that busts the budget alone ("an over-budget lone
//     message still forms its own chunk" — an empty chunk would stall the pointer). That
//     chunk was then sent unclamped: measured, a 60k-char paste on a 4k model = a 15,004
//     token call against a 2,328-token slice budget → hard error → three of those and the
//     chat's extraction circuit breaker pauses memory.
//
//  2. THE SUMMARISER. Its OUTPUT was budgeted; its INPUT never was. The transcript was
//     rendered whole. That is invisible turn-to-turn (the pointer advances, so each
//     refresh folds a couple of messages) — until the pointer RESETS to 0, which is what
//     chats.ts's invalidateDerivedFrom does whenever a message inside the summarised
//     range is edited or truncated. Measured: a 300-message chat on an 8k model then
//     produces a 19,661-token call against a 7,424-token budget. It fails, the failure is
//     swallowed (best-effort), and the identical doomed slice is retried EVERY turn — the
//     chat's summary is dead permanently.
//
// THE FIX, one shape for both: clamp what cannot be dropped, and make the pointer always
// advance so a backlog DRAINS across turns instead of stalling on a call that can never
// succeed.
//
// Run: npm run test:token-clamp

import {
  clampMessagesToBudget,
  clampToTokens,
  takeSliceWithinBudget,
  TRUNCATION_MARKER,
} from "../src/lib/prompts/token-clamp.ts";
import { budgetKeepFrom, summaryInputBudget } from "../src/lib/memory/chat-summarisation.ts";
import { planChunkRanges } from "../src/lib/entity-extraction/budgeting.ts";
import { computeContextBudget } from "../src/lib/prompts/context-budget.ts";
import { estimateMessagesTokens, estimateTokens } from "../src/lib/prompts/tokens.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings/settings-schema.ts";
import type { ChatMessage } from "../src/lib/chat/chats.ts";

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

const count = (t: string) => estimateTokens(t);
const msg = (id: string, content: string, hidden = false): ChatMessage =>
  ({ id, role: "user", content, hidden } as ChatMessage);

// ── 1. clampToTokens ────────────────────────────────────────────────────────
console.log("\n1. clampToTokens — the one truncator");
{
  const text = "word ".repeat(1000);
  check("under the cap → returned untouched", clampToTokens(text, 5000, count) === text);
  const cut = clampToTokens(text, 100, count);
  check("over the cap → clamped to the cap", count(cut) <= 100, `${count(cut)}`);
  check("carries the truncation marker", cut.endsWith(TRUNCATION_MARKER));
  check("keeps the start of the text", cut.startsWith("word word"));
  check("cap 0 → empty string", clampToTokens(text, 0, count) === "");
}

// ── 2. clampMessagesToBudget ────────────────────────────────────────────────
console.log("\n2. clampMessagesToBudget — bound each message, never drop one");
{
  const messages = [
    msg("a", "short one"),
    msg("b", "huge ".repeat(5000)),
    msg("c", "short two"),
  ];
  const { messages: out, trimmed } = clampMessagesToBudget(messages, 200);
  check("message COUNT is preserved (a dropped turn is a lost turn)", out.length === 3);
  check("the oversized message is clamped", count(out[1]?.content ?? "") <= 200);
  check("the small messages are byte-identical", out[0]?.content === "short one" && out[2]?.content === "short two");
  check("the trim is reported", trimmed > 0);
  check("the ORIGINAL is not mutated (we clamp the copy we send, never the record)", messages[1]?.content.length === "huge ".repeat(5000).length);
  check("no budget (Infinity) → nothing clamped", clampMessagesToBudget(messages, Infinity).trimmed === 0);
}

// ── 3. The extractor's lone oversized chunk ─────────────────────────────────
// Reproduces the measured case, then proves the clamp bounds it.
console.log("\n3. Extractor: a lone message wider than the whole slice budget");
{
  const budget = computeContextBudget({
    contextWindow: 4096, maxOutput: 4096, targetReply: 512,
    reasoningReserveMultiplier: 1, exactTokenizer: false,
  });
  const paste = "wordy ".repeat(10000); // 60k chars ≈ 15k tokens — under the 100k edge cap
  const history = [msg("a", "hello"), msg("b", "hi there"), msg("c", paste)];
  const sliceBudget = Math.max(256, budget.inputBudget - 400 - 600);

  const ranges = planChunkRanges(history, 0, history.length, sliceBudget, "");
  const lone = ranges.at(-1);
  check("the planner still emits a chunk for it (an empty chunk would stall the pointer)", !!lone);

  const rawTokens = estimateMessagesTokens(history.slice(lone?.from ?? 0, lone?.to ?? 0), "");
  check(
    "PRE-FIX the raw chunk really is over-context (this is the bug, not a hypothetical)",
    rawTokens > sliceBudget,
    `${rawTokens} vs ${sliceBudget}`
  );

  const { messages: clamped, trimmed } = clampMessagesToBudget(
    history.slice(lone?.from ?? 0, lone?.to ?? 0).filter((m) => !m.hidden),
    sliceBudget
  );
  check("POST-FIX the chunk fits the slice budget", estimateMessagesTokens(clamped, "") <= sliceBudget + 8, `${estimateMessagesTokens(clamped, "")}`);
  check("the message is still THERE (clamped, not dropped)", clamped.length === 1 && (clamped[0]?.content ?? "").startsWith("wordy"));
  check("the trim is reported so it can be logged, not swallowed", trimmed > 0);
}

// ── 4. The summariser's stalled backlog ─────────────────────────────────────
// The reset-to-0 case: 300 messages, 8k model. Pre-fix one 19,661-token call vs a
// 7,424-token budget, failing identically every turn. Post-fix it DRAINS.
console.log("\n4. Summariser: an edit resets the pointer and hands it the whole history");
{
  const budget = computeContextBudget({
    contextWindow: 8192, maxOutput: 8192, targetReply: 512,
    reasoningReserveMultiplier: 1, exactTokenizer: false,
  });
  const history: ChatMessage[] = Array.from({ length: 300 }, (_, i) =>
    msg(`m${i}`, `Turn ${i}: ` + "the tavern door creaks and the fire pops softly ".repeat(6))
  );
  const keepFrom = budgetKeepFrom(history, 0, budget, undefined);
  const inputBudget = summaryInputBudget(budget, DEFAULT_SETTINGS.summaryPrompt, "", undefined);

  const rawTokens = estimateMessagesTokens(history.slice(0, keepFrom), "");
  check(
    "PRE-FIX the whole-backlog slice is over-context (the measured 19,661 vs 7,424)",
    rawTokens > budget.inputBudget,
    `${rawTokens} vs ${budget.inputBudget}`
  );

  // Drain it the way the route now does: fold what fits, advance the pointer, repeat.
  let pointer = 0;
  let calls = 0;
  const seen = new Set<number>();
  while (pointer < keepFrom && calls < 50) {
    const slice = takeSliceWithinBudget(history, pointer, keepFrom, inputBudget, undefined);
    const tokens = estimateMessagesTokens(slice.messages, "");
    check(
      `drain call ${calls + 1}: the slice fits the input budget`,
      tokens <= inputBudget + 8,
      `${tokens} > ${inputBudget}`
    );
    check(`drain call ${calls + 1}: the pointer ADVANCED (no stall)`, slice.end > pointer);
    check(`drain call ${calls + 1}: the pointer is monotonic`, !seen.has(slice.end));
    seen.add(slice.end);
    pointer = slice.end;
    calls++;
  }
  check("the backlog DRAINS to completion instead of retrying a doomed call forever", pointer === keepFrom, `stopped at ${pointer}/${keepFrom} after ${calls} calls`);
  check("it takes more than one turn (so the partial flag is meaningful)", calls > 1, `${calls} calls`);
  console.log(`    drained ${keepFrom} messages in ${calls} budgeted calls (was: 1 call that always failed)`);
}

// ── 5. Progress is guaranteed even for a message bigger than the whole budget ─
// The stall-proof property. If a single message exceeds the entire input budget, the
// slice must STILL advance — clamping that message — or the pointer never moves and the
// chat's summary/memory is stuck forever. This is the assertion that fails if someone
// "fixes" takeSliceWithinBudget by skipping messages that don't fit.
console.log("\n5. A single message bigger than the whole budget still advances the pointer");
{
  const history = [msg("a", "tiny"), msg("b", "enormous ".repeat(20000)), msg("c", "tiny")];
  const s1 = takeSliceWithinBudget(history, 0, 3, 300);
  check("first slice takes what fits", s1.end >= 1);

  const s2 = takeSliceWithinBudget(history, 1, 3, 300); // starts ON the monster
  check("the monster message alone still advances the pointer", s2.end === 2, `end=${s2.end}`);
  check("…and it is clamped to the budget", estimateMessagesTokens(s2.messages, "") <= 308);
  check("…and reported as trimmed", s2.trimmed > 0);
  check("…and flagged partial (a backlog remains)", s2.partial === true);

  const empty = takeSliceWithinBudget(history, 3, 3, 300);
  check("an empty range is a no-op (end === from, nothing to fold)", empty.end === 3 && empty.messages.length === 0);
}

// ── 6. Hidden messages ──────────────────────────────────────────────────────
// They cost no tokens (excluded from the prompt) but the pointer must still move PAST
// them, or a run of hidden messages stalls the high-water mark.
console.log("\n6. Hidden messages cost nothing but the pointer still passes them");
{
  const history = [msg("a", "visible"), msg("b", "hidden one", true), msg("c", "visible two")];
  const s = takeSliceWithinBudget(history, 0, 3, 10000);
  check("the pointer covers the hidden message", s.end === 3);
  check("the hidden message is NOT sent to the model", s.messages.every((m) => !m.hidden) && s.messages.length === 2);
}

const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
process.exit(fail === 0 ? 0 : 1);
