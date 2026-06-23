import { promises as fs } from "fs";
import { userDataDir, userDataPath } from "./user-paths";

/**
 * Archiving a chat is a char-side concept — it just hides a conversation from
 * the history list and the per-character rail without touching the chat file
 * on disk. Archiving is instant, lossless, and reversible; the conversation is
 * fully intact and can be restored at any time. Permanent removal is a
 * separate, explicit Delete (see deleteChat in chats.ts).
 *
 * Mirrors character-archive.ts so the two registries behave identically. The
 * registry is per-user (data/users/<userId>/archived-chats.json).
 */

const storePath = (userId: string) => userDataPath(userId, "archived-chats.json");

interface ArchiveStore {
  archivedIds: string[];
}

function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}

async function readStore(userId: string): Promise<ArchiveStore> {
  try {
    const raw = await fs.readFile(storePath(userId), "utf-8");
    const parsed = JSON.parse(raw) as Partial<ArchiveStore>;
    return { archivedIds: Array.isArray(parsed.archivedIds) ? parsed.archivedIds : [] };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { archivedIds: [] };
    throw err;
  }
}

async function writeStore(userId: string, store: ArchiveStore): Promise<void> {
  await fs.mkdir(userDataDir(userId), { recursive: true });
  const target = storePath(userId);
  const tmp = `${target}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(store, null, 2), "utf-8");
  await fs.rename(tmp, target);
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
