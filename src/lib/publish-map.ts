import { pgPool } from "./auth/db";

/**
 * Persistent mapping from an admin's source card to its published copy in the
 * public-library account — drives "Published" state and republish/unpublish.
 *
 * Normalized as one row per mapping: `published_character(source_user_id,
 * source_character_id, public_id)`. set/remove are single-row upserts/deletes
 * (no whole-map read-modify-write), so concurrent publish/unpublish can't
 * clobber each other.
 */

// Mirrors publicLibraryUserId() in public-library.ts — read directly from env
// here (never request input) to avoid a module cycle between the two files.
function libraryUserId(): string | null {
  return process.env.PUBLIC_LIBRARY_USER_ID || null;
}

const TABLE = "published_character";

// published_character is now owned by drizzle migrations
// (migrations/0000_baseline.sql). No-op kept so call sites are unchanged; the
// table is guaranteed to exist by the boot-time migrator.
function ensureTable(): Promise<void> {
  return Promise.resolve();
}

function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}

function assertIds(sourceUserId: string, sourceCharacterId: string): void {
  if (!isSafeId(sourceUserId) || !isSafeId(sourceCharacterId)) throw new Error("Invalid id");
}

/**
 * The full mapping as `${sourceUserId}:${sourceCharacterId}` → public id. Empty
 * when no library account is configured. Shape preserved for existing callers.
 */
export async function readPublishMap(): Promise<Record<string, string>> {
  if (!libraryUserId()) return {};
  await ensureTable();
  const { rows } = await pgPool.query<{
    source_user_id: string;
    source_character_id: string;
    public_id: string;
  }>(`SELECT source_user_id, source_character_id, public_id FROM ${TABLE}`);
  const out: Record<string, string> = {};
  for (const r of rows) out[`${r.source_user_id}:${r.source_character_id}`] = r.public_id;
  return out;
}

/** The published copy's id for a source card, or null when never published. */
export async function getPublishedId(
  sourceUserId: string,
  sourceCharacterId: string
): Promise<string | null> {
  assertIds(sourceUserId, sourceCharacterId);
  if (!libraryUserId()) return null;
  await ensureTable();
  const { rows } = await pgPool.query<{ public_id: string }>(
    `SELECT public_id FROM ${TABLE} WHERE source_user_id = $1 AND source_character_id = $2`,
    [sourceUserId, sourceCharacterId]
  );
  return rows[0]?.public_id ?? null;
}

export async function setPublished(
  sourceUserId: string,
  sourceCharacterId: string,
  publicCharacterId: string
): Promise<void> {
  assertIds(sourceUserId, sourceCharacterId);
  if (!isSafeId(publicCharacterId)) throw new Error("Invalid character id");
  if (!libraryUserId()) throw new Error("Public library account is not configured");
  await ensureTable();
  await pgPool.query(
    `INSERT INTO ${TABLE} (source_user_id, source_character_id, public_id, published_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (source_user_id, source_character_id)
       DO UPDATE SET public_id = EXCLUDED.public_id, published_at = EXCLUDED.published_at`,
    [sourceUserId, sourceCharacterId, publicCharacterId, Date.now()]
  );
}

export async function removePublished(
  sourceUserId: string,
  sourceCharacterId: string
): Promise<void> {
  assertIds(sourceUserId, sourceCharacterId);
  if (!libraryUserId()) throw new Error("Public library account is not configured");
  await ensureTable();
  await pgPool.query(
    `DELETE FROM ${TABLE} WHERE source_user_id = $1 AND source_character_id = $2`,
    [sourceUserId, sourceCharacterId]
  );
}
