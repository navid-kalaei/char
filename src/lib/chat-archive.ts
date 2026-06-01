import { promises as fs } from "fs";
import path from "path";

/**
 * Archiving a chat is a loob-side concept — it just hides a conversation from
 * the history list and the per-character rail without touching the chat file
 * on disk. Archiving is instant, lossless, and reversible; the conversation is
 * fully intact and can be restored at any time. Permanent removal is a
 * separate, explicit Delete (see deleteChat in chats.ts).
 *
 * Mirrors character-archive.ts so the two registries behave identically.
 */

const DATA_DIR = path.join(process.cwd(), "data");
const STORE_PATH = path.join(DATA_DIR, "archived-chats.json");

interface ArchiveStore {
  archivedIds: string[];
}

function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}

async function readStore(): Promise<ArchiveStore> {
  try {
    const raw = await fs.readFile(STORE_PATH, "utf-8");
    const parsed = JSON.parse(raw) as Partial<ArchiveStore>;
    return { archivedIds: Array.isArray(parsed.archivedIds) ? parsed.archivedIds : [] };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { archivedIds: [] };
    throw err;
  }
}

async function writeStore(store: ArchiveStore): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${STORE_PATH}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(store, null, 2), "utf-8");
  await fs.rename(tmp, STORE_PATH);
}

/** Set of archived chat ids, for fast membership checks while listing. */
export async function readArchivedChatIds(): Promise<Set<string>> {
  const store = await readStore();
  return new Set(store.archivedIds);
}

export async function archiveChat(chatId: string): Promise<void> {
  if (!isSafeId(chatId)) throw new Error("Invalid chat id");
  const store = await readStore();
  if (!store.archivedIds.includes(chatId)) {
    store.archivedIds.push(chatId);
    await writeStore(store);
  }
}

export async function restoreChat(chatId: string): Promise<void> {
  const store = await readStore();
  const next = store.archivedIds.filter((x) => x !== chatId);
  if (next.length !== store.archivedIds.length) {
    await writeStore({ archivedIds: next });
  }
}

/** Drop an id from the registry without restoring — used after a hard delete. */
export async function removeFromArchive(chatId: string): Promise<void> {
  await restoreChat(chatId);
}
