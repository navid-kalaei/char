// Shared types — safe to import from client components (no Node-only deps).

import { z } from "zod";
import { MAX_DEPTH_SOURCE_CHARS, depthSourceTooLong } from "@/lib/text-limits";

export const ENTRY_POSITION = {
  BEFORE_CHAR: 0,
  AFTER_CHAR: 1,
  AT_DEPTH_SYSTEM: 2,
  AT_DEPTH_USER: 3,
  AT_DEPTH_ASSISTANT: 4,
} as const;

export type EntryPosition = (typeof ENTRY_POSITION)[keyof typeof ENTRY_POSITION];

/**
 * How secondary keys gate activation once a primary key matches. Numeric values
 * mirror SillyTavern's world_info_logic so imported cards map 1:1.
 */
export const SELECTIVE_LOGIC = {
  /** Fire if ANY secondary key also matches (default). */
  AND_ANY: 0,
  /** Fire only if NOT ALL secondary keys match. */
  NOT_ALL: 1,
  /** Fire only if NONE of the secondary keys match. */
  NOT_ANY: 2,
  /** Fire only if ALL secondary keys match. */
  AND_ALL: 3,
} as const;

export type SelectiveLogic =
  (typeof SELECTIVE_LOGIC)[keyof typeof SELECTIVE_LOGIC];

export interface LorebookEntry {
  /** The entry's humane short ref — §10 A2's one id (see `Lorebook.id`). */
  id: string;
  /** Friendly title (free text). */
  title: string;
  /** Keywords that trigger inclusion when found in recent chat messages. */
  keys: string[];
  /** Optional secondary keys — gate activation per `selectiveLogic` once a
   * primary key matches (when any are set). Mirrors ST's selective filter. */
  secondaryKeys: string[];
  /** Boolean logic applied to secondaryKeys. Default AND_ANY. */
  selectiveLogic: SelectiveLogic;
  /** When true, the entry only fires `probability`% of the time it matches. */
  useProbability: boolean;
  /** Activation chance (0–100) when useProbability is on. */
  probability: number;
  /** Body — what gets injected. */
  content: string;
  /** Always include, regardless of keyword presence. */
  constant: boolean;
  /** Higher = inserted first in its position bucket. */
  priority: number;
  /** Where the entry lands in the assembled prompt. */
  position: EntryPosition;
  /** Depth for AT_DEPTH_* positions (0 = bottom of chat). */
  depth: number;
  /** How many of the most recent messages we scan for keywords. */
  scanDepth: number;
  /** Disabled entries are stored but never injected. */
  enabled: boolean;
  /** Match keys case-insensitively (default true). */
  caseInsensitive: boolean;
  /** Match keys on whole-word boundaries (default true). */
  matchWholeWord: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface Lorebook {
  /** The humane short ref (short-id.ts) — §10 A2's single id currency: URLs,
   *  API paths and request bodies all carry this. The uuid PK is confined to
   *  `lib/lorebooks/lorebooks.ts`. */
  id: string;
  name: string;
  description: string;
  /** Inject this book on every chat regardless of character link. */
  globallyEnabled: boolean;
  /** Characters this book is attached to, by their humane SHORT refs — this is
   *  a wire field (the editor posts it straight back), and the junction's uuid
   *  PKs are resolved inside the store (§10 A2). */
  characterRefs: string[];
  entries: LorebookEntry[];
  createdAt: number;
  updatedAt: number;
}

/** Runtime mirrors of the interfaces above, for validating API responses at
 *  the client boundary (rule 4). Annotated so a drift from the interface is a
 *  compile error. The numeric enums are type-checked only (`z.custom`) — the
 *  store normalizes them on write; membership isn't the client's job. */
export const LorebookEntrySchema: z.ZodType<LorebookEntry> = z.object({
  id: z.string(),
  title: z.string(),
  keys: z.array(z.string()),
  secondaryKeys: z.array(z.string()),
  selectiveLogic: z.custom<SelectiveLogic>((v) => typeof v === "number"),
  useProbability: z.boolean(),
  probability: z.number(),
  content: z.string(),
  constant: z.boolean(),
  priority: z.number(),
  position: z.custom<EntryPosition>((v) => typeof v === "number"),
  depth: z.number(),
  scanDepth: z.number(),
  enabled: z.boolean(),
  caseInsensitive: z.boolean(),
  matchWholeWord: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const LorebookSchema: z.ZodType<Lorebook> = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  globallyEnabled: z.boolean(),
  characterRefs: z.array(z.string()),
  entries: z.array(LorebookEntrySchema),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type LorebookEntryInput = Partial<
  Pick<
    LorebookEntry,
    | "title"
    | "keys"
    | "secondaryKeys"
    | "selectiveLogic"
    | "useProbability"
    | "probability"
    | "content"
    | "constant"
    | "priority"
    | "position"
    | "depth"
    | "scanDepth"
    | "enabled"
    | "caseInsensitive"
    | "matchWholeWord"
  >
>;

export type LorebookInput = Partial<
  Pick<Lorebook, "name" | "description" | "globallyEnabled" | "characterRefs">
>;

// Request-body schemas for the lorebook endpoints. All fields optional (the lib
// applies defaults + enforces "name required"); numeric enums (selectiveLogic /
// position) accept numbers, clamped by the lib. Edge type-validation only.
export const LorebookInputSchema = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  globallyEnabled: z.boolean().optional(),
  characterRefs: z.array(z.string()).optional(),
});

export const LorebookEntryInputSchema = z.object({
  title: z.string().optional(),
  keys: z.array(z.string()).optional(),
  secondaryKeys: z.array(z.string()).optional(),
  selectiveLogic: z.enum(SELECTIVE_LOGIC).optional(),
  useProbability: z.boolean().optional(),
  probability: z.number().optional(),
  // Entry body — injected verbatim at AT_DEPTH_* positions. Guard-rail cap only;
  // §11.3 still clamps it to the live model's budget at compose time.
  content: z
    .string()
    .max(MAX_DEPTH_SOURCE_CHARS, depthSourceTooLong("Lorebook entry"))
    .optional(),
  constant: z.boolean().optional(),
  priority: z.number().optional(),
  position: z.enum(ENTRY_POSITION).optional(),
  depth: z.number().optional(),
  scanDepth: z.number().optional(),
  enabled: z.boolean().optional(),
  caseInsensitive: z.boolean().optional(),
  matchWholeWord: z.boolean().optional(),
});

/**
 * Merge a persona-bound lorebook into the set already active for a character
 * (its linked + globally-enabled books), deduped by id. Mirrors ST's
 * persona→world binding.
 *
 * Both the inference path (`/api/chat`) and the chat UI's "World / lorebooks"
 * panel route through this so they always agree on which books are in play —
 * the two used to compute it separately, and the UI silently omitted the
 * persona book.
 *
 * Returns the effective list plus `personaOnlyId`: the id of the book active
 * *only* because the persona binds it (null when there is none, or when the
 * book was already pulled in by character linkage / global-enable), so callers
 * can label that book distinctly.
 */
export function mergePersonaLorebook(
  characterBooks: Lorebook[],
  personaBook: Lorebook | null | undefined
): { lorebooks: Lorebook[]; personaOnlyId: string | null } {
  if (!personaBook || characterBooks.some((b) => b.id === personaBook.id)) {
    return { lorebooks: characterBooks, personaOnlyId: null };
  }
  return {
    lorebooks: [...characterBooks, personaBook],
    personaOnlyId: personaBook.id,
  };
}

/** One row of the /lorebooks manager, as `GET /api/lorebooks` pages it (mobile
 *  M-24): what the row SHOWS (names for the relationship chips, an entry count),
 *  never the entries themselves. */
export const LorebookListRowSchema = z.object({
  ref: z.string(),
  name: z.string(),
  description: z.string(),
  globallyEnabled: z.boolean(),
  characterNames: z.array(z.string()),
  personaNames: z.array(z.string()),
  entryCount: z.number().int().nonnegative(),
});
export type LorebookListRow = z.infer<typeof LorebookListRowSchema>;
