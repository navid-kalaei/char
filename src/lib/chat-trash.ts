import { promises as fs } from "fs";
import { userDataDir, userDataPath } from "./user-paths";

/**
 * Deleting a chat is a SOFT delete. Unlike archiving (which merely hides a
 * conversation but keeps it one toggle away — see chat-archive.ts), a deleted
 * chat is permanently hidden from every loob surface: the history list, the
 * per-character rail, the resume logic, and direct chat URLs. There is no
 * user-facing path back.
 *
 * Crucially, the chat *file on disk is never removed* — the data still exists
 * on the server. This makes deletion safe-by-construction (no destructive
 * unlink) and leaves room for out-of-band recovery, while honestly presenting
 * "Delete forever" to the user: from their point of view it is gone for good.
 *
 * The registry mirrors chat-archive.ts so the two behave identically on disk
 * (atomic temp-rename writes, ENOENT => empty).
 */

const storePath = (userId: string) => userDataPath(userId, "deleted-chats.json");

interface TrashStore {
  deletedIds: string[];
}

function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}

async function readStore(userId: string): Promise<TrashStore> {
  try {
    const raw = await fs.readFile(storePath(userId), "utf-8");
    const parsed = JSON.parse(raw) as Partial<TrashStore>;
    return { deletedIds: Array.isArray(parsed.deletedIds) ? parsed.deletedIds : [] };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { deletedIds: [] };
    throw err;
  }
}

async function writeStore(userId: string, store: TrashStore): Promise<void> {
  await fs.mkdir(userDataDir(userId), { recursive: true });
  const target = storePath(userId);
  const tmp = `${target}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(store, null, 2), "utf-8");
  await fs.rename(tmp, target);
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
