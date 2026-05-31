import type { Character } from "./characters";
import type { ChatMessage } from "./chats";
import {
  ENTRY_POSITION,
  type Lorebook,
  type LorebookEntry,
} from "./lorebook-types";
import { selectEntries } from "./lorebooks";
import {
  PERSONA_POSITION,
  PERSONA_ROLE,
  type Persona,
  type PersonaPosition,
  type PersonaRole,
} from "./persona-types";
import type { AppSettings } from "./settings";
import { applyTemplating } from "./templating";

export type Role = "system" | "user" | "assistant";

export interface ComposedMessage {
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
  /** Defaults to persona name, then "User". */
  userNameOverride?: string;
}

export interface ComposeResult {
  messages: Array<{ role: Role; content: string }>;
  /** Annotated copy of the same messages — useful for /debug surfacing. */
  annotated: ComposedMessage[];
  userName: string;
  /** Which lorebook entries fired this turn. */
  triggeredEntries: LorebookEntry[];
}

function block(label: string, body: string): string {
  return `# ${label}\n${body.trim()}`;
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

  // === 1. Pick lorebook entries that should fire this turn. =================
  const recentTexts = history.slice(-12).map((m) => m.content);
  const triggeredEntries = selectEntries(lorebooks, recentTexts);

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

  if (settings.systemPrompt.trim()) {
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

  // Running summary of older chat.
  if (summary.trim()) {
    systemParts.push({
      label: "Story so far (summary of earlier events)",
      body: tmpl(summary),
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
    body: `The user's name is ${userName}. Reply as ${charName}. Keep replies tight (1–3 short paragraphs). Use *asterisks* for actions and "double quotes" for spoken dialogue. Never narrate ${userName}'s actions or speech.`,
    source: "composer.style",
  });

  const systemContent = systemParts
    .map((p) => (p.label ? block(p.label, p.body) : p.body.trim()))
    .filter(Boolean)
    .join("\n\n");

  // === 3. Build the running message list — system + history. ===============
  const annotated: ComposedMessage[] = [];
  annotated.push({ role: "system", content: systemContent, source: "system(composed)" });

  // The character's opening line (first_mes) goes in front of any history if
  // the history is empty (so the model has the seed to continue from).
  const hasOpener = history.length === 0 && character.firstMessage;
  if (hasOpener) {
    annotated.push({
      role: "assistant",
      content: tmpl(character.firstMessage!),
      source: "character.firstMessage",
    });
  }

  for (const m of history) {
    annotated.push({
      role: m.role === "character" ? "assistant" : "user",
      content: tmpl(m.content),
      source: m.role === "character" ? "history(assistant)" : "history(user)",
    });
  }

  // === 4. Compute depth-based injections — author's note & persona & WI. ===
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

  // Apply from deepest first so insertion indices stay stable.
  depthInjections.sort((a, b) => b.depth - a.depth);
  for (const inj of depthInjections) {
    const insertIndex = Math.max(1, annotated.length - inj.depth);
    annotated.splice(insertIndex, 0, {
      role: inj.role,
      content: inj.content,
      source: inj.source,
    });
  }

  // === 5. Jailbreak (always at the very end). ==============================
  if (settings.jailbreakEnabled && settings.jailbreakPrompt.trim()) {
    annotated.push({
      role: "user",
      content: tmpl(settings.jailbreakPrompt),
      source: "settings.jailbreakPrompt",
    });
  }

  return {
    messages: annotated.map(({ role, content }) => ({ role, content })),
    annotated,
    userName,
    triggeredEntries,
  };
}
