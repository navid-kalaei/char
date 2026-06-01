// Shared types — safe to import from client components (no Node-only deps).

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
  id: string;
  name: string;
  description: string;
  /** Inject this book on every chat regardless of character link. */
  globallyEnabled: boolean;
  /** Character ids this book is attached to (by id). */
  characterIds: string[];
  entries: LorebookEntry[];
  createdAt: number;
  updatedAt: number;
}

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
  Pick<Lorebook, "name" | "description" | "globallyEnabled" | "characterIds">
>;
