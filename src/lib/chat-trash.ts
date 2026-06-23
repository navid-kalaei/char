import { idSetStore } from "./db/id-set-store";

/**
 * Deleting a chat is a SOFT delete: the chat row is kept, but its id is recorded
 * here and hidden from every char surface (history list, per-character rail,
 * resume logic, direct URLs). There is no user-facing path back — honest
 * "Delete forever" from the user's view, while the data is retained server-side.
 * Mirrors chat-archive.ts.
 */

const store = idSetStore("user_deleted_chats", "deletedIds");

function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}

/** Set of soft-deleted chat ids, for fast membership checks while listing. */
export function readDeletedChatIds(userId: string): Promise<Set<string>> {
  return store.readSet(userId);
}

/** True if this chat has been soft-deleted (used to 404 direct URLs). */
export function isChatDeleted(userId: string, chatId: string): Promise<boolean> {
  return store.has(userId, chatId);
}

/** Soft-delete: hide the chat from every surface without touching its row. */
export async function markChatDeleted(userId: string, chatId: string): Promise<void> {
  if (!isSafeId(chatId)) throw new Error("Invalid chat id");
  await store.add(userId, chatId);
}

/**
 * Drop an id from the trash registry. Used when a chat is actually removed
 * (e.g. character hard-delete) so the registry doesn't accumulate dangling ids
 * and a recycled id can't inherit stale deleted state.
 */
export async function removeFromTrash(userId: string, chatId: string): Promise<void> {
  await store.remove(userId, chatId);
}
