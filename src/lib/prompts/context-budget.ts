// Model-capability-aware context budget allocator (roadmap P0; memory doc §3.1).
//
// Replaces the fixed `maxContextTokens = 8192` heritage budget. The context
// window, reply reserve, summary length, and how many raw turns stay verbatim
// are NOT independent hand-set knobs — they are all DERIVED from the model that
// is about to be called, recomputed every turn (char supports in-chat model
// switching, so the same chat can move 200k → 8k → 200k and the budget must
// track it). Pure + synchronous so it's trivially unit-testable.

/** Tokenizer safety margins — single source of truth, imported by the composer
 * (`prompt-composer.ts`) so both the budget allocator and the legacy input-ceiling
 * path stay in sync. Do not re-hardcode these literals anywhere. */
export const SAFETY_MARGIN_EXACT = 64;
// NOTE: `256` here is a TOKENIZER MARGIN and only *coincidentally* equals
// MIN_TOKEN_BLOCK below — a different concept. Do NOT dedup the two (audit #8).
export const SAFETY_MARGIN_HEURISTIC = 256;

/** Share of a window's input room kept free for the PROVIDER's token estimate.
 * OpenRouter rejects `prompt + max_tokens > window` before any host sees the
 * request, using its own rough estimator ("you requested about N tokens"), not the
 * model's tokenizer. Measured 2026-11-02 on `char-rp` against RP prose: 1.050× our
 * exact Llama-3 count at 8k, 1.046× at 16k, 1.045× at 24k. A flat 64-token margin
 * cannot absorb a proportional drift, so long `char-rp` chats 400'd forever as
 * "This conversation is too long". 6% covers the measured 5% with a point spare.
 * Same lesson the extractor learned first (`EXTRACT_WINDOW_FILL`). */
export const PROVIDER_ESTIMATE_HEADROOM = 0.06;

/** Total input margin for `room` tokens of input (window − reply reserve): the
 * tokenizer margin plus the provider-estimate headroom. The ONE formula every
 * window-sized input budget uses (allocator, composer legacy path, task executor). */
export function inputMargin(room: number, exactTokenizer: boolean): number {
  const tokenizerMargin = exactTokenizer ? SAFETY_MARGIN_EXACT : SAFETY_MARGIN_HEURISTIC;
  return tokenizerMargin + Math.ceil(Math.max(0, room) * PROVIDER_ESTIMATE_HEADROOM);
}

// ── Reply length (the user's `connection.maxTokens`) ─────────────────────────
// Three constants, ONE home (client-safe leaf), every consumer imports them:
// the settings schema default, the settings clamp, the PATCH body schema, the
// Connection form, the chat menu, check-env's rule and the drift guard in
// scripts/context-budget-tests.ts. The resolver that turns a setting into a
// per-turn cap is `resolveReplyCap` (src/lib/billing/reply-cap.ts).
/** Seed default for a NEW user's reply length (visible tokens). 0 = the model
 *  max sentinel below — any fixed number (300, then 1024) truncated replies. */
export const DEFAULT_REPLY_TOKENS = 0;
/** Platform ceiling on VISIBLE reply tokens. Bounds the wallet hold and the
 *  worst-case cost of one looping reply; "0 = model max" resolves under it. */
export const REPLY_TOKENS_CEILING = 16_384;
/** The "let the model decide" sentinel: resolves to the model's real output
 *  limit, bounded by REPLY_TOKENS_CEILING (never truly uncapped). */
export const REPLY_TOKENS_MODEL_MAX = 0;

// ── Shared token/reserve constants (audit #8: "the dangerous kind") ──────────
// These were each duplicated across files that must stay in sync. This leaf
// module imports nothing, so it's the cycle-safe single home; consumers
// (entity-extraction, summariser, char-catalog) import from here.

/** The smallest token block worth allocating — below this a tier/slice/roster is
 * starved past usefulness. One source for the per-tier floors here AND the
 * extraction slice/roster minimums (entity-extraction.ts). */
export const MIN_TOKEN_BLOCK = 256;

/** Upper bound on a reasoning model's completion-reserve multiplier. Caps both
 * the on-load config clamp (char-catalog.ts) and the defensive budget-side clamp
 * (clampMult below) so a typo can't lock a huge wallet HOLD — the two MUST agree,
 * so they share this const. */
export const MAX_REASONING_MULTIPLIER = 10;

/** Hard ceiling on summariser output tokens (the summariser's `summaryBudgetTokens`
 * is clamped to this; the combined-pass fallback in entity-extraction uses it too).
 * A token cap — distinct from CANON_MAX_CHARS (chars) which happens to share 600. */
export const SUMMARY_MAX_TOKENS = 600;

/**
 * Resolve C for the model about to be called. Auto-detection always wins:
 * branded catalog → live/snapshot caps. Only when neither knows it do we fall to
 * the user's manual `override` (0 = unset), and finally the operator ceiling.
 * Keeps the manual knob a safety net for undetectable providers, never an
 * override of a known window.
 */
export function resolveContextWindow(opts: {
  detected: number | null | undefined;
  override: number | null | undefined;
  fallback: number;
}): number {
  return opts.detected ?? (opts.override && opts.override > 0 ? opts.override : null) ?? opts.fallback;
}

/** Elastic-tier split weights (memory doc §3.1 step 3). History takes the rest. */
export interface BudgetWeights {
  world: number;
  mem: number;
  summary: number;
}
export const DEFAULT_WEIGHTS: BudgetWeights = { world: 0.15, mem: 0.15, summary: 0.15 };

/** Per-tier clamps so a huge window doesn't bloat one tier and a tiny one isn't
 * starved below something useful. Tuned empirically; scale with the window. */
const CLAMPS = {
  world: { min: MIN_TOKEN_BLOCK, max: 8000 },
  mem: { min: MIN_TOKEN_BLOCK, max: 8000 },
  summary: { min: MIN_TOKEN_BLOCK, max: 4000 },
  // Not an elastic tier — a ceiling on ONE depth injection (see depthInjectionCap).
  depth: { min: MIN_TOKEN_BLOCK, max: 4000 },
};

/** Share of the input budget one depth injection may take. Same 0.15 shape as the
 * elastic tiers, but a CAP, not an allocation: depth content is non-droppable, so
 * it's bounded rather than trimmed away. */
const DEPTH_INJECTION_WEIGHT = 0.15;

/**
 * Ceiling (tokens) for the scene-state block (roadmap P2) — always-on, must-send,
 * CLAMPED not dropped, like the depth injections. A defensive backstop only: the
 * scene's fields are char-capped at write time (SCENE_CAPS in
 * chat-memory-entities.ts, ~250 tokens worst case), so a normal scene never
 * reaches this. A flat constant, not budget-derived — the block must survive on
 * the smallest window (that is its whole point, design doc §4: "cheap, so it
 * survives every truncation").
 */
export const SCENE_STATE_CAP = 400;

/**
 * Ceiling (tokens) for a SINGLE depth injection — persona@depth, author's note
 * @depth, a lorebook AT_DEPTH_* entry, or the card's character note.
 *
 * Depth content is pinned right next to the generation point precisely because the
 * user wants it to survive; graceful degradation (§3.2) therefore never drops it.
 * Non-droppable content must instead be BOUNDED, or it silently eats the window:
 * none of its sources carries a length cap (persona.description, settings.authorsNote,
 * lorebook entry.content, and the card's `depth_prompt`), so one oversized note could
 * push the fixed block past `inputBudget` with nothing left to degrade. Truncated
 * beats vanished. `Infinity` (budgeting disabled) means no clamp.
 */
export function depthInjectionCap(inputBudget: number): number {
  if (!Number.isFinite(inputBudget)) return Infinity;
  const ceil = Math.max(0, inputBudget);
  return clamp(ceil * DEPTH_INJECTION_WEIGHT, CLAMPS.depth.min, CLAMPS.depth.max, ceil);
}

export interface BudgetInputs {
  /** C — model context length (input+output total). */
  contextWindow: number;
  /** O_max — max output tokens the model allows (may be < C). */
  maxOutput: number;
  /** Target visible reply tokens for RP (e.g. connection.maxTokens). */
  targetReply: number;
  /** M — reasoning-reserve multiplier (1 for non-thinking; reused from billing). */
  reasoningReserveMultiplier: number;
  /** True when a real tokenizer is loaded (exact counts → smaller margin). */
  exactTokenizer: boolean;
  weights?: BudgetWeights;
}

export interface ContextBudget {
  contextWindow: number;
  /** R — reserved for reasoning + reply: min(O_max, targetReply × M). */
  replyReserve: number;
  /** S — tokenizer margin + provider-estimate headroom (`inputMargin`). */
  safetyMargin: number;
  /** C − R − S. The hard ceiling for ALL prompt input this turn. */
  inputBudget: number;
  weights: BudgetWeights;
}

/**
 * Step 1–2: reserve the reply (accounting for reasoning) and derive the total
 * input budget. `R = min(O_max, targetReply × M)`, `inputBudget = C − R − S`.
 */
export function computeContextBudget(inp: BudgetInputs): ContextBudget {
  const C = Math.max(1, Math.floor(inp.contextWindow || 1));
  const M = clampMult(inp.reasoningReserveMultiplier);
  const target = Math.max(1, Math.floor(inp.targetReply || 1));
  const oMax = Math.max(1, Math.floor(inp.maxOutput || target));
  const replyReserve = Math.min(oMax, target * M);
  const safetyMargin = inputMargin(C - replyReserve, inp.exactTokenizer);
  const inputBudget = Math.max(0, C - replyReserve - safetyMargin);
  return {
    contextWindow: C,
    replyReserve,
    safetyMargin,
    inputBudget,
    weights: inp.weights ?? DEFAULT_WEIGHTS,
  };
}

export interface ElasticSplit {
  /** lorebook + dynamic entities */
  world: number;
  /** vector recall */
  mem: number;
  /** running-summary length ceiling */
  summary: number;
  /** raw verbatim turns get the rest */
  history: number;
  /** True when even the fixed block doesn't fit → degrade (§3.2). */
  overflow: boolean;
}

/**
 * Step 3: split the remainder after the fixed (must-send) block F across the
 * elastic tiers, clamped, with history taking the balance. When `F` exceeds the
 * whole input budget, every tier is 0 and `overflow` is set so the caller runs
 * graceful degradation (§3.2) instead of silently overflowing.
 */
export function splitElastic(budget: ContextBudget, fixedTokens: number): ElasticSplit {
  const elastic = budget.inputBudget - Math.max(0, fixedTokens);
  if (elastic <= 0) {
    return { world: 0, mem: 0, summary: 0, history: 0, overflow: true };
  }
  const w = budget.weights;
  const world = clamp(elastic * w.world, CLAMPS.world.min, CLAMPS.world.max, elastic);
  const mem = clamp(elastic * w.mem, CLAMPS.mem.min, CLAMPS.mem.max, elastic);
  const summary = clamp(elastic * w.summary, CLAMPS.summary.min, CLAMPS.summary.max, elastic);
  const history = Math.max(0, elastic - world - mem - summary);
  return { world, mem, summary, history, overflow: false };
}

function clamp(v: number, min: number, max: number, ceil: number): number {
  // Never exceed the remaining elastic; if even the floor doesn't fit, take all
  // that's left (history will then be 0 — degradation handles a too-small model).
  const top = Math.min(max, ceil);
  if (min > top) return Math.max(0, top);
  return Math.min(Math.max(Math.floor(v), min), top);
}

function clampMult(m: number): number {
  const n = Number(m);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(MAX_REASONING_MULTIPLIER, n);
}
