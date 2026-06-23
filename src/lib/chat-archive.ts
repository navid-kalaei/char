import { readDoc, writeDoc } from "./db/doc-store";

/**
 * Archiving a chat is a char-side concept — it just hides a conversation from
 * the history list and the per-character rail without deleting it. Archiving is
 * instant, lossless, and reversible. Permanent removal is a separate, explicit
 * Delete (see deleteChat in chats.ts). Mirrors character-archive.ts.
 */

const TABLE = "user_archived_chats";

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

/** Set of archived chat ids, for fast membership checks while listing. */
export async function readArchivedChatIds(userId: string): Promise<Set<string>> {
  const store = await readStore(userId);
  return new Set(store.archivedIds);
}

export async function archiveChat(userId: string, chatId: string): Promise<void> {
  if (!isSafeId(chatId)) throw new Error("Invalid chat id");
  const store = await readStore(userId);
  if (!store.archivedIds.includes(chatId)) {
    store.archivedIds.push(chatId);
    await writeStore(userId, store);
  }
}

export async function restoreChat(userId: string, chatId: string): Promise<void> {
  const store = await readStore(userId);
  const next = store.archivedIds.filter((x) => x !== chatId);
  if (next.length !== store.archivedIds.length) {
    await writeStore(userId, { archivedIds: next });
  }
}

/** Drop an id from the registry without restoring — used after a hard delete. */
export async function removeFromArchive(userId: string, chatId: string): Promise<void> {
  await restoreChat(userId, chatId);
}
