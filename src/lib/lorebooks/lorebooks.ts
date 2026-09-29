import { randomUUID } from "crypto";
import {
  ENTRY_POSITION,
  SELECTIVE_LOGIC,
  mergePersonaLorebook,
  type Lorebook,
  type LorebookEntry,
  type LorebookEntryInput,
  type LorebookInput,
} from "@/lib/lorebooks/lorebook-types";
// The pure matching engine lives in ./lorebook-matching; the store keeps only the
// CRUD path. `clampProbability` is shared with it so there's one clamp.
import { clampProbability } from "@/lib/lorebooks/lorebook-matching";
import { isPublicId, newPublicId, type ResolvedRef } from "@/lib/short-id";
import type { AuthoredLoreBookDTO, AuthoredLoreViewDTO } from "@/lib/validators";
import { and, asc, eq, getTableColumns, inArray, or, sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): this module is also loaded by the
// strip-only script loader (scripts/ts-register.mjs), which honours neither the
// "@/" alias nor a bare directory import.
import { characterLineage, db, lorebook, lorebookCharacter, lorebookEntry } from "@/db/index";

export {
  mergePersonaLorebook,
  type Lorebook,
  type LorebookEntry,
  type LorebookEntryInput,
  type LorebookInput,
};

// Back-compat re-export: callers that reach for the matching engine through the
// store keep working (the hot path imports ./lorebook-matching directly).
export { selectEntries, type SelectOptions } from "@/lib/lorebooks/lorebook-matching";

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
    id: newPublicId(),
    title: input.title?.trim() ?? "",
    keys: (input.keys ?? []).map((k) => k.trim()).filter(Boolean),
    secondaryKeys: (input.secondaryKeys ?? []).map((k) => k.trim()).filter(Boolean),
    selectiveLogic: (input.selectiveLogic ?? SELECTIVE_LOGIC.AND_ANY),
    useProbability: input.useProbability ?? false,
    probability: clampProbability(input.probability),
    content: input.content ?? "",
    constant: Boolean(input.constant),
    priority: typeof input.priority === "number" && Number.isFinite(input.priority) ? Math.floor(input.priority) : 100,
    position: (input.position ?? ENTRY_POSITION.BEFORE_CHAR),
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

// §10 A2: an entry's `id` is its humane short ref; the uuid PK stays in here.
function rowToEntry(r: EntryRow): LorebookEntry {
  return {
    id: r.shortId,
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

/** Assemble full Lorebook objects (entries + characterRefs) for the given rows. */
async function assemble(books: LorebookRow[]): Promise<Lorebook[]> {
  if (books.length === 0) return [];
  const ids = books.map((b) => b.id);
  const [entries, links] = await Promise.all([
    db
      .select()
      .from(lorebookEntry)
      .where(inArray(lorebookEntry.lorebookId, ids))
      .orderBy(asc(lorebookEntry.createdAt)),
    // The junction keys on the lineage uuid (§10 A2 leaves internal FKs there),
    // but `Lorebook.characterRefs` is a WIRE field — the character editor posts
    // it straight back — so the ref is joined in here rather than translated by
    // every consumer.
    db
      .select({
        lorebookId: lorebookCharacter.lorebookId,
        characterRef: characterLineage.shortId,
      })
      .from(lorebookCharacter)
      .innerJoin(characterLineage, eq(characterLineage.id, lorebookCharacter.characterId))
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
    list.push(l.characterRef);
    charsByBook.set(l.lorebookId, list);
  }
  return books.map((b) => ({
    // §10 A2: the wire id is the ref. `b.id` (the uuid) still keys the two maps
    // above, which were built from the same rows.
    id: b.shortId,
    name: b.name,
    description: b.description,
    globallyEnabled: b.globallyEnabled,
    characterRefs: charsByBook.get(b.id) ?? [],
    entries: entriesByBook.get(b.id) ?? [],
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  }));
}

/** Confirm a book belongs to the user; returns its ROW (so callers get the uuid
 *  PK the child writes need) or throws 404. Keyed by the wire ref. */
async function ownedBook(userId: string, ref: string): Promise<LorebookRow> {
  const rows = await db
    .select()
    .from(lorebook)
    .where(and(eq(lorebook.shortId, ref), eq(lorebook.userId, userId)))
    .limit(1);
  if (!rows[0]) throw new LorebookError(404, "Lorebook not found");
  return rows[0];
}

/**
 * Ownership for the character side of the junction — the mirror of the check
 * `setLorebookLinksForCharacter` does on the book side, in ONE bounded query.
 *
 * `lorebook_character.character_id` is a LINEAGE id and the table carries a
 * foreign key on `lorebook_id` only, so without this a caller could hand
 * `createLorebook`/`updateLorebook` someone else's character id and land a
 * junction row in that user's namespace. Nothing leaks — both read paths
 * (`lorebooksForCharacter`, `lorebookIdsForCharacter`) join through
 * `lorebook.userId = $viewer`, so the book is never injected into, or shown on,
 * the other user's character — but it is a cross-user write, and it is the
 * reason the delete in `setLorebookLinksForCharacter` must stay ownership-scoped.
 * A foreign or unknown id simply doesn't come back, so a short count is the 404.
 */
/** Refs in, uuid PKs out — the ONE place the two currencies meet on this path,
 *  mirroring `setLorebookLinksForCharacter`'s book side. A foreign or unknown
 *  ref simply doesn't come back, so a short count is the 404. */
async function ownedCharacterIds(userId: string, characterRefs: string[]): Promise<string[]> {
  const wanted = [...new Set(characterRefs)];
  if (wanted.length === 0) return [];
  const owned = await db
    .select({ id: characterLineage.id })
    .from(characterLineage)
    .where(and(eq(characterLineage.userId, userId), inArray(characterLineage.shortId, wanted)));
  if (owned.length !== wanted.length) throw new LorebookError(404, "Character not found");
  return owned.map((r) => r.id);
}

async function setCharacterLinks(lorebookId: string, characterIds: string[]): Promise<void> {
  await db.delete(lorebookCharacter).where(eq(lorebookCharacter.lorebookId, lorebookId));
  if (characterIds.length === 0) return;
  await db
    .insert(lorebookCharacter)
    .values(characterIds.map((characterId) => ({ lorebookId, characterId })))
    .onConflictDoNothing();
}

async function insertEntry(lorebookId: string, e: LorebookEntry): Promise<void> {
  await insertEntries(lorebookId, [e]);
}

/** ONE statement for N entries. An imported lorebook routinely carries dozens to
 *  hundreds of them, and a per-entry round trip made import latency scale with
 *  entry count for no reason. Empty input inserts nothing (drizzle throws on an
 *  empty VALUES list). */
async function insertEntries(lorebookId: string, entries: LorebookEntry[]): Promise<void> {
  if (entries.length === 0) return;
  await db.insert(lorebookEntry).values(
    entries.map((e) => ({
      // The uuid PK is minted here, the one entry-insert site — nothing outside
      // this module ever sees it. `e.id` is the ref `defaultEntry` minted.
      id: randomUUID(),
      shortId: e.id,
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
    })),
  );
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

/** By the wire ref. userId-scoped, so a foreign ref is null exactly like an
 *  unknown one — never an existence oracle (A10). */
export async function getLorebook(userId: string, ref: string): Promise<Lorebook | null> {
  const rows = await db
    .select()
    .from(lorebook)
    .where(and(eq(lorebook.shortId, ref), eq(lorebook.userId, userId)))
    .limit(1);
  return rows[0] ? (await assemble(rows))[0] ?? null : null;
}

/**
 * Resolve a /lorebooks/[id] URL ref — the humane short id, the ONLY form URLs
 * accept — to the caller's OWN lorebook. Scoped by userId (fragility rule 6).
 */
export async function resolveLorebookRef(userId: string, ref: string): Promise<ResolvedRef | null> {
  const rows = await db
    .select({ id: lorebook.id, shortId: lorebook.shortId })
    .from(lorebook)
    .where(
      and(eq(lorebook.userId, userId), eq(lorebook.shortId, ref)),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function createLorebook(userId: string, input: LorebookInput): Promise<Lorebook> {
  if (!input.name?.trim()) throw new LorebookError(400, "Lorebook name is required");
  const now = Date.now();
  const id = randomUUID();
  const shortId = newPublicId();
  const characterRefs = Array.isArray(input.characterRefs) ? [...input.characterRefs] : [];
  // Before the insert: a rejected link must not leave a half-created book behind.
  const characterIds = await ownedCharacterIds(userId, characterRefs);
  await db.insert(lorebook).values({
    id,
    shortId,
    userId,
    name: input.name.trim(),
    description: input.description?.trim() ?? "",
    globallyEnabled: Boolean(input.globallyEnabled),
    createdAt: now,
    updatedAt: now,
  });
  await setCharacterLinks(id, characterIds);
  return {
    id: shortId,
    name: input.name.trim(),
    description: input.description?.trim() ?? "",
    globallyEnabled: Boolean(input.globallyEnabled),
    characterRefs,
    entries: [],
    createdAt: now,
    updatedAt: now,
  };
}

export async function updateLorebook(
  userId: string,
  ref: string,
  input: LorebookInput
): Promise<Lorebook> {
  const existing = await ownedBook(userId, ref);
  const id = existing.id;
  const name = input.name?.trim() ?? existing.name;
  if (!name) throw new LorebookError(400, "Lorebook name is required");
  // Before the update, for the same reason as in createLorebook.
  const nextLinks = Array.isArray(input.characterRefs)
    ? await ownedCharacterIds(userId, input.characterRefs)
    : null;
  await db
    .update(lorebook)
    .set({
      name,
      description: input.description?.trim() ?? existing.description,
      globallyEnabled: input.globallyEnabled ?? existing.globallyEnabled,
      updatedAt: Date.now(),
    })
    .where(and(eq(lorebook.id, id), eq(lorebook.userId, userId)));
  if (nextLinks) await setCharacterLinks(id, nextLinks);
  const updated = await getLorebook(userId, ref);
  if (!updated) throw new LorebookError(404, "Lorebook not found");
  return updated;
}

export async function deleteLorebook(userId: string, ref: string): Promise<void> {
  const del = await db
    .delete(lorebook)
    .where(and(eq(lorebook.shortId, ref), eq(lorebook.userId, userId)))
    .returning({ id: lorebook.id });
  if (del.length === 0) throw new LorebookError(404, "Lorebook not found");
  // entries + character links cascade.
}

export async function addEntry(
  userId: string,
  bookRef: string,
  input: LorebookEntryInput
): Promise<LorebookEntry> {
  const bookId = (await ownedBook(userId, bookRef)).id;
  const entry = defaultEntry(input);
  await insertEntry(bookId, entry);
  await touchBook(bookId);
  return entry;
}

export async function updateEntry(
  userId: string,
  bookRef: string,
  entryRef: string,
  input: LorebookEntryInput
): Promise<LorebookEntry> {
  // Ownership is the BOOK's; the entry is then scoped to it, so a foreign
  // entry ref reads as absent — the owned-parent shape (fragility rule 6).
  const bookId = (await ownedBook(userId, bookRef)).id;
  const rows = await db
    .select()
    .from(lorebookEntry)
    .where(and(eq(lorebookEntry.shortId, entryRef), eq(lorebookEntry.lorebookId, bookId)))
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
    .where(and(eq(lorebookEntry.shortId, entryRef), eq(lorebookEntry.lorebookId, bookId)));
  await touchBook(bookId);
  return merged;
}

export async function deleteEntry(
  userId: string,
  bookRef: string,
  entryRef: string
): Promise<void> {
  const bookId = (await ownedBook(userId, bookRef)).id;
  const del = await db
    .delete(lorebookEntry)
    .where(and(eq(lorebookEntry.shortId, entryRef), eq(lorebookEntry.lorebookId, bookId)))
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
export async function lorebookRefsForCharacter(
  userId: string,
  characterId: string
): Promise<string[]> {
  // The junction keys on the lineage uuid. A humane ref here matches nothing and
  // read as "No books attached yet" on the editor and /lore (VT-096) — the same
  // mixed-currency guard as getCharacterById.
  if (isPublicId(characterId)) {
    throw new Error("lorebookRefsForCharacter received a humane ref, not a lineage uuid");
  }
  const rows = await db
    .select({ id: lorebook.shortId })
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
  lorebookRefs: string[]
): Promise<void> {
  const wanted = [...new Set(lorebookRefs)];
  // Ownership for the WHOLE set in one query. A foreign or unknown id simply
  // doesn't come back, so a short count is the 404 — same error `ownedBook`
  // throws, which callers depend on. (Was a sequential `ownedBook` per id whose
  // rows were then thrown away.) `wanted` is the editor's selection: a handful,
  // so inArray is right here — the id list is bounded by the UI, not by data.
  // Refs in, uuid PKs out — the junction keys on the PK (§10 A2 keeps internal
  // FKs there), and this is the ONE place the two meet on this path.
  let ownedIds: string[] = [];
  if (wanted.length > 0) {
    const owned = await db
      .select({ id: lorebook.id })
      .from(lorebook)
      .where(and(eq(lorebook.userId, userId), inArray(lorebook.shortId, wanted)));
    if (owned.length !== wanted.length) throw new LorebookError(404, "Lorebook not found");
    ownedIds = owned.map((r) => r.id);
  }
  // Still only this user's links (a shared id must never let one user disturb
  // another's), but scoped by an owned-parent SUBQUERY — the CLAUDE.md rule-6
  // shape for a child table — instead of first fetching every book the user
  // owns just to build an id list. The PK is (character_id, lorebook_id), so
  // `characterId` alone already narrows this to a character's few rows; the
  // subquery only filters them.
  await db.delete(lorebookCharacter).where(
    and(
      eq(lorebookCharacter.characterId, characterId),
      inArray(
        lorebookCharacter.lorebookId,
        db.select({ id: lorebook.id }).from(lorebook).where(eq(lorebook.userId, userId)),
      ),
    ),
  );
  if (ownedIds.length > 0) {
    await db
      .insert(lorebookCharacter)
      .values(ownedIds.map((lorebookId) => ({ lorebookId, characterId })))
      .onConflictDoNothing();
  }
}

export interface CharacterLoreView {
  /** Books explicitly attached to this character (with their entry count).
   *  `ref` is §10 A2's one id — the URL `lorebookEditorUrl` builds AND what the
   *  PUT below sends back. */
  attached: { ref: string; name: string; entryCount: number }[];
  /** The user's other books that could be attached (excludes globals + already-attached). */
  available: { ref: string; name: string }[];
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
  const [books, attachedRefs] = await Promise.all([
    listLorebooks(userId),
    lorebookRefsForCharacter(userId, characterId),
  ]);
  const attachedSet = new Set(attachedRefs);
  const view: CharacterLoreView = { attached: [], available: [], globalCount: 0 };
  for (const b of books) {
    if (b.globallyEnabled) view.globalCount++;
    if (attachedSet.has(b.id)) {
      view.attached.push({ ref: b.id, name: b.name, entryCount: b.entries.length });
    } else if (!b.globallyEnabled) {
      view.available.push({ ref: b.id, name: b.name });
    }
  }
  return view;
}

// The authored-lore view is a WIRE shape (GET …/lore → the Memory drawer), so its
// contract lives in `@/lib/validators` as the zod schema the client parses with.
// These are aliases of that one declaration — the producer below can't drift from
// what the consumer validates.
type AuthoredLoreBook = AuthoredLoreBookDTO;
export type AuthoredLoreView = AuthoredLoreViewDTO;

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
  const shortId = newPublicId();
  const now = Date.now();
  await db.insert(lorebook).values({
    id,
    shortId,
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

  const imported: LorebookEntry[] = [];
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
      position: position,
      depth: numberOr(ext.depth, 4),
      scanDepth: bookScanDepth,
    });
    imported.push(entry);
  }
  await insertEntries(id, imported);
  // `getLorebook` is keyed by the REF, not the uuid PK just minted above.
  return getLorebook(userId, shortId);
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
        // "exact id" is the SHORT REF since §10 A2 — the uuid is not an id any
        // caller can hold, so matching it here could only ever be dead code.
        or(eq(lorebook.shortId, wanted), eq(sql`lower(${lorebook.name})`, name))
      )
    )
    // Exact-ref match wins over a name match; then oldest first.
    .orderBy(sql`(${lorebook.shortId} = ${wanted}) desc`, asc(lorebook.createdAt))
    .limit(1);
  return rows[0] ? (await assemble(rows))[0] ?? null : null;
}
