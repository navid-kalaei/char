import { promises as fs } from "fs";
import { randomUUID } from "crypto";
import {
  ENTRY_POSITION,
  SELECTIVE_LOGIC,
  mergePersonaLorebook,
  type Lorebook,
  type LorebookEntry,
  type LorebookEntryInput,
  type LorebookInput,
} from "./lorebook-types";
import { estimateTokens } from "./tokens";
import { userDataDir, userDataPath } from "./user-paths";

export {
  ENTRY_POSITION,
  SELECTIVE_LOGIC,
  mergePersonaLorebook,
  type Lorebook,
  type LorebookEntry,
  type LorebookEntryInput,
  type LorebookInput,
};

function clampProbability(p: number | undefined): number {
  const n = Number(p);
  if (!Number.isFinite(n)) return 100;
  return Math.min(100, Math.max(0, Math.floor(n)));
}

const storePath = (userId: string) => userDataPath(userId, "lorebooks.json");

interface Store {
  lorebooks: Lorebook[];
}

async function readStore(userId: string): Promise<Store> {
  try {
    const raw = await fs.readFile(storePath(userId), "utf-8");
    const parsed = JSON.parse(raw) as Partial<Store>;
    return { lorebooks: Array.isArray(parsed.lorebooks) ? parsed.lorebooks : [] };
  } catch (err) {
    // Fresh array every call — never a shared module-global one. A shared
    // `{ ...EMPTY }` would let addEntry/createLorebook's in-place push leak one
    // user's lorebooks to other users whose store doesn't exist yet. See the
    // matching note in personas.ts readStore.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { lorebooks: [] };
    throw err;
  }
}

async function writeStore(userId: string, store: Store): Promise<void> {
  await fs.mkdir(userDataDir(userId), { recursive: true });
  const target = storePath(userId);
  const tmp = `${target}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(store, null, 2), "utf-8");
  await fs.rename(tmp, target);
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
    selectiveLogic: (input.selectiveLogic ?? SELECTIVE_LOGIC.AND_ANY) as LorebookEntry["selectiveLogic"],
    useProbability: input.useProbability ?? false,
    probability: clampProbability(input.probability),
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

export async function listLorebooks(userId: string): Promise<Lorebook[]> {
  const { lorebooks } = await readStore(userId);
  return lorebooks;
}

export async function getLorebook(userId: string, id: string): Promise<Lorebook | null> {
  const { lorebooks } = await readStore(userId);
  return lorebooks.find((b) => b.id === id) ?? null;
}

export async function createLorebook(userId: string, input: LorebookInput): Promise<Lorebook> {
  if (!input.name?.trim()) throw new LorebookError(400, "Lorebook name is required");
  const store = await readStore(userId);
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
  await writeStore(userId, store);
  return book;
}

export async function updateLorebook(
  userId: string,
  id: string,
  input: LorebookInput
): Promise<Lorebook> {
  const store = await readStore(userId);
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
  await writeStore(userId, store);
  return next;
}

export async function deleteLorebook(userId: string, id: string): Promise<void> {
  const store = await readStore(userId);
  const idx = store.lorebooks.findIndex((b) => b.id === id);
  if (idx < 0) throw new LorebookError(404, "Lorebook not found");
  store.lorebooks.splice(idx, 1);
  await writeStore(userId, store);
}

export async function addEntry(
  userId: string,
  bookId: string,
  input: LorebookEntryInput
): Promise<LorebookEntry> {
  const store = await readStore(userId);
  const book = store.lorebooks.find((b) => b.id === bookId);
  if (!book) throw new LorebookError(404, "Lorebook not found");
  const entry = defaultEntry(input);
  book.entries.push(entry);
  book.updatedAt = Date.now();
  await writeStore(userId, store);
  return entry;
}

export async function updateEntry(
  userId: string,
  bookId: string,
  entryId: string,
  input: LorebookEntryInput
): Promise<LorebookEntry> {
  const store = await readStore(userId);
  const book = store.lorebooks.find((b) => b.id === bookId);
  if (!book) throw new LorebookError(404, "Lorebook not found");
  const idx = book.entries.findIndex((e) => e.id === entryId);
  if (idx < 0) throw new LorebookError(404, "Entry not found");
  const existing = book.entries[idx];
  const merged = defaultEntry({
    title: input.title ?? existing.title,
    keys: input.keys ?? existing.keys,
    secondaryKeys: input.secondaryKeys ?? existing.secondaryKeys,
    selectiveLogic: input.selectiveLogic ?? existing.selectiveLogic,
    useProbability: input.useProbability ?? existing.useProbability,
    probability: input.probability ?? existing.probability,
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
  await writeStore(userId, store);
  return merged;
}

export async function deleteEntry(
  userId: string,
  bookId: string,
  entryId: string
): Promise<void> {
  const store = await readStore(userId);
  const book = store.lorebooks.find((b) => b.id === bookId);
  if (!book) throw new LorebookError(404, "Lorebook not found");
  const idx = book.entries.findIndex((e) => e.id === entryId);
  if (idx < 0) throw new LorebookError(404, "Entry not found");
  book.entries.splice(idx, 1);
  book.updatedAt = Date.now();
  await writeStore(userId, store);
}

/**
 * Returns lorebooks that should be active for this character — globally
 * enabled, or explicitly linked to the character.
 */
export async function lorebooksForCharacter(
  userId: string,
  characterId: string
): Promise<Lorebook[]> {
  const { lorebooks } = await readStore(userId);
  return lorebooks.filter(
    (b) => b.globallyEnabled || b.characterIds.includes(characterId)
  );
}

/**
 * Resolves a persona's lorebook reference. The persona form stores a free-text
 * "name or filename" (mirroring ST's persona→world binding), so match by exact
 * id, then by name — case-insensitively, with a trailing `.json` tolerated.
 * Returns null when the reference is unset or doesn't resolve.
 */
export async function lorebookByRef(
  userId: string,
  ref: string | null | undefined
): Promise<Lorebook | null> {
  const wanted = ref?.trim();
  if (!wanted) return null;
  const { lorebooks } = await readStore(userId);
  const name = wanted.toLowerCase().replace(/\.json$/, "");
  return (
    lorebooks.find((b) => b.id === wanted) ??
    lorebooks.find((b) => b.name.trim().toLowerCase() === name) ??
    null
  );
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Detects ST-style `/pattern/flags` regex keys (e.g. `/lord \w+/i`). */
function parseRegexKey(key: string): { source: string; flags: string } | null {
  const m = /^\/(.+)\/([a-z]*)$/i.exec(key.trim());
  if (!m) return null;
  return { source: m[1], flags: m[2] };
}

function matchesKey(haystack: string, key: string, caseInsensitive: boolean, wholeWord: boolean): boolean {
  if (!key) return false;
  // Native regex key — used verbatim (its own flags win; add unicode + i hint).
  const rx = parseRegexKey(key);
  if (rx) {
    try {
      const flags = rx.flags.includes("u") ? rx.flags : rx.flags + "u";
      return new RegExp(rx.source, flags).test(haystack);
    } catch {
      // Malformed regex → fall through to literal handling below.
    }
  }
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

/** Evaluate secondary-key gating per the entry's boolean logic. */
function secondaryPass(window: string, entry: LorebookEntry): boolean {
  const keys = entry.secondaryKeys ?? [];
  if (keys.length === 0) return true;
  const logic = entry.selectiveLogic ?? SELECTIVE_LOGIC.AND_ANY;
  let anyMatch = false;
  let allMatch = true;
  for (const k of keys) {
    if (matchesKey(window, k, entry.caseInsensitive, entry.matchWholeWord)) {
      anyMatch = true;
    } else {
      allMatch = false;
    }
  }
  switch (logic) {
    case SELECTIVE_LOGIC.AND_ALL:
      return allMatch;
    case SELECTIVE_LOGIC.NOT_ALL:
      return !allMatch;
    case SELECTIVE_LOGIC.NOT_ANY:
      return !anyMatch;
    case SELECTIVE_LOGIC.AND_ANY:
    default:
      return anyMatch;
  }
}

/** Probability gate. Pure when useProbability is off (always passes). */
function probabilityPass(entry: LorebookEntry, roll: () => number): boolean {
  if (!entry.useProbability) return true;
  const p = clampProbability(entry.probability);
  if (p >= 100) return true;
  if (p <= 0) return false;
  return roll() * 100 < p;
}

export interface SelectOptions {
  /** Hard cap (tokens) on total injected world-info content. 0 = unlimited. */
  budgetTokens?: number;
  /** Injectable RNG for deterministic tests. Defaults to Math.random. */
  roll?: () => number;
  /** Active model id — entry costs count with its real tokenizer (see lib/tokenizer). */
  model?: string;
}

/**
 * Run keyword matching against the given conversation messages and return the
 * subset of entries that should be injected, ST-style:
 *  - constant entries always pass (subject to probability),
 *  - primary key must match within scanDepth recent messages,
 *  - secondary keys gate per the entry's boolean logic,
 *  - probability gate applies last,
 *  - a token budget caps total injected content (lowest priority dropped first).
 */
export function selectEntries(
  books: Lorebook[],
  recentTexts: string[],
  opts: SelectOptions = {}
): LorebookEntry[] {
  const roll = opts.roll ?? Math.random;
  const matched: LorebookEntry[] = [];
  for (const book of books) {
    for (const entry of book.entries) {
      if (!entry.enabled) continue;
      if (!entry.constant) {
        const window = recentTexts.slice(-entry.scanDepth).join("\n");
        if (!window) continue;
        const primaryHit = entry.keys.some((k) =>
          matchesKey(window, k, entry.caseInsensitive, entry.matchWholeWord)
        );
        if (!primaryHit) continue;
        if (!secondaryPass(window, entry)) continue;
      }
      if (!probabilityPass(entry, roll)) continue;
      matched.push(entry);
    }
  }
  // Sort high-priority first within each position bucket.
  matched.sort((a, b) => b.priority - a.priority);

  // Token budget: keep highest-priority entries until the cap is reached.
  const cap = opts.budgetTokens ?? 0;
  if (cap > 0) {
    const kept: LorebookEntry[] = [];
    let spent = 0;
    for (const e of matched) {
      const cost = estimateTokens(e.content, opts.model);
      if (kept.length > 0 && spent + cost > cap) continue;
      kept.push(e);
      spent += cost;
    }
    return kept;
  }
  return matched;
}
