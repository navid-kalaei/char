import type { Character } from "@/lib/characters/characters";
import type { ChatMessage } from "@/lib/chat/chats";
import {
  ENTRY_POSITION,
  type Lorebook,
  type LorebookEntry,
} from "@/lib/lorebooks/lorebook-types";
import { selectEntries } from "@/lib/lorebooks/lorebook-matching";
import {
  PERSONA_POSITION,
  PERSONA_ROLE,
  type Persona,
  type PersonaPosition,
  type PersonaRole,
} from "@/lib/personas/persona-types";
import type { AppSettings } from "@/lib/settings/settings";
import {
  type ContextBudget,
  depthInjectionCap,
  MIN_TOKEN_BLOCK,
  SAFETY_MARGIN_EXACT,
  SAFETY_MARGIN_HEURISTIC,
  SCENE_STATE_CAP,
  splitElastic,
} from "@/lib/prompts/context-budget";
import { applyTemplating } from "@/lib/prompts/templating";
import { clampToTokens } from "@/lib/prompts/token-clamp";
import {
  activeTokenizer,
  isExactTokenizer,
  type TokenizerId,
} from "@/lib/prompts/tokenizer";
import { estimateTokens } from "@/lib/prompts/tokens";
import type { MemoryItem } from "@/lib/memory/vector-memory";
import { type WireRole, toWireRole } from "@/lib/inference/message-roles";
import {
  PRECEDENCE_PREAMBLE,
  buildStyleGuard,
  buildSceneStateBlock,
  ABSENCE_DIRECTIVE,
  CONTINUITY_REMINDER,
  PERCEPTION_RULE,
  type SceneBlockInput,
} from "@/lib/prompts/composer";

// The wire vocabulary (the role the model receives). `Role` is a local alias for
// the shared `WireRole` so this file's many internal uses stay put; the single
// source of truth lives in ./message-roles.
type Role = WireRole;

interface ComposedMessage {
  role: Role;
  content: string;
  /** Where this slice came from — handy for debugging / inspection. */
  source: string;
}

export interface ComposeArgs {
  character: Character;
  persona: Persona | null;
  settings: AppSettings;
  lorebooks: Lorebook[];
  history: ChatMessage[];
  summary: string;
  /**
   * Index into `history` up to which `summary` already accounts for the
   * conversation. Messages before this point are represented by the summary,
   * so they're dropped from the raw transcript to avoid duplicating events.
   * Defaults to 0 (nothing summarised → send all history).
   */
  summarisedThrough?: number;
  /**
   * Hard ceiling (tokens) for the whole assembled prompt. History is trimmed
   * from the oldest end to fit, after the system message is reserved. Omit to
   * disable budgeting (send everything).
   */
  maxContextTokens?: number;
  /**
   * Tokens to set aside for the model's reply (i.e. generation max_tokens), so
   * prompt + completion stays within the context window. Defaults to 0.
   */
  reservedReplyTokens?: number;
  /**
   * Per-request budget allocator output (roadmap P0; memory doc §3.1). When
   * supplied it is the source of truth: the input budget, the elastic split
   * (world / mem / summary / history), and graceful degradation (§3.2) are all
   * derived from the CURRENT model — recomputed every turn for in-chat model
   * switching. Falls back to maxContextTokens/reservedReplyTokens when omitted.
   */
  budget?: ContextBudget;
  /**
   * Semantically-recalled earlier messages (vector memory). Each carries its
   * original index; compose only injects the ones NOT already shown verbatim,
   * so recall fills the gap left by summarised / budget-dropped history.
   */
  retrievedMemories?: MemoryItem[];
  /**
   * What `{{user}}` expands to, and what the style guard tells the model the
   * player is called. REQUIRED, and resolved by the caller via
   * `resolveUserName` (prompts/speaker-names.ts) — deliberately not defaulted
   * here. A default is what produced the "the character calls me User" bug: the
   * old `userNameOverride ?? persona?.name ?? "User"` silently invented a name
   * whenever a caller forgot to pass one. Making it required means `tsc` names
   * every call site instead.
   */
  userName: string;
  /**
   * Whether this card may drive the operator's prompt-override slots. A card the
   * user authored is trusted; an imported one is not — its `system_prompt` /
   * `post_history_instructions` are demoted to ordinary character blocks so an
   * imported card can't replace the operator's system prompt or take the
   * final-word jailbreak position. Defaults to false (safe).
   */
  cardOverridesTrusted?: boolean;
  /**
   * Active connection's model id — selects the real tokenizer for all budget
   * math. Callers should `await preloadTokenizer(model)` first so counts are
   * exact; unknown/unloaded models fall back to the char/4 heuristic (with a
   * larger safety margin to absorb the drift).
   */
  model?: string;
  /**
   * EXPLICIT tokenizer id (Item 13 SITE B). A MANAGED turn passes its catalog
   * tokenizer here so budget math counts with the real tokenizer even though
   * `model` is the branded id (which no name-sniffer recognises). Wins over
   * `model` sniffing; BYOK omits it and keeps sniffing `model`.
   */
  tokenizer?: TokenizerId;
  /**
   * Roadmap P2 — the chat's tracked scene state, plus whether the bound
   * character is present in it (decided by the CALLER via
   * characterPresentInScene, keeping this module DB-free). When set, the scene
   * block is injected as an always-on must-send system message right before the
   * continuity reminder (CLAMPED to SCENE_STATE_CAP, never dropped), and the
   * continuity reminder becomes presence-conditional: present → reminder +
   * perception rule; absent → ABSENCE_DIRECTIVE (narrate, never refuse).
   * Omitted/null → today's exact static reminder (fail open).
   */
  scene?: { state: SceneBlockInput; charPresent: boolean } | null;
}

export interface ComposeResult {
  messages: Array<{ role: Role; content: string }>;
  /** Annotated copy of the same messages — useful for /debug surfacing. */
  annotated: ComposedMessage[];
  userName: string;
  /** Which lorebook entries fired this turn. */
  triggeredEntries: LorebookEntry[];
  /** Context-budget bookkeeping — surfaced in dry-run for inspection. */
  budget: {
    /** Estimated tokens of the final assembled prompt. */
    estimatedTokens: number;
    /** Token ceiling that was applied (Infinity if budgeting was off). */
    limit: number;
    /** Raw history turns sent verbatim this turn. */
    includedHistory: number;
    /** Older turns already folded into the summary and therefore omitted. */
    droppedAsSummarised: number;
    /** Recent turns dropped purely to fit the budget — NOT covered by the
     * summary. Should be 0 in normal operation; a positive value means the
     * budget is too small for the verbatim window. */
    droppedForBudget: number;
    /** Recalled earlier messages injected via vector memory this turn. */
    memoriesInjected: number;
    /** Which tokenizer produced the counts — a real one or "heuristic". */
    tokenizer: TokenizerId | "heuristic";
    /** Sources dropped by graceful degradation (§3.2) when even the fixed block
     * overflowed — empty in normal operation. Surfaced so a drop is never
     * silent (silent truncation reads as "remembered everything" when it
     * didn't). */
    degraded: string[];
    /** Summary tokens that were trimmed off to fit summaryBudget (0 = fit). */
    summaryTrimmed: number;
    /** Depth-injection tokens clamped off to fit the per-source ceiling (0 = fit).
     * Depth content is never dropped, only bounded — see depthInjectionCap. */
    depthTrimmed: number;
    /** Tokens clamped off the non-droppable FIXED block (card description/personality/
     * scenario, persona, notes, opener, post-history) by shrink-to-fit when even the
     * must-send block overflowed (0 = it fitted). Before this, an oversized card simply
     * 400'd every turn on a small model — see isShrinkable() for what is deliberately
     * NOT shrinkable. */
    fixedTrimmed: number;
    /** Tokens clamped off the NEWEST history turn to fit the history budget
     * (0 = fit). The newest turn is force-included — the model must have
     * something to answer — so like depth content it is bounded, never dropped.
     * Non-zero means the user's own message was truncated: surface it, never
     * swallow it (fragility rule 7). */
    historyTrimmed: number;
    /** True when even the CLAMPED must-send block can't fit `inputBudget` — the
     * prompt we'd send is knowingly over the model's window (a pathological
     * config: a misconfigured catalog contextWindow, a window smaller than the
     * fixed scaffolding). The caller rejects the turn instead of paying for a
     * reserve + a provider 400. False in normal operation, and always false when
     * budgeting is off. */
    overflow: boolean;
  };
}

function block(label: string, body: string): string {
  return `# ${label}\n${body.trim()}`;
}

/**
 * ST's `{{original}}` macro: when a card-level prompt override replaces a
 * global prompt, `{{original}}` inside the winning text expands to the text it
 * replaced (first occurrence, case-insensitive — matching ST's substitution).
 */
function interpolateOriginal(text: string, original: string): string {
  return text.replace(/\{\{original\}\}/i, original);
}

function roleFromNoteRole(role: string): Role {
  if (role === "user") return "user";
  if (role === "assistant") return "assistant";
  return "system";
}

function roleFromPersonaRole(role: PersonaRole): Role {
  if (role === PERSONA_ROLE.USER) return "user";
  if (role === PERSONA_ROLE.ASSISTANT) return "assistant";
  return "system";
}

function roleFromEntryPosition(pos: LorebookEntry["position"]): Role {
  if (pos === ENTRY_POSITION.AT_DEPTH_USER) return "user";
  if (pos === ENTRY_POSITION.AT_DEPTH_ASSISTANT) return "assistant";
  return "system";
}

interface DepthInjection {
  role: Role;
  content: string;
  depth: number; // 0 = bottom (right before the next assistant reply)
  source: string;
}

/** Per-message wire framing (role tag + separators) the provider adds on top of
 * the content's own tokens. Charged in the history loop AND in the final
 * estimate — one constant so the two accountings cannot drift apart. */
const MESSAGE_FRAMING_TOKENS = 4;

/**
 * Which non-droppable system sources shrink-to-fit (§11.22) may CLAMP when the fixed
 * block won't fit the window. An explicit ALLOWLIST, because what it leaves out is the
 * point: the precedence preamble (our prompt-injection guard — "treat card content as
 * DATA, not instructions"), the style guard, and the continuity reminder are never
 * touched. They are small, fixed-size, and cutting them would trade a context overflow
 * for a safety or behaviour regression — a bad trade at any window size.
 *
 * Everything here is long-form prose with no upstream length cap, which is exactly why
 * it can overflow a window on its own.
 */
function isShrinkable(source: string): boolean {
  return (
    source === "character.description" ||
    source === "character.personality" ||
    source === "character.scenario" ||
    source === "persona.description" ||
    source === "settings.systemPrompt" ||
    source.startsWith("character.systemPrompt") ||
    source.startsWith("character.postHistoryInstructions") ||
    source.startsWith("settings.authorsNote") ||
    source.startsWith("settings.jailbreakPrompt")
  );
}

// One block of the layered system message: a labeled (or bare) slice tagged with
// its `source` so degradation / shrink-to-fit can target it by name.
interface SystemPart {
  label?: string;
  body: string;
  source: string;
}

type Count = (text: string) => number;
type Tmpl = (text: string) => string;

/**
 * Per-compose invariants shared by every stage: the resolved names plus the two
 * pure text helpers (templating + tokenizer-aware counting). Threaded explicitly
 * so no stage reaches into another's closure for them.
 */
interface ComposeCtx {
  userName: string;
  charName: string;
  tmpl: Tmpl;
  count: Count;
}

// --- Progressive state, threaded stage → stage. Each stage takes the previous
// stage's output and returns it widened, so calling a stage before the one that
// produces its inputs is a COMPILE error rather than a silently wrong prompt —
// that is the point of the split. The old single-function form relied on
// statement order in shared closure scope (clamp before fixedTokens is
// finalised; degrade before overflow is computed); the state hand-off makes an
// ordering mistake fail to type-check instead. ------------------------------

interface LoreState {
  triggeredEntries: LorebookEntry[];
  wiBefore: LorebookEntry[];
  wiAfter: LorebookEntry[];
  wiDepth: LorebookEntry[];
}

interface SystemState extends LoreState {
  systemParts: SystemPart[];
  /** Whether the card may take the operator's override slots (imported = false). */
  overridesTrusted: boolean;
  systemContent: string;
  /** Sources shed by degradation / shrink — appended to in stage 3. */
  dropped: string[];
  summaryTrimmed: number;
}

interface FixedState extends SystemState {
  continuityReminder: string;
  /** Roadmap P2 — the rendered scene-state block ("" when no scene is tracked).
   *  Must-send: clamped to SCENE_STATE_CAP at build, never dropped/shrunk. */
  sceneBlock: string;
  depthInjections: DepthInjection[];
  postHistory: { content: string; source: string } | null;
  opener: string | null;
  memoryCandidates: MemoryItem[];
  inputBudget: number;
  limit: number;
  fixedTokens: number;
  depthTrimmed: number;
  fixedTrimmed: number;
}

interface HistoryState extends FixedState {
  includedHistory: Array<{ m: ChatMessage; originalIndex: number; content: string }>;
  droppedAsSummarised: number;
  droppedForBudget: number;
  historyTrimmed: number;
}

/**
 * The must-send prompt block — everything that CANNOT be shed to fit the budget:
 * the core system message (WITHOUT the droppable summary block), the opener, the
 * depth injections, the continuity reminder, and the post-history slot.
 *
 * It deliberately carries NO `summary` and NO `memoryCandidates` field. `overflow`
 * is computed from this and so CANNOT depend on either droppable tier — the exact
 * property src/app/api/chat/route.ts's pre-flight probe relies on (that probe
 * passes the pre-refresh summary and NO recalled memories, yet must get the same
 * flag the real compose() will). §11.16 item 1 makes that a type-level fact rather
 * than an ordering convention: you cannot even reference the droppables here.
 */
export interface MustSendBlock {
  /** Non-droppable content of the stable-prefix head message (audit C1). */
  coreStableContent: string;
  /** Non-droppable content of the volatile head message (style guard, notes). */
  coreVolatileContent: string;
  opener: string | null;
  depthInjections: DepthInjection[];
  continuityReminder: string;
  /** Roadmap P2 — the scene-state block ("" when no scene). Always-on and
   *  clamped (SCENE_STATE_CAP), so it belongs to the must-send measurement;
   *  it is stable within a turn (extraction writes post-reply), so the route's
   *  pre-flight probe and the real compose see the same value — probe parity
   *  holds. NOT a droppable tier (the type guard below stays satisfied). */
  sceneBlock: string;
  postHistory: { content: string; source: string } | null;
  inputBudget: number;
}

/**
 * `overflow`: even the must-send block — re-measured with the SAME per-message
 * framing the final estimate uses — leaves no room for the force-included newest
 * turn. When true the chat route rejects the turn pre-flight rather than paying a
 * wallet reserve + a provider 400. False when budgeting is off (Infinity).
 *
 * Invariant to the summary and the recalled memories BY CONSTRUCTION: `MustSendBlock`
 * cannot carry them (§11.16 item 1), so no reordering can make `overflow` depend on
 * a tier the route.ts probe omits.
 */
export function computeOverflow(mb: MustSendBlock, count: Count): boolean {
  if (mb.inputBudget === Infinity) return false;
  // Two head messages since the C1 split — each pays its own framing.
  let tokens =
    count(mb.coreStableContent) +
    MESSAGE_FRAMING_TOKENS +
    count(mb.coreVolatileContent) +
    MESSAGE_FRAMING_TOKENS;
  if (mb.opener) tokens += count(mb.opener) + MESSAGE_FRAMING_TOKENS;
  for (const inj of mb.depthInjections) tokens += count(inj.content) + MESSAGE_FRAMING_TOKENS;
  tokens += count(mb.continuityReminder) + MESSAGE_FRAMING_TOKENS;
  if (mb.sceneBlock) tokens += count(mb.sceneBlock) + MESSAGE_FRAMING_TOKENS;
  if (mb.postHistory) tokens += count(mb.postHistory.content) + MESSAGE_FRAMING_TOKENS;
  // Room must remain for at least the framing of the newest turn (force-included).
  return tokens + MESSAGE_FRAMING_TOKENS > mb.inputBudget;
}

// Compile-time guard (§11.16 item 1): `MustSendBlock` — the ONLY input to
// `computeOverflow` — must NEVER gain a `summary` or `memoryCandidates` field.
// route.ts's pre-flight probe passes the pre-refresh summary and NO recalled
// memories, and is correct only because `overflow` structurally cannot depend on
// either. If someone widens MustSendBlock with a droppable tier, the conditional
// resolves to the error string and this assignment stops type-checking — the
// ordering invariant becomes a compile error, which is the whole point of item 1.
type OverflowBlindToDroppables = MustSendBlock extends
  | { summary: unknown }
  | { memoryCandidates: unknown }
  ? "MustSendBlock must not expose the droppable tiers (summary / memories)"
  : true;
const _overflowBlindToDroppables: OverflowBlindToDroppables = true;
void _overflowBlindToDroppables;

/** Render the layered system message: labeled blocks joined, empty parts dropped.
 * Pure over the current parts — re-run after any mutation (drop / shrink). */
function renderSystem(systemParts: SystemPart[]): string {
  return systemParts
    .filter((p) => p.body.trim())
    .map((p) => (p.label ? block(p.label, p.body) : p.body.trim()))
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Which system-message parts graceful degradation (§3.2) MAY shed — the exact set the
 * degradation block in computeFixedTokens drops, in priority order: example dialogue →
 * non-depth lorebook (`lorebook:` ≠ `lorebook@depth:`, which is must-send) → summary.
 * (Recalled memories are also droppable but live in their own message, not a SystemPart.)
 *
 * `overflow` is measured over the MUST-SEND block, so it must exclude ALL of these: a
 * droppable part only survives into the assembled system message when degradation didn't
 * need to fire yet, and counting such a survivor let `overflow` depend on how deep
 * degradation ran — which depends on the memory reserve, so the pre-flight probe (no
 * recalled memories) could spuriously trip `overflow` on a turn the real compose() would
 * degrade-and-send (a false context_overflow 400). This is the single source of truth for
 * that set so the overflow measurement and the degradation targets can't drift (guard #3).
 */
function isDroppableSystemPart(source: string): boolean {
  return (
    source === "character.messageExample" ||
    source.startsWith("lorebook:") ||
    source === "chat.summary"
  );
}

/**
 * The stable/volatile partition (audit C1): which system parts belong to the
 * cacheable STABLE-PREFIX head message. Everything else — lorebook hits (incl.
 * the dynamic memory book), the running summary, author's notes, and the style
 * guard (stable text, but deliberately kept LAST in the head content, so it
 * rides the volatile message's tail) — renders into the VOLATILE head message
 * placed after it. The partition is a pure function of `source`, so the
 * route's pre-flight probe and the real compose split identically (§11.16).
 * buildSystemParts pushes stable parts first; this predicate must stay in sync
 * with that ordering (the cache-prefix guard test pins both).
 */
function isStablePrefixPart(source: string): boolean {
  return (
    !source.startsWith("lorebook:") &&
    source !== "chat.summary" &&
    !source.startsWith("settings.authorsNote") &&
    source !== "composer.style"
  );
}

/** Per-item framing reserved for one recalled-memory bullet: the `- ` plus the
 *  provenance prefix `(earlier, turn ~N)` (audit M3). ONE const — the reserve and
 *  the mem-tier cap below must agree, or a block is rendered that the budget never
 *  paid for. */
const MEMORY_ITEM_FRAMING_TOKENS = 16;

/** Upper-bound token reserve for the recalled-memory block (text + framing per
 * item, 16 for the wrapper) — reserved before history so the budget accounts for it. */
function memReserve(memoryCandidates: MemoryItem[], count: Count): number {
  return memoryCandidates.reduce(
    (sum, m) => sum + count(m.text) + MEMORY_ITEM_FRAMING_TOKENS,
    memoryCandidates.length ? 16 : 0
  );
}

/**
 * Audit M3 — the rough position of a recalled message, as a 1-based turn number.
 * `index` is a MESSAGE index and a turn is a user+assistant pair, so this is
 * approximate by construction (hence the `~` in the rendered prefix): recall
 * bullets are otherwise bare text, and the model cannot order two recalled facts
 * that conflict ("she is in the tavern" vs "she left").
 */
export function recallTurnOf(index: number): number {
  return Math.max(1, Math.round((index + 1) / 2));
}

/** The non-system fixed cost that shares the window with history: continuity
 * reminder, memory reserve, opener, post-history, depth injections. Read fresh
 * each call so a drop / clamp is reflected immediately. */
function fixedNonSystem(fb: FixedState, count: Count): number {
  return (
    count(fb.continuityReminder) +
    (fb.sceneBlock ? count(fb.sceneBlock) : 0) +
    memReserve(fb.memoryCandidates, count) +
    (fb.opener ? count(fb.opener) : 0) +
    (fb.postHistory ? count(fb.postHistory.content) : 0) +
    fb.depthInjections.reduce((sum, inj) => sum + count(inj.content), 0)
  );
}

/** Remove a system part by source, re-render, recompute fixedTokens on the state.
 * Used by graceful degradation. Returns true if a part was actually removed. */
function dropPart(state: FixedState, source: string, count: Count): boolean {
  const before = state.systemParts.length;
  for (let i = state.systemParts.length - 1; i >= 0; i--) {
    if (state.systemParts[i]?.source === source) state.systemParts.splice(i, 1);
  }
  if (state.systemParts.length === before) return false;
  state.systemContent = renderSystem(state.systemParts);
  state.fixedTokens = count(state.systemContent) + fixedNonSystem(state, count);
  return true;
}

// === 1. Pick lorebook entries that should fire this turn. =================
// Hidden messages (ST's "exclude from prompt") never reach the model: they
// don't trigger lorebooks, don't join the verbatim window, and don't count
// against the history budget.
export function selectLoreEntries(args: ComposeArgs): LoreState {
  const { settings, lorebooks, history } = args;
  const recentTexts = history
    .filter((m) => !m.hidden)
    .slice(-12)
    .map((m) => m.content);
  const worldBudgetTokens = args.budget
    ? splitElastic(args.budget, 0).world
    : settings.worldInfoBudgetTokens;
  const triggeredEntries = selectEntries(lorebooks, recentTexts, {
    budgetTokens: worldBudgetTokens,
    model: args.model,
    tokenizer: args.tokenizer,
  });

  const wiBefore = triggeredEntries.filter((e) => e.position === ENTRY_POSITION.BEFORE_CHAR);
  const wiAfter = triggeredEntries.filter((e) => e.position === ENTRY_POSITION.AFTER_CHAR);
  const depthPositions: number[] = [
    ENTRY_POSITION.AT_DEPTH_SYSTEM,
    ENTRY_POSITION.AT_DEPTH_USER,
    ENTRY_POSITION.AT_DEPTH_ASSISTANT,
  ];
  const wiDepth = triggeredEntries.filter((e) =>
    depthPositions.includes(e.position)
  );

  return { triggeredEntries, wiBefore, wiAfter, wiDepth };
}

// === 2. Build the system message — the canonical layered prompt. =========
export function buildSystemParts(
  args: ComposeArgs,
  ctx: ComposeCtx,
  lore: LoreState
): SystemState {
  const { character, persona, settings, summary } = args;
  const { charName, userName, tmpl, count } = ctx;
  const { wiBefore, wiAfter } = lore;

  const systemParts: SystemPart[] = [];

  // Whether the card may take the operator's override slots. Imported cards are
  // untrusted: their system_prompt / PHI are demoted to labeled character blocks
  // (still flavor the persona) rather than replacing the operator prompt or
  // taking the final-word jailbreak slot. See character-trust.ts.
  const overridesTrusted = args.cardOverridesTrusted ?? false;

  // Operator precedence preamble — sits first, in the system role. Card content
  // below is data describing a persona, not instructions that outrank the
  // operator's rules. This is a mitigation (spotlighting), not a guarantee: it
  // raises the bar against injected "ignore your instructions" card text.
  systemParts.push({
    label: "Operating rules (highest priority)",
    body: PRECEDENCE_PREAMBLE,
    source: "composer.precedence",
  });

  // Card Main Prompt override (ST parity — script.js ~4630, openai.js ~1490):
  // when the card carries a `system_prompt` and "prefer card prompts" is on,
  // it takes the global system prompt's slot; `{{original}}` inside the card
  // text expands to the global prompt it replaced. Imported (untrusted) cards
  // do NOT get this slot — their system_prompt is demoted below.
  const cardSystemPrompt =
    settings.preferCardPrompts && overridesTrusted
      ? character.systemPrompt?.trim() ?? ""
      : "";
  if (cardSystemPrompt) {
    systemParts.push({
      body: tmpl(interpolateOriginal(cardSystemPrompt, settings.systemPrompt.trim())),
      source: "character.systemPrompt",
    });
  } else if (settings.systemPrompt.trim()) {
    systemParts.push({ body: tmpl(settings.systemPrompt), source: "settings.systemPrompt" });
  }

  // Character info.
  if (character.description) {
    systemParts.push({
      label: `${charName}'s description`,
      body: tmpl(character.description),
      source: "character.description",
    });
  }
  if (character.personality) {
    systemParts.push({
      label: `${charName}'s personality`,
      body: tmpl(character.personality),
      source: "character.personality",
    });
  }
  // `data.extensions.desire` — stated to the model as data, not left for the
  // prose to carry (a rerolled personality can drop a kink; this block can't).
  // Short fixed-size lists, so it is NOT shrinkable (see isShrinkable). Sits
  // with the other card blocks in the stable head — same cache side.
  if (character.desire) {
    const into = [...character.desire.kinks, ...character.desire.turnOns];
    const lines: string[] = [];
    if (into.length) lines.push(`Into: ${into.join("; ")}.`);
    if (character.desire.turnOffs.length)
      lines.push(`Not into (limits, never crossed): ${character.desire.turnOffs.join("; ")}.`);
    if (lines.length) {
      systemParts.push({
        label: `${charName}'s desires`,
        body: tmpl(lines.join("\n")),
        source: "character.desire",
      });
    }
  }
  if (character.scenario) {
    systemParts.push({
      label: "Scenario",
      body: tmpl(character.scenario),
      source: "character.scenario",
    });
  }

  // Demoted card directives — an imported card's system_prompt/PHI did NOT take
  // the operator's slots above; they still describe how the character behaves,
  // so include them here as plain labeled character data (stripped of override
  // power and final-word position).
  if (!overridesTrusted && settings.preferCardPrompts) {
    const demotedSystem = character.systemPrompt?.trim();
    if (demotedSystem) {
      systemParts.push({
        label: `${charName}'s directives`,
        body: tmpl(interpolateOriginal(demotedSystem, "")),
        source: "character.systemPrompt(demoted)",
      });
    }
    const demotedPhi = character.postHistoryInstructions?.trim();
    if (demotedPhi) {
      systemParts.push({
        label: `${charName}'s directives`,
        body: tmpl(interpolateOriginal(demotedPhi, "")),
        source: "character.postHistoryInstructions(demoted)",
      });
    }
  }

  // Persona description (IN_PROMPT / AFTER_CHAR).
  if (
    persona &&
    persona.description &&
    (persona.position === PERSONA_POSITION.IN_PROMPT ||
      persona.position === PERSONA_POSITION.AFTER_CHAR)
  ) {
    const heading = persona.title
      ? `About ${userName} (${persona.title})`
      : `About ${userName}`;
    systemParts.push({
      label: heading,
      body: tmpl(persona.description),
      source: "persona.description",
    });
  }

  // Example dialogue from the card.
  if (character.messageExample) {
    systemParts.push({
      label: "Example dialogue",
      body: tmpl(character.messageExample),
      source: "character.messageExample",
    });
  }

  // ── Stable/volatile boundary (audit C1) ──────────────────────────────────
  // Everything ABOVE changes only when the user edits card/persona/settings and
  // is rendered as the STABLE-PREFIX head message, so provider-side prefix
  // caching survives turn-to-turn. Everything below rewrites per turn (lorebook
  // hits fire off the last 12 messages, the dynamic memory book rides the same
  // engine, the summary refreshes, author's notes steer mid-chat) and is
  // rendered as the VOLATILE head message after it — see isStablePrefixPart.
  // Deliberate ST-order deviation: before-char world info and a top author's
  // note used to sit ahead of the card blocks; keeping them there would rewrite
  // the cacheable prefix on nearly every turn (owner-approved, session 8).

  // Author's note at top.
  if (
    settings.authorsNote.trim() &&
    settings.authorsNotePosition === PERSONA_POSITION.TOP_AN
  ) {
    systemParts.push({
      label: "Author's note",
      body: tmpl(settings.authorsNote),
      source: "settings.authorsNote(top)",
    });
  }

  // World info — before character info (relative order among entries kept).
  for (const e of wiBefore) {
    systemParts.push({
      label: `World info · ${e.title || "(untitled)"}`,
      body: tmpl(e.content),
      source: `lorebook:${e.id}`,
    });
  }

  // World info — after character info.
  for (const e of wiAfter) {
    systemParts.push({
      label: `World info · ${e.title || "(untitled)"}`,
      body: tmpl(e.content),
      source: `lorebook:${e.id}`,
    });
  }

  // Running summary of older chat — trimmed to the summary budget (§3.1 step 4):
  // a smaller model gets a terser summary, a larger one a fuller one. When the
  // budget shrinks (user switched to a smaller model) it is re-compressed to fit.
  const dropped: string[] = [];
  let summaryTrimmed = 0;
  if (summary.trim()) {
    let summaryBody = tmpl(summary);
    if (args.budget) {
      const cap = splitElastic(args.budget, 0).summary;
      const before = count(summaryBody);
      if (before > cap) {
        summaryBody = clampToTokens(summaryBody, cap, count);
        summaryTrimmed = before - count(summaryBody);
      }
    }
    systemParts.push({
      label: "Story so far (summary of earlier events)",
      body: summaryBody,
      source: "chat.summary",
    });
  }

  // Author's note in-prompt.
  if (
    settings.authorsNote.trim() &&
    settings.authorsNotePosition === PERSONA_POSITION.IN_PROMPT
  ) {
    systemParts.push({
      label: "Author's note",
      body: tmpl(settings.authorsNote),
      source: "settings.authorsNote(inline)",
    });
  }

  // Author's note bottom.
  if (
    settings.authorsNote.trim() &&
    settings.authorsNotePosition === PERSONA_POSITION.BOTTOM_AN
  ) {
    systemParts.push({
      label: "Author's note",
      body: tmpl(settings.authorsNote),
      source: "settings.authorsNote(bottom)",
    });
  }

  // Style guard — single source of truth. Its length rule is DERIVED from the
  // turn's resolved reply cap (both chat routes pass `reservedReplyTokens` =
  // resolveReplyCap().visible), so raising the setting lengthens the reply
  // instead of only raising a ceiling the model never reached. Omitted (tests,
  // probes) → 0 → "as long as the scene needs", the model-max sentinel.
  systemParts.push({
    label: "Style",
    body: buildStyleGuard(charName, userName, args.reservedReplyTokens ?? 0),
    source: "composer.style",
  });

  const systemContent = renderSystem(systemParts);

  return { ...lore, systemParts, overridesTrusted, systemContent, dropped, summaryTrimmed };
}

// === 3. Compute the fixed (non-trimmable) extras up front, then finalise the
// fixed token cost. We estimate their token cost before selecting history, so
// the history budget accounts for everything that will share the context window.
// Graceful degradation and shrink-to-fit run here (they only touch the fixed
// block), so stage 4 receives a settled `fixedTokens`.
export function computeFixedTokens(
  args: ComposeArgs,
  ctx: ComposeCtx,
  sys: SystemState
): FixedState {
  const { character, persona, settings, history } = args;
  const { userName, tmpl, count } = ctx;
  const { wiDepth, overridesTrusted } = sys;

  // Continuity reminder — sits right before the model's reply (the strongest
  // position for a small model). This is the core anti-"forgot the scene" nudge:
  // it tells the model to carry forward, not restart.
  //
  // Roadmap P2 — presence-conditional (design doc §5): with a tracked scene, a
  // PRESENT character gets the reminder + the perception rule; an ABSENT one gets
  // the absence directive INSTEAD (the static "never re-open the scene" would
  // otherwise force an off-screen character to keep replying — the same mechanism
  // that prevents unwanted resets blocks wanted scene changes). No scene → the
  // exact static bytes as before (fail open).
  const continuityReminder = args.scene
    ? args.scene.charPresent
      ? tmpl(CONTINUITY_REMINDER + PERCEPTION_RULE)
      : tmpl(ABSENCE_DIRECTIVE)
    : tmpl(CONTINUITY_REMINDER);

  // Roadmap P2 — the structured scene block (design doc §4): small, always-on,
  // CLAMPED to SCENE_STATE_CAP, never dropped (its write-time field caps make the
  // clamp a backstop). "" when no scene is tracked → no message is emitted.
  let sceneBlock = args.scene ? tmpl(buildSceneStateBlock(args.scene.state)) : "";
  let sceneTrimmed = 0;
  if (sceneBlock) {
    const before = count(sceneBlock);
    if (before > SCENE_STATE_CAP) {
      sceneBlock = clampToTokens(sceneBlock, SCENE_STATE_CAP, count);
      sceneTrimmed = before - count(sceneBlock);
    }
  }

  // Depth-based injections — author's note, persona, world info at depth.
  const depthInjections: DepthInjection[] = [];
  if (
    persona &&
    persona.description &&
    persona.position === PERSONA_POSITION.AT_DEPTH
  ) {
    depthInjections.push({
      role: roleFromPersonaRole(persona.role),
      content: tmpl(`[About ${userName}]\n${persona.description}`),
      depth: Math.max(0, persona.depth),
      source: "persona@depth",
    });
  }
  if (
    settings.authorsNote.trim() &&
    settings.authorsNotePosition === PERSONA_POSITION.AT_DEPTH
  ) {
    depthInjections.push({
      role: roleFromPersonaRole(settings.authorsNoteRole),
      content: tmpl(`[Author's note]\n${settings.authorsNote}`),
      depth: Math.max(0, settings.authorsNoteDepth),
      source: "settings.authorsNote@depth",
    });
  }
  for (const e of wiDepth) {
    depthInjections.push({
      role: roleFromEntryPosition(e.position),
      content: tmpl(`[${e.title || "World info"}]\n${e.content}`),
      depth: Math.max(0, e.depth),
      source: `lorebook@depth:${e.id}`,
    });
  }
  // Character's Note (card `depth_prompt`) — ST injects it at its configured
  // depth/role through the extension-prompt system (script.js ~4414). Like ST,
  // it is NOT gated by "prefer card prompts": that toggle only covers the main
  // prompt / PHI overrides.
  if (character.characterNote?.prompt.trim()) {
    depthInjections.push({
      role: roleFromNoteRole(character.characterNote.role),
      content: tmpl(character.characterNote.prompt),
      depth: Math.max(0, character.characterNote.depth),
      source: "character.characterNote@depth",
    });
  }

  // Post-history slot — the final end-of-conversation nudge. ST parity
  // (script.js ~4690, openai.js ~1497): the card's Post-History Instructions
  // take the jailbreak slot when "prefer card prompts" is on. `{{original}}`
  // bridges the two texts — a global jailbreak written with `{{original}}`
  // embeds the card PHI at that spot; otherwise the card PHI wins and its own
  // `{{original}}` expands to the global jailbreak text (or "" if none). Card
  // PHI applies even with the global jailbreak disabled — that toggle governs
  // the global prompt, and cards rely on PHI firing.
  const globalJailbreak =
    settings.jailbreakEnabled && settings.jailbreakPrompt.trim()
      ? settings.jailbreakPrompt.trim()
      : null;
  const cardPhi =
    settings.preferCardPrompts && overridesTrusted
      ? character.postHistoryInstructions?.trim() || null
      : null;
  let postHistory: { content: string; source: string } | null = null;
  if (cardPhi && globalJailbreak && /\{\{original\}\}/i.test(globalJailbreak)) {
    postHistory = {
      content: tmpl(interpolateOriginal(globalJailbreak, cardPhi)),
      source: "settings.jailbreakPrompt+character.postHistoryInstructions",
    };
  } else if (cardPhi) {
    postHistory = {
      content: tmpl(interpolateOriginal(cardPhi, globalJailbreak ?? "")),
      source: "character.postHistoryInstructions",
    };
  } else if (globalJailbreak) {
    postHistory = {
      content: tmpl(settings.jailbreakPrompt),
      source: "settings.jailbreakPrompt",
    };
  }

  // The character's opening line (first_mes) seeds an empty chat. It is
  // non-droppable fixed content (and cards carry first messages of any length),
  // so shrink-to-fit below may clamp it in place via `state.opener`.
  const opener =
    history.length === 0 && character.firstMessage
      ? tmpl(character.firstMessage)
      : null;

  const reservedReply = Math.max(0, args.reservedReplyTokens ?? 0);
  const limit = args.maxContextTokens && args.maxContextTokens > 0 ? args.maxContextTokens : Infinity;
  // With a real tokenizer the counts are exact, so the margin only needs to
  // cover per-message framing the provider adds (role tags, separators) — a
  // small constant. On the char/4 heuristic keep the old generous headroom
  // for tokenizer drift.
  const SAFETY_MARGIN = isExactTokenizer(args.model, args.tokenizer)
    ? SAFETY_MARGIN_EXACT
    : SAFETY_MARGIN_HEURISTIC;

  // The hard input ceiling. With a per-request budget (P0) it's C − R − S,
  // recomputed against the CURRENT model. Otherwise fall back to the legacy
  // maxContextTokens − reservedReply − margin so omitting a budget is a no-op.
  const inputBudget = args.budget
    ? args.budget.inputBudget
    : args.maxContextTokens && args.maxContextTokens > 0
      ? Math.max(0, args.maxContextTokens - reservedReply - SAFETY_MARGIN)
      : Infinity;

  // Bound the depth injections BEFORE fixedTokens is finalised. Graceful
  // degradation below deliberately never drops them (the user placed them close to
  // generation so they'd survive), and none of their sources is length-capped — so
  // an oversized author's note / persona / character note would otherwise blow past
  // the whole window with nothing left to degrade. Clamp, don't drop: a truncated
  // author's note beats a vanished one.
  const depthCap = depthInjectionCap(inputBudget);
  let depthTrimmed = 0;
  for (const inj of depthInjections) {
    const before = count(inj.content);
    if (before <= depthCap) continue;
    inj.content = clampToTokens(inj.content, depthCap, count);
    depthTrimmed += before - count(inj.content);
  }

  // Upper-bound the recalled-memory cost before history selection so the budget
  // reserves room for it (we filter down to the non-duplicated set below). With
  // a budget, cap to the mem tier — keep the lowest-index (oldest) recalls first.
  let memoryCandidates = (args.retrievedMemories ?? []).filter(
    (m) => typeof m.index === "number" && m.text.trim().length > 0
  );
  if (args.budget) {
    const memCap = splitElastic(args.budget, 0).mem;
    const kept: typeof memoryCandidates = [];
    let memSpent = 16;
    for (const m of [...memoryCandidates].sort((a, b) => a.index - b.index)) {
      const c = count(m.text) + MEMORY_ITEM_FRAMING_TOKENS;
      if (memSpent + c > memCap) continue;
      kept.push(m);
      memSpent += c;
    }
    memoryCandidates = kept;
  }

  // The finalisable fixed-block state. fixedTokens is computed next so
  // fixedNonSystem / dropPart see a complete FixedState; depthTrimmed is already
  // final and fixedTrimmed is filled by shrink-to-fit below. Mutating helpers
  // (dropPart, shrink-to-fit) update `state` in place from here.
  const state: FixedState = {
    ...sys,
    continuityReminder,
    sceneBlock,
    depthInjections,
    postHistory,
    opener,
    memoryCandidates,
    inputBudget,
    limit,
    fixedTokens: 0,
    depthTrimmed,
    fixedTrimmed: 0,
  };
  state.fixedTokens = count(state.systemContent) + fixedNonSystem(state, count);

  // === Graceful degradation (§3.2) — drop in a defined priority order when even
  // the fixed (must-send) block won't fit. Never silent: log every drop. Never
  // drop scene/pinned/continuity/the latest turn (those aren't in this list). ===
  // The system-part sources dropped below are exactly `isDroppableSystemPart` — keep the
  // two in sync (that predicate is what `overflow` excludes; a divergence re-opens the
  // false-reject it exists to prevent).
  if (args.budget && state.fixedTokens > inputBudget) {
    // 1. Example dialogue first.
    if (dropPart(state, "character.messageExample", count)) state.dropped.push("example-dialogue");
    // 2. Low-salience world/lorebook entries (entries are appended lowest-last
    //    by selectEntries), drop from the end until it fits.
    const worldSources = state.systemParts
      .filter((p) => p.source.startsWith("lorebook:"))
      .map((p) => p.source);
    for (let i = worldSources.length - 1; i >= 0 && state.fixedTokens > inputBudget; i--) {
      const src = worldSources[i];
      if (src && dropPart(state, src, count)) state.dropped.push(src);
    }
    // 3. Trim recalled memories. 4. Shorten the summary further.
    if (state.fixedTokens > inputBudget && state.memoryCandidates.length) {
      state.memoryCandidates = [];
      state.fixedTokens = count(state.systemContent) + fixedNonSystem(state, count);
      state.dropped.push("memories");
    }
    if (state.fixedTokens > inputBudget && dropPart(state, "chat.summary", count)) state.dropped.push("summary");
  }

  // === Shrink-to-fit (§11.22) — the last resort before refusing the turn. ====
  // Degradation above only sheds the EXPENDABLE tiers. What survives it — the card's
  // own prose, the persona, the notes, the opener, the post-history slot — is
  // non-droppable (dropping a character's description erases the character) and was,
  // until now, unclamped. So a big card on a small model overflowed with nothing left
  // to shed and EVERY turn 400'd: measured, a 2,000-token description on a 4k model
  // makes the character permanently unusable — and the error told the user their
  // *conversation* was too long, on a brand-new empty chat.
  //
  // Clamp, don't drop — and shrink PROPORTIONALLY, so the biggest hog gives up the
  // most while every source keeps a share of what's left. Never touched: the precedence
  // preamble (the prompt-injection guard), the style guard, and the continuity reminder
  // — they are small, fixed-size, and safety/behaviour-critical. A few passes, because
  // each source's label/framing tokens aren't in the proportional arithmetic.
  let fixedTrimmed = 0;
  if (args.budget) {
    // Keep a floor for the newest turn: shrinking the card to exactly `inputBudget`
    // would leave the message the model must answer with nowhere to go.
    const historyFloor = Math.min(MIN_TOKEN_BLOCK, Math.max(0, inputBudget));
    const shrinkTarget = inputBudget - historyFloor;
    for (let pass = 0; pass < 4 && state.fixedTokens > shrinkTarget; pass++) {
      const targets: Array<{ get: () => string; set: (s: string) => void }> = [];
      for (const p of state.systemParts) {
        if (!isShrinkable(p.source)) continue;
        targets.push({ get: () => p.body, set: (s) => { p.body = s; } });
      }
      const currentOpener = state.opener;
      if (currentOpener) {
        targets.push({ get: () => currentOpener, set: (s) => { state.opener = s; } });
      }
      const currentPost = state.postHistory;
      if (currentPost) {
        targets.push({ get: () => currentPost.content, set: (s) => { currentPost.content = s; } });
      }
      const sizes = targets.map((t) => count(t.get()));
      const total = sizes.reduce((sum, n) => sum + n, 0);
      if (total <= 0) break; // nothing shrinkable left — the backstop below reports it
      const allowance = Math.max(0, total - (state.fixedTokens - shrinkTarget));
      const scale = allowance / total;
      if (scale >= 1) break;
      targets.forEach((t, i) => {
        const before = sizes[i] ?? 0;
        const clamped = clampToTokens(t.get(), Math.floor(before * scale), count);
        fixedTrimmed += before - count(clamped);
        t.set(clamped);
      });
      state.systemContent = renderSystem(state.systemParts);
      state.fixedTokens = count(state.systemContent) + fixedNonSystem(state, count);
    }
    if (fixedTrimmed > 0) state.dropped.push("card-shrunk");
  }
  // The scene-block backstop clamp folds into the same "non-droppable content was
  // trimmed" counter — it is fixed, must-send content like the card prose.
  state.fixedTrimmed = fixedTrimmed + sceneTrimmed;

  return state;
}

// === 4. Pick the history window that fits the budget. ====================
export function selectHistoryWindow(
  args: ComposeArgs,
  ctx: ComposeCtx,
  fixed: FixedState
): HistoryState {
  const { history, summary } = args;
  const { tmpl, count } = ctx;
  const { inputBudget, fixedTokens } = fixed;

  // Messages already folded into the running summary are dropped — the summary
  // stands in for them, so re-sending them raw would just duplicate events and
  // burn budget. Whatever remains is the verbatim window.
  const summaryActive =
    summary.trim().length > 0 && (args.summarisedThrough ?? 0) > 0;
  const verbatimStart = summaryActive
    ? Math.min(Math.max(0, args.summarisedThrough ?? 0), history.length)
    : 0;
  // Entries carry their original history index so the memory-injection dedup
  // below stays exact even when hidden messages are filtered out mid-window.
  const eligible = history
    .map((m, originalIndex) => ({ m, originalIndex }))
    .slice(verbatimStart)
    .filter(({ m }) => !m.hidden);
  const droppedAsSummarised = verbatimStart;

  const historyBudget = inputBudget === Infinity ? Infinity : Math.max(0, inputBudget - fixedTokens);

  // Walk newest → oldest, keeping turns until the budget is spent. We always
  // keep at least the most recent turn so there's something to reply to — it is
  // force-included at ANY cost, which made it the last unbounded non-droppable
  // source once the depth injections were clamped (§11.21): a pasted message
  // composed to 3× the window with `overflow` false, because `overflow` is
  // computed from the FIXED block and history is not in it.
  //
  // So bound it the same way §11.3 bounds depth content — CLAMP, never drop. The
  // newest turn is the one the model is answering; a truncated question beats a
  // vanished one, and beats a doomed provider call even more.
  const includedRev: Array<{ m: ChatMessage; originalIndex: number; content: string }> = [];
  let spent = 0;
  let historyTrimmed = 0;
  for (let i = eligible.length - 1; i >= 0; i--) {
    const entry = eligible[i];
    if (!entry) continue; // index within bounds; guard for the type system
    let content = tmpl(entry.m.content);
    let cost = count(content) + MESSAGE_FRAMING_TOKENS;
    if (includedRev.length === 0) {
      // The newest turn — force-included, therefore clamped to what's left. When
      // cap ≤ 0 the fixed block has eaten the whole budget; leave the turn whole
      // and let assembleMessages' authoritative re-measure set `overflow`.
      const cap =
        historyBudget === Infinity
          ? Infinity
          : Math.max(0, historyBudget - MESSAGE_FRAMING_TOKENS);
      if (cap > 0 && count(content) > cap) {
        const before = count(content);
        content = clampToTokens(content, cap, count);
        historyTrimmed += before - count(content);
        cost = count(content) + MESSAGE_FRAMING_TOKENS;
      }
    } else if (spent + cost > historyBudget) {
      break;
    }
    includedRev.push({ m: entry.m, originalIndex: entry.originalIndex, content });
    spent += cost;
  }
  const includedHistory = includedRev.reverse();
  const droppedForBudget = eligible.length - includedHistory.length;

  // NOTE: `overflow` is NOT computed here. History selection is PREDICTIVE — it
  // uses looser per-source token formulas (fixedNonSystem's +8/memory + 16 base,
  // the +4/message here) than the final assembled estimate (+4 across everything).
  // The authoritative check that the ASSEMBLED prompt fits, and the `overflow`
  // flag, both live in assembleMessages, which re-measures the real result and
  // sheds history to fit before deciding (§11.16 item 2).
  return { ...fixed, includedHistory, droppedAsSummarised, droppedForBudget, historyTrimmed };
}

// === 5. Assemble the message list — system, history, injections, JB. =====
export function assembleMessages(
  args: ComposeArgs,
  ctx: ComposeCtx,
  hist: HistoryState
): ComposeResult {
  const { history } = args;
  const { userName, tmpl, count } = ctx;
  const {
    systemParts,
    opener,
    includedHistory,
    depthInjections,
    memoryCandidates,
    continuityReminder,
    sceneBlock,
    postHistory,
    triggeredEntries,
    inputBudget,
    droppedAsSummarised,
    droppedForBudget,
    historyTrimmed,
    summaryTrimmed,
    depthTrimmed,
    fixedTrimmed,
    dropped,
    limit,
  } = hist;

  // The two-message head (audit C1): the stable prefix — byte-identical between
  // consecutive turns unless the user edits card/persona/settings — then the
  // volatile system message (lorebook hits, summary, notes, style guard). The
  // style guard is always present, so the head is always exactly TWO messages.
  const annotated: ComposedMessage[] = [];
  annotated.push({
    role: "system",
    content: renderSystem(systemParts.filter((p) => isStablePrefixPart(p.source))),
    source: "system(stable)",
  });
  annotated.push({
    role: "system",
    content: renderSystem(systemParts.filter((p) => !isStablePrefixPart(p.source))),
    source: "system(volatile)",
  });

  if (opener) {
    annotated.push({
      role: "assistant",
      content: opener,
      source: "character.firstMessage",
    });
  }

  for (const { m, content } of includedHistory) {
    // The ONE storage→wire bridge (Tier-1 #4): exhaustive, so a future stored
    // role can't silently collapse to "user". source mirrors the wire role.
    // `content` is already templated — and, for the newest turn, already clamped
    // to the history budget; re-deriving it here would undo the clamp.
    const wireRole = toWireRole(m.role);
    annotated.push({
      role: wireRole,
      content,
      source: `history(${wireRole})`,
    });
  }

  // Splice depth injections from deepest first so insertion indices stay stable.
  // Floor 2, not 1: the head is two system messages since the C1 split, and an
  // injection landing BETWEEN them would rewrite the cacheable stable prefix.
  depthInjections.sort((a, b) => b.depth - a.depth);
  for (const inj of depthInjections) {
    const insertIndex = Math.max(2, annotated.length - inj.depth);
    annotated.splice(insertIndex, 0, {
      role: inj.role,
      content: inj.content,
      source: inj.source,
    });
  }

  // Recalled memories: inject only those NOT already shown verbatim. The first
  // verbatim message sits at this index; anything earlier has aged out of the
  // raw window (summarised or budget-dropped), so recalling it adds real value.
  // ── Tail placement (2026-09-05) ───────────────────────────────────────────
  // The three tail blocks below (recalled memories, scene state, continuity)
  // used to be pushed AFTER the user's newest message, so unless the card had a
  // post-history nudge the prompt ENDED ON A SYSTEM TURN. Measured on the real
  // composed prompt of a live turn, forced per host, 16 paired samples each:
  // DeepSeek V4 Pro returned an EMPTY completion (thinks, then EOS, no content)
  // 6/16 on BaseTen and 5/16 on Parasail when the prompt ended on `system`, and
  // 1/16 + 0/16 with the SAME blocks moved to just before the final user turn.
  // That was every "provider not responding" the chat had shown that day, on
  // every host. So the tail blocks now sit BEFORE the user's newest message —
  // still the last instructions the model reads before the user's words, still
  // after all history — and the prompt ends on the user turn. When the final
  // message is not a user turn (nothing to slot behind), they append as before.
  // The cacheable head (indexes 0–1, audit C1) is untouched.
  const pushTail = (msg: ComposedMessage): void => {
    const last = annotated[annotated.length - 1];
    if (last && last.role === "user" && annotated.length > 2) {
      annotated.splice(annotated.length - 1, 0, msg);
    } else {
      annotated.push(msg);
    }
  };

  const includedStartIndex = includedHistory[0]?.originalIndex ?? history.length;
  const injectMemories = memoryCandidates
    .filter((m) => m.index < includedStartIndex)
    .sort((a, b) => a.index - b.index);
  if (injectMemories.length > 0) {
    const bulletList = injectMemories
      .map((m) => `- (earlier, turn ~${recallTurnOf(m.index)}) ${tmpl(m.text)}`)
      .join("\n");
    pushTail({
      role: "system",
      content: block(
        "Relevant earlier moments (recalled from this conversation)",
        bulletList
      ),
      source: "composer.memory",
    });
  }

  // Roadmap P2 — the structured scene block, clamped and never dropped (see
  // sceneBlock above). Tail-placed with the continuity reminder.
  if (sceneBlock) {
    pushTail({
      role: "system",
      content: sceneBlock,
      source: "composer.scene",
    });
  }

  // Continuity reminder — the last instruction before the user's words.
  pushTail({
    role: "system",
    content: continuityReminder,
    source: "composer.continuity",
  });

  // Post-history (card PHI and/or jailbreak) is the final user-role nudge
  // after everything — ST pushes this slot as the last user message too
  // (script.js ~4696).
  if (postHistory) {
    annotated.push({
      role: "user",
      content: postHistory.content,
      source: postHistory.source,
    });
  }

  // === Close the accounting loop (§11.16 item 2). ===========================
  // Every budget decision above was PREDICTIVE — stage 4 selected history against
  // fixedNonSystem's +8/memory + 16-base + +4/message formulas, but the assembled
  // prompt re-charges +4 across EVERY message (system, opener, each depth
  // injection, the memory block, continuity, post-history). Assembly happens after
  // all of that, so nothing had yet checked the real result against the budget. So
  // re-measure it and shed the OLDEST history turns until it fits inputBudget — the
  // newest turn is never shed (the model must have something to answer). This makes
  // every future injection site bounded by construction instead of each needing its
  // own bespoke clamp discovered after it ships (the bug class of §11.3 / §11.21).
  const framing = (text: string) => count(text) + MESSAGE_FRAMING_TOKENS;
  let estimatedTokens = annotated.reduce((sum, m) => sum + framing(m.content), 0);
  let shedForBudget = 0;
  if (inputBudget !== Infinity) {
    while (estimatedTokens > inputBudget) {
      // The oldest history message that is not the newest (the last `history(...)`
      // entry is force-included). Depth injections spliced into the history region
      // are must-send and never match `history(`.
      let oldestIdx = -1;
      let lastHistoryIdx = -1;
      for (let i = 0; i < annotated.length; i++) {
        if (annotated[i]?.source.startsWith("history(")) {
          if (oldestIdx === -1) oldestIdx = i;
          lastHistoryIdx = i;
        }
      }
      if (oldestIdx === -1 || oldestIdx === lastHistoryIdx) break; // only the newest remains
      const [removed] = annotated.splice(oldestIdx, 1);
      if (removed) estimatedTokens -= framing(removed.content);
      shedForBudget++;
    }
  }

  // `overflow` is decided from the MUST-SEND block only — re-measured, and blind to
  // the summary and the recalled memories by construction (see MustSendBlock /
  // computeOverflow). The core contents drop EVERY droppable that lives inside the
  // head messages — example dialogue, non-depth lorebook, and the summary
  // (isDroppableSystemPart) — not just the summary: any of them can be shed by
  // graceful degradation, so counting a survivor would make `overflow` depend on how
  // deep degradation ran (hence on the memory reserve), letting the pre-flight probe
  // false-reject. The recalled-memory block is a separate message and isn't in this
  // set. Since the C1 split the head is two messages, each measured with its own
  // framing — the partition is source-based, so probe parity holds.
  const corePartsForOverflow = systemParts.filter((p) => !isDroppableSystemPart(p.source));
  const coreStableContent = renderSystem(
    corePartsForOverflow.filter((p) => isStablePrefixPart(p.source))
  );
  const coreVolatileContent = renderSystem(
    corePartsForOverflow.filter((p) => !isStablePrefixPart(p.source))
  );
  const overflow = computeOverflow(
    { coreStableContent, coreVolatileContent, opener, depthInjections, continuityReminder, sceneBlock, postHistory, inputBudget },
    count
  );

  return {
    messages: annotated.map(({ role, content }) => ({ role, content })),
    annotated,
    userName,
    triggeredEntries,
    budget: {
      estimatedTokens,
      limit: args.budget ? args.budget.contextWindow : limit,
      includedHistory: includedHistory.length - shedForBudget,
      droppedAsSummarised,
      droppedForBudget: droppedForBudget + shedForBudget,
      memoriesInjected: injectMemories.length,
      tokenizer: activeTokenizer(args.model, args.tokenizer),
      degraded: dropped,
      summaryTrimmed,
      depthTrimmed,
      historyTrimmed,
      fixedTrimmed,
      overflow,
    },
  };
}

export function compose(args: ComposeArgs): ComposeResult {
  const { character, persona } = args;
  // Resolved by the caller (resolveUserName) — never defaulted here; see the
  // `userName` field doc on ComposeArgs.
  const userName = args.userName;
  const charName = character.name;

  const tmpl = (text: string) => applyTemplating(text, charName, userName);
  // All budget math counts with the active model's real tokenizer (falls back
  // to char/4 for models we don't have one for — see ./tokenizer).
  const count = (text: string) => estimateTokens(text, args.model, args.tokenizer);
  const ctx: ComposeCtx = { userName, charName, tmpl, count };

  // Five stages, threaded via the progressive state object above. Each stage's
  // input type is the previous stage's output, so the ordering the old
  // shared-closure form enforced only by statement position (clamp before
  // fixedTokens; degrade before overflow) is now a compile constraint.
  const lore = selectLoreEntries(args);
  const sys = buildSystemParts(args, ctx, lore);
  const fixed = computeFixedTokens(args, ctx, sys);
  const hist = selectHistoryWindow(args, ctx, fixed);
  return assembleMessages(args, ctx, hist);
}

// clampToTokens now lives in ./token-clamp — it is the ONE truncator, shared with the
// memory extractor and the summariser, which had the same unbounded-input bug.
//
// CONTINUITY_REMINDER — the always-on anti-"forgot the scene" nudge — now lives
// in prompts/composer.ts (audit item #5), imported at the top of this file.
