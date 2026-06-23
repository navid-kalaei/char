import { idSetStore } from "./db/id-set-store";

/**
 * Archiving is a char-side concept: a small per-user registry of archived
 * character ids used to hide them from the main library grid. The character
 * record itself is untouched — archiving is instant, lossless, and reversible.
 * The character still works if opened directly (see getCharacter); archive only
 * declutters the library. Permanent removal is a separate, explicit Delete.
 */

const store = idSetStore("user_archived_characters", "archivedIds");

function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}

/** Set of archived character ids, for fast membership checks while listing. */
export function readArchivedIds(userId: string): Promise<Set<string>> {
  return store.readSet(userId);
}

export async function archiveCharacter(userId: string, id: string): Promise<void> {
  if (!isSafeId(id)) throw new Error("Invalid character id");
  await store.add(userId, id);
}

export async function restoreCharacter(userId: string, id: string): Promise<void> {
  await store.remove(userId, id);
}

/** Drop an id from the registry without restoring — used after a hard delete. */
export async function removeFromArchive(userId: string, id: string): Promise<void> {
  await store.remove(userId, id);
}
