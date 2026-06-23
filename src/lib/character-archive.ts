import { readDoc, writeDoc } from "./db/doc-store";

/**
 * Archiving is a char-side concept: a small per-user registry of archived
 * character ids used to hide them from the main library grid. The character
 * record itself is untouched — archiving is instant, lossless, and reversible.
 * The character still works if opened directly (see getCharacter); archive only
 * declutters the library. Permanent removal is a separate, explicit Delete.
 */

const TABLE = "user_archived_characters";

interface ArchiveStore {
  archivedIds: string[];
}

function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}

async function readStore(userId: string): Promise<ArchiveStore> {
  const parsed = await readDoc<Partial<ArchiveStore>>(TABLE, userId);
  return { archivedIds: Array.isArray(parsed?.archivedIds) ? parsed!.archivedIds : [] };
}

async function writeStore(userId: string, store: ArchiveStore): Promise<void> {
  await writeDoc(TABLE, userId, store);
}

/** Set of archived character ids, for fast membership checks while listing. */
export async function readArchivedIds(userId: string): Promise<Set<string>> {
  const store = await readStore(userId);
  return new Set(store.archivedIds);
}

export async function archiveCharacter(userId: string, id: string): Promise<void> {
  if (!isSafeId(id)) throw new Error("Invalid character id");
  const store = await readStore(userId);
  if (!store.archivedIds.includes(id)) {
    store.archivedIds.push(id);
    await writeStore(userId, store);
  }
}

export async function restoreCharacter(userId: string, id: string): Promise<void> {
  const store = await readStore(userId);
  const next = store.archivedIds.filter((x) => x !== id);
  if (next.length !== store.archivedIds.length) {
    await writeStore(userId, { archivedIds: next });
  }
}

/** Drop an id from the registry without restoring — used after a hard delete. */
export async function removeFromArchive(userId: string, id: string): Promise<void> {
  await restoreCharacter(userId, id);
}
