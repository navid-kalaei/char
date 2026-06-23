import { idSetStore } from "./db/id-set-store";

/**
 * Archiving a chat is a char-side concept — it just hides a conversation from
 * the history list and the per-character rail without deleting it. Archiving is
 * instant, lossless, and reversible. Permanent removal is a separate, explicit
 * Delete (see deleteChat in chats.ts). Mirrors character-archive.ts.
 */

const store = idSetStore("user_archived_chats", "archivedIds");

function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}

/** Set of archived chat ids, for fast membership checks while listing. */
export function readArchivedChatIds(userId: string): Promise<Set<string>> {
  return store.readSet(userId);
}

export async function archiveChat(userId: string, chatId: string): Promise<void> {
  if (!isSafeId(chatId)) throw new Error("Invalid chat id");
  await store.add(userId, chatId);
}

export async function restoreChat(userId: string, chatId: string): Promise<void> {
  await store.remove(userId, chatId);
}

/** Drop an id from the registry without restoring — used after a hard delete. */
export async function removeFromArchive(userId: string, chatId: string): Promise<void> {
  await store.remove(userId, chatId);
}
