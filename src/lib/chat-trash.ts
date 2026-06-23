import { readDoc, writeDoc } from "./db/doc-store";

/**
 * Deleting a chat is a SOFT delete: the chat row is kept, but its id is recorded
 * here and hidden from every char surface (history list, per-character rail,
 * resume logic, direct URLs). There is no user-facing path back — honest
 * "Delete forever" from the user's view, while the data is retained server-side.
 * Mirrors chat-archive.ts.
 */

const TABLE = "user_deleted_chats";

interface TrashStore {
  deletedIds: string[];
}

function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}

async function readStore(userId: string): Promise<TrashStore> {
  const parsed = await readDoc<Partial<TrashStore>>(TABLE, userId);
  return { deletedIds: Array.isArray(parsed?.deletedIds) ? parsed!.deletedIds : [] };
}

async function writeStore(userId: string, store: TrashStore): Promise<void> {
  await writeDoc(TABLE, userId, store);
}

/** Set of soft-deleted chat ids, for fast membership checks while listing. */
export async function readDeletedChatIds(userId: string): Promise<Set<string>> {
  const store = await readStore(userId);
  return new Set(store.deletedIds);
}

/** True if this chat has been soft-deleted (used to 404 direct URLs). */
export async function isChatDeleted(userId: string, chatId: string): Promise<boolean> {
  const store = await readStore(userId);
  return store.deletedIds.includes(chatId);
}

/** Soft-delete: hide the chat from every surface without touching its file. */
export async function markChatDeleted(userId: string, chatId: string): Promise<void> {
  if (!isSafeId(chatId)) throw new Error("Invalid chat id");
  const store = await readStore(userId);
  if (!store.deletedIds.includes(chatId)) {
    store.deletedIds.push(chatId);
    await writeStore(userId, store);
  }
}

/**
 * Drop an id from the trash registry. Used when a chat file is actually
 * removed from disk (e.g. character hard-delete) so the registry doesn't
 * accumulate dangling ids and a recycled id can't inherit stale deleted state.
 */
export async function removeFromTrash(userId: string, chatId: string): Promise<void> {
  const store = await readStore(userId);
  const next = store.deletedIds.filter((x) => x !== chatId);
  if (next.length !== store.deletedIds.length) {
    await writeStore(userId, { deletedIds: next });
  }
}
