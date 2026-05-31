import { promises as fs } from "fs";
import path from "path";

/**
 * Archiving is a loob-side concept: SillyTavern has no notion of an archived
 * character. We keep a small registry of archived character ids and use it to
 * hide them from the main library grid. The character's PNG on ST is left
 * completely untouched — archiving is instant, lossless, and reversible. The
 * character still works if opened directly (see getCharacter); archive only
 * declutters the library. Permanent removal is a separate, explicit Delete.
 */

const DATA_DIR = path.join(process.cwd(), "data");
const STORE_PATH = path.join(DATA_DIR, "archived-characters.json");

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

/** Set of archived character ids, for fast membership checks while listing. */
export async function readArchivedIds(): Promise<Set<string>> {
  const store = await readStore();
  return new Set(store.archivedIds);
}

export async function archiveCharacter(id: string): Promise<void> {
  if (!isSafeId(id)) throw new Error("Invalid character id");
  const store = await readStore();
  if (!store.archivedIds.includes(id)) {
    store.archivedIds.push(id);
    await writeStore(store);
  }
}

export async function restoreCharacter(id: string): Promise<void> {
  const store = await readStore();
  const next = store.archivedIds.filter((x) => x !== id);
  if (next.length !== store.archivedIds.length) {
    await writeStore({ archivedIds: next });
  }
}

/** Drop an id from the registry without restoring — used after a hard delete. */
export async function removeFromArchive(id: string): Promise<void> {
  await restoreCharacter(id);
}
