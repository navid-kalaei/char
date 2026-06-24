import { and, eq } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): this module is also loaded by the
// strip-only script loader (scripts/ts-register.mjs), which honours neither the
// "@/" alias nor a bare directory import.
import { db, publishedCharacter } from "../db/index";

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

// published_character is owned by drizzle migrations (migrations/0000_baseline.sql);
// the table is guaranteed to exist by the boot-time migrator.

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
  const rows = await db
    .select({
      sourceUserId: publishedCharacter.sourceUserId,
      sourceCharacterId: publishedCharacter.sourceCharacterId,
      publicId: publishedCharacter.publicId,
    })
    .from(publishedCharacter);
  const out: Record<string, string> = {};
  for (const r of rows) out[`${r.sourceUserId}:${r.sourceCharacterId}`] = r.publicId;
  return out;
}

/** The published copy's id for a source card, or null when never published. */
export async function getPublishedId(
  sourceUserId: string,
  sourceCharacterId: string
): Promise<string | null> {
  assertIds(sourceUserId, sourceCharacterId);
  if (!libraryUserId()) return null;
  const rows = await db
    .select({ publicId: publishedCharacter.publicId })
    .from(publishedCharacter)
    .where(
      and(
        eq(publishedCharacter.sourceUserId, sourceUserId),
        eq(publishedCharacter.sourceCharacterId, sourceCharacterId)
      )
    )
    .limit(1);
  return rows[0]?.publicId ?? null;
}

export async function setPublished(
  sourceUserId: string,
  sourceCharacterId: string,
  publicCharacterId: string
): Promise<void> {
  assertIds(sourceUserId, sourceCharacterId);
  if (!isSafeId(publicCharacterId)) throw new Error("Invalid character id");
  if (!libraryUserId()) throw new Error("Public library account is not configured");
  await db
    .insert(publishedCharacter)
    .values({
      sourceUserId,
      sourceCharacterId,
      publicId: publicCharacterId,
      publishedAt: Date.now(),
    })
    .onConflictDoUpdate({
      target: [publishedCharacter.sourceUserId, publishedCharacter.sourceCharacterId],
      set: { publicId: publicCharacterId, publishedAt: Date.now() },
    });
}

export async function removePublished(
  sourceUserId: string,
  sourceCharacterId: string
): Promise<void> {
  assertIds(sourceUserId, sourceCharacterId);
  if (!libraryUserId()) throw new Error("Public library account is not configured");
  await db
    .delete(publishedCharacter)
    .where(
      and(
        eq(publishedCharacter.sourceUserId, sourceUserId),
        eq(publishedCharacter.sourceCharacterId, sourceCharacterId)
      )
    );
}
