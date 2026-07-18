import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
// Relative-safe alias: this module is also loaded by the strip-only script loader
// (scripts/ts-register.mjs), which honours the "@/" alias but not a bare dir import.
import { db, publishedCharacter } from "@/db/index";

/**
 * The Discover catalog data layer — the single source of truth for what is public.
 *
 * This replaces the old "public-library pseudo-user" model (a shadow `user`
 * account that OWNED the published lineages, pinned by `PUBLIC_LIBRARY_USER_ID`).
 * That account could be deleted by a reseed/account-cleanup, silently emptying
 * Discover. The catalog is a self-contained table over content-addressed
 * `character_card` rows: one `published_character` row per published character,
 * with NO dependency on any user account existing. See `docs/features/publish-to-discover.md`.
 *
 * Every write is a single-row upsert/update keyed by the `(source_user_id,
 * source_lineage_id)` unique index, so concurrent publish/unpublish/tag-edits on
 * different characters never clobber each other (no whole-catalog read-modify-write).
 */

// A random public identity for a Discover entry (the /start/[id] + clone target).
const uuid = (): string => (globalThis as { crypto: Crypto }).crypto.randomUUID();

// Ids are used in URLs and DB predicates; keep the same path-traversal guard the
// old map used so a hostile id can never escape its column.
function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}
function assertIds(...ids: string[]): void {
  if (!ids.every(isSafeId)) throw new Error("Invalid id");
}

// DB-readback boundary (fragility rule 4): `tags_override` is jsonb we don't fully
// control — validate it as `string[]` instead of trusting the column type.
const tagsSchema = z.array(z.string());
function parseTags(raw: unknown): string[] | null {
  if (raw == null) return null;
  const r = tagsSchema.safeParse(raw);
  return r.success ? r.data : null;
}

/** One live catalog entry, as Discover / clone consume it. */
export interface CatalogEntry {
  publicId: string;
  cardId: string;
  sourceUserId: string;
  sourceLineageId: string;
  tagsOverride: string[] | null;
  publishedAt: number;
}

function toEntry(row: {
  publicId: string;
  cardId: string;
  sourceUserId: string;
  sourceLineageId: string;
  tagsOverride: unknown;
  publishedAt: number;
}): CatalogEntry {
  return {
    publicId: row.publicId,
    cardId: row.cardId,
    sourceUserId: row.sourceUserId,
    sourceLineageId: row.sourceLineageId,
    tagsOverride: parseTags(row.tagsOverride),
    publishedAt: row.publishedAt,
  };
}

/** Every LIVE catalog entry (unpublished/archived rows excluded). The Discover
 *  catalog scan — account-independent, identical for every visitor. */
export async function listCatalog(): Promise<CatalogEntry[]> {
  const rows = await db
    .select()
    .from(publishedCharacter)
    .where(isNull(publishedCharacter.archivedAt));
  return rows.map(toEntry);
}

/** A single live entry by its public id (the clone / `/start/[id]` target), or
 *  null when unknown or unpublished. */
export async function getCatalogEntry(publicId: string): Promise<CatalogEntry | null> {
  if (!isSafeId(publicId)) return null;
  const rows = await db
    .select()
    .from(publishedCharacter)
    .where(and(eq(publishedCharacter.publicId, publicId), isNull(publishedCharacter.archivedAt)))
    .limit(1);
  return rows[0] ? toEntry(rows[0]) : null;
}

/** Whether a content-addressed card is live on Discover (the public-avatar gate:
 *  a card's bytes are publicly reachable only while a live entry references them). */
export async function isCardPublished(cardId: string): Promise<boolean> {
  if (!isSafeId(cardId)) return false;
  const rows = await db
    .select({ one: sql`1` })
    .from(publishedCharacter)
    .where(and(eq(publishedCharacter.cardId, cardId), isNull(publishedCharacter.archivedAt)))
    .limit(1);
  return rows.length > 0;
}

/**
 * Publish (or republish) a source lineage's current snapshot. Idempotent per
 * `(sourceUserId, sourceLineageId)`: a first publish mints a new `public_id`; a
 * republish UPDATES the same row's `card_id` and un-archives it (so the Discover
 * id + existing /start links + clones stay stable). Returns the effective `public_id`.
 */
export async function upsertPublished(args: {
  sourceUserId: string;
  sourceLineageId: string;
  cardId: string;
  tagsOverride?: string[] | null;
  publicId?: string; // caller-supplied id (backfill preserves old library-lineage ids)
  publishedAt?: number; // caller-supplied timestamp (backfill preserves the original)
}): Promise<string> {
  const { sourceUserId, sourceLineageId, cardId } = args;
  assertIds(sourceUserId, sourceLineageId, cardId);
  const publicId = args.publicId ?? uuid();
  if (!isSafeId(publicId)) throw new Error("Invalid public id");
  const now = args.publishedAt ?? Date.now();
  const rows = await db
    .insert(publishedCharacter)
    .values({
      publicId,
      cardId,
      sourceUserId,
      sourceLineageId,
      tagsOverride: args.tagsOverride ?? null,
      archivedAt: null,
      publishedAt: now,
    })
    // Conflict on the (source_user_id, source_lineage_id) unique index → republish:
    // move the snapshot + clear archive, but KEEP the original public_id (the PK,
    // never updated) so Discover links survive.
    .onConflictDoUpdate({
      target: [publishedCharacter.sourceUserId, publishedCharacter.sourceLineageId],
      set: { cardId, tagsOverride: args.tagsOverride ?? null, archivedAt: null, publishedAt: now },
    })
    .returning({ publicId: publishedCharacter.publicId });
  // On conflict-update the returned row is the EXISTING one, so this is the stable id.
  return rows[0]?.publicId ?? publicId;
}

/** Unpublish: mark the entry archived (kept, so a later republish reuses its id).
 *  Returns the archived entry's `public_id`, or null when it was not live. */
export async function archivePublished(
  sourceUserId: string,
  sourceLineageId: string,
): Promise<string | null> {
  assertIds(sourceUserId, sourceLineageId);
  const rows = await db
    .update(publishedCharacter)
    .set({ archivedAt: Date.now() })
    .where(
      and(
        eq(publishedCharacter.sourceUserId, sourceUserId),
        eq(publishedCharacter.sourceLineageId, sourceLineageId),
        isNull(publishedCharacter.archivedAt),
      ),
    )
    .returning({ publicId: publishedCharacter.publicId });
  return rows[0]?.publicId ?? null;
}

/** Sync an admin tag edit onto the live public entry (so Discover reflects it
 *  without forking the content-addressed card). No-op when not published. */
export async function setCatalogTags(
  sourceUserId: string,
  sourceLineageId: string,
  tags: string[] | null,
): Promise<void> {
  assertIds(sourceUserId, sourceLineageId);
  await db
    .update(publishedCharacter)
    .set({ tagsOverride: tags })
    .where(
      and(
        eq(publishedCharacter.sourceUserId, sourceUserId),
        eq(publishedCharacter.sourceLineageId, sourceLineageId),
        isNull(publishedCharacter.archivedAt),
      ),
    );
}

/** The source lineage ids this user currently has LIVE on Discover — drives the
 *  "Published ✓" badge on the admin's own library grid. */
export async function listPublishedSourceLineageIds(sourceUserId: string): Promise<Set<string>> {
  if (!isSafeId(sourceUserId)) return new Set();
  const rows = await db
    .select({ sourceLineageId: publishedCharacter.sourceLineageId })
    .from(publishedCharacter)
    .where(
      and(eq(publishedCharacter.sourceUserId, sourceUserId), isNull(publishedCharacter.archivedAt)),
    );
  return new Set(rows.map((r) => r.sourceLineageId));
}
