import { promises as fs } from "fs";
import path from "path";
import { randomUUID } from "crypto";
import {
  ENTRY_POSITION,
  type Lorebook,
  type LorebookEntry,
  type LorebookEntryInput,
  type LorebookInput,
} from "./lorebook-types";

export {
  ENTRY_POSITION,
  type Lorebook,
  type LorebookEntry,
  type LorebookEntryInput,
  type LorebookInput,
};

const DATA_DIR = path.join(process.cwd(), "data");
const STORE_PATH = path.join(DATA_DIR, "lorebooks.json");

interface Store {
  lorebooks: Lorebook[];
}

const EMPTY: Store = { lorebooks: [] };

async function readStore(): Promise<Store> {
  try {
    const raw = await fs.readFile(STORE_PATH, "utf-8");
    const parsed = JSON.parse(raw) as Partial<Store>;
    return { lorebooks: Array.isArray(parsed.lorebooks) ? parsed.lorebooks : [] };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { ...EMPTY };
    throw err;
  }
}

async function writeStore(store: Store): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${STORE_PATH}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(store, null, 2), "utf-8");
  await fs.rename(tmp, STORE_PATH);
}

export class LorebookError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function defaultEntry(input: LorebookEntryInput): LorebookEntry {
  const now = Date.now();
  return {
    id: randomUUID(),
    title: input.title?.trim() ?? "",
    keys: (input.keys ?? []).map((k) => k.trim()).filter(Boolean),
    secondaryKeys: (input.secondaryKeys ?? []).map((k) => k.trim()).filter(Boolean),
    content: input.content ?? "",
    constant: Boolean(input.constant),
    priority: Number.isFinite(input.priority) ? Math.floor(input.priority!) : 100,
    position: (input.position ?? ENTRY_POSITION.BEFORE_CHAR) as LorebookEntry["position"],
    depth: Math.max(0, Math.floor(input.depth ?? 4)),
    scanDepth: Math.max(1, Math.floor(input.scanDepth ?? 4)),
    enabled: input.enabled ?? true,
    caseInsensitive: input.caseInsensitive ?? true,
    matchWholeWord: input.matchWholeWord ?? true,
    createdAt: now,
    updatedAt: now,
  };
}

export async function listLorebooks(): Promise<Lorebook[]> {
  const { lorebooks } = await readStore();
  return lorebooks;
}

export async function getLorebook(id: string): Promise<Lorebook | null> {
  const { lorebooks } = await readStore();
  return lorebooks.find((b) => b.id === id) ?? null;
}

export async function createLorebook(input: LorebookInput): Promise<Lorebook> {
  if (!input.name?.trim()) throw new LorebookError(400, "Lorebook name is required");
  const store = await readStore();
  const now = Date.now();
  const book: Lorebook = {
    id: randomUUID(),
    name: input.name.trim(),
    description: input.description?.trim() ?? "",
    globallyEnabled: Boolean(input.globallyEnabled),
    characterIds: Array.isArray(input.characterIds) ? [...input.characterIds] : [],
    entries: [],
    createdAt: now,
    updatedAt: now,
  };
  store.lorebooks.push(book);
  await writeStore(store);
  return book;
}

export async function updateLorebook(id: string, input: LorebookInput): Promise<Lorebook> {
  const store = await readStore();
  const idx = store.lorebooks.findIndex((b) => b.id === id);
  if (idx < 0) throw new LorebookError(404, "Lorebook not found");
  const existing = store.lorebooks[idx];
  const next: Lorebook = {
    ...existing,
    name: input.name?.trim() ?? existing.name,
    description: input.description?.trim() ?? existing.description,
    globallyEnabled: input.globallyEnabled ?? existing.globallyEnabled,
    characterIds: Array.isArray(input.characterIds)
      ? [...input.characterIds]
      : existing.characterIds,
    updatedAt: Date.now(),
  };
  if (!next.name) throw new LorebookError(400, "Lorebook name is required");
  store.lorebooks[idx] = next;
  await writeStore(store);
  return next;
}

export async function deleteLorebook(id: string): Promise<void> {
  const store = await readStore();
  const idx = store.lorebooks.findIndex((b) => b.id === id);
  if (idx < 0) throw new LorebookError(404, "Lorebook not found");
  store.lorebooks.splice(idx, 1);
  await writeStore(store);
}

export async function addEntry(bookId: string, input: LorebookEntryInput): Promise<LorebookEntry> {
  const store = await readStore();
  const book = store.lorebooks.find((b) => b.id === bookId);
  if (!book) throw new LorebookError(404, "Lorebook not found");
  const entry = defaultEntry(input);
  book.entries.push(entry);
  book.updatedAt = Date.now();
  await writeStore(store);
  return entry;
}

export async function updateEntry(
  bookId: string,
  entryId: string,
  input: LorebookEntryInput
): Promise<LorebookEntry> {
  const store = await readStore();
  const book = store.lorebooks.find((b) => b.id === bookId);
  if (!book) throw new LorebookError(404, "Lorebook not found");
  const idx = book.entries.findIndex((e) => e.id === entryId);
  if (idx < 0) throw new LorebookError(404, "Entry not found");
  const existing = book.entries[idx];
  const merged = defaultEntry({
    title: input.title ?? existing.title,
    keys: input.keys ?? existing.keys,
    secondaryKeys: input.secondaryKeys ?? existing.secondaryKeys,
    content: input.content ?? existing.content,
    constant: input.constant ?? existing.constant,
    priority: input.priority ?? existing.priority,
    position: input.position ?? existing.position,
    depth: input.depth ?? existing.depth,
    scanDepth: input.scanDepth ?? existing.scanDepth,
    enabled: input.enabled ?? existing.enabled,
    caseInsensitive: input.caseInsensitive ?? existing.caseInsensitive,
    matchWholeWord: input.matchWholeWord ?? existing.matchWholeWord,
  });
  merged.id = existing.id;
  merged.createdAt = existing.createdAt;
  merged.updatedAt = Date.now();
  book.entries[idx] = merged;
  book.updatedAt = Date.now();
  await writeStore(store);
  return merged;
}

export async function deleteEntry(bookId: string, entryId: string): Promise<void> {
  const store = await readStore();
  const book = store.lorebooks.find((b) => b.id === bookId);
  if (!book) throw new LorebookError(404, "Lorebook not found");
  const idx = book.entries.findIndex((e) => e.id === entryId);
  if (idx < 0) throw new LorebookError(404, "Entry not found");
  book.entries.splice(idx, 1);
  book.updatedAt = Date.now();
  await writeStore(store);
}

/**
 * Returns lorebooks that should be active for this character — globally
 * enabled, or explicitly linked to the character.
 */
export async function lorebooksForCharacter(characterId: string): Promise<Lorebook[]> {
  const { lorebooks } = await readStore();
  return lorebooks.filter(
    (b) => b.globallyEnabled || b.characterIds.includes(characterId)
  );
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesKey(haystack: string, key: string, caseInsensitive: boolean, wholeWord: boolean): boolean {
  if (!key) return false;
  const pattern = wholeWord
    ? `(^|[^\\p{L}\\p{N}_])${escapeRegex(key)}(?=$|[^\\p{L}\\p{N}_])`
    : escapeRegex(key);
  const flags = caseInsensitive ? "iu" : "u";
  try {
    return new RegExp(pattern, flags).test(haystack);
  } catch {
    return haystack.toLowerCase().includes(key.toLowerCase());
  }
}

/**
 * Run keyword matching against the given conversation messages and return the
 * subset of entries that should be injected. Each entry's scanDepth limits
 * how many recent messages are scanned; constant entries always pass.
 */
export function selectEntries(
  books: Lorebook[],
  recentTexts: string[]
): LorebookEntry[] {
  const matched: LorebookEntry[] = [];
  for (const book of books) {
    for (const entry of book.entries) {
      if (!entry.enabled) continue;
      if (entry.constant) {
        matched.push(entry);
        continue;
      }
      const window = recentTexts.slice(-entry.scanDepth).join("\n");
      if (!window) continue;
      const primaryHit = entry.keys.some((k) =>
        matchesKey(window, k, entry.caseInsensitive, entry.matchWholeWord)
      );
      if (!primaryHit) continue;
      const secondaryOk =
        entry.secondaryKeys.length === 0 ||
        entry.secondaryKeys.some((k) =>
          matchesKey(window, k, entry.caseInsensitive, entry.matchWholeWord)
        );
      if (!secondaryOk) continue;
      matched.push(entry);
    }
  }
  // Sort high-priority first within each position bucket.
  matched.sort((a, b) => b.priority - a.priority);
  return matched;
}
