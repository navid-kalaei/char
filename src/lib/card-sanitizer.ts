import sharp from "sharp";
import { MAX_MESSAGE_CHARS } from "@/lib/text-limits";

/**
 * Character-card import sanitizer.
 *
 * Imported cards are untrusted: the PNG container can be a polyglot (valid PNG
 * *and* valid HTML/ZIP/script), carry exploit-crafted chunks, or hide payloads
 * after IEND; the embedded metadata can carry XSS strings, decompression bombs,
 * ST regex-scripts, or multi-megabyte junk. Nothing from the uploaded bytes is
 * allowed to survive into storage:
 *
 *   1. The image is fully DECODED and RE-ENCODED with sharp. The output PNG is
 *      written by us from raw pixels — original chunks, trailing data, ICC
 *      profiles, EXIF and any appended payloads are all discarded.
 *   2. The card metadata is extracted from the `chara`/`ccv3` tEXt chunk,
 *      parsed under size caps, and rebuilt field-by-field against a strict
 *      Character Card V2 allowlist. Unknown keys (including ST extension
 *      scripts) are dropped, strings are length-capped and stripped of control
 *      characters, numbers are clamped.
 *   3. A single fresh tEXt chunk containing the rebuilt card is embedded into
 *      the re-encoded PNG.
 *
 * The result is byte-equivalent to a card our own create flow could have
 * produced, regardless of what was uploaded.
 */

export class CardSanitizeError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "CardSanitizeError";
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/** Decoded pixel cap — rejects decompression bombs before sharp allocates. */
const MAX_INPUT_PIXELS = 36_000_000; // ~6000x6000
/** Longest output edge; cards are typically 400x600, keep generous headroom. */
const MAX_OUTPUT_EDGE = 2048;
/** Cap on a single decoded metadata payload (large embedded lorebooks fit). */
const MAX_CARD_JSON_BYTES = 8 * 1024 * 1024;
/** Long prose fields (description, greetings, lorebook content, ...). Shares the
 *  one message-prose ceiling (chat import and the live chat path derive from it
 *  too) rather than keeping a fourth copy of the literal. */
const MAX_LONG_TEXT = MAX_MESSAGE_CHARS;
/** Short identity fields (name, creator, version, keys). */
const MAX_SHORT_TEXT = 2_000;
const MAX_NAME = 200;
const MAX_TAGS = 100;
/** A single tag — a label, not prose. */
const MAX_TAG_TEXT = 100;
const MAX_GREETINGS = 50;
const MAX_BOOK_ENTRIES = 1_000;
const MAX_ENTRY_KEYS = 500;
const MAX_PNG_CHUNKS = 10_000;

/**
 * The caps above, as one exported object — `scripts/card-sanitizer-tests.ts`
 * pins the clamping behaviour against these instead of re-typing the numbers.
 */
export const CARD_LIMITS = {
  cardJsonBytes: MAX_CARD_JSON_BYTES,
  longText: MAX_LONG_TEXT,
  shortText: MAX_SHORT_TEXT,
  name: MAX_NAME,
  tags: MAX_TAGS,
  tagText: MAX_TAG_TEXT,
  greetings: MAX_GREETINGS,
  bookEntries: MAX_BOOK_ENTRIES,
  entryKeys: MAX_ENTRY_KEYS,
  pngChunks: MAX_PNG_CHUNKS,
} as const;

// ---------------------------------------------------------------------------
// String / scalar cleaning
// ---------------------------------------------------------------------------

// C0 control characters except \t \n \r, plus DEL. These have no legitimate
// use in card text and are a common smuggling vector for terminal/log abuse.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function cleanString(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.replace(CONTROL_CHARS, "").slice(0, maxLen);
}

function cleanStringArray(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, maxItems)
    .map((v) => cleanString(v, maxLen))
    .filter((v) => v.trim().length > 0);
}

// `{{original}}` is the operator-only macro that expands (in the composer) to
// the instance's confidential system/jailbreak prompt. A card has no legitimate
// reason to carry it — left in, a malicious card uses it to capture the
// operator prompt. Strip it from card-supplied prompt text on import.
function stripOriginalMacro(value: string): string {
  return value.replace(/\{\{\s*original\s*\}\}/gi, "");
}

function cleanBool(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return fallback;
}

function cleanNumber(
  value: unknown,
  { min = -1e9, max = 1e9, integer = false, fallback = 0 } = {}
): number {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  const clamped = Math.min(max, Math.max(min, n));
  return integer ? Math.trunc(clamped) : clamped;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

// ---------------------------------------------------------------------------
// Card schema (Character Card V2 allowlist)
// ---------------------------------------------------------------------------
//
// The sanitizer's output shape is declared here as ordinary object types (not
// `interface`s — a type alias gets an implicit index signature, so the rebuilt
// card still satisfies the `Record<string, unknown>` the card store takes). Each
// type is the *literal* shape the matching `sanitize*` function builds field by
// field: because nothing is copied wholesale, the types are exact, and callers
// (`moderationTextFromCard`, `sanitizeCardPng`) need no casts to read them.

/** Scalar-only extension bag. Anything non-scalar or unlisted is dropped. */
type SanitizedScalarExtensions = Record<string, string | number | boolean>;

type SanitizedBookEntry = {
  keys: string[];
  secondary_keys: string[];
  content: string;
  enabled: boolean;
  insertion_order: number;
  case_sensitive: boolean;
  name: string;
  comment: string;
  priority: number;
  id: number;
  selective: boolean;
  constant: boolean;
  position: "before_char" | "after_char";
  extensions: SanitizedScalarExtensions;
};

type SanitizedCharacterBook = {
  name: string;
  description: string;
  scan_depth: number;
  token_budget: number;
  recursive_scanning: boolean;
  /** Always empty — book-level extensions carry no field we allow through. */
  extensions: SanitizedScalarExtensions;
  entries: SanitizedBookEntry[];
};

type SanitizedDepthPrompt = {
  prompt: string;
  depth: number;
  role: DepthRole;
};

type SanitizedSampling = {
  temperature?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
};

type SanitizedCardExtensions = {
  talkativeness: number;
  fav: boolean;
  world?: string;
  depth_prompt?: SanitizedDepthPrompt;
  sampling?: SanitizedSampling;
};

/** The V2 `data` block — every field present, cleaned, and length-capped. */
type SanitizedCardData = {
  name: string;
  description: string;
  personality: string;
  scenario: string;
  first_mes: string;
  mes_example: string;
  creator_notes: string;
  system_prompt: string;
  post_history_instructions: string;
  alternate_greetings: string[];
  tags: string[];
  creator: string;
  character_version: string;
  extensions: SanitizedCardExtensions;
  character_book?: SanitizedCharacterBook;
};

/** The rebuilt card: V2 under `data`, with the V1 flat fields mirrored on top. */
export type SanitizedCardObject = {
  name: string;
  description: string;
  personality: string;
  scenario: string;
  first_mes: string;
  mes_example: string;
  creator_notes: string;
  tags: string[];
  talkativeness: number;
  spec: "chara_card_v2";
  spec_version: "2.0";
  data: SanitizedCardData;
};

// ST keeps world-info tuning knobs (probability, depth, selective logic, ...)
// in entry.extensions. All are scalars; anything non-scalar or unlisted is
// dropped so script-bearing extensions can never ride along.
const ENTRY_EXTENSION_KEYS = new Set([
  "position",
  "exclude_recursion",
  "display_index",
  "probability",
  "useProbability",
  "depth",
  "selectiveLogic",
  "match_whole_words",
  "use_group_scoring",
  "case_sensitive",
  "automation_id",
  "role",
  "vectorized",
  "sticky",
  "cooldown",
  "delay",
]);

function sanitizeScalarExtensions(
  raw: unknown,
  allowedKeys: Set<string>
): SanitizedScalarExtensions {
  const src = asRecord(raw);
  const out: SanitizedScalarExtensions = {};
  for (const key of Object.keys(src)) {
    if (!allowedKeys.has(key)) continue;
    const v = src[key];
    if (typeof v === "boolean") out[key] = v;
    else if (typeof v === "number" && Number.isFinite(v)) out[key] = cleanNumber(v);
    else if (typeof v === "string") out[key] = cleanString(v, MAX_SHORT_TEXT);
  }
  return out;
}

function sanitizeBookEntry(raw: unknown, index: number): SanitizedBookEntry {
  const e = asRecord(raw);
  return {
    keys: cleanStringArray(e.keys, MAX_ENTRY_KEYS, MAX_SHORT_TEXT),
    secondary_keys: cleanStringArray(e.secondary_keys, MAX_ENTRY_KEYS, MAX_SHORT_TEXT),
    content: cleanString(e.content, MAX_LONG_TEXT),
    enabled: cleanBool(e.enabled, true),
    insertion_order: cleanNumber(e.insertion_order, { integer: true }),
    case_sensitive: cleanBool(e.case_sensitive),
    name: cleanString(e.name, MAX_SHORT_TEXT),
    comment: cleanString(e.comment, MAX_SHORT_TEXT),
    priority: cleanNumber(e.priority, { integer: true }),
    id: cleanNumber(e.id, { integer: true, fallback: index }),
    selective: cleanBool(e.selective),
    constant: cleanBool(e.constant),
    position: e.position === "after_char" ? "after_char" : "before_char",
    extensions: sanitizeScalarExtensions(e.extensions, ENTRY_EXTENSION_KEYS),
  };
}

function sanitizeCharacterBook(raw: unknown): SanitizedCharacterBook | undefined {
  const book = asRecord(raw);
  const entries = Array.isArray(book.entries) ? book.entries : null;
  if (!entries || entries.length === 0) return undefined;
  return {
    name: cleanString(book.name, MAX_SHORT_TEXT),
    description: cleanString(book.description, MAX_LONG_TEXT),
    scan_depth: cleanNumber(book.scan_depth, { min: 0, max: 1000, integer: true, fallback: 0 }),
    token_budget: cleanNumber(book.token_budget, {
      min: 0,
      max: 100_000,
      integer: true,
      fallback: 0,
    }),
    recursive_scanning: cleanBool(book.recursive_scanning),
    extensions: {},
    entries: entries.slice(0, MAX_BOOK_ENTRIES).map(sanitizeBookEntry),
  };
}

type DepthRole = "system" | "user" | "assistant";
const DEPTH_ROLES: readonly DepthRole[] = ["system", "user", "assistant"];

/** The card's depth-prompt role, or `system` for anything unrecognized. */
function cleanDepthRole(value: unknown): DepthRole {
  return DEPTH_ROLES.find((role) => role === value) ?? "system";
}

function sanitizeCardExtensions(raw: unknown): SanitizedCardExtensions {
  const src = asRecord(raw);
  const out: SanitizedCardExtensions = {
    talkativeness: cleanNumber(src.talkativeness, { min: 0, max: 1, fallback: 0.5 }),
    fav: cleanBool(src.fav),
  };
  const world = cleanString(src.world, MAX_SHORT_TEXT);
  if (world) out.world = world;
  const dp = asRecord(src.depth_prompt);
  const dpPrompt = cleanString(dp.prompt, MAX_LONG_TEXT);
  if (dpPrompt) {
    out.depth_prompt = {
      prompt: dpPrompt,
      depth: cleanNumber(dp.depth, { min: 0, max: 999, integer: true, fallback: 4 }),
      role: cleanDepthRole(dp.role),
    };
  }
  // Per-character creativity override. Only carry fields the card actually sets,
  // clamped to safe ranges; drop the key entirely when nothing valid remains so
  // an inheriting character stays clean.
  const samp = asRecord(src.sampling);
  const sampField = (v: unknown, min: number, max: number): number | undefined =>
    typeof v === "number" && Number.isFinite(v)
      ? cleanNumber(v, { min, max, fallback: v })
      : undefined;
  const sampling: SanitizedSampling = {};
  const sTemp = sampField(samp.temperature, 0, 2);
  if (sTemp !== undefined) sampling.temperature = sTemp;
  const sTopP = sampField(samp.topP, 0, 1);
  if (sTopP !== undefined) sampling.topP = sTopP;
  const sFreq = sampField(samp.frequencyPenalty, -2, 2);
  if (sFreq !== undefined) sampling.frequencyPenalty = sFreq;
  const sPres = sampField(samp.presencePenalty, -2, 2);
  if (sPres !== undefined) sampling.presencePenalty = sPres;
  if (Object.keys(sampling).length) out.sampling = sampling;
  return out;
}

/**
 * Rebuild an untrusted card object (V1 flat, V2, or V3) as a clean V2 card.
 * Every output field is freshly constructed; nothing is copied wholesale.
 */
function sanitizeCardObject(raw: unknown): SanitizedCardObject {
  const top = asRecord(raw);
  // V2/V3 keep fields under `data`; V1 cards are flat. Merge with `data`
  // winning so partial/hybrid cards still import.
  const data = { ...top, ...asRecord(top.data) };

  const name = cleanString(data.name, MAX_NAME).trim();
  if (!name) {
    throw new CardSanitizeError(
      "This file does not look like a character card (no character name found)."
    );
  }

  const sanitized: SanitizedCardData = {
    name,
    description: cleanString(data.description, MAX_LONG_TEXT),
    personality: cleanString(data.personality, MAX_LONG_TEXT),
    scenario: cleanString(data.scenario, MAX_LONG_TEXT),
    first_mes: cleanString(data.first_mes, MAX_LONG_TEXT),
    mes_example: cleanString(data.mes_example, MAX_LONG_TEXT),
    creator_notes: cleanString(data.creator_notes, MAX_LONG_TEXT),
    system_prompt: stripOriginalMacro(cleanString(data.system_prompt, MAX_LONG_TEXT)),
    post_history_instructions: stripOriginalMacro(
      cleanString(data.post_history_instructions, MAX_LONG_TEXT)
    ),
    alternate_greetings: cleanStringArray(data.alternate_greetings, MAX_GREETINGS, MAX_LONG_TEXT),
    tags: cleanStringArray(data.tags, MAX_TAGS, MAX_TAG_TEXT),
    creator: cleanString(data.creator, MAX_SHORT_TEXT),
    character_version: cleanString(data.character_version, MAX_SHORT_TEXT),
    extensions: sanitizeCardExtensions(data.extensions),
  };
  const book = sanitizeCharacterBook(data.character_book);
  if (book) sanitized.character_book = book;

  // Mirror the V1 flat fields like ST's own writer does, for older consumers.
  return {
    name: sanitized.name,
    description: sanitized.description,
    personality: sanitized.personality,
    scenario: sanitized.scenario,
    first_mes: sanitized.first_mes,
    mes_example: sanitized.mes_example,
    creator_notes: sanitized.creator_notes,
    tags: sanitized.tags,
    talkativeness: sanitized.extensions.talkativeness,
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: sanitized,
  };
}

// ---------------------------------------------------------------------------
// PNG chunk handling
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

interface PngChunk {
  type: string;
  data: Uint8Array;
}

function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false;
  return PNG_SIGNATURE.every((b, i) => bytes[i] === b);
}

/**
 * Strictly walk the chunk list. Throws on anything out of spec — truncated
 * lengths, non-ASCII chunk types, missing IHDR/IEND — instead of trying to
 * repair, since malformed structure is exactly what exploit files rely on.
 */
function readPngChunks(bytes: Uint8Array): PngChunk[] {
  if (!hasPngSignature(bytes)) {
    throw new CardSanitizeError("Not a valid PNG file.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: PngChunk[] = [];
  let offset = PNG_SIGNATURE.length;
  while (offset + 8 <= bytes.length) {
    if (chunks.length >= MAX_PNG_CHUNKS) {
      throw new CardSanitizeError("PNG has too many chunks.");
    }
    const length = view.getUint32(offset);
    if (length > 0x7fffffff || offset + 12 + length > bytes.length) {
      throw new CardSanitizeError("PNG is corrupt (bad chunk length).");
    }
    let type = "";
    for (let i = 0; i < 4; i++) {
      // offset + 4 + i < offset + 8 <= bytes.length (outer while guard)
      const c = bytes[offset + 4 + i];
      if (c === undefined || ((c < 65 || c > 90) && (c < 97 || c > 122))) {
        throw new CardSanitizeError("PNG is corrupt (bad chunk type).");
      }
      type += String.fromCharCode(c);
    }
    chunks.push({
      type,
      data: bytes.subarray(offset + 8, offset + 8 + length),
    });
    offset += 12 + length;
    if (type === "IEND") break; // anything after IEND is ignored by design
  }
  if (chunks[0]?.type !== "IHDR") {
    throw new CardSanitizeError("PNG is corrupt (missing IHDR).");
  }
  if (chunks[chunks.length - 1]?.type !== "IEND") {
    throw new CardSanitizeError("PNG is corrupt (missing IEND).");
  }
  return chunks;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(...parts: Uint8Array[]): number {
  let crc = 0xffffffff;
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) {
      // i < part.length, and the mask keeps the CRC_TABLE index in 0..255
      const byte = part[i] ?? 0;
      crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(typeBytes, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(typeBytes, data));
  return out;
}

/** Extract the card JSON from a PNG's `chara`/`ccv3` tEXt chunks. */
function extractCardFromPng(bytes: Uint8Array): unknown {
  const chunks = readPngChunks(bytes);
  let charaPayload: Uint8Array | null = null;
  let ccv3Payload: Uint8Array | null = null;
  for (const chunk of chunks) {
    if (chunk.type !== "tEXt") continue;
    const nul = chunk.data.indexOf(0);
    if (nul <= 0) continue;
    const keyword = Buffer.from(chunk.data.subarray(0, nul)).toString("latin1").toLowerCase();
    const value = chunk.data.subarray(nul + 1);
    if (keyword === "ccv3") ccv3Payload = value;
    else if (keyword === "chara") charaPayload = value;
  }
  const payload = ccv3Payload ?? charaPayload;
  if (!payload) {
    throw new CardSanitizeError(
      "No character data found in this PNG — it doesn't look like a character card."
    );
  }
  let json: string;
  try {
    const decoded = Buffer.from(Buffer.from(payload).toString("latin1"), "base64");
    if (decoded.length > MAX_CARD_JSON_BYTES) {
      throw new CardSanitizeError("Embedded character data is too large.");
    }
    json = decoded.toString("utf8");
  } catch (err) {
    if (err instanceof CardSanitizeError) throw err;
    throw new CardSanitizeError("Embedded character data is not readable.");
  }
  try {
    return JSON.parse(json) as unknown;
  } catch {
    throw new CardSanitizeError("Embedded character data is not valid JSON.");
  }
}

/** Decode + re-encode the image so no original bytes survive. */
async function reencodeImage(bytes: Uint8Array): Promise<Buffer> {
  try {
    return await sharp(bytes, {
      limitInputPixels: MAX_INPUT_PIXELS,
      // Single frame only — APNG/animation frames are dropped with the rest.
      pages: 1,
    })
      .resize({
        width: MAX_OUTPUT_EDGE,
        height: MAX_OUTPUT_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .png({ compressionLevel: 9 })
      .toBuffer();
  } catch (err) {
    if (err instanceof CardSanitizeError) throw err;
    throw new CardSanitizeError(
      "The image could not be decoded — it may be corrupt or too large."
    );
  }
}

function embedCardChunk(pngBytes: Uint8Array, card: SanitizedCardObject): Buffer {
  const chunks = readPngChunks(pngBytes);
  const base64 = Buffer.from(JSON.stringify(card), "utf8").toString("base64");
  const keyword = Buffer.from("chara", "latin1");
  const textData = new Uint8Array(keyword.length + 1 + base64.length);
  textData.set(keyword, 0);
  textData[keyword.length] = 0;
  textData.set(Buffer.from(base64, "latin1"), keyword.length + 1);
  const textChunk = encodeChunk("tEXt", textData);

  const parts: Uint8Array[] = [new Uint8Array(PNG_SIGNATURE)];
  for (const chunk of chunks) {
    if (chunk.type === "IEND") parts.push(textChunk);
    parts.push(encodeChunk(chunk.type, chunk.data));
  }
  return Buffer.concat(parts);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface SanitizedCard {
  /** Clean bytes to forward to storage. */
  bytes: Buffer;
  /** The rebuilt, allowlisted card object (for the char-native store record). */
  card: SanitizedCardObject;
  /** The sanitized character name (for filenames / preserved_name). */
  name: string;
  /** All human-readable card text, concatenated — fed to import moderation. */
  moderationText: string;
}

/**
 * Concatenate the card's human-readable fields for a moderation scan. It only
 * ever sees a REBUILT card (`SanitizedCardObject`), so every field it reads is
 * present and of the right type by construction — no shape guards needed.
 */
function moderationTextFromCard(card: SanitizedCardObject): string {
  const d = card.data;
  const parts: string[] = [];
  const push = (v: string) => {
    if (v.trim()) parts.push(v);
  };
  push(d.name);
  push(d.description);
  push(d.personality);
  push(d.scenario);
  push(d.first_mes);
  push(d.mes_example);
  push(d.creator_notes);
  push(d.system_prompt);
  push(d.post_history_instructions);
  d.alternate_greetings.forEach(push);
  d.tags.forEach(push);
  for (const e of d.character_book?.entries ?? []) push(e.content);
  return parts.join("\n\n").slice(0, MAX_CARD_JSON_BYTES);
}

/**
 * Sanitize an uploaded PNG character card. Returns a freshly-encoded PNG
 * containing only re-encoded pixels and one rebuilt `chara` tEXt chunk.
 */
export async function sanitizeCardPng(input: Uint8Array): Promise<SanitizedCard> {
  const rawCard = extractCardFromPng(input);
  const card = sanitizeCardObject(rawCard);
  const cleanImage = await reencodeImage(input);
  const bytes = embedCardChunk(cleanImage, card);
  return { bytes, card, name: card.name, moderationText: moderationTextFromCard(card) };
}

/** Sanitize an uploaded JSON character card. Returns clean re-serialized JSON. */
export function sanitizeCardJson(input: Uint8Array): SanitizedCard {
  if (input.length > MAX_CARD_JSON_BYTES) {
    throw new CardSanitizeError("Card JSON is too large.");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(input).toString("utf8"));
  } catch {
    throw new CardSanitizeError("This file is not valid JSON.");
  }
  const card = sanitizeCardObject(raw);
  return {
    bytes: Buffer.from(JSON.stringify(card), "utf8"),
    card,
    name: card.name,
    moderationText: moderationTextFromCard(card),
  };
}
