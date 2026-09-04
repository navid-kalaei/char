// INPUT/OUTPUT BUDGETING for extraction — the named token constants, the slice-
// derived output cap (Concern 5) and the window chunker (Concern 9). Pure +
// synchronous. Split out of the flat entity-extraction.ts; the code below is
// unchanged. The 400 fallback / 800 ceiling / MIN_TOKEN_BLOCK derivations are
// pinned by scripts/context-budget-tests.ts (npm run test:context-budget).

import type { ChatMessage } from "@/lib/chat/chats";
import { MIN_TOKEN_BLOCK } from "@/lib/prompts/context-budget";
import { estimateMessagesTokens } from "@/lib/prompts/tokens";

/** Concern 9 — INPUT-side guardrails. The extraction window (roster + slice) is
 *  budgeted against the model's input context and CHUNKED into sub-batches so an
 *  accumulated backlog (e.g. during a provider outage, while the pointer is held)
 *  can't grow until a single call deterministically overflows context and stalls
 *  forever (the inverse of Concern 5's output truncation). The pointer advances
 *  per committed chunk, so progress is monotonic and a chunk failure can't lose
 *  the whole window. */
export const MAX_EXTRACTION_CHUNKS_PER_TURN = 8;
/** Floor on a chunk's transcript budget — a degenerate (tiny-context) model still
 *  gets a non-trivial chunk rather than one call per message. Shares the
 *  "min useful token block" floor (context-budget.ts) so the two can't drift. */
export const MIN_EXTRACTION_SLICE_TOKENS = MIN_TOKEN_BLOCK;
/** Rough token overhead for the fixed prompt scaffolding (the three "### …" section
 *  headers + the task line) on top of SYSTEM_PROMPT + the rendered roster. */
export const EXTRACTION_PROMPT_OVERHEAD_TOKENS = 48;

/** Concern 5 — OUTPUT-cap sizing. The extractor's output cap is derived from the
 *  slice it reads, not a magic 800: a fact-dense slice introduces more entities and
 *  needs a larger JSON allowance. The allowance scales with the slice's token count
 *  and is bounded above by the budget allocator's world tier (`extractionOutputCap`)
 *  and below by this floor.
 *
 *  The floor was 128, and 128 was too small — because output need scales with HOW MANY
 *  ENTITIES a scene introduces, not with how long it is, and an opening scene is
 *  entity-dense. A ~250-token slice introducing five entities (two characters, an aunt,
 *  a city, a shop) got a 128-token allowance, truncated after two objects, and held its
 *  pointer.
 *
 *  In a live chat that self-heals invisibly: the pointer holds, the window keeps
 *  growing, the cap grows with it, and it eventually fits. It was the chat-import
 *  BACKFILL that exposed it — there the window is FIXED (the whole imported history),
 *  so the identical slice re-truncates forever and the backfill can never finish.
 *
 *  A truncated call is absorbed as COGS (not billed to the user), so the old floor was
 *  paying for calls we threw away. Raising it costs nothing when the room isn't needed
 *  — only tokens actually emitted are billed. */
export const MIN_EXTRACTION_OUTPUT_TOKENS = 512;
/** Output CEILING when no context budget is supplied (older callers/tests that
 *  can't derive a budget-driven bound). This is the UPPER BOUND fed into
 *  `extractionOutputCap()`, NOT a final value — distinct from
 *  FALLBACK_EXTRACTION_OUTPUT_TOKENS below (the value used when a direct caller
 *  skips the cap computation entirely). Replaces the old hard-coded 800 clamp. */
export const DEFAULT_EXTRACTION_OUTPUT_CAP = 800;
/** Hard ceiling on the output reserve chunk planning sets aside. Without it the
 *  ceiling is the allocator's world tier, which clamps at 8000 — a quarter of a
 *  32k extractor spent on JSON that is a few hundred tokens long, and the direct
 *  cause of a 25k-input chunk 400ing on char-extract (2026-09-03 backfill). Also
 *  bounded by the 60 s deadline: at the ~70 tok/s a Mistral Small host sustains,
 *  4096 tokens of output IS the deadline — a chunk that hit that cap (55 s) and
 *  then timed out on retry is what pinned this at 2048 (~30 s worst case). */
export const MAX_EXTRACTION_OUTPUT_TOKENS = 2048;
/** Fraction of the EXTRACTOR window a chunk may fill (input + output). A flat
 *  64/256-token margin is not enough: OpenRouter pre-flights with its OWN rough
 *  estimator ("you requested about N tokens"), so even an exact local tokenizer
 *  drifts by ~1–2% on a 25k chunk and a brim-full plan is rejected before the
 *  provider sees it. Proportional headroom absorbs that drift at every window size. */
export const EXTRACT_WINDOW_FILL = 0.85;
/** Cap on a chunk's transcript regardless of window. The context window says what
 *  FITS; the flat 60 s call deadline (EXTRACTION_TIMEOUT_MS) says what FINISHES —
 *  and a window-sized 23k-token chunk with a 4k JSON allowance did not: both the
 *  structured call and its free-text fallback timed out on every attempt
 *  (2026-09-03, right after the overflow fix). 8k of transcript is a few dozen
 *  messages — prefill is seconds and the JSON stays short — so a backfill drains
 *  as more, smaller, visibly-progressing chunks instead of two calls that never
 *  return. Raise the deadline, not this, if a slow host still trips it. */
export const MAX_EXTRACTION_SLICE_TOKENS = 8192;

/**
 * Slice cap for the Nth RETRY of a backfill job: halve per attempt, floored. A
 * chunk the model cannot finish (a fact-dense explicit stretch emitting a "fact"
 * per sensation until the output cap, or a slow host) is deterministic at a fixed
 * size — retrying the identical chunk five times just parks the job. Halving the
 * transcript halves the entities per call, so the retry actually differs. The
 * pointer advances per committed chunk, so no work is repeated.
 */
export function sliceCapForAttempt(attempts: number): number {
  // Division, not `>>`: a JS shift count is taken mod 32, so `>> 99` would shift
  // by 3 and hand a late retry a BIGGER chunk than an earlier one.
  return Math.max(MIN_EXTRACTION_SLICE_TOKENS, Math.floor(MAX_EXTRACTION_SLICE_TOKENS / 2 ** Math.max(0, attempts)));
}
/** Final output cap used ONLY when a direct/test caller omits `maxOutputTokens`
 *  (the production path always passes a slice-sized, budget-bounded cap — see
 *  `maybeExtractEntities`). Deliberately below DEFAULT_EXTRACTION_OUTPUT_CAP: that
 *  is a ceiling the slice-scaling formula reduces from, whereas this is a flat
 *  standalone default when no scaling ran. Named per audit #8 (was a bare literal). */
export const FALLBACK_EXTRACTION_OUTPUT_TOKENS = 400;
/** Sampling temperature for the extraction call — low so entity capture is
 *  near-deterministic (audit #10, per-task temp). */
export const EXTRACTION_TEMPERATURE = 0.2;


/**
 * The output cap for one chunk: the budget-derived ceiling (its world tier, bounded
 * by MAX_EXTRACTION_OUTPUT_TOKENS upstream), floored at MIN_EXTRACTION_OUTPUT_TOKENS.
 * It deliberately does NOT scale with the slice any more: output need tracks how
 * many ENTITIES a slice touches, not how long it is (see the floor's note above),
 * and the old ×0.5 scaling handed a shrunken retry chunk a 512-token cap — which a
 * looping model's roster copy never finished inside, so the loop could not even be
 * DETECTED (2026-09-03). Reserving the full ceiling costs nothing: only tokens
 * actually emitted are billed, and planning already subtracts the ceiling.
 */
export function extractionOutputCap(ceiling: number): number {
  return Math.max(MIN_EXTRACTION_OUTPUT_TOKENS, Math.floor(ceiling));
}

/**
 * Split the pending window [fromSeq, total) of `history` into contiguous index
 * ranges whose per-chunk VISIBLE transcript fits `sliceBudget` tokens. Hidden
 * messages carry no tokens but stay inside a range so the pointer still advances
 * over them. A single message larger than the budget becomes its own chunk — we
 * never split mid-message (that would silently drop the middle of a turn). Always
 * returns ≥1 range covering the whole window up to `total` (never drops the tail).
 */
export function planChunkRanges(
  history: ChatMessage[],
  fromSeq: number,
  total: number,
  sliceBudget: number,
  modelId: string
): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = [];
  let start = fromSeq;
  let tokens = 0;
  let hasVisible = false;
  for (let i = fromSeq; i < total; i++) {
    const msg = history[i];
    if (!msg || msg.hidden) continue; // absent or no tokens; stays in the range via `to`
    const t = estimateMessagesTokens([msg], modelId);
    // Close the current chunk BEFORE this message when it would overflow — but only
    // once the chunk already holds a visible message, so an over-budget lone message
    // still forms its own chunk instead of an empty one.
    if (hasVisible && tokens + t > sliceBudget) {
      ranges.push({ from: start, to: i });
      start = i;
      tokens = 0;
      hasVisible = false;
    }
    tokens += t;
    hasVisible = true;
  }
  ranges.push({ from: start, to: total }); // final chunk absorbs any trailing hidden
  return ranges;
}
