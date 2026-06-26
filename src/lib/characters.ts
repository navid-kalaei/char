import type { CharacterCardInput, CharacterSampling } from "./character-card";
import { clampCharacterSampling } from "./character-card";
import { readArchivedIds, removeFromArchive } from "./character-archive";
import { removeFromImported } from "./character-trust";
import { deleteChatsForCharacter } from "./chats";
import * as cstore from "./character-store";

/**
 * Characters live in the char-owned, content-addressed store (character-store.ts):
 * immutable card records keyed by content hash + per-user ownership pointers, so
 * user A's library is isolated from user B's. The card metadata maps to the
 * `Character` shape below via `toCharacter`.
 */

interface CardSummary {
  /** Clean prose preview with card syntax stripped. May be "". */
  blurb: string;
  /** A few personality keywords, for chips. May be empty. */
  traits: string[];
}

/** Card "Character's Note" (`data.extensions.depth_prompt`) — injected at depth. */
interface CharacterNote {
  prompt: string;
  depth: number;
  role: string;
}

export interface Character {
  id: string;
  avatarFile: string;
  name: string;
  description: string;
  shortDescription: string;
  /** Card-ready preview: elegant prose + trait chips parsed from the raw card. */
  summary: CardSummary;
  personality?: string;
  scenario?: string;
  firstMessage?: string;
  /** Swipe-able alternative openers (card `alternate_greetings`). */
  alternateGreetings: string[];
  messageExample?: string;
  /** Creator's out-of-character usage notes (`creator_notes`). */
  creatorNotes?: string;
  /** Card author handle and version, when the creator filled them in. */
  creator?: string;
  characterVersion?: string;
  /** Main Prompt override baked into the card (`system_prompt`). */
  systemPrompt?: string;
  /** Jailbreak/PHI override baked into the card (`post_history_instructions`). */
  postHistoryInstructions?: string;
  /** Name of the linked world info / lorebook (`data.extensions.world`). */
  world?: string;
  /** Character's Note (depth prompt), when set on the card. */
  characterNote?: CharacterNote;
  /** Per-character creativity override (`data.extensions.sampling`); undefined =
   *  inherit the user's connection sampling. */
  sampling?: CharacterSampling;
  avatarPath: string;
  /** Card tags (admin/creator set, e.g. "Fantasy"), for themed rows. May be empty. */
  tags: string[];
  /** Creator/admin "favorite" flag — surfaces a card as a staff pick. */
  favorite: boolean;
  /** When the card was added to this library (ms epoch); 0 if unknown. */
  createdAt: number;
  /** Hidden from the main library grid (char-side only). See character-archive. */
  archived: boolean;
}

interface StCharacterEntry {
  name: string;
  avatar: string;
  description?: string;
  personality?: string;
  first_mes?: string;
  scenario?: string;
  mes_example?: string;
  // ST augments every /api/characters/all entry with these at read time
  // (see st/src/endpoints/characters.js toShallow/processCharacter).
  fav?: boolean;
  date_added?: number;
  tags?: string[];
  // Legacy top-level creator notes field kept by ST for old cards.
  creatorcomment?: string;
  data?: {
    description?: string;
    personality?: string;
    first_mes?: string;
    scenario?: string;
    mes_example?: string;
    alternate_greetings?: string[];
    tags?: string[];
    creator_notes?: string;
    creator?: string;
    character_version?: string;
    system_prompt?: string;
    post_history_instructions?: string;
    extensions?: {
      fav?: boolean;
      world?: string;
      depth_prompt?: { prompt?: string; depth?: number; role?: string };
      sampling?: {
        temperature?: number;
        topP?: number;
        frequencyPenalty?: number;
        presencePenalty?: number;
      };
    };
  };
}

/** First non-empty string array among the candidates, trimmed of blanks. */
function pickTags(...candidates: unknown[]): string[] {
  for (const c of candidates) {
    if (Array.isArray(c)) {
      const tags = c
        .filter((t): t is string => typeof t === "string" && t.trim() !== "")
        .map((t) => t.trim());
      if (tags.length) return tags;
    }
  }
  return [];
}

function shorten(text: string, n = 180): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  if (!flat) return "";
  if (flat.length <= n) return flat;
  return flat.slice(0, n - 1).trimEnd() + "…";
}

function titleCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Strip bracket/quote noise and collapse whitespace into readable prose. */
function cleanProse(s: string): string {
  return s
    .replace(/[[\]]/g, " ")
    .replace(/["“”]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Clamp to n chars on a word boundary with a trailing ellipsis. */
function clampProse(s: string, n: number): string {
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > n * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd() + "…";
}

/** `"caring", "protective"` or `a, b; c` -> ["caring","protective",...]. */
function splitList(value: string): string[] {
  return value
    .split(/[,;]+/)
    .map((t) => t.replace(/^["'\s]+|["'\s]+$/g, "").trim())
    .filter(Boolean);
}

function sentenceFromTraits(traits: string[]): string {
  const lower = traits.map((t) => t.toLowerCase());
  if (lower.length === 1) return titleCase(lower[0]) + ".";
  const head = lower.slice(0, -1).join(", ");
  return titleCase(`${head}, and ${lower[lower.length - 1]}.`);
}

const HAS_SPACE = /\s/;

/**
 * Turn a raw SillyTavern card description into a card-ready summary. Cards come
 * in two messy shapes:
 *   "[Character: X; Personality: strict, formal; Description: <prose>]"   and
 *   "[Name's Personality= "caring", "kind"] [Name's body= "..."] <START>…"
 * We pull out a clean prose blurb (a narrative Description, or free prose) and
 * a handful of personality traits for chips — and drop brackets, key labels,
 * quotes, dialogue examples, and {{template}} turns.
 */
function parseCardSummary(raw: string): CardSummary {
  const text = (raw ?? "").trim();
  if (!text) return { blurb: "", traits: [] };

  // Everything before example dialogue / the first chat turn is the description.
  const head = text
    .split(/<START>/i)[0]
    .split(/\{\{(?:user|char)\}\}\s*:/i)[0];

  // Flatten both shapes: brackets become separators, then split on ';' and
  // newlines into "Key: value" / "Key= value" chunks.
  const chunks = head
    .replace(/[[\]]/g, "\n")
    .split(/[;\n]+/)
    .map((c) => c.trim())
    .filter(Boolean);

  const fields = new Map<string, string>();
  const freeProse: string[] = [];
  for (const chunk of chunks) {
    const m = chunk.match(/^([A-Za-z][\w'’ -]{0,28}?)\s*[:=]\s*([\s\S]+)$/);
    if (m) {
      // Normalise "Seraphina's Personality" -> "personality".
      const key = m[1].trim().toLowerCase().replace(/^.*?['’]s\s+/, "");
      if (!fields.has(key)) fields.set(key, m[2].trim());
    } else if (chunk.length > 24 && HAS_SPACE.test(chunk)) {
      freeProse.push(chunk);
    }
  }

  const traits = splitList(fields.get("personality") ?? "")
    .map(titleCase)
    .filter((t, i, a) => a.indexOf(t) === i)
    .slice(0, 5);

  // Blurb: a narrative Description wins, then any free prose. (Trait-only cards
  // get an empty blurb and lean on the chips instead — see the card UI.)
  const description = fields.get("description") ?? "";
  let blurb = "";
  if (description.length > 40 && HAS_SPACE.test(description)) {
    blurb = description;
  } else if (freeProse.length) {
    blurb = freeProse.join(" ");
  }

  return { blurb: clampProse(cleanProse(blurb), 240), traits };
}

function idFromAvatar(avatar: string): string {
  return avatar.replace(/\.png$/i, "");
}

/** shortDescription fallback when a character carries no usable description.
 * Exported so surfaces that shouldn't show a placeholder (e.g. the Discover
 * hero) can detect and suppress it. */
export const NO_DESCRIPTION = "No description provided.";

function toCharacter(entry: StCharacterEntry, archived = false): Character {
  const d = entry.data ?? {};
  const description = d.description ?? entry.description ?? "";
  const id = idFromAvatar(entry.avatar);
  const summary = parseCardSummary(description);
  // Plain-text fallback (used by the chat rail): prose blurb, else a trait
  // sentence, else the cleaned raw description.
  const shortDescription =
    summary.blurb ||
    (summary.traits.length ? sentenceFromTraits(summary.traits) : "") ||
    shorten(cleanProse(description)) ||
    NO_DESCRIPTION;
  return {
    id,
    avatarFile: entry.avatar,
    name: entry.name,
    description,
    shortDescription,
    summary,
    personality: d.personality ?? entry.personality,
    scenario: d.scenario ?? entry.scenario,
    firstMessage: d.first_mes ?? entry.first_mes,
    alternateGreetings: Array.isArray(d.alternate_greetings)
      ? d.alternate_greetings.filter((g): g is string => typeof g === "string")
      : [],
    messageExample: d.mes_example ?? entry.mes_example,
    creatorNotes: d.creator_notes ?? entry.creatorcomment,
    creator: d.creator,
    characterVersion: d.character_version,
    systemPrompt: d.system_prompt,
    postHistoryInstructions: d.post_history_instructions,
    world: d.extensions?.world,
    characterNote: d.extensions?.depth_prompt?.prompt?.trim()
      ? {
          prompt: d.extensions.depth_prompt.prompt,
          depth: d.extensions.depth_prompt.depth ?? 4,
          role: d.extensions.depth_prompt.role ?? "system",
        }
      : undefined,
    sampling: clampCharacterSampling(d.extensions?.sampling),
    avatarPath: `/api/avatar/${encodeURIComponent(id)}`,
    tags: pickTags(d.tags, entry.tags),
    favorite: Boolean(entry.fav ?? d.extensions?.fav),
    createdAt: typeof entry.date_added === "number" ? entry.date_added : 0,
    archived,
  };
}

// ── Native (content-addressed store) mapping — Phase 4 ───────────────────────

/** Build a V2 card object (the embedded-JSON shape `toCharacter` reads) from the
 *  create/edit form input. Canonical fields live under `data`; a couple of
 *  top-level mirrors match what `toCharacter` falls back to. */
function buildCardJson(input: CharacterCardInput): Record<string, unknown> {
  // Omit sampling entirely when the character inherits — a clean card with no
  // creativity override, so export/import round-trips identically.
  const sampling = clampCharacterSampling(input.sampling);
  const data = {
    name: input.name,
    description: input.description,
    personality: input.personality,
    scenario: input.scenario,
    first_mes: input.firstMessage,
    mes_example: input.messageExample,
    creator_notes: input.creatorNotes,
    system_prompt: input.systemPrompt,
    post_history_instructions: input.postHistoryInstructions,
    creator: input.creator,
    character_version: input.characterVersion,
    alternate_greetings: input.alternateGreetings,
    tags: input.tags,
    extensions: {
      world: input.world,
      fav: input.fav,
      talkativeness: input.talkativeness,
      depth_prompt: {
        prompt: input.depthPrompt.prompt,
        depth: input.depthPrompt.depth,
        role: input.depthPrompt.role,
      },
      ...(sampling ? { sampling } : {}),
    },
  };
  return {
    spec: "chara_card_v2",
    spec_version: "2.0",
    name: input.name,
    description: input.description,
    fav: input.fav,
    tags: input.tags,
    data,
  };
}

/** Map a stored card record (+ the owner's pointer) to the Character shape,
 *  reusing `toCharacter` via a synthetic ST-style entry. The card id is the
 *  store's cardId; `archived` comes from the same char-side archive registry the
 *  ST path uses (so archive/restore + unpublish stay uniform); a pointer
 *  tagsOverride wins over the card's own tags. */
function recordToCharacter(
  record: cstore.CardRecord,
  owned: cstore.OwnedCharacter | null,
  archived: boolean
): Character {
  const entry: StCharacterEntry = {
    ...(record.card as unknown as StCharacterEntry),
    avatar: `${record.cardId}.png`,
    date_added: record.createdAt,
  };
  const ch = toCharacter(entry, archived);
  if (owned?.tagsOverride) ch.tags = owned.tagsOverride;
  return ch;
}

/**
 * Every character from ST, each annotated with its archived flag. Callers
 * decide what to show: the library grid hides archived ones, the archived
 * view shows only those, and the chats list keeps all so history resolves.
 */
export async function listCharacters(userId: string): Promise<Character[]> {
  const [owned, archivedIds] = await Promise.all([
    cstore.listOwned(userId),
    readArchivedIds(userId),
  ]);
  const chars = await Promise.all(
    owned.map(async (o) => {
      const rec = await cstore.getCard(o.cardId);
      return rec ? recordToCharacter(rec, o, archivedIds.has(o.cardId)) : null;
    })
  );
  return chars
    .filter((c): c is Character => c !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getCharacter(userId: string, id: string): Promise<Character | null> {
  const rec = await cstore.getCard(id);
  if (!rec) return null;
  // Isolation: a user only resolves a card they own a pointer to (created,
  // imported, or a public clone-as-pointer).
  const owned = await cstore.getOwned(userId, id);
  if (!owned) return null;
  const archived = (await readArchivedIds(userId)).has(id);
  return recordToCharacter(rec, owned, archived);
}

/**
 * Permanently delete a character from SillyTavern. This unlinks the card PNG
 * (irreversible) and, by default, also clears its char-side chat sessions and
 * archive entry so nothing dangles. Pass deleteChats=false to keep ST-side
 * chat files.
 */
export async function deleteCharacterCard(
  userId: string,
  id: string,
  { deleteChats = true }: { deleteChats?: boolean } = {}
): Promise<void> {
  if (id.includes("/") || id.includes("\\") || id.includes("..")) {
    throw new Error("Invalid character id");
  }
  // Drop the user's pointer; the shared record/avatar blob stay (other owners
  // may still point at them — a later GC sweep can reclaim orphans).
  await cstore.removePointer(userId, id);
  // Best-effort local cleanup — a failure here shouldn't fail the delete.
  await Promise.all([
    removeFromArchive(userId, id).catch(() => {}),
    removeFromImported(userId, id).catch(() => {}),
    deleteChats ? deleteChatsForCharacter(userId, id).catch(() => {}) : Promise.resolve(),
  ]);
}

/**
 * The reserved tag that marks a character not-safe-for-work. NSFW status is
 * modeled as a tag (not a separate field) so it rides the existing data.tags
 * plumbing and the Discover tag stoplist; "marking NSFW" is just adding it.
 */
const NSFW_TAG = "nsfw";

/** Normalized comparison form for a tag — lowercase, alphanumerics only. */
function normTagKey(t: string): string {
  return t.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** True when a tag is the reserved NSFW marker, in any casing/punctuation. */
function isNsfwTag(tag: string): boolean {
  return normTagKey(tag) === NSFW_TAG;
}

/** True when a character is marked NSFW (carries the reserved `nsfw` tag). */
export function characterIsNsfw(c: { tags: string[] }): boolean {
  return c.tags.some(isNsfwTag);
}

/**
 * Clean a raw tag list for storage: trim, drop blanks, dedupe
 * case-insensitively (first spelling wins), and canonicalize any NSFW spelling
 * (NSFW / Nsfw / "n.s.f.w") to the reserved lowercase `nsfw` tag.
 */
export function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = normTagKey(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key === NSFW_TAG ? NSFW_TAG : trimmed);
  }
  return out;
}

/**
 * Overwrite a single character's tags. Card records are immutable +
 * content-addressed, so tag curation rides the user's pointer (a `tagsOverride`)
 * — keeping the id stable instead of forking on every edit. `name` is accepted
 * for signature compatibility; `tags` should already be normalized.
 */
export async function writeCharacterTags(
  userId: string,
  id: string,
  name: string,
  tags: string[]
): Promise<void> {
  void name;
  if (id.includes("/") || id.includes("\\") || id.includes("..")) {
    throw new Error("Invalid character id");
  }
  await cstore.setTagsOverride(userId, id, tags);
}

/**
 * Create a brand-new character card. Stores the avatar image blob
 * (content-addressed) + the card JSON record, then points the user at it. No
 * PNG-embedding — the record holds the card.
 */
export async function createCharacterCard(
  userId: string,
  input: CharacterCardInput,
  avatar: File | null
): Promise<{ characterId: string; avatarFile: string }> {
  let avatarHash: string | null = null;
  if (avatar) {
    avatarHash = await cstore.putAvatar(Buffer.from(await avatar.arrayBuffer()));
  }
  const now = Date.now();
  const cardId = await cstore.putCard(buildCardJson(input), avatarHash, now);
  await cstore.addPointer(userId, cardId, "created", now);
  return { characterId: cardId, avatarFile: `${cardId}.png` };
}

/** Stream a character's avatar PNG from the content-addressed store, or null.
 *  (Avatars are images, not per-user-private like chats, so this isn't user-scoped.) */
export async function fetchAvatar(id: string): Promise<Response | null> {
  if (id.includes("/") || id.includes("\\") || id.includes("..")) return null;
  const rec = await cstore.getCard(id);
  if (!rec?.avatarHash) return null;
  const buf = await cstore.getAvatar(rec.avatarHash);
  return buf ? new Response(new Uint8Array(buf), { headers: { "content-type": "image/png" } }) : null;
}
