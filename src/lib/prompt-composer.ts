import type { Character } from "./characters";
import type { ChatMessage } from "./chats";
import {
  ENTRY_POSITION,
  type Lorebook,
  type LorebookEntry,
} from "./lorebook-types";
import { selectEntries } from "./lorebook-matching";
import {
  PERSONA_POSITION,
  PERSONA_ROLE,
  type Persona,
  type PersonaPosition,
  type PersonaRole,
} from "./persona-types";
import type { AppSettings } from "./settings";
import {
  type ContextBudget,
  depthInjectionCap,
  SAFETY_MARGIN_EXACT,
  SAFETY_MARGIN_HEURISTIC,
  splitElastic,
} from "./context-budget";
import { applyTemplating } from "./templating";
import {
  activeTokenizer,
  isExactTokenizer,
  type TokenizerId,
} from "./tokenizer";
import { estimateTokens } from "./tokens";
import type { MemoryItem } from "./vector-memory";
import { type WireRole, toWireRole } from "./message-roles";
import { PRECEDENCE_PREAMBLE, buildStyleGuard, CONTINUITY_REMINDER } from "./prompts/composer";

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
  /** Defaults to persona name, then "User". */
  userNameOverride?: string;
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

export function compose(args: ComposeArgs): ComposeResult {
  const { character, persona, settings, lorebooks, history, summary } = args;
  const userName =
    (args.userNameOverride ?? persona?.name ?? "User").trim() || "User";
  const charName = character.name;

  const tmpl = (text: string) => applyTemplating(text, charName, userName);
  // All budget math counts with the active model's real tokenizer (falls back
  // to char/4 for models we don't have one for — see ./tokenizer).
  const count = (text: string) => estimateTokens(text, args.model, args.tokenizer);

  // === 1. Pick lorebook entries that should fire this turn. =================
  // Hidden messages (ST's "exclude from prompt") never reach the model: they
  // don't trigger lorebooks, don't join the verbatim window, and don't count
  // against the history budget.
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

  // === 2. Build the system message — the canonical layered prompt. =========
  const systemParts: Array<{ label?: string; body: string; source: string }> = [];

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
  if (settings.nsfwEnabled && settings.nsfwPrompt.trim()) {
    systemParts.push({
      label: "Content rules",
      body: tmpl(settings.nsfwPrompt),
      source: "settings.nsfwPrompt",
    });
  }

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

  // World info — before character info.
  for (const e of wiBefore) {
    systemParts.push({
      label: `World info · ${e.title || "(untitled)"}`,
      body: tmpl(e.content),
      source: `lorebook:${e.id}`,
    });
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

  // World info — after character info.
  for (const e of wiAfter) {
    systemParts.push({
      label: `World info · ${e.title || "(untitled)"}`,
      body: tmpl(e.content),
      source: `lorebook:${e.id}`,
    });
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

  // Style guard — single source of truth.
  systemParts.push({
    label: "Style",
    body: buildStyleGuard(charName, userName),
    source: "composer.style",
  });

  const renderSystem = () =>
    systemParts
      .map((p) => (p.label ? block(p.label, p.body) : p.body.trim()))
      .filter(Boolean)
      .join("\n\n");
  let systemContent = renderSystem();
  // Remove a system part by source, re-render, recompute fixedTokens. Used by
  // graceful degradation. Returns true if a part was actually removed.
  const dropPart = (source: string): boolean => {
    const before = systemParts.length;
    for (let i = systemParts.length - 1; i >= 0; i--) {
      if (systemParts[i]?.source === source) systemParts.splice(i, 1);
    }
    if (systemParts.length === before) return false;
    systemContent = renderSystem();
    fixedTokens = count(systemContent) + fixedNonSystem();
    return true;
  };

  // === 3. Compute the fixed (non-trimmable) extras up front. ===============
  // We estimate their token cost before selecting history, so the history
  // budget accounts for everything that will share the context window.

  // Continuity reminder — sits right before the model's reply (the strongest
  // position for a small model). This is the core anti-"forgot the scene" nudge:
  // it tells the model to carry forward, not restart.
  const continuityReminder = tmpl(CONTINUITY_REMINDER);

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

  // The character's opening line (first_mes) seeds an empty chat.
  const opener =
    history.length === 0 && character.firstMessage
      ? tmpl(character.firstMessage)
      : null;

  // === 4. Pick the history window that fits the budget. ====================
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
      const c = count(m.text) + 8;
      if (memSpent + c > memCap) continue;
      kept.push(m);
      memSpent += c;
    }
    memoryCandidates = kept;
  }
  const memReserve = () =>
    memoryCandidates.reduce((sum, m) => sum + count(m.text) + 8, memoryCandidates.length ? 16 : 0);

  const fixedNonSystem = () =>
    count(continuityReminder) +
    memReserve() +
    (opener ? count(opener) : 0) +
    (postHistory ? count(postHistory.content) : 0) +
    depthInjections.reduce((sum, inj) => sum + count(inj.content), 0);

  let fixedTokens = count(systemContent) + fixedNonSystem();

  // === Graceful degradation (§3.2) — drop in a defined priority order when even
  // the fixed (must-send) block won't fit. Never silent: log every drop. Never
  // drop scene/pinned/continuity/the latest turn (those aren't in this list). ===
  if (args.budget && fixedTokens > inputBudget) {
    // 1. Example dialogue first.
    if (dropPart("character.messageExample")) dropped.push("example-dialogue");
    // 2. Low-salience world/lorebook entries (entries are appended lowest-last
    //    by selectEntries), drop from the end until it fits.
    const worldSources = systemParts
      .filter((p) => p.source.startsWith("lorebook:"))
      .map((p) => p.source);
    for (let i = worldSources.length - 1; i >= 0 && fixedTokens > inputBudget; i--) {
      const src = worldSources[i];
      if (src && dropPart(src)) dropped.push(src);
    }
    // 3. Trim recalled memories. 4. Shorten the summary further.
    if (fixedTokens > inputBudget && memoryCandidates.length) {
      memoryCandidates = [];
      fixedTokens = count(systemContent) + fixedNonSystem();
      dropped.push("memories");
    }
    if (fixedTokens > inputBudget && dropPart("chat.summary")) dropped.push("summary");
  }

  // Backstop. Every source we control is now either droppable (above) or clamped
  // (depth), so this only fires on a pathological configuration — a window smaller
  // than the fixed scaffolding, e.g. an admin-misconfigured catalog contextWindow
  // (validators.ts only enforces positive()). Say so DISTINCTLY rather than shipping
  // a prompt we already know exceeds the window: the chat route turns this into a
  // cheap pre-flight rejection instead of a wasted wallet reserve + a provider 400.
  const overflow = inputBudget !== Infinity && fixedTokens > inputBudget;

  const historyBudget = inputBudget === Infinity ? Infinity : Math.max(0, inputBudget - fixedTokens);

  // Walk newest → oldest, keeping turns until the budget is spent. We always
  // keep at least the most recent turn so there's something to reply to.
  const includedRev: Array<{ m: ChatMessage; originalIndex: number }> = [];
  let spent = 0;
  for (let i = eligible.length - 1; i >= 0; i--) {
    const entry = eligible[i];
    if (!entry) continue; // index within bounds; guard for the type system
    const cost = count(tmpl(entry.m.content)) + 4;
    if (includedRev.length > 0 && spent + cost > historyBudget) break;
    includedRev.push(entry);
    spent += cost;
  }
  const includedHistory = includedRev.reverse();
  const droppedForBudget = eligible.length - includedHistory.length;

  // === 5. Assemble the message list — system, history, injections, JB. =====
  const annotated: ComposedMessage[] = [];
  annotated.push({ role: "system", content: systemContent, source: "system(composed)" });

  if (opener) {
    annotated.push({
      role: "assistant",
      content: opener,
      source: "character.firstMessage",
    });
  }

  for (const { m } of includedHistory) {
    // The ONE storage→wire bridge (Tier-1 #4): exhaustive, so a future stored
    // role can't silently collapse to "user". source mirrors the wire role.
    const wireRole = toWireRole(m.role);
    annotated.push({
      role: wireRole,
      content: tmpl(m.content),
      source: `history(${wireRole})`,
    });
  }

  // Splice depth injections from deepest first so insertion indices stay stable.
  depthInjections.sort((a, b) => b.depth - a.depth);
  for (const inj of depthInjections) {
    const insertIndex = Math.max(1, annotated.length - inj.depth);
    annotated.splice(insertIndex, 0, {
      role: inj.role,
      content: inj.content,
      source: inj.source,
    });
  }

  // Recalled memories: inject only those NOT already shown verbatim. The first
  // verbatim message sits at this index; anything earlier has aged out of the
  // raw window (summarised or budget-dropped), so recalling it adds real value.
  const includedStartIndex = includedHistory[0]?.originalIndex ?? history.length;
  const injectMemories = memoryCandidates
    .filter((m) => m.index < includedStartIndex)
    .sort((a, b) => a.index - b.index);
  if (injectMemories.length > 0) {
    const bulletList = injectMemories
      .map((m) => `- ${tmpl(m.text)}`)
      .join("\n");
    annotated.push({
      role: "system",
      content: block(
        "Relevant earlier moments (recalled from this conversation)",
        bulletList
      ),
      source: "composer.memory",
    });
  }

  // Continuity reminder rides at the very end — right before the model replies.
  annotated.push({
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

  const estimatedTokens = annotated.reduce(
    (sum, m) => sum + count(m.content) + 4,
    0
  );

  return {
    messages: annotated.map(({ role, content }) => ({ role, content })),
    annotated,
    userName,
    triggeredEntries,
    budget: {
      estimatedTokens,
      limit: args.budget ? args.budget.contextWindow : limit,
      includedHistory: includedHistory.length,
      droppedAsSummarised,
      droppedForBudget,
      memoriesInjected: injectMemories.length,
      tokenizer: activeTokenizer(args.model, args.tokenizer),
      degraded: dropped,
      summaryTrimmed,
      depthTrimmed,
      overflow,
    },
  };
}

/** Trim text to at most `cap` tokens under `count`, keeping the start. Binary
 * search on character length so it works for any tokenizer; appends an ellipsis
 * marker so a downstream reader can tell it was cut. */
function clampToTokens(text: string, cap: number, count: (t: string) => number): string {
  if (cap <= 0) return "";
  if (count(text) <= cap) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (count(text.slice(0, mid)) <= cap) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo).trimEnd() + " […]";
}

// CONTINUITY_REMINDER — the always-on anti-"forgot the scene" nudge — now lives
// in prompts/composer.ts (audit item #5), imported at the top of this file.
