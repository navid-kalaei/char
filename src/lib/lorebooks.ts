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
import type { TokenizerId } from "./tokenizer";
import { and, asc, eq, getTableColumns, inArray, or, sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): this module is also loaded by the
// strip-only script loader (scripts/ts-register.mjs), which honours neither the
// "@/" alias nor a bare directory import.
import { db, lorebook, lorebookCharacter, lorebookEntry } from "../db/index";

export {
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

// Normalized: a `lorebook` row, its `lorebook_entry` children (FK ON DELETE
// CASCADE), and a `lorebook_character` junction for the character bindings.
// Schema is owned by drizzle migrations (migrations/0000_baseline.sql); the
// tables are guaranteed to exist by the boot-time migrator.

export class LorebookError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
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
    priority: typeof input.priority === "number" && Number.isFinite(input.priority) ? Math.floor(input.priority) : 100,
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

// ── Row mappers ────────────────────────────────────────────────────────────
// Row types derive from the schema — no hand-maintained interfaces.
type LorebookRow = typeof lorebook.$inferSelect;
type EntryRow = typeof lorebookEntry.$inferSelect;

function rowToEntry(r: EntryRow): LorebookEntry {
  return {
    id: r.id,
    title: r.title,
    keys: r.keys,
    secondaryKeys: r.secondaryKeys,
    selectiveLogic: r.selectiveLogic as LorebookEntry["selectiveLogic"],
    useProbability: r.useProbability,
    probability: r.probability,
    content: r.content,
    constant: r.constant,
    priority: r.priority,
    position: r.position as LorebookEntry["position"],
    depth: r.depth,
    scanDepth: r.scanDepth,
    enabled: r.enabled,
    caseInsensitive: r.caseInsensitive,
    matchWholeWord: r.matchWholeWord,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** Assemble full Lorebook objects (entries + characterIds) for the given rows. */
async function assemble(books: LorebookRow[]): Promise<Lorebook[]> {
  if (books.length === 0) return [];
  const ids = books.map((b) => b.id);
  const [entries, links] = await Promise.all([
    db
      .select()
      .from(lorebookEntry)
      .where(inArray(lorebookEntry.lorebookId, ids))
      .orderBy(asc(lorebookEntry.createdAt)),
    db
      .select({
        lorebookId: lorebookCharacter.lorebookId,
        characterId: lorebookCharacter.characterId,
      })
      .from(lorebookCharacter)
      .where(inArray(lorebookCharacter.lorebookId, ids)),
  ]);
  const entriesByBook = new Map<string, LorebookEntry[]>();
  for (const e of entries) {
    const list = entriesByBook.get(e.lorebookId) ?? [];
    list.push(rowToEntry(e));
    entriesByBook.set(e.lorebookId, list);
  }
  const charsByBook = new Map<string, string[]>();
  for (const l of links) {
    const list = charsByBook.get(l.lorebookId) ?? [];
    list.push(l.characterId);
    charsByBook.set(l.lorebookId, list);
  }
  return books.map((b) => ({
    id: b.id,
    name: b.name,
    description: b.description,
    globallyEnabled: b.globallyEnabled,
    characterIds: charsByBook.get(b.id) ?? [],
    entries: entriesByBook.get(b.id) ?? [],
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  }));
}

/** Confirm a book belongs to the user; returns its row or throws 404. */
async function ownedBook(userId: string, id: string): Promise<LorebookRow> {
  const rows = await db
    .select()
    .from(lorebook)
    .where(and(eq(lorebook.id, id), eq(lorebook.userId, userId)))
    .limit(1);
  if (!rows[0]) throw new LorebookError(404, "Lorebook not found");
  return rows[0];
}

async function setCharacterLinks(lorebookId: string, characterIds: string[]): Promise<void> {
  await db.delete(lorebookCharacter).where(eq(lorebookCharacter.lorebookId, lorebookId));
  for (const cid of characterIds) {
    await db
      .insert(lorebookCharacter)
      .values({ lorebookId, characterId: cid })
      .onConflictDoNothing();
  }
}

async function insertEntry(lorebookId: string, e: LorebookEntry): Promise<void> {
  await db.insert(lorebookEntry).values({
    id: e.id,
    lorebookId,
    title: e.title,
    keys: e.keys,
    secondaryKeys: e.secondaryKeys,
    selectiveLogic: e.selectiveLogic,
    useProbability: e.useProbability,
    probability: e.probability,
    content: e.content,
    constant: e.constant,
    priority: e.priority,
    position: e.position,
    depth: e.depth,
    scanDepth: e.scanDepth,
    enabled: e.enabled,
    caseInsensitive: e.caseInsensitive,
    matchWholeWord: e.matchWholeWord,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  });
}

async function touchBook(id: string): Promise<void> {
  await db.update(lorebook).set({ updatedAt: Date.now() }).where(eq(lorebook.id, id));
}

export async function listLorebooks(userId: string): Promise<Lorebook[]> {
  const rows = await db
    .select()
    .from(lorebook)
    .where(eq(lorebook.userId, userId))
    .orderBy(asc(lorebook.createdAt));
  return assemble(rows);
}

export async function getLorebook(userId: string, id: string): Promise<Lorebook | null> {
  const rows = await db
    .select()
    .from(lorebook)
    .where(and(eq(lorebook.id, id), eq(lorebook.userId, userId)))
    .limit(1);
  return rows[0] ? (await assemble(rows))[0] ?? null : null;
}

export async function createLorebook(userId: string, input: LorebookInput): Promise<Lorebook> {
  if (!input.name?.trim()) throw new LorebookError(400, "Lorebook name is required");
  const now = Date.now();
  const id = randomUUID();
  const characterIds = Array.isArray(input.characterIds) ? [...input.characterIds] : [];
  await db.insert(lorebook).values({
    id,
    userId,
    name: input.name.trim(),
    description: input.description?.trim() ?? "",
    globallyEnabled: Boolean(input.globallyEnabled),
    createdAt: now,
    updatedAt: now,
  });
  await setCharacterLinks(id, characterIds);
  return {
    id,
    name: input.name.trim(),
    description: input.description?.trim() ?? "",
    globallyEnabled: Boolean(input.globallyEnabled),
    characterIds,
    entries: [],
    createdAt: now,
    updatedAt: now,
  };
}

export async function updateLorebook(
  userId: string,
  id: string,
  input: LorebookInput
): Promise<Lorebook> {
  const existing = await ownedBook(userId, id);
  const name = input.name?.trim() ?? existing.name;
  if (!name) throw new LorebookError(400, "Lorebook name is required");
  await db
    .update(lorebook)
    .set({
      name,
      description: input.description?.trim() ?? existing.description,
      globallyEnabled: input.globallyEnabled ?? existing.globallyEnabled,
      updatedAt: Date.now(),
    })
    .where(and(eq(lorebook.id, id), eq(lorebook.userId, userId)));
  if (Array.isArray(input.characterIds)) await setCharacterLinks(id, input.characterIds);
  const updated = await getLorebook(userId, id);
  if (!updated) throw new LorebookError(404, "Lorebook not found");
  return updated;
}

export async function deleteLorebook(userId: string, id: string): Promise<void> {
  const del = await db
    .delete(lorebook)
    .where(and(eq(lorebook.id, id), eq(lorebook.userId, userId)))
    .returning({ id: lorebook.id });
  if (del.length === 0) throw new LorebookError(404, "Lorebook not found");
  // entries + character links cascade.
}

export async function addEntry(
  userId: string,
  bookId: string,
  input: LorebookEntryInput
): Promise<LorebookEntry> {
  await ownedBook(userId, bookId);
  const entry = defaultEntry(input);
  await insertEntry(bookId, entry);
  await touchBook(bookId);
  return entry;
}

export async function updateEntry(
  userId: string,
  bookId: string,
  entryId: string,
  input: LorebookEntryInput
): Promise<LorebookEntry> {
  await ownedBook(userId, bookId);
  const rows = await db
    .select()
    .from(lorebookEntry)
    .where(and(eq(lorebookEntry.id, entryId), eq(lorebookEntry.lorebookId, bookId)))
    .limit(1);
  if (!rows[0]) throw new LorebookError(404, "Entry not found");
  const existing = rowToEntry(rows[0]);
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
  await db
    .update(lorebookEntry)
    .set({
      title: merged.title,
      keys: merged.keys,
      secondaryKeys: merged.secondaryKeys,
      selectiveLogic: merged.selectiveLogic,
      useProbability: merged.useProbability,
      probability: merged.probability,
      content: merged.content,
      constant: merged.constant,
      priority: merged.priority,
      position: merged.position,
      depth: merged.depth,
      scanDepth: merged.scanDepth,
      enabled: merged.enabled,
      caseInsensitive: merged.caseInsensitive,
      matchWholeWord: merged.matchWholeWord,
      updatedAt: merged.updatedAt,
    })
    .where(and(eq(lorebookEntry.id, entryId), eq(lorebookEntry.lorebookId, bookId)));
  await touchBook(bookId);
  return merged;
}

export async function deleteEntry(
  userId: string,
  bookId: string,
  entryId: string
): Promise<void> {
  await ownedBook(userId, bookId);
  const del = await db
    .delete(lorebookEntry)
    .where(and(eq(lorebookEntry.id, entryId), eq(lorebookEntry.lorebookId, bookId)))
    .returning({ id: lorebookEntry.id });
  if (del.length === 0) throw new LorebookError(404, "Entry not found");
  await touchBook(bookId);
}

/**
 * Returns lorebooks that should be active for this character — globally
 * enabled, or explicitly linked to the character.
 */
export async function lorebooksForCharacter(
  userId: string,
  characterId: string
): Promise<Lorebook[]> {
  const rows = await db
    .selectDistinct(getTableColumns(lorebook))
    .from(lorebook)
    .leftJoin(lorebookCharacter, eq(lorebookCharacter.lorebookId, lorebook.id))
    .where(
      and(
        eq(lorebook.userId, userId),
        or(eq(lorebook.globallyEnabled, true), eq(lorebookCharacter.characterId, characterId))
      )
    )
    .orderBy(asc(lorebook.createdAt));
  return assemble(rows);
}

/**
 * Junction-linked book ids for a character — the books *explicitly* attached to
 * it, EXCLUDING globally-enabled books (which apply to every chat regardless).
 * This is the set the character editor manages; `lorebooksForCharacter` (used by
 * the inference path) unions in the globals. User-scoped via `lorebook.userId`.
 */
export async function lorebookIdsForCharacter(
  userId: string,
  characterId: string
): Promise<string[]> {
  const rows = await db
    .select({ id: lorebook.id })
    .from(lorebook)
    .innerJoin(lorebookCharacter, eq(lorebookCharacter.lorebookId, lorebook.id))
    .where(and(eq(lorebook.userId, userId), eq(lorebookCharacter.characterId, characterId)))
    .orderBy(asc(lorebook.createdAt));
  return rows.map((r) => r.id);
}

/**
 * Replace the set of books linked to a character — the inverse of the
 * lorebook-side `setCharacterLinks`, so the relationship can be edited from the
 * character. Verifies every requested book is owned (throws 404 on a foreign
 * id), and deletes only junction rows for books THIS user owns so a shared id
 * can never let one user disturb another's links. The character's own ownership
 * is verified by the caller (the route) before this runs.
 */
export async function setLorebookLinksForCharacter(
  userId: string,
  characterId: string,
  lorebookIds: string[]
): Promise<void> {
  const wanted = [...new Set(lorebookIds)];
  for (const id of wanted) await ownedBook(userId, id); // 404s any unowned id
  const owned = await db
    .select({ id: lorebook.id })
    .from(lorebook)
    .where(eq(lorebook.userId, userId));
  const ownedIds = owned.map((o) => o.id);
  if (ownedIds.length > 0) {
    await db
      .delete(lorebookCharacter)
      .where(
        and(
          eq(lorebookCharacter.characterId, characterId),
          inArray(lorebookCharacter.lorebookId, ownedIds)
        )
      );
  }
  for (const id of wanted) {
    await db
      .insert(lorebookCharacter)
      .values({ lorebookId: id, characterId })
      .onConflictDoNothing();
  }
}

export interface CharacterLoreView {
  /** Books explicitly attached to this character (with their entry count). */
  attached: { id: string; name: string; entryCount: number }[];
  /** The user's other books that could be attached (excludes globals + already-attached). */
  available: { id: string; name: string }[];
  /** How many of the user's books are global (inject into every chat regardless). */
  globalCount: number;
}

/**
 * The character editor's view of its lore: what's attached, what else is
 * available to attach, and how many global books apply on top. Reuses
 * `listLorebooks` (already user-scoped + assembled) so there's one source of
 * truth for both the route GET and the edit page's server fetch.
 */
export async function characterLoreView(
  userId: string,
  characterId: string
): Promise<CharacterLoreView> {
  const [books, attachedIds] = await Promise.all([
    listLorebooks(userId),
    lorebookIdsForCharacter(userId, characterId),
  ]);
  const attachedSet = new Set(attachedIds);
  const view: CharacterLoreView = { attached: [], available: [], globalCount: 0 };
  for (const b of books) {
    if (b.globallyEnabled) view.globalCount++;
    if (attachedSet.has(b.id)) {
      view.attached.push({ id: b.id, name: b.name, entryCount: b.entries.length });
    } else if (!b.globallyEnabled) {
      view.available.push({ id: b.id, name: b.name });
    }
  }
  return view;
}

interface AuthoredLoreEntry {
  id: string;
  title: string;
  keys: string[];
  content: string;
  /** Always-injected (no keyword needed). */
  constant: boolean;
  /** Authored but currently switched off — never injects. */
  enabled: boolean;
}

interface AuthoredLoreBook {
  id: string;
  name: string;
  /** Injects into every chat regardless of the character it's viewed under. */
  globallyEnabled: boolean;
  entries: AuthoredLoreEntry[];
}

export interface AuthoredLoreView {
  books: AuthoredLoreBook[];
  /** Total enabled entries across all books — the "Lore (N)" count. */
  entryCount: number;
}

/**
 * Read-only view of the AUTHORED lore that injects for a character — the books
 * the in-chat Memory drawer surfaces alongside the dynamic entity store
 * (roadmap memory doc §7.0: "show what this character knows" without entering the
 * editor). Reuses `lorebooksForCharacter` — the SAME query the inference path
 * (`prepare-chat-turn.ts`) runs — so there is exactly one path into the lorebook
 * tables and the drawer can never drift from what actually injects. User-scoped
 * via that function's `lorebook.userId` filter; the caller resolves the character
 * under the session user before calling.
 */
export async function authoredLoreView(
  userId: string,
  characterId: string
): Promise<AuthoredLoreView> {
  const books = await lorebooksForCharacter(userId, characterId);
  let entryCount = 0;
  const out: AuthoredLoreBook[] = books.map((b) => ({
    id: b.id,
    name: b.name,
    globallyEnabled: b.globallyEnabled,
    entries: b.entries.map((e) => {
      if (e.enabled) entryCount++;
      return {
        id: e.id,
        title: e.title,
        keys: e.keys,
        content: e.content,
        constant: e.constant,
        enabled: e.enabled,
      };
    }),
  }));
  return { books: out, entryCount };
}

function numberOr(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Ingest a card's embedded `character_book` (ST/loob world-info, as produced by
 * the card sanitizer) into a real relational lorebook, attached to the
 * character. Imported cards keep their book only in the card JSON, which the
 * injection path never reads — so without this, an imported character's world
 * info is silently inert. ST entry fields are mapped to loob's entry shape;
 * unknown knobs fall back to safe defaults via `defaultEntry`. Best-effort:
 * returns null when there's nothing to ingest. The caller verifies character
 * ownership (this is invoked right after the import creates the lineage).
 */
export async function importCharacterBook(
  userId: string,
  characterId: string,
  rawBook: unknown,
  fallbackName: string
): Promise<Lorebook | null> {
  const book = (rawBook ?? {}) as Record<string, unknown>;
  const rawEntries = Array.isArray(book.entries) ? book.entries : [];
  if (rawEntries.length === 0) return null;

  const name =
    (typeof book.name === "string" && book.name.trim()) ||
    `${fallbackName} — imported lore`;
  const bookScanDepth = numberOr(book.scan_depth, 4) || 4;

  const id = randomUUID();
  const now = Date.now();
  await db.insert(lorebook).values({
    id,
    userId,
    name,
    description: typeof book.description === "string" ? book.description : "",
    globallyEnabled: false,
    createdAt: now,
    updatedAt: now,
  });
  await db
    .insert(lorebookCharacter)
    .values({ lorebookId: id, characterId })
    .onConflictDoNothing();

  for (const raw of rawEntries) {
    const e = (raw ?? {}) as Record<string, unknown>;
    const ext = (e.extensions ?? {}) as Record<string, unknown>;
    const strList = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : [];
    // ST `position` extension shares loob's 0..4 numbering for before/after, then
    // diverges on the at-depth roles; honour 0/1 directly and fall back to the
    // top-level before_char/after_char flag otherwise. Placement is cosmetic — the
    // entry injects regardless — so an imperfect map is safe.
    const extPos = numberOr(ext.position, NaN);
    const position =
      extPos === ENTRY_POSITION.BEFORE_CHAR || extPos === ENTRY_POSITION.AFTER_CHAR
        ? extPos
        : e.position === "after_char"
          ? ENTRY_POSITION.AFTER_CHAR
          : ENTRY_POSITION.BEFORE_CHAR;
    const entry = defaultEntry({
      title:
        (typeof e.comment === "string" && e.comment) ||
        (typeof e.name === "string" ? e.name : "") ||
        "",
      keys: strList(e.keys),
      secondaryKeys: strList(e.secondary_keys),
      content: typeof e.content === "string" ? e.content : "",
      enabled: e.enabled !== false,
      constant: e.constant === true,
      // ST stores `case_sensitive`; loob stores the inverse `caseInsensitive`.
      caseInsensitive: e.case_sensitive !== true,
      matchWholeWord: ext.match_whole_words !== false,
      priority: numberOr(e.priority, 100),
      probability: numberOr(ext.probability, 100),
      useProbability: ext.useProbability === true,
      selectiveLogic: numberOr(
        ext.selectiveLogic,
        SELECTIVE_LOGIC.AND_ANY
      ) as (typeof SELECTIVE_LOGIC)[keyof typeof SELECTIVE_LOGIC],
      position: position as (typeof ENTRY_POSITION)[keyof typeof ENTRY_POSITION],
      depth: numberOr(ext.depth, 4),
      scanDepth: bookScanDepth,
    });
    await insertEntry(id, entry);
  }
  return getLorebook(userId, id);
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
  const name = wanted.toLowerCase().replace(/\.json$/, "");
  const rows = await db
    .select()
    .from(lorebook)
    .where(
      and(
        eq(lorebook.userId, userId),
        or(eq(lorebook.id, wanted), eq(sql`lower(${lorebook.name})`, name))
      )
    )
    // Exact-id match wins over a name match; then oldest first.
    .orderBy(sql`(${lorebook.id} = ${wanted}) desc`, asc(lorebook.createdAt))
    .limit(1);
  return rows[0] ? (await assemble(rows))[0] ?? null : null;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Detects ST-style `/pattern/flags` regex keys (e.g. `/lord \w+/i`). */
function parseRegexKey(key: string): { source: string; flags: string } | null {
  const m = /^\/(.+)\/([a-z]*)$/i.exec(key.trim());
  if (!m) return null;
  return { source: m[1] ?? "", flags: m[2] ?? "" };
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
  /** Explicit tokenizer id (Item 13) — a managed turn's catalog tokenizer, wins
   * over sniffing `model` (a branded id no sniffer recognises). */
  tokenizer?: TokenizerId;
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
      const cost = estimateTokens(e.content, opts.model, opts.tokenizer);
      if (kept.length > 0 && spent + cost > cap) continue;
      kept.push(e);
      spent += cost;
    }
    return kept;
  }
  return matched;
}
