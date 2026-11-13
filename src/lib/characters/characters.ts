import { createHash } from "crypto";
import { z } from "zod";
import type {
  CharacterCardInput,
  CharacterDesire,
  CharacterIdentity,
  CharacterSampling,
  DepthPrompt,
} from "@/lib/characters/character-card";
import {
  SamplingOverrideSchema,
  clampCharacterSampling,
  normalizeCharacterCard,
  normalizeCharacterDesire,
  normalizeCharacterIdentity,
  toDepthPromptRole,
} from "@/lib/characters/character-card";
import {
  tombstonePublishedCharacter,
  type CatalogEntry,
} from "@/lib/characters/published-catalog";
import { characterAvatarUrl } from "@/lib/api-urls";
import type { AvatarSize } from "@/lib/images/blobs";
import { tagKey as normTagKey } from "@/lib/community/types";
import { readArchivedIds, removeFromArchive } from "@/lib/characters/character-archive";
import { unbornLineageIds } from "@/lib/characters/creator-store";
import { removeFromImported } from "@/lib/characters/character-trust";
import { deleteChatsForCharacter } from "@/lib/chat/chats";
import { nowMs } from "@/lib/now";
import { reportError } from "@/lib/report-error";
import { isUniqueViolation } from "@/lib/db/errors";
import * as cstore from "@/lib/characters/character-store";
import { isPublicId } from "@/lib/short-id";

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

/** Card "Character's Note" (`data.extensions.depth_prompt`) — injected at depth.
 *  Structurally the form's {@link DepthPrompt}; one declaration, so the role
 *  stays the narrow union instead of a bare `string` needing a cast back. */
type CharacterNote = DepthPrompt;

export interface Character {
  /**
   * The ref that addresses this character ON THE SURFACE IT CAME FROM (§10 A2):
   * the lineage's humane short id for an owned character, the catalog public id
   * for a published one. Both are `newPublicId()` values, so this is one id
   * currency with two namespaces — not the uuid-or-ref polymorphism it used to
   * be, where `recordToCharacter` set a lineage uuid and `publicCardToCharacter`
   * set a public id under the same name.
   *
   * `source` (from the store) discriminates when a caller needs to know which
   * namespace it holds. The lineage UUID never appears here — server code that
   * needs it holds it directly or reads through `getCharacterById`.
   */
  id: string;
  /** The snapshot bytes this view resolves to (current snapshot, or the pinned
   *  one for a chat). Used for avatar serving + prompt compose. */
  cardId: string;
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
  /** Structured age/pronouns/hook (`data.extensions.identity`, Creator v2 §03);
   *  undefined = none recorded. */
  identity?: CharacterIdentity;
  /** Kinks / turn-ons / turn-offs (`data.extensions.desire`); undefined = none
   *  recorded. */
  desire?: CharacterDesire;
  /** Group-chat eagerness (`data.extensions.talkativeness`, 0–1). Default 0.5. */
  talkativeness: number;
  /** Always a URL, even for a card with no avatar (it 404s then) — a surface
   *  that renders it goes through `avatarPathOrNull`. */
  avatarPath: string;
  /** sha256 of the current avatar bytes (null = no avatar). Because the §10.3
   *  crossover COPIES a generated image's bytes, this equals that image's
   *  `hash` — the "is this image already the avatar" check. Set on
   *  lineage-backed reads (`recordToCharacter`); absent on ST-entry views. */
  avatarHash?: string | null;
  /** Where the face sits in the avatar, 0–1 from the top (lineage-backed reads
   *  only; null/absent = `DEFAULT_AVATAR_FOCAL_Y`). */
  avatarFocalY?: number | null;
  /** Card tags (admin/creator set, e.g. "Fantasy"), for themed rows. May be empty. */
  tags: string[];
  /** Creator/admin "favorite" flag — surfaces a card as a staff pick. */
  favorite: boolean;
  /** When the card was added to this library (ms epoch); 0 if unknown. */
  createdAt: number;
  /** Hidden from the main library grid (char-side only). See character-archive. */
  archived: boolean;
  /**
   * The character was DELETED with `?keep=chats` — the lineage survives only as
   * the anchor its kept conversations resolve through (migration 0065).
   *
   * Only ever true on the chat surfaces: `listLineages` filters tombstones out,
   * so every library/studio/name-map read gets `false` by construction. What it
   * gates is the send path — a deleted character's history stays readable, but
   * it can't be talked to.
   */
  deleted: boolean;
  /** Provenance of the lineage: created here, imported, or a public clone. */
  source: cstore.OwnedSource;
}

/**
 * Runtime schema for the stored card JSONB (`CardRecord.card`) — the boundary
 * validation for {@link StCharacterEntry}. Only `name` is required: it is the one
 * field `toCharacter` reads UNGUARDED (→ `Character.name`), so a card without a
 * usable name has no identity and must not render. Everything else is optional and
 * already read defensively by `toCharacter`; `.loose()` passes unknown card keys
 * (spec/spec_version/top-level mirrors, ST extension knobs) through untouched so a
 * valid card round-trips byte-identically. `avatar` is optional here because
 * `recordToCharacter` synthesizes it from the cardId — the stored card never
 * carries one. See Item 21 in docs/archive/code-quality/code-fragility-audit.md.
 */
const StCharacterEntrySchema = z
  .object({
    name: z.string().min(1),
    avatar: z.string().optional(),
    description: z.string().optional(),
    personality: z.string().optional(),
    first_mes: z.string().optional(),
    scenario: z.string().optional(),
    mes_example: z.string().optional(),
    // ST augments every /api/characters/all entry with these at read time
    // (see st/src/endpoints/characters.js toShallow/processCharacter).
    fav: z.boolean().optional(),
    date_added: z.number().optional(),
    tags: z.array(z.string()).optional(),
    // Legacy top-level creator notes field kept by ST for old cards.
    creatorcomment: z.string().optional(),
    data: z
      .object({
        description: z.string().optional(),
        personality: z.string().optional(),
        first_mes: z.string().optional(),
        scenario: z.string().optional(),
        mes_example: z.string().optional(),
        alternate_greetings: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
        creator_notes: z.string().optional(),
        creator: z.string().optional(),
        character_version: z.string().optional(),
        system_prompt: z.string().optional(),
        post_history_instructions: z.string().optional(),
        extensions: z
          .object({
            fav: z.boolean().optional(),
            world: z.string().optional(),
            talkativeness: z.number().optional(),
            depth_prompt: z
              .object({
                prompt: z.string().optional(),
                depth: z.number().optional(),
                role: z.string().optional(),
              })
              .loose()
              .optional(),
            sampling: SamplingOverrideSchema.loose().optional(),
            identity: z
              .object({
                age: z.string().optional(),
                pronouns: z.string().optional(),
                hook: z.string().optional(),
              })
              .loose()
              .optional(),
            desire: z
              .object({
                kinks: z.array(z.string()).optional(),
                turnOns: z.array(z.string()).optional(),
                turnOffs: z.array(z.string()).optional(),
              })
              .loose()
              .optional(),
          })
          .loose()
          .optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

/**
 * Validate the stored card JSONB at the read boundary. Returns the parsed entry,
 * or `null` when the row is malformed/partial (no name, wrong-typed fields, not an
 * object). Callers degrade on `null` — they must never cast the raw JSONB straight
 * to {@link StCharacterEntry}. Exported for the failure-path tests.
 */
export function parseStoredCard(card: unknown): z.infer<typeof StCharacterEntrySchema> | null {
  const parsed = StCharacterEntrySchema.safeParse(card);
  return parsed.success ? parsed.data : null;
}

/** A stored card as `toCharacter` consumes it: the schema's inferred shape with
 *  `avatar` REQUIRED — `recordToCharacter` synthesizes it from the cardId (the
 *  stored card never carries one) and `toCharacter` reads it unguarded. */
type StCharacterEntry = z.infer<typeof StCharacterEntrySchema> & { avatar: string };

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
  if (lower.length === 1) return titleCase(lower[0] ?? "") + ".";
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
  // split() always yields at least one element; `?? ""` only satisfies the checker.
  const head =
    (text.split(/<START>/i)[0] ?? "").split(/\{\{(?:user|char)\}\}\s*:/i)[0] ?? "";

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
      const key = (m[1] ?? "").trim().toLowerCase().replace(/^.*?['’]s\s+/, "");
      if (!fields.has(key)) fields.set(key, (m[2] ?? "").trim());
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

/** The tagline a PUBLIC surface shows (the `/c/` hero, its meta description).
 * The placeholder is our words, not the creator's, so it reads as "" there —
 * the private chat rail keeps it (overlay audit L23). */
export function publicTagline(c: { shortDescription: string; summary: { blurb: string } }): string {
  return c.shortDescription === NO_DESCRIPTION ? "" : c.shortDescription || c.summary.blurb;
}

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
    cardId: id,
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
          role: toDepthPromptRole(d.extensions.depth_prompt.role),
        }
      : undefined,
    sampling: clampCharacterSampling(d.extensions?.sampling),
    identity: normalizeCharacterIdentity(d.extensions?.identity),
    desire: normalizeCharacterDesire(d.extensions?.desire),
    talkativeness: typeof d.extensions?.talkativeness === "number" ? d.extensions.talkativeness : 0.5,
    avatarPath: characterAvatarUrl(id),
    tags: pickTags(d.tags, entry.tags),
    favorite: Boolean(entry.fav ?? d.extensions?.fav),
    createdAt: typeof entry.date_added === "number" ? entry.date_added : 0,
    archived,
    // Overwritten from the lineage row by recordToCharacter; a character built
    // straight from a card (no lineage) is never a tombstone.
    deleted: false,
    source: "created",
  };
}

// ── Native (content-addressed store) mapping — Phase 4 ───────────────────────

/** Build a V2 card object (the embedded-JSON shape `toCharacter` reads) from the
 *  create/edit form input. Canonical fields live under `data`; a couple of
 *  top-level mirrors match what `toCharacter` falls back to. */
function buildCardJson(input: CharacterCardInput): cstore.CardRecord["card"] {
  // Omit sampling entirely when the character inherits — a clean card with no
  // creativity override, so export/import round-trips identically. Identity
  // gets the same treatment: absent, not empty.
  const sampling = clampCharacterSampling(input.sampling);
  const identity = normalizeCharacterIdentity(input.identity);
  const desire = normalizeCharacterDesire(input.desire);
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
      ...(identity ? { identity } : {}),
      ...(desire ? { desire } : {}),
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

/**
 * `character_card.body_hash`: what the card IS once its label is stripped —
 * sha256 of the card in its CANONICAL shape with `name` blanked, plus the avatar
 * hash. Canonical means parse → Character → CharacterCardInput → buildCardJson,
 * the same trip every edit takes, so an IMPORTED card (stored as its original
 * V2/V3 object) and the re-emitted card its first rename produces hash the same:
 * a rename is a label change, never a new character. NULL when the card can't
 * be parsed (such a card can't be published either).
 *
 * The publish duplicate gate (`cardPublishedElsewhere`) compares nothing else.
 * Computed here, in TS, at every card write (`putCard` demands it) and by the
 * boot backfill for older rows — never in SQL, which can't see the canonical
 * shape.
 */
/** The avatar URL a surface may render, or null when the card has no avatar —
 *  `avatarPath` is built from the card id and 404s then (VT-120). An absent
 *  hash (an ST-entry view) keeps the URL; the client fallback covers it. */
export function avatarPathOrNull(c: Pick<Character, "avatarPath" | "avatarHash">): string | null {
  return c.avatarHash === null ? null : c.avatarPath;
}

export function cardBodyHash(card: unknown, avatarHash: string | null): string | null {
  const parsed = parseStoredCard(card);
  if (!parsed) return null;
  // `avatar` only feeds the derived id, which the body never includes; the
  // portrait enters the hash as `avatarHash` below.
  const entry: StCharacterEntry = { ...parsed, avatar: "body.png" };
  const canonical = buildCardJson({ ...characterToCardInput(toCharacter(entry)), name: "" });
  return createHash("sha256")
    .update(`${JSON.stringify(canonical)}|${avatarHash ?? ""}`)
    .digest("hex")
    .slice(0, 32);
}

/** Map a resolved Character back into the form's CharacterCardInput shape, for
 *  pre-populating the edit form. Inverse of buildCardJson (lossy only on
 *  fields the form doesn't expose). */
export function characterToCardInput(c: Character): CharacterCardInput {
  return normalizeCharacterCard({
    name: c.name,
    description: c.description,
    personality: c.personality ?? "",
    scenario: c.scenario ?? "",
    firstMessage: c.firstMessage ?? "",
    messageExample: c.messageExample ?? "",
    alternateGreetings: c.alternateGreetings,
    systemPrompt: c.systemPrompt ?? "",
    postHistoryInstructions: c.postHistoryInstructions ?? "",
    creatorNotes: c.creatorNotes ?? "",
    creator: c.creator ?? "",
    characterVersion: c.characterVersion ?? "",
    tags: c.tags,
    talkativeness: c.talkativeness,
    fav: c.favorite,
    world: c.world ?? "",
    depthPrompt: c.characterNote
      ? { prompt: c.characterNote.prompt, depth: c.characterNote.depth, role: c.characterNote.role }
      : undefined,
    sampling: c.sampling,
    identity: c.identity,
    desire: c.desire,
  });
}

/** Map a stored card record + its lineage to the Character shape, reusing
 *  `toCharacter` via a synthetic ST-style entry. Identity is the lineageId; the
 *  resolved snapshot bytes are `record.cardId` (current snapshot, or the pinned
 *  one for a chat). `archived` comes from the char-side archive registry (now
 *  keyed by lineageId); a lineage tagsOverride wins over the card's own tags. */
function recordToCharacter(
  record: cstore.CardRecord,
  lineage: cstore.Lineage,
  archived: boolean
): Character | null {
  // `record.card` is DB JSONB — untrusted at this boundary (a stale, partial, or
  // legacy row). safeParse it (Item 21) instead of the old `as unknown as
  // StCharacterEntry` double-cast: a malformed card degrades to `null` — the
  // caller's already-handled "can't resolve" path (filtered from lists, 404 for a
  // single character, so a pinned chat fails cleanly) — rather than rendering a
  // nameless/garbage character. Do NOT re-inline the cast.
  const parsed = parseStoredCard(record.card);
  if (!parsed) {
    // Best-effort telemetry — wrapped so a reporting failure (e.g. Sentry not
    // initialized) can never turn the graceful null-degrade into a throw.
    try {
      reportError("characters.stored-card", new Error("stored character card failed validation"), {
        cardId: record.cardId,
        lineageId: lineage.id,
      });
    } catch {
      /* never let telemetry break the read path */
    }
    return null;
  }
  const entry: StCharacterEntry = {
    ...parsed,
    avatar: `${record.cardId}.png`,
    date_added: lineage.addedAt,
  };
  const ch = toCharacter(entry, archived);
  // §10 A2: identity on the wire is the lineage's humane ref, not its uuid.
  ch.id = lineage.shortId;
  ch.cardId = record.cardId; // the snapshot bytes this view resolves to
  ch.avatarHash = record.avatarHash;
  ch.source = lineage.source;
  // Derived from the row rather than passed in: every caller already hands over
  // the lineage, so a tombstone can never be forgotten at one of them.
  ch.deleted = lineage.deletedAt != null;
  ch.avatarFocalY = lineage.avatarFocalY;
  if (lineage.tagsOverride) ch.tags = lineage.tagsOverride;
  return ch;
}

/**
 * The public Character view of a Discover catalog entry. The catalog is
 * account-independent (no owning user), so we reuse `recordToCharacter` with a
 * SYNTHETIC lineage: identity = the catalog `publicId` (the clone / `/start/[id]`
 * target), `source: "public"`, tags = the catalog's override, `date_added` = the
 * publish time. Malformed stored card → null (filtered by the caller), same as
 * `recordToCharacter`. Keeps the card→Character mapping single-sourced.
 */
export function publicCardToCharacter(
  record: cstore.CardRecord,
  entry: Pick<CatalogEntry, "publicId" | "tagsOverride" | "publishedAt">,
): Character | null {
  return recordToCharacter(
    record,
    {
      id: entry.publicId,
      // A catalog entry is never tombstoned through this path — removal goes
      // through the §5 cascade, not a lineage delete.
      deletedAt: null,
      // A viewer's crop preference lives on THEIR lineage; a catalog view has none.
      avatarFocalY: null,
      // A catalog view is the publication itself, never a copy made under an unlock.
      unlockId: null,
      // The catalog publicId already IS a humane short id (§7.1), so the
      // synthetic lineage's alias is itself.
      shortId: entry.publicId,
      userId: "", // catalog rows have no owner — never used for per-user scoping here
      currentCardId: record.cardId,
      source: "public",
      tagsOverride: entry.tagsOverride ?? undefined,
      addedAt: entry.publishedAt,
    },
    false,
  );
}

/**
 * Every character a user owns (one per lineage), each annotated with its
 * archived flag. Callers decide what to show: the library grid hides archived
 * ones, the archived view shows only those, the chats list keeps all so history
 * resolves. Each lineage resolves to its CURRENT snapshot.
 */
export async function listCharacters(userId: string): Promise<Character[]> {
  const [lineages, archivedIds, unborn] = await Promise.all([
    cstore.listLineages(userId),
    readArchivedIds(userId),
    // Birth gate: a lineage a draft cast member is still writing into is
    // UNBORN — it exists as the creator's storage, not as a character. Every
    // consumer of this list (library, studio picker, name maps) inherits the
    // exclusion; the creator's own reads go through the member table instead.
    unbornLineageIds(userId),
  ]);
  const born = lineages.filter((lin) => !unborn.has(lin.id));
  const cards = await cstore.getCards(born.map((lin) => lin.currentCardId));
  const chars = born.map((lin) => {
    const rec = cards.get(lin.currentCardId);
    return rec ? recordToCharacter(rec, lin, archivedIds.has(lin.id)) : null;
  });
  return chars
    .filter((c): c is Character => c !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The characters for these lineage ids, in the ORDER given (the paged library
 * picks and sorts the ids in SQL, mobile M-24). An id that is not the user's,
 * is tombstoned, or whose card no longer parses is simply absent. Callers pass
 * born, unarchived ids, so `archived` is false.
 */
export async function getCharactersByLineageIds(
  userId: string,
  lineageIds: readonly string[],
): Promise<{ lineageId: string; character: Character }[]> {
  const lineages = await cstore.listLineagesByIds(userId, lineageIds);
  const cards = await cstore.getCards(lineages.map((lin) => lin.currentCardId));
  const byId = new Map(
    lineages.flatMap((lin) => {
      const rec = cards.get(lin.currentCardId);
      const ch = rec ? recordToCharacter(rec, lin, false) : null;
      return ch ? [[lin.id, ch] as const] : [];
    }),
  );
  return lineageIds.flatMap((lineageId) => {
    const character = byId.get(lineageId);
    return character ? [{ lineageId, character }] : [];
  });
}

/**
 * Resolve a character by IDENTITY (lineageId) → its current snapshot.
 *
 * The tolerant "treat `id` as a cardId" fallback is gone: it existed for legacy
 * `/chat/<cardId>` URLs and for chats with no lineage, and migration 0061 made
 * `chat.lineage_id` NOT NULL, which removed the last caller that could reach it.
 * One id space in, one out.
 */
export async function getCharacterById(userId: string, lineageId: string): Promise<Character | null> {
  // One guard, all callers (fragility: fix it where they route through). Both a
  // lineage uuid and a humane ref are `string`, so tsc cannot tell them apart —
  // but `isPublicId` can: a uuid has dashes and a cardId is 32-hex containing
  // `0`/`1`, neither of which is in the short-id alphabet. A ref arriving here
  // means a caller mixed the currencies, and silently returning null would hide
  // it as "character not found".
  if (isPublicId(lineageId)) {
    throw new Error("getCharacterById received a humane ref, not a lineage uuid");
  }
  const lineage = await cstore.getLineage(userId, lineageId);
  if (!lineage) return null;
  const rec = await cstore.getCard(lineage.currentCardId);
  if (!rec) return null;
  const archived = (await readArchivedIds(userId)).has(lineage.id);
  return recordToCharacter(rec, lineage, archived);
}

/**
 * Resolve the exact PINNED snapshot a chat composes against: the card bytes
 * `cardId` under lineage `lineageId`. Editing the character never disturbs this
 * — the chat stays on its snapshot. Entitlement: the cardId must be in the
 * lineage's history (or owned via a pointer, for legacy chats).
 */
export async function getCharacterSnapshot(
  userId: string,
  lineageId: string,
  cardId: string
): Promise<Character | null> {
  const lineage = await cstore.getLineage(userId, lineageId);
  if (!lineage) return null;
  const entitled =
    (await cstore.lineageOwnsCard(lineageId, cardId)) ||
    (await cstore.getOwned(userId, cardId)) !== null;
  if (!entitled) return null;
  const rec = await cstore.getCard(cardId);
  if (!rec) return null;
  const archived = (await readArchivedIds(userId)).has(lineage.id);
  return recordToCharacter(rec, lineage, archived);
}

/**
 * Delete a character (by lineageId), in one of TWO shapes:
 *
 * - **`deleteChats: true` (default) — a real delete.** The lineage row goes, and
 *   the `chat.lineage_id` FK cascade takes its conversations with it. That
 *   cascade IS the contract now, so it cannot half-happen.
 * - **`deleteChats: false` — the `?keep=chats` door.** The lineage is
 *   TOMBSTONED instead of dropped. It has to survive: a chat is addressed
 *   `/chats/<characterRef>/<chatRef>` and that page resolves the character
 *   segment, so a hard delete left every kept chat unopenable — and once the
 *   list stopped rendering rows it couldn't address, invisible. A tombstone is
 *   not a character anywhere (listLineages and resolveLineageRef both refuse
 *   it), it is just the anchor its kept conversations still resolve through.
 *
 * The shared, immutable card records / avatar blobs and entitlement pointers
 * stay in both cases (other lineages may share a deduped card; a later GC sweep
 * reclaims true orphans).
 *
 * If the character was PUBLISHED, this also tombstones its public page (§1.3 /
 * slice 5a) — the same posture as deletePersona and deleteChat. It lives here
 * rather than in the route so every caller inherits it: a public page whose only
 * management surface just disappeared must not stay live and unmanageable.
 * Everything pinned to one of its versions (chats, forks, published stories)
 * keeps working — version rows and immutable cards are untouched.
 */
export async function deleteCharacterCard(
  userId: string,
  lineageId: string,
  { deleteChats = true }: { deleteChats?: boolean } = {}
): Promise<void> {
  if (deleteChats) {
    // Chats first, then the lineage. The FK would cascade the chat rows anyway,
    // but not their `vector_memory` (no FK — raw message text) or registry
    // rows: deleteChatsForCharacter tears each chat down through the same
    // per-chat door as hardDeleteChat. NOT swallowed: a failure here used to
    // fall through to deleteLineage, whose cascade then dropped the chats and
    // stranded their vectors for good.
    await deleteChatsForCharacter(userId, lineageId);
    await cstore.deleteLineage(userId, lineageId);
  } else {
    await cstore.tombstoneLineage(userId, lineageId, nowMs());
  }
  // Best-effort local cleanup — a failure here shouldn't fail the delete.
  const [tombstoned] = await Promise.all([
    tombstonePublishedCharacter(userId, lineageId, "author").catch((err: unknown) => {
      // Unlike the others, this one leaves ORPHANED PUBLIC CONTENT if it fails —
      // report it rather than swallowing it silently.
      reportError("characters.delete.tombstone-publication", err, { userId, lineageId });
      return null;
    }),
    removeFromArchive(userId, lineageId).catch(() => {}),
    removeFromImported(userId, lineageId).catch(() => {}),
  ]);
  if (tombstoned) {
    // §5 cascade (slice 7a, via the ONE matrix executor): the character's
    // published images go with the page they lived on — including images OTHER
    // users published there — and so do the published chats FEATURING it, other
    // publishers' included (their private chats are untouched). Best-effort
    // like the tombstone itself, and reported for the same reason: a failure
    // leaves orphaned public content. Dynamic import: a static one would close
    // the cycle characters → removal → notifications → published-cards →
    // characters (whose only symptom is an undefined at module-eval time).
    try {
      const { cascadeRemovedCharacter } = await import("@/lib/community/removal");
      await cascadeRemovedCharacter(tombstoned, "author");
    } catch (err) {
      reportError("characters.delete.cascade", err, { userId, lineageId });
    }
  }
}

/**
 * Clean a raw tag list for storage: trim, drop blanks, dedupe
 * case-insensitively (first spelling wins).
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
    out.push(trimmed);
  }
  return out;
}

/**
 * Overwrite a single character's tags (by lineageId). Card records are immutable
 * + content-addressed, so tag curation rides the lineage's `tagsOverride` —
 * keeping snapshots stable instead of forking on every edit. `name` is accepted
 * for signature compatibility; `tags` should already be normalized.
 */
export async function writeCharacterTags(
  userId: string,
  lineageId: string,
  name: string,
  tags: string[]
): Promise<void> {
  void name;
  await cstore.setLineageTags(userId, lineageId, tags);
}

/** The result every create/edit/clone path returns. `characterId` is the
 *  navigation id (the lineageId); `cardId` is the new snapshot bytes. */
export interface CharacterMutationResult {
  /** The humane SHORT ref — what the client navigates with (§10 A2). */
  ref: string;
  /** The internal lineage uuid, for the server-side reads that key on it. */
  lineageId: string;
  /** The resolved snapshot bytes (current snapshot). */
  cardId: string;
  avatarFile: string;
}

/**
 * Create a brand-new character. Stores the avatar blob (content-addressed) + the
 * card JSON record, mints a new lineage seeded at that snapshot, and adds an
 * entitlement pointer. No PNG-embedding — the record holds the card.
 */
export async function createCharacterCard(
  userId: string,
  input: CharacterCardInput,
  /** Clean bytes — a route passes `readValidatedImage(...).bytes`, never the
   *  uploaded File (the re-encode is what keeps polyglots/EXIF out of storage). */
  avatar: Uint8Array | null
): Promise<CharacterMutationResult> {
  let avatarHash: string | null = null;
  if (avatar) {
    avatarHash = await cstore.putAvatar(Buffer.from(avatar));
  }
  const now = Date.now();
  const card = buildCardJson(input);
  const cardId = await cstore.putCard(card, avatarHash, now, cardBodyHash(card, avatarHash));
  const made = await cstore.createLineage(userId, cardId, "created", now);
  await cstore.addPointer(userId, cardId, "created", now);
  return { ref: made.shortId, lineageId: made.id, cardId, avatarFile: `${cardId}.png` };
}

/** Raised when an edit's base snapshot is no longer the lineage's current one
 *  (a concurrent edit from another tab/device). The endpoint maps it to 409. */
export class CharacterEditConflict extends Error {
  constructor() {
    super("This character was changed elsewhere. Reload and try again.");
    this.name = "CharacterEditConflict";
  }
}

/**
 * Edit a character the user owns: store a new immutable snapshot and move the
 * lineage's current pointer to it (history row appended). Existing chats stay
 * pinned to their own snapshot. An unchanged avatar reuses the same
 * content-addressed blob (no PNG copy). Optimistic concurrency: `baseCardId`
 * must equal the lineage's current snapshot, else CharacterEditConflict.
 * Imported lineages stay sticky-untrusted automatically (trust is keyed by
 * lineageId, which doesn't change on edit).
 */
export async function updateCharacterCard(
  userId: string,
  lineageId: string,
  input: CharacterCardInput,
  avatar: Uint8Array | null,
  baseCardId: string,
  /** The §10.3 crossover passes the GENERATION's hash so the avatar copy is
   *  keyed by it (the publish gate looks that key up); an upload omits it and
   *  the copy is keyed by sha256 of its own bytes. */
  sourceHash?: string,
): Promise<CharacterMutationResult & { changed: boolean; version: number | null }> {
  // Concurrent edits/reverts of the same lineage (two tabs / double-click Save)
  // are made safe cross-process WITHOUT an in-process lock (item #15: the last
  // in-process mutex is gone), by two layers inside `moveLineageCurrent`:
  //   1. the pointer move is a COMPARE-AND-SWAP on `baseCardId` — the loser of a
  //      race finds the lineage already moved and gets a CharacterEditConflict (409);
  //   2. the UNIQUE(lineageId, seq) history constraint is a backstop for the narrow
  //      window where both writers read the same MAX(seq).
  // The CAS is load-bearing: the UNIQUE alone is NOT sufficient, because two edits
  // that serialize rather than overlap read different maxima, never collide, and the
  // loser's stale pointer write would silently clobber the winner.
  // The optimistic `baseCardId` check below catches the common case first; a race
  // that slips past it costs at most one redundant (content-addressed, dedup'd)
  // putCard before the 409.
  const lineage = await cstore.getLineage(userId, lineageId);
  if (!lineage) throw new Error("Character not found");
  if (baseCardId !== lineage.currentCardId) throw new CharacterEditConflict();

  const currentRec = await cstore.getCard(lineage.currentCardId);
  // A missing current record (orphaned/GC'd snapshot) is a corrupt lineage:
  // without a new upload we'd carry avatarHash=null and silently drop the
  // character's image. Fail loudly instead of saving a damaged snapshot.
  if (!currentRec && !avatar) {
    throw new Error("Character's current snapshot is missing; cannot edit without re-uploading an avatar.");
  }
  let avatarHash: string | null = currentRec?.avatarHash ?? null;
  if (avatar) {
    avatarHash = await cstore.putAvatar(Buffer.from(avatar), sourceHash);
  }
  const now = Date.now();
  const card = buildCardJson(input);
  const newCardId = await cstore.putCard(card, avatarHash, now, cardBodyHash(card, avatarHash));
  // Identical content+avatar → same cardId (dedup): nothing changed, no new save.
  const changed = newCardId !== lineage.currentCardId;
  if (changed) {
    // A new image resets the chat crop (audit L1); a re-upload of the same bytes
    // hashes the same and keeps it.
    const avatarReplaced = avatarHash !== (currentRec?.avatarHash ?? null);
    await moveLineageCurrent(userId, lineage, newCardId, now, avatarReplaced);
  }
  // Report the now-current version's number so the client can confirm the save
  // in place ("version N is now current") without a second round-trip.
  const versions = await listCharacterHistory(userId, lineageId);
  const version = versions.find((v) => v.cardId === newCardId)?.version ?? null;
  return { ref: lineage.shortId, lineageId, cardId: newCardId, avatarFile: `${newCardId}.png`, changed, version };
}

/** Move a lineage to a new current snapshot (+ entitlement pointer), translating
 *  a racing history-seq unique violation into the 409 the edit conflict path
 *  already speaks. */
async function moveLineageCurrent(
  userId: string,
  lineage: cstore.Lineage,
  cardId: string,
  now: number,
  resetAvatarFocal = false
): Promise<void> {
  let moved: boolean;
  try {
    // CAS on the snapshot this edit was based on: the loser of a race sees the
    // pointer already moved and gets `false` back.
    moved = await cstore.setLineageCurrent(
      lineage.id,
      cardId,
      now,
      lineage.currentCardId,
      resetAvatarFocal ? { userId } : undefined,
    );
  } catch (err) {
    // Backstop: two writers that overlapped on the same MAX(seq).
    if (isUniqueViolation(err)) throw new CharacterEditConflict();
    throw err;
  }
  if (!moved) throw new CharacterEditConflict();
  await cstore.addPointer(userId, cardId, lineage.source, now);
}

/**
 * Revert a lineage's current snapshot to an earlier one from its history. Linear
 * and append-only: this moves the current pointer and appends a NEW history row
 * (nothing is destroyed). Applies to new chats only — running chats stay pinned.
 */
export async function revertCharacter(
  userId: string,
  lineageId: string,
  targetCardId: string
): Promise<CharacterMutationResult> {
  // No lock (see updateCharacterCard): the pointer-move CAS in moveLineageCurrent
  // → CharacterEditConflict is the durable cross-process guard, with the
  // history-log UNIQUE(lineageId, seq) constraint as a backstop.
  const lineage = await cstore.getLineage(userId, lineageId);
  if (!lineage) throw new Error("Character not found");
  if (!(await cstore.lineageOwnsCard(lineageId, targetCardId))) {
    throw new Error("Snapshot is not part of this character's history");
  }
  if (targetCardId !== lineage.currentCardId) {
    // A version with a different image resets the chat crop, like a replace (L1).
    const [currentRec, targetRec] = await Promise.all([
      cstore.getCard(lineage.currentCardId),
      cstore.getCard(targetCardId),
    ]);
    const avatarChanged = (currentRec?.avatarHash ?? null) !== (targetRec?.avatarHash ?? null);
    await moveLineageCurrent(userId, lineage, targetCardId, Date.now(), avatarChanged);
  }
  return {
    ref: lineage.shortId,
    lineageId,
    cardId: targetCardId,
    avatarFile: `${targetCardId}.png`,
  };
}

/** One distinct VERSION of a character (newest-first), for the History·versions
 *  UI. The underlying log is append-only and can repeat a cardId (revert
 *  re-points to it); this view collapses it to distinct snapshots so reverting
 *  reads as "make this version current" — the badge moves, no duplicate row. */
export interface CharacterHistoryEntry {
  cardId: string;
  /** Stable 1-based number assigned in creation order (survives reverts). */
  version: number;
  /** seq of this version's FIRST history row (creation) — stable React key. */
  seq: number;
  /** When this version was first created (its first appearance in the log). */
  at: number;
  /** The character's name in this snapshot. */
  name: string;
  /** The user's optional name for this version, or null when unnamed. */
  label: string | null;
  /** True for the lineage's live snapshot (by pointer, not by log position). */
  isCurrent: boolean;
}

/** A character's distinct versions (newest-first), each enriched with its
 *  snapshot name + optional user label. Owner-scoped via the lineage. */
export async function listCharacterHistory(
  userId: string,
  lineageId: string
): Promise<CharacterHistoryEntry[]> {
  const lineage = await cstore.getLineage(userId, lineageId);
  if (!lineage) return [];
  const [entries, labels] = await Promise.all([
    cstore.listLineageHistory(lineageId), // oldest-first
    cstore.listCardLabels(lineageId),
  ]);
  // Collapse the append-only log to DISTINCT versions: keep each cardId's FIRST
  // appearance (its creation moment) and number them in creation order, so a
  // revert never spawns a new row and version numbers stay stable.
  const firstByCard = new Map<string, { seq: number; at: number }>();
  for (const e of entries) {
    if (!firstByCard.has(e.cardId)) firstByCard.set(e.cardId, { seq: e.seq, at: e.at });
  }
  const versions = await Promise.all(
    [...firstByCard.entries()].map(async ([cardId, first], i) => {
      const rec = await cstore.getCard(cardId);
      const name = rec?.card?.name ?? "";
      return {
        cardId,
        version: i + 1,
        seq: first.seq,
        at: first.at,
        name,
        label: labels.get(cardId) ?? null,
        isCurrent: cardId === lineage.currentCardId,
      };
    })
  );
  return versions.reverse(); // newest version first
}

/** Set (or clear, when blank) the user's name for one version. Owner-scoped and
 *  entitlement-checked: the cardId must belong to the lineage's history. */
export async function setVersionLabel(
  userId: string,
  lineageId: string,
  cardId: string,
  label: string
): Promise<void> {
  const lineage = await cstore.getLineage(userId, lineageId);
  if (!lineage) throw new Error("Character not found");
  if (!(await cstore.lineageOwnsCard(lineageId, cardId))) {
    throw new Error("Snapshot is not part of this character's history");
  }
  await cstore.setCardLabel(lineageId, cardId, label, Date.now());
}

/** Version number + label for a specific snapshot of a lineage, or null if the
 *  snapshot isn't part of its history. Used to label what a chat is pinned to. */
export async function getVersionInfo(
  userId: string,
  lineageId: string,
  cardId: string
): Promise<{ version: number; label: string | null } | null> {
  const versions = await listCharacterHistory(userId, lineageId);
  const v = versions.find((entry) => entry.cardId === cardId);
  return v ? { version: v.version, label: v.label } : null;
}

/** The avatar routes' Content-Length (a streamed body loses the automatic
 *  one). Empty when the store didn't know. */
export function lengthHeader(avatar: Pick<cstore.AvatarStream, "size">): Record<string, string> {
  return avatar.size != null ? { "Content-Length": String(avatar.size) } : {};
}

/** Stream a character's avatar from the content-addressed store, or null:
 *  the `size` derivative (WebP) when it exists, else the PNG master — the
 *  stream says which (`contentType`, `derived`), so the routes label and cache
 *  the object they actually served. (Avatars are images, not per-user-private
 *  like chats, so this isn't user-scoped.) */
export async function fetchAvatar(id: string, size?: AvatarSize): Promise<cstore.AvatarStream | null> {
  if (id.includes("/") || id.includes("\\") || id.includes("..")) return null;
  const rec = await cstore.getCard(id);
  if (!rec?.avatarHash) return null;
  const avatar = await cstore.getAvatarStream(rec.avatarHash, size);
  if (!avatar) {
    // A card naming an avatar with no stored object is a real inconsistency
    // (a failed put, a lost object) — surface it; the viewer just gets a 404.
    // Once per request, whatever size was asked for; a missing DERIVATIVE is
    // never reported (it is the normal pre-backfill state).
    reportError("avatars.serve", new Error("character_card avatar_hash has no stored object"), { cardId: id });
    return null;
  }
  return avatar;
}
