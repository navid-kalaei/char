/**
 * Shared character-card model for the creation/edit form and the server route.
 *
 * This mirrors the SillyTavern Character Card V2 spec (`chara_card_v2`) — the
 * same fields ST's own character editor exposes. We keep it free of any server
 * imports so both the client form and the API route can share it.
 *
 * Field ↔ ST mapping (see st/src/endpoints/characters.js `charaFormatData`):
 *   name                    -> ch_name
 *   description             -> description        (Character Description / main definition)
 *   personality             -> personality        (Personality summary)
 *   scenario                -> scenario
 *   firstMessage            -> first_mes          (First message / greeting)
 *   messageExample          -> mes_example        (Examples of dialogue)
 *   alternateGreetings[]    -> alternate_greetings (repeated field -> array)
 *   systemPrompt            -> system_prompt       (Main Prompt override)
 *   postHistoryInstructions -> post_history_instructions (Post-History / jailbreak)
 *   creatorNotes            -> creator_notes
 *   creator                 -> creator
 *   characterVersion        -> character_version
 *   tags[]                  -> tags (comma-joined)
 *   talkativeness           -> talkativeness (0–1)
 *   fav                     -> fav ("true"/"false")
 *   world                   -> world (linked lorebook / character book)
 *   depthPrompt.*           -> depth_prompt_prompt / _depth / _role (Character's Note)
 */

import { z } from "zod";
import type { SamplingOverride } from "@/lib/inference/sampling";
import { MAX_DEPTH_SOURCE_CHARS, depthSourceTooLong } from "@/lib/text-limits";
// Pure + client-safe, like this module: the ONE lexical adult floor (audit
// ST-F1 / C-L1), shared with the pinned visual's `age_look`.
import { detectMinorMarker } from "@/lib/images/visual-identity";

export const DEPTH_PROMPT_ROLES = ["system", "user", "assistant"] as const;
export type DepthPromptRole = (typeof DEPTH_PROMPT_ROLES)[number];

/** Coerce an untrusted role (card JSONB, form body, imported card) to a valid
 *  depth role, falling back to `system`. ONE coercion for every boundary that
 *  reads a depth-prompt role — no parallel role lists, no casts. */
export function toDepthPromptRole(value: unknown): DepthPromptRole {
  return DEPTH_PROMPT_ROLES.find((role) => role === value) ?? "system";
}

/**
 * Per-character creative "sampling" — the chaos dial. Optional: absent means the
 * character inherits the user's connection sampling. Only the fields the author
 * sets override; ranges are clamped on normalize (temp 0–2, topP 0–1, ±2 pens).
 */
export type CharacterSampling = SamplingOverride;

/**
 * The at-depth "Character's Note" (`data.extensions.depth_prompt`). ONE
 * declaration for the form input, the resolved `Character`, and the import
 * sanitizer's output — they are the same three fields.
 */
export interface DepthPrompt {
  /** Text injected at a fixed depth in the chat (a.k.a. "Character's Note"). */
  prompt: string;
  /** How many messages from the end to inject at. ST default is 4. */
  depth: number;
  /** Which role the injected note speaks as. */
  role: DepthPromptRole;
}

/**
 * Structured identity extras (`data.extensions.identity`) — the Build sheet's
 * "Maren Voss · 34 · she/her" header line plus the italic hook (Creator v2
 * §03). An EXTENSION, not top-level card fields, because the V2 spec has no
 * home for them and extensions ride every snapshot/export/publish untouched.
 * All free text: "34", "late 20s" and "ageless" are equally real ages.
 */
export interface CharacterIdentity {
  age: string;
  pronouns: string;
  /** The italic you↔character angle — seeded from the suggestion, finalized by
   *  the identity build stage. */
  hook: string;
}

/**
 * What the character is into and what they will not do
 * (`data.extensions.desire`). An EXTENSION like `identity`, for the same
 * reason. Born from the build blueprint's `desire.kinks/turn_ons/turn_offs`
 * (creator-build.ts) and editable afterwards; before this the lists lived only
 * in the blueprint row, so the sheets could not show them and a reroll or an
 * edit could silently lose them. Short phrases, never prose. `turnOffs` are
 * the limits the prompt states as never crossed.
 */
export interface CharacterDesire {
  kinks: string[];
  turnOns: string[];
  turnOffs: string[];
}

export interface CharacterCardInput {
  name: string;
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  messageExample: string;
  alternateGreetings: string[];
  systemPrompt: string;
  postHistoryInstructions: string;
  creatorNotes: string;
  creator: string;
  characterVersion: string;
  tags: string[];
  /** 0–1; how eager the character is to speak in group chats. ST default 0.5. */
  talkativeness: number;
  fav: boolean;
  /** Name of a linked world info / lorebook (character book). Optional. */
  world: string;
  depthPrompt: DepthPrompt;
  /** Per-character creativity override; undefined = inherit the connection. */
  sampling?: CharacterSampling;
  /** Structured age/pronouns/hook; undefined = none recorded (pre-creator-v2
   *  cards, imports without the extension). */
  identity?: CharacterIdentity;
  /** Kinks / turn-ons / turn-offs; undefined = none recorded. */
  desire?: CharacterDesire;
}

/** One phrase of a desire list — "confined spaces", "being called by his
 *  name" — and the list's ceiling. Mirrors the blueprint's own list shape. */
export const DESIRE_PHRASE_MAX_CHARS = 120;
export const DESIRE_LIST_MAX = 12;
const desireList = z.array(z.string().max(DESIRE_PHRASE_MAX_CHARS, `each entry ≤ ${DESIRE_PHRASE_MAX_CHARS} characters`)).max(DESIRE_LIST_MAX, `at most ${DESIRE_LIST_MAX} entries`);

const DEPTH_PROMPT_DEPTH_DEFAULT = 4;
const TALKATIVENESS_DEFAULT = 0.5;

/** A free-text card field: type-checked and bounded by the shared guard-rail cap
 *  (fragility rule 3 — ONE ceiling for all authored prompt prose, never four
 *  copies). The label is quoted back in the over-cap 400 so the user knows which
 *  field to shorten. */
const cappedText = (label: string) =>
  z.string().max(MAX_DEPTH_SOURCE_CHARS, depthSourceTooLong(label));

/** The 18+ floor on a free-text age (C-L1). Exported for the creator's
 *  identity-stage schema so the blueprint fails BEFORE a card lands. */
export const ADULT_ONLY = "must describe an adult";
export const adultAge = (s: string): boolean => detectMinorMarker(s, { digits: true }) === null;

/**
 * The per-character sampling override, as it arrives at ANY boundary (form
 * payload, stored card JSONB). One schema, mirroring {@link SamplingValues} in
 * `@/lib/inference/sampling` — the `satisfies` below is the compile-time pin
 * that fails if a knob is added there and not here. Ranges are clamped in
 * `clampCharacterSampling`, not declared here.
 */
export const SamplingOverrideSchema = z.object({
  temperature: z.number().optional(),
  topP: z.number().optional(),
  frequencyPenalty: z.number().optional(),
  presencePenalty: z.number().optional(),
}) satisfies z.ZodType<CharacterSampling>;

/**
 * Request-body schema for the native character create/edit routes (the `payload`
 * form field). Those routes previously `JSON.parse`d the payload and cast it
 * straight to `Partial<CharacterCardInput>` — a CLAUDE.md rule-6 boundary with
 * NO zod validation at all. This is that schema: every field optional (the lib
 * defaults + clamps them in `normalizeCharacterCard`), wrong TYPES rejected at
 * the edge, and every free-text prompt field — including the at-depth Character's
 * Note (`depthPrompt.prompt`) — bounded by the shared guard-rail cap. Unknown
 * keys are stripped. Numeric/role ranges stay imperative in normalize.
 */
export const CharacterCardInputSchema = z.object({
  name: cappedText("Name").optional(),
  description: cappedText("Description").optional(),
  personality: cappedText("Personality summary").optional(),
  scenario: cappedText("Scenario").optional(),
  firstMessage: cappedText("First message").optional(),
  messageExample: cappedText("Examples of dialogue").optional(),
  alternateGreetings: z.array(cappedText("Alternate greeting")).optional(),
  systemPrompt: cappedText("Main prompt override").optional(),
  postHistoryInstructions: cappedText("Post-history instructions").optional(),
  creatorNotes: cappedText("Creator's notes").optional(),
  creator: cappedText("Creator").optional(),
  characterVersion: cappedText("Character version").optional(),
  tags: z.array(cappedText("Tag")).optional(),
  talkativeness: z.number().optional(),
  fav: z.boolean().optional(),
  world: cappedText("Imported world name").optional(),
  depthPrompt: z
    .object({
      prompt: cappedText("Character's note").optional(),
      depth: z.number().optional(),
      role: z.string().optional(),
    })
    .optional(),
  sampling: SamplingOverrideSchema.optional(),
  identity: z
    .object({
      // Free text ("34", "late 20s", "ageless") with the 18+ floor in CODE
      // (audit C-L1): "15" / "fifteen" is refused at every card boundary —
      // the editor, the creator's card PATCH, the built card's identity stage.
      age: cappedText("Age").refine(adultAge, ADULT_ONLY).optional(),
      pronouns: cappedText("Pronouns").optional(),
      hook: cappedText("Hook").optional(),
    })
    .optional(),
  desire: z
    .object({
      kinks: desireList.optional(),
      turnOns: desireList.optional(),
      turnOffs: desireList.optional(),
    })
    .optional(),
});

/** The validated, still-un-normalised card body (schema output). Every field
 *  optional; `normalizeCharacterCard` turns it into a clean `CharacterCardInput`. */
export type CharacterCardInputRaw = z.infer<typeof CharacterCardInputSchema>;

/** Format a card-body validation failure into one client-facing message, mirroring
 *  `readJsonBody`'s `path: message; …` shape (the payload arrives as a multipart
 *  field, so the routes can't reuse readJsonBody directly). */
export function cardBodyError(error: z.ZodError): string {
  return (
    error.issues
      .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
      .join("; ") || "Invalid character data"
  );
}

function emptyDepthPrompt(): DepthPrompt {
  return { prompt: "", depth: DEPTH_PROMPT_DEPTH_DEFAULT, role: "system" };
}

export function emptyCharacterCard(): CharacterCardInput {
  return {
    name: "",
    description: "",
    personality: "",
    scenario: "",
    firstMessage: "",
    messageExample: "",
    alternateGreetings: [],
    systemPrompt: "",
    postHistoryInstructions: "",
    creatorNotes: "",
    creator: "",
    characterVersion: "",
    tags: [],
    talkativeness: TALKATIVENESS_DEFAULT,
    fav: false,
    world: "",
    depthPrompt: emptyDepthPrompt(),
    sampling: undefined,
    identity: undefined,
    desire: undefined,
  };
}

/** Trim, de-duplicate and cap one desire list. */
function desirePhrases(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string") continue;
    const s = v.trim().slice(0, DESIRE_PHRASE_MAX_CHARS);
    const key = s.toLowerCase();
    if (!s || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= DESIRE_LIST_MAX) break;
  }
  return out;
}

/** Trim a desire block, dropping it entirely when every list is empty — the
 *  same "absent, not empty" rule as `identity`, so a card that never had one
 *  round-trips byte-identical through export. */
export function normalizeCharacterDesire(
  raw: { kinks?: unknown; turnOns?: unknown; turnOffs?: unknown } | undefined,
): CharacterDesire | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const kinks = desirePhrases(raw.kinks);
  const turnOns = desirePhrases(raw.turnOns);
  const turnOffs = desirePhrases(raw.turnOffs);
  return kinks.length || turnOns.length || turnOffs.length ? { kinks, turnOns, turnOffs } : undefined;
}

/** Trim an identity block, dropping it entirely when every field is blank —
 *  an all-empty extension would serialize as noise on every export. */
export function normalizeCharacterIdentity(
  raw: { age?: string; pronouns?: string; hook?: string } | undefined,
): CharacterIdentity | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const age = (raw.age ?? "").trim();
  const pronouns = (raw.pronouns ?? "").trim();
  const hook = (raw.hook ?? "").trim();
  return age || pronouns || hook ? { age, pronouns, hook } : undefined;
}

/** Clamp a raw sampling override to safe ranges, dropping unset/invalid fields.
 *  Returns undefined when nothing valid remains (→ the character inherits). */
export function clampCharacterSampling(
  raw: CharacterSampling | undefined
): CharacterSampling | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const clamp = (v: unknown, min: number, max: number): number | undefined => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : undefined;
  };
  const out: CharacterSampling = {};
  const temperature = clamp(raw.temperature, 0, 2);
  if (temperature !== undefined) out.temperature = temperature;
  const topP = clamp(raw.topP, 0, 1);
  if (topP !== undefined) out.topP = topP;
  const frequencyPenalty = clamp(raw.frequencyPenalty, -2, 2);
  if (frequencyPenalty !== undefined) out.frequencyPenalty = frequencyPenalty;
  const presencePenalty = clamp(raw.presencePenalty, -2, 2);
  if (presencePenalty !== undefined) out.presencePenalty = presencePenalty;
  return Object.keys(out).length ? out : undefined;
}

/** Normalise/clamp a raw form object into a clean, ST-ready card input. Accepts
 *  the zod-validated body (all fields optional) or any structurally-compatible
 *  partial. */
export function normalizeCharacterCard(
  raw: CharacterCardInputRaw
): CharacterCardInput {
  const base = emptyCharacterCard();
  const talk = Number(raw.talkativeness);
  const depthRaw = raw.depthPrompt ?? base.depthPrompt;
  const depthN = Number(depthRaw.depth);
  return {
    name: (raw.name ?? "").trim(),
    description: raw.description ?? "",
    personality: raw.personality ?? "",
    scenario: raw.scenario ?? "",
    firstMessage: raw.firstMessage ?? "",
    messageExample: raw.messageExample ?? "",
    alternateGreetings: (raw.alternateGreetings ?? []).filter((g) => g.trim()),
    systemPrompt: raw.systemPrompt ?? "",
    postHistoryInstructions: raw.postHistoryInstructions ?? "",
    creatorNotes: raw.creatorNotes ?? "",
    creator: (raw.creator ?? "").trim(),
    characterVersion: (raw.characterVersion ?? "").trim(),
    tags: (raw.tags ?? []).map((t) => t.trim()).filter(Boolean),
    talkativeness: Number.isFinite(talk) ? Math.min(1, Math.max(0, talk)) : base.talkativeness,
    fav: Boolean(raw.fav),
    world: (raw.world ?? "").trim(),
    depthPrompt: {
      prompt: depthRaw.prompt ?? "",
      depth: Number.isFinite(depthN) ? Math.max(0, Math.floor(depthN)) : DEPTH_PROMPT_DEPTH_DEFAULT,
      role: toDepthPromptRole(depthRaw.role),
    },
    sampling: clampCharacterSampling(raw.sampling),
    identity: normalizeCharacterIdentity(raw.identity),
    desire: normalizeCharacterDesire(raw.desire),
  };
}
