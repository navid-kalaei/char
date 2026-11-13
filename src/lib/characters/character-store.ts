// Content-addressed character store. Structured data (card records + per-user
// ownership pointers) lives in Postgres; avatar IMAGES live in the blob store
// (R2 in prod, data/blobs in dev — lib/images/blobs.ts) under
// `avatarKey(sha256(bytes))`, so distinct cards still share one object
// (image-storage-format-and-avatar-store-2026-10-18.md §5.1). One shared,
// immutable card record + one avatar object, with ownership as a pointer row
// per user.
//
// Consumed by characters.ts (CRUD), public-library.ts (publish/clone), import.ts.

import { createHash, randomUUID } from "crypto";
import { z } from "zod";
import { newPublicId, type ResolvedRef } from "@/lib/short-id";
import { and, asc, desc, eq, inArray, isNull, max, sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): this module is also loaded by the
// strip-only script loader (scripts/ts-register.mjs), which honours neither the
// "@/" alias nor a bare directory import.
import {
  db,
  characterCard,
  characterPointer,
  characterLineage,
  characterLineageHistory,
  characterCardLabel,
} from "@/db/index";
import { parseOrThrow } from "@/lib/validation";
import { AvatarFocalYSchema } from "@/lib/characters/avatar-focal";
import { assertNotHeld } from "@/lib/community/legal-hold";
import {
  AVATAR_CONTENT_TYPE,
  AVATAR_DERIVATIVE_CONTENT_TYPE,
  avatarKey,
  getBlob,
  getBlobStream,
  putBlob,
  type AvatarSize,
  type BlobStream,
} from "@/lib/images/blobs";
import { putAvatarDerivatives } from "@/lib/images/derivatives";

// Card validation backstop. The card is an EXTERNAL V2/V3 interchange document
// (already metadata-allowlisted at import by card-sanitizer); this only enforces
// it's an object with string-typed known fields where present, and PRESERVES all
// other/extension fields (.passthrough) for lossless round-trip on export.
const CardSchema = z.looseObject({
  name: z.string().optional(),
  description: z.string().optional(),
  personality: z.string().optional(),
  scenario: z.string().optional(),
  first_mes: z.string().optional(),
  mes_example: z.string().optional(),
  system_prompt: z.string().optional(),
  post_history_instructions: z.string().optional(),
  creator_notes: z.string().optional(),
  tags: z.array(z.string()).optional(),
  alternate_greetings: z.array(z.string()).optional(),
});

const TagsOverrideSchema = z.array(z.string());

// ── Avatar blobs (content-addressed; blob store, keyed by SOURCE sha256) ──────
const HEX64 = /^[a-f0-9]{64}$/;

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Store an avatar master once (never a re-encode — the bytes are already a
 *  store master: an upload's `reencodeImage` output or a generated image's
 *  own bytes). Keyed by `key` when the caller knows it — the §10.3 crossover
 *  passes the GENERATION's hash, which is what the provenance gate looks up
 *  and which may differ from sha256(bytes) for a master re-encoded in place —
 *  else by sha256 of these bytes. Idempotent — same key, same bytes. A failed
 *  write throws; it is never swallowed into "no avatar".
 *
 *  The master write comes first and is the ONLY thing that can fail the save;
 *  the WebP derivatives (`<hash>.avatar160` / `.avatar400` / `.avatar1200`, derivatives.ts) are
 *  written after it best-effort — a failed derivative is reported and the
 *  routes fall back to the master. The returned hash is the master's key
 *  either way: nothing here is keyed by a derivative's bytes (requirement §4.1). */
export async function putAvatar(bytes: Buffer, key?: string): Promise<string> {
  const hash = key ?? sha256(bytes);
  await putBlob(avatarKey(hash), bytes, AVATAR_CONTENT_TYPE);
  await putAvatarDerivatives(hash, bytes);
  return hash;
}

/** Read an avatar by hash, buffered, or null if absent. */
export async function getAvatar(hash: string): Promise<Buffer | null> {
  if (!HEX64.test(hash)) return null;
  const blob = await getBlob(avatarKey(hash));
  return blob ? Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength) : null;
}

/** What the avatar routes stream: the object plus the content type it really
 *  has, and whether it is the requested derivative (`derived`) or the master
 *  the request fell back to — the signed-in route's cache policy keys on that. */
export interface AvatarStream extends BlobStream {
  contentType: string;
  derived: boolean;
}

/** Streamed read for the serving routes (O(1) memory), or null if absent. With
 *  a `size`, the WebP derivative when it exists, else the master — a missing
 *  derivative is the normal state of every pre-backfill avatar, not an error. */
export async function getAvatarStream(hash: string, size?: AvatarSize): Promise<AvatarStream | null> {
  if (!HEX64.test(hash)) return null;
  if (size !== undefined) {
    const derivative = await getBlobStream(avatarKey(hash, size));
    if (derivative) return { ...derivative, contentType: AVATAR_DERIVATIVE_CONTENT_TYPE, derived: true };
  }
  const master = await getBlobStream(avatarKey(hash));
  return master ? { ...master, contentType: AVATAR_CONTENT_TYPE, derived: false } : null;
}

// ── Schema ───────────────────────────────────────────────────────────────────
// character_card + character_pointer (+ CHECKs, index) are owned by drizzle
// migrations (migrations/0000_baseline.sql); the tables are guaranteed to exist
// by the boot-time migrator. The DB-side jsonb CHECK constraints
// (character_card_card_obj, character_pointer_tags_arr) still enforce shape.

// ── Card records (immutable, content-addressed) ──────────────────────────────

export interface CardRecord {
  cardId: string;
  /** The full V2/V3 card object (the embedded-JSON shape). `name` is called out
   *  because every card carries one and callers read it directly; the rest stays
   *  open (validate it with `parseStoredCard` before trusting more than that). */
  card: { name?: string } & Record<string, unknown>;
  avatarHash: string | null;
  createdAt: number;
}

/** Deterministic id for a card: hash of its content + avatar. Identical cards collapse. */
function computeCardId(card: Record<string, unknown>, avatarHash: string | null): string {
  return sha256(`${JSON.stringify(card)}|${avatarHash ?? ""}`).slice(0, 32);
}

/** Store a card record once (keyed by content). Returns the cardId. Idempotent.
 *  `bodyHash` is `cardBodyHash(card, avatarHash)` (characters.ts) — REQUIRED so
 *  no writer can leave the publish duplicate gate blind to its card; this module
 *  can't compute it itself (characters.ts imports this one). */
export async function putCard(
  card: Record<string, unknown>,
  avatarHash: string | null,
  createdAt: number,
  bodyHash: string | null,
): Promise<string> {
  // Backstop: card must be a well-formed object (throws if not). We store the
  // ORIGINAL object — content-addressing hashes it, so validation must not
  // reorder/rewrite what gets persisted.
  parseOrThrow(CardSchema, card, "character_card.card");
  const cardId = computeCardId(card, avatarHash);
  await db
    .insert(characterCard)
    .values({ cardId, card, avatarHash, createdAt, bodyHash })
    .onConflictDoNothing({ target: characterCard.cardId });
  return cardId;
}

/** Read a card record by id, or null if absent. */
export async function getCard(cardId: string): Promise<CardRecord | null> {
  const rows = await db
    .select()
    .from(characterCard)
    .where(eq(characterCard.cardId, cardId))
    .limit(1);
  const r = rows[0];
  return r
    ? {
        cardId: r.cardId,
        card: r.card as CardRecord["card"],
        avatarHash: r.avatarHash,
        createdAt: r.createdAt,
      }
    : null;
}

/** Read many card records in ONE query, keyed by cardId (absent ids are simply
 *  missing). `listCharacters` used to `getCard` each lineage in turn: 2,129
 *  round trips, ~2 s, for a large library (mobile M-24). */
export async function getCards(cardIds: readonly string[]): Promise<Map<string, CardRecord>> {
  if (cardIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(characterCard)
    .where(inArray(characterCard.cardId, [...new Set(cardIds)]));
  return new Map(
    rows.map((r) => [
      r.cardId,
      {
        cardId: r.cardId,
        card: r.card as CardRecord["card"],
        avatarHash: r.avatarHash,
        createdAt: r.createdAt,
      },
    ]),
  );
}

// ── Per-user ownership (pointer rows, not copies) ────────────────────────────

export type OwnedSource = "created" | "imported" | "public";

export interface OwnedCharacter {
  cardId: string;
  addedAt: number;
  source: OwnedSource;
  /** Per-pointer tag override; keeps the shared card record immutable + id stable. */
  tagsOverride?: string[];
}

function rowToOwned(r: {
  cardId: string;
  source: string;
  tagsOverride: string[] | null;
  addedAt: number;
}): OwnedCharacter {
  return {
    cardId: r.cardId,
    source: r.source as OwnedSource,
    addedAt: r.addedAt,
    ...(r.tagsOverride ? { tagsOverride: r.tagsOverride } : {}),
  };
}

// Pointer columns the owned-character views project.
const pointerCols = {
  cardId: characterPointer.cardId,
  source: characterPointer.source,
  tagsOverride: characterPointer.tagsOverride,
  addedAt: characterPointer.addedAt,
};

/** The user's owned-character pointers (most-recent first). */
export async function listOwned(userId: string): Promise<OwnedCharacter[]> {
  const rows = await db
    .select(pointerCols)
    .from(characterPointer)
    .where(eq(characterPointer.userId, userId))
    .orderBy(desc(characterPointer.addedAt));
  return rows.map(rowToOwned);
}

/** A single owned pointer for a user, or null. */
export async function getOwned(userId: string, cardId: string): Promise<OwnedCharacter | null> {
  const rows = await db
    .select(pointerCols)
    .from(characterPointer)
    .where(and(eq(characterPointer.userId, userId), eq(characterPointer.cardId, cardId)))
    .limit(1);
  return rows[0] ? rowToOwned(rows[0]) : null;
}

/** Point a user at a card (no-op if already owned). The card record must exist. */
export async function addPointer(
  userId: string,
  cardId: string,
  source: OwnedSource,
  addedAt: number
): Promise<void> {
  await db
    .insert(characterPointer)
    .values({ userId, cardId, source, addedAt })
    .onConflictDoNothing({ target: [characterPointer.userId, characterPointer.cardId] });
}

/** Drop a user's pointer to a card (the shared record/blob are untouched). */
export async function removePointer(userId: string, cardId: string): Promise<void> {
  await db
    .delete(characterPointer)
    .where(and(eq(characterPointer.userId, userId), eq(characterPointer.cardId, cardId)));
}

/** Set (or clear, with undefined) a pointer's tag override. Keeps the card id stable. */
export async function setTagsOverride(
  userId: string,
  cardId: string,
  tags: string[] | undefined
): Promise<void> {
  // null = "no override" (use the card's own tags); [] = "override to no tags".
  const value = tags === undefined ? null : parseOrThrow(TagsOverrideSchema, tags, "tags_override");
  await db
    .update(characterPointer)
    .set({ tagsOverride: value })
    .where(and(eq(characterPointer.userId, userId), eq(characterPointer.cardId, cardId)));
}

// ── Lineage: the stable per-user identity of "this character" ─────────────────
// A lineage survives edits: it owns a `currentCardId` (the live snapshot) plus an
// append-only history chain. lineageId = identity; cardId = bytes. Pointers
// (above) stay as the per-snapshot entitlement layer. See character.ts schema.

export interface Lineage {
  id: string;
  /** Humane URL alias (short-id.ts) — what /chat and /characters URLs show. */
  shortId: string;
  userId: string;
  currentCardId: string;
  source: OwnedSource;
  tagsOverride?: string[];
  addedAt: number;
  /** Tombstoned by `?keep=chats` (migration 0065): the character is gone, but
   *  the row survives so its kept conversations stay addressable. Never a
   *  character on any surface — see `listLineages` / `resolveLineageRef`. */
  deletedAt: number | null;
  /** Avatar focal point (0–1 from the top); null = the shared default. */
  avatarFocalY: number | null;
  /** The `character_unlock` this copy of a PAID character was made under
   *  (community/character-unlocks.ts); null = not derived from one. */
  unlockId: string | null;
}

export interface LineageHistoryEntry {
  cardId: string;
  seq: number;
  at: number;
}

const lineageCols = {
  id: characterLineage.id,
  shortId: characterLineage.shortId,
  userId: characterLineage.userId,
  currentCardId: characterLineage.currentCardId,
  source: characterLineage.source,
  tagsOverride: characterLineage.tagsOverride,
  addedAt: characterLineage.addedAt,
  deletedAt: characterLineage.deletedAt,
  avatarFocalY: characterLineage.avatarFocalY,
  unlockId: characterLineage.unlockId,
};

function rowToLineage(r: {
  id: string;
  shortId: string;
  userId: string;
  currentCardId: string;
  source: string;
  tagsOverride: string[] | null;
  addedAt: number;
  deletedAt: number | null;
  avatarFocalY: number | null;
  unlockId: string | null;
}): Lineage {
  return {
    id: r.id,
    shortId: r.shortId,
    userId: r.userId,
    currentCardId: r.currentCardId,
    source: r.source as OwnedSource,
    addedAt: r.addedAt,
    deletedAt: r.deletedAt,
    avatarFocalY: r.avatarFocalY,
    unlockId: r.unlockId,
    ...(r.tagsOverride ? { tagsOverride: r.tagsOverride } : {}),
  };
}

/** Next history seq for a lineage (0 if none yet). */
async function nextSeq(lineageId: string): Promise<number> {
  const rows = await db
    .select({ m: max(characterLineageHistory.seq) })
    .from(characterLineageHistory)
    .where(eq(characterLineageHistory.lineageId, lineageId));
  const m = rows[0]?.m;
  return m === null || m === undefined ? 0 : m + 1;
}

/** Append a snapshot to a lineage's history (next seq). */
export async function appendLineageHistory(
  lineageId: string,
  cardId: string,
  at: number
): Promise<void> {
  await db
    .insert(characterLineageHistory)
    .values({ lineageId, cardId, seq: await nextSeq(lineageId), at });
}

/** Create a new lineage (random surrogate id) seeded at `currentCardId`, with its
 *  first history row. The card record + a pointer must be created by the caller. */
export async function createLineage(
  userId: string,
  currentCardId: string,
  source: OwnedSource,
  addedAt: number,
  tagsOverride?: string[],
  /** Born stamped: a copy of a PAID character carries the unlock it was made
   *  under from its first row, so it is never publishable in between. */
  unlockId?: string | null,
): Promise<{ id: string; shortId: string }> {
  const id = randomUUID();
  const shortId = newPublicId();
  await db.insert(characterLineage).values({
    id,
    shortId,
    userId,
    currentCardId,
    source,
    tagsOverride: tagsOverride ?? null,
    addedAt,
    unlockId: unlockId ?? null,
  });
  await appendLineageHistory(id, currentCardId, addedAt);
  // BOTH halves: the uuid the FKs key on, and the humane ref every URL uses.
  // Returning one forced four call sites to re-read the row they just wrote.
  return { id, shortId };
}

/** uuid → humane ref for a user's lineages. The counterpart-map producers use
 *  this to key by the id their consumers actually hold (§10 A2); mirrors
 *  `lib/auth/user-refs.ts` and `images/library.ts`. */
export async function lineageRefsById(userId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: characterLineage.id, shortId: characterLineage.shortId })
    .from(characterLineage)
    .where(eq(characterLineage.userId, userId));
  return new Map(rows.map((r) => [r.id, r.shortId]));
}

/** A user's owned lineages (most-recent first). */
export async function listLineages(userId: string): Promise<Lineage[]> {
  const rows = await db
    .select(lineageCols)
    .from(characterLineage)
    // A tombstoned lineage is storage for kept chats, not a character. This is
    // THE choke point: listCharacters is the only caller, so excluding here
    // keeps a deleted character out of the library, the studio picker and
    // every name map at once.
    .where(and(eq(characterLineage.userId, userId), isNull(characterLineage.deletedAt)))
    .orderBy(desc(characterLineage.addedAt));
  return rows.map(rowToLineage);
}

/** These of the user's live lineages, in no particular order — the paged
 *  library's row fetch (mobile M-24). Scoped by userId (rule 6). */
export async function listLineagesByIds(userId: string, ids: readonly string[]): Promise<Lineage[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select(lineageCols)
    .from(characterLineage)
    .where(
      and(
        eq(characterLineage.userId, userId),
        isNull(characterLineage.deletedAt),
        inArray(characterLineage.id, [...ids]),
      ),
    );
  return rows.map(rowToLineage);
}

/**
 * Resolve a /chat/[id] / /characters/[id] URL ref — the humane short id, the
 * ONLY form URLs accept (legacy UUID URLs are gone by owner decision,
 * 2026-08-03) — to the caller's OWN lineage. Scoped by userId (fragility rule
 * 6): a ref that exists but belongs to someone else resolves to null, exactly
 * like a ref that doesn't exist. Internal id → short lookups go through
 * getLineage(), not this.
 *
 * Tombstoned lineages (`?keep=chats`) are REFUSED by default — fail closed, so
 * a deleted character cannot be edited, published, imaged or chatted-into
 * through any of the ~17 surfaces that resolve a ref. `includeDeleted` is the
 * explicit opt-in, and only the two chat pages take it: their whole job is to
 * open a conversation the user deliberately kept.
 */
export async function resolveLineageRef(
  userId: string,
  ref: string,
  { includeDeleted = false }: { includeDeleted?: boolean } = {},
): Promise<ResolvedRef | null> {
  const rows = await db
    .select({ id: characterLineage.id, shortId: characterLineage.shortId })
    .from(characterLineage)
    .where(
      and(
        eq(characterLineage.userId, userId),
        eq(characterLineage.shortId, ref),
        ...(includeDeleted ? [] : [isNull(characterLineage.deletedAt)]),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Tombstone a lineage instead of deleting it: the `?keep=chats` half of
 * `deleteCharacterCard`. History and labels are deliberately KEPT — a kept chat
 * pins a snapshot, and `getCharacterSnapshot` walks the history to prove
 * entitlement to it, so clearing them would make the conversation unreadable.
 * Idempotent, and userId-scoped like every other write here.
 */
export async function tombstoneLineage(
  userId: string,
  lineageId: string,
  at: number,
): Promise<void> {
  const updated = await db
    .update(characterLineage)
    .set({ deletedAt: at })
    .where(and(eq(characterLineage.userId, userId), eq(characterLineage.id, lineageId)))
    .returning({ id: characterLineage.id });
  if (updated.length === 0) throw new LineageNotFoundError(lineageId);
}

/** A single lineage scoped to its owner, or null. */
export async function getLineage(userId: string, lineageId: string): Promise<Lineage | null> {
  const rows = await db
    .select(lineageCols)
    .from(characterLineage)
    .where(and(eq(characterLineage.userId, userId), eq(characterLineage.id, lineageId)))
    .limit(1);
  return rows[0] ? rowToLineage(rows[0]) : null;
}

/** The LIVE lineage(s) whose CURRENT snapshot is `cardId`, for the owner — the
 *  clone and fork doors' "do they already hold an un-edited copy" lookup.
 *  Most-recent first; may be >1 because the store dedups identical cards, so
 *  this is NOT an identity lookup. A tombstoned lineage (`?keep=chats`) is not
 *  a character and is never returned: handing it back made "delete it, then
 *  start it again" land on a copy the library cannot show. */
export async function findLineagesByCurrentCard(
  userId: string,
  cardId: string
): Promise<Lineage[]> {
  const rows = await db
    .select(lineageCols)
    .from(characterLineage)
    .where(
      and(
        eq(characterLineage.userId, userId),
        eq(characterLineage.currentCardId, cardId),
        isNull(characterLineage.deletedAt),
      ),
    )
    .orderBy(desc(characterLineage.addedAt));
  return rows.map(rowToLineage);
}

/** Re-stamp a reused copy with the unlock it is now held under (a re-purchase
 *  after a refund is a new unlock row). userId-scoped like every write here. */
export async function setLineageUnlock(
  userId: string,
  lineageId: string,
  unlockId: string,
): Promise<void> {
  await db
    .update(characterLineage)
    .set({ unlockId })
    .where(and(eq(characterLineage.userId, userId), eq(characterLineage.id, lineageId)));
}

/**
 * The user's lineage sitting on ANY of these cards, newest-added first — "does
 * this viewer hold this character", asked over a published character's version
 * cards (slice 5c: the gallery's Publish entry point needs the holder's own
 * studio path, and a holder may be pinned to an older version).
 *
 * ONE array param via `sql.param`, not `inArray`: a bare `${arr}` compiles to
 * the invalid `ANY(($1,$2)::text[])` (fragility rule 15).
 */
export async function findLineageByAnyCard(
  userId: string,
  cardIds: string[]
): Promise<Lineage | null> {
  const unique = [...new Set(cardIds)].filter(Boolean);
  if (unique.length === 0) return null;
  const rows = await db
    .select(lineageCols)
    .from(characterLineage)
    .where(
      and(
        eq(characterLineage.userId, userId),
        sql`${characterLineage.currentCardId} = ANY(${sql.param(unique)}::text[])`
      )
    )
    .orderBy(desc(characterLineage.addedAt))
    .limit(1);
  const row = rows[0];
  return row ? rowToLineage(row) : null;
}

/**
 * Move a lineage's current snapshot and append a history row (edit/revert), as a
 * SINGLE transaction. Atomicity matters: the seq is a read-max-then-insert, so on
 * a concurrent edit the history-PK `(lineageId, seq)` is the backstop — the loser
 * hits a unique violation, and the transaction rolls back the `currentCardId`
 * move with it (no pointer moved without its history row). The caller maps that
 * violation to a 409 (characters.ts treats it as an edit conflict).
 */
export async function setLineageCurrent(
  lineageId: string,
  cardId: string,
  at: number,
  expectedCardId?: string,
  /** The new snapshot carries a DIFFERENT avatar: the old image's focal point is
   *  a wrong crop by construction, so it resets to null (the default) in the
   *  same UPDATE — scoped to this owner, like `setLineageAvatarFocalY`. */
  resetAvatarFocalFor?: { userId: string }
): Promise<boolean> {
  return await db.transaction(async (tx) => {
    // Compare-and-swap when the caller states the snapshot it based its edit on:
    // the UPDATE matches only while the lineage still points there, so a racing
    // edit that already moved the pointer loses and gets `false` (→ 409).
    //
    // The UNIQUE(lineageId, seq) constraint below is a BACKSTOP, not the guard —
    // it only fires when both writers read the same MAX(seq) inside an overlapping
    // window. Two edits that serialize instead read different maxima, so the
    // loser's insert never collides and, without this CAS, its stale pointer write
    // would land and silently clobber the winner (lost update).
    const moved = await tx
      .update(characterLineage)
      .set(resetAvatarFocalFor ? { currentCardId: cardId, avatarFocalY: null } : { currentCardId: cardId })
      .where(
        and(
          eq(characterLineage.id, lineageId),
          expectedCardId === undefined ? undefined : eq(characterLineage.currentCardId, expectedCardId),
          resetAvatarFocalFor ? eq(characterLineage.userId, resetAvatarFocalFor.userId) : undefined,
        )
      )
      .returning({ id: characterLineage.id });
    if (!moved.length) return false;
    const rows = await tx
      .select({ m: max(characterLineageHistory.seq) })
      .from(characterLineageHistory)
      .where(eq(characterLineageHistory.lineageId, lineageId));
    const m = rows[0]?.m;
    const seq = m === null || m === undefined ? 0 : m + 1;
    await tx.insert(characterLineageHistory).values({ lineageId, cardId, seq, at });
    return true;
  });
}

/** A lineage's snapshot history, oldest-first. */
export async function listLineageHistory(lineageId: string): Promise<LineageHistoryEntry[]> {
  const rows = await db
    .select({ cardId: characterLineageHistory.cardId, seq: characterLineageHistory.seq, at: characterLineageHistory.at })
    .from(characterLineageHistory)
    .where(eq(characterLineageHistory.lineageId, lineageId))
    .orderBy(asc(characterLineageHistory.seq));
  return rows;
}

/** True if `cardId` appears anywhere in the lineage's history (entitlement). */
export async function lineageOwnsCard(lineageId: string, cardId: string): Promise<boolean> {
  const rows = await db
    .select({ seq: characterLineageHistory.seq })
    .from(characterLineageHistory)
    .where(and(eq(characterLineageHistory.lineageId, lineageId), eq(characterLineageHistory.cardId, cardId)))
    .limit(1);
  return rows.length > 0;
}

// ── Version labels (optional user-given name per lineage+snapshot) ────────────

/** Set a version's label, or clear it when `label` is blank. Upsert keyed by
 *  (lineageId, cardId). The caller is responsible for entitlement checks. */
export async function setCardLabel(
  lineageId: string,
  cardId: string,
  label: string,
  at: number
): Promise<void> {
  const trimmed = label.trim();
  if (!trimmed) {
    await db
      .delete(characterCardLabel)
      .where(and(eq(characterCardLabel.lineageId, lineageId), eq(characterCardLabel.cardId, cardId)));
    return;
  }
  await db
    .insert(characterCardLabel)
    .values({ lineageId, cardId, label: trimmed, at })
    .onConflictDoUpdate({
      target: [characterCardLabel.lineageId, characterCardLabel.cardId],
      set: { label: trimmed, at },
    });
}

/** All version labels for a lineage, as a cardId→label map. */
export async function listCardLabels(lineageId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ cardId: characterCardLabel.cardId, label: characterCardLabel.label })
    .from(characterCardLabel)
    .where(eq(characterCardLabel.lineageId, lineageId));
  return new Map(rows.map((r) => [r.cardId, r.label]));
}

/** Set (or clear) a lineage's tag override. Keeps the card records immutable. */
export async function setLineageTags(
  userId: string,
  lineageId: string,
  tags: string[] | undefined
): Promise<void> {
  const value = tags === undefined ? null : parseOrThrow(TagsOverrideSchema, tags, "tags_override");
  await db
    .update(characterLineage)
    .set({ tagsOverride: value })
    .where(and(eq(characterLineage.userId, userId), eq(characterLineage.id, lineageId)));
}

/** Set (or clear, with null) where the avatar's face sits. Not a snapshot —
 *  the crop is display, so no version is written. Returns false when the
 *  caller doesn't own a live lineage (the route's 404). */
export async function setLineageAvatarFocalY(
  userId: string,
  lineageId: string,
  focalY: number | null
): Promise<boolean> {
  const value = focalY === null ? null : parseOrThrow(AvatarFocalYSchema, focalY, "avatar_focal_y");
  const rows = await db
    .update(characterLineage)
    .set({ avatarFocalY: value })
    .where(
      and(
        eq(characterLineage.userId, userId),
        eq(characterLineage.id, lineageId),
        isNull(characterLineage.deletedAt),
      ),
    )
    .returning({ id: characterLineage.id });
  return rows.length > 0;
}

/** Thrown by `deleteLineage` when the lineage isn't owned by the caller. The
 *  route maps this to a 404 so a cross-user delete attempt is indistinguishable
 *  from a missing record — and, critically, touches no rows. */
export class LineageNotFoundError extends Error {
  constructor(lineageId: string) {
    super(`Lineage not found: ${lineageId}`);
    this.name = "LineageNotFoundError";
  }
}

/** Delete a lineage + its history (the user's identity record). Shared card
 *  records/avatar blobs and entitlement pointers are left for a later GC sweep.
 *
 *  ISOLATION: the child tables (`character_lineage_history`, `character_card_label`)
 *  carry NO userId and have NO FK cascade to `character_lineage`, so a delete
 *  keyed on `lineageId` alone would wipe ANOTHER user's history + labels (a
 *  cross-user destructive IDOR). We gate on ownership first — throwing
 *  `LineageNotFoundError` if the caller doesn't own the lineage, so nothing is
 *  deleted — and additionally scope the child deletes through the owned lineage. */
export async function deleteLineage(userId: string, lineageId: string): Promise<void> {
  // L1: the FK cascade would silently take this lineage's generated images.
  await assertNotHeld(userId, "deleteLineage");
  await db.transaction(async (tx) => {
    const owned = await tx
      .select({ id: characterLineage.id })
      .from(characterLineage)
      .where(and(eq(characterLineage.userId, userId), eq(characterLineage.id, lineageId)))
      .limit(1);
    if (owned.length === 0) throw new LineageNotFoundError(lineageId);

    // Defense-in-depth: the child deletes filter through the owned lineage too,
    // so they can never touch rows for a lineage this user doesn't own even if
    // the gate above is ever refactored away.
    const ownedLineage = tx
      .select({ id: characterLineage.id })
      .from(characterLineage)
      .where(and(eq(characterLineage.userId, userId), eq(characterLineage.id, lineageId)));
    await tx
      .delete(characterLineageHistory)
      .where(inArray(characterLineageHistory.lineageId, ownedLineage));
    await tx.delete(characterCardLabel).where(inArray(characterCardLabel.lineageId, ownedLineage));
    await tx
      .delete(characterLineage)
      .where(and(eq(characterLineage.userId, userId), eq(characterLineage.id, lineageId)));
  });
}
