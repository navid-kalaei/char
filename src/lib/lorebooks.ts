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
import { pgPool } from "./auth/db";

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

// Normalized: a `lorebook` row, its `lorebook_entry` children (FK ON DELETE
// CASCADE), and a `lorebook_character` junction for the character bindings.
let ensured: Promise<void> | null = null;
function ensureSchema(): Promise<void> {
  if (!ensured) {
    ensured = pgPool
      .query(
        `CREATE TABLE IF NOT EXISTS lorebook (
           id               TEXT    PRIMARY KEY,
           user_id          TEXT    NOT NULL,
           name             TEXT    NOT NULL,
           description      TEXT    NOT NULL DEFAULT '',
           globally_enabled BOOLEAN NOT NULL DEFAULT false,
           created_at       BIGINT  NOT NULL,
           updated_at       BIGINT  NOT NULL
         )`
      )
      .then(() => pgPool.query(`CREATE INDEX IF NOT EXISTS lorebook_user_idx ON lorebook (user_id)`))
      .then(() =>
        pgPool.query(
          `CREATE TABLE IF NOT EXISTS lorebook_entry (
             id               TEXT    PRIMARY KEY,
             lorebook_id      TEXT    NOT NULL REFERENCES lorebook(id) ON DELETE CASCADE,
             title            TEXT    NOT NULL DEFAULT '',
             keys             TEXT[]  NOT NULL DEFAULT '{}',
             secondary_keys   TEXT[]  NOT NULL DEFAULT '{}',
             selective_logic  INT     NOT NULL DEFAULT 0,
             use_probability  BOOLEAN NOT NULL DEFAULT false,
             probability      INT     NOT NULL DEFAULT 100,
             content          TEXT    NOT NULL DEFAULT '',
             constant         BOOLEAN NOT NULL DEFAULT false,
             priority         INT     NOT NULL DEFAULT 100,
             position         INT     NOT NULL DEFAULT 0,
             depth            INT     NOT NULL DEFAULT 4,
             scan_depth       INT     NOT NULL DEFAULT 4,
             enabled          BOOLEAN NOT NULL DEFAULT true,
             case_insensitive BOOLEAN NOT NULL DEFAULT true,
             match_whole_word BOOLEAN NOT NULL DEFAULT true,
             created_at       BIGINT  NOT NULL,
             updated_at       BIGINT  NOT NULL
           )`
        )
      )
      .then(() =>
        pgPool.query(`CREATE INDEX IF NOT EXISTS lorebook_entry_book_idx ON lorebook_entry (lorebook_id)`)
      )
      .then(() =>
        pgPool.query(
          `CREATE TABLE IF NOT EXISTS lorebook_character (
             lorebook_id  TEXT NOT NULL REFERENCES lorebook(id) ON DELETE CASCADE,
             character_id TEXT NOT NULL,
             PRIMARY KEY (lorebook_id, character_id)
           )`
        )
      )
      .then(() => undefined)
      .catch((err) => {
        ensured = null;
        throw err;
      });
  }
  return ensured;
}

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

// ── Row mappers ────────────────────────────────────────────────────────────
interface LorebookRow {
  id: string;
  user_id: string;
  name: string;
  description: string;
  globally_enabled: boolean;
  created_at: string;
  updated_at: string;
}
interface EntryRow {
  id: string;
  lorebook_id: string;
  title: string;
  keys: string[];
  secondary_keys: string[];
  selective_logic: number;
  use_probability: boolean;
  probability: number;
  content: string;
  constant: boolean;
  priority: number;
  position: number;
  depth: number;
  scan_depth: number;
  enabled: boolean;
  case_insensitive: boolean;
  match_whole_word: boolean;
  created_at: string;
  updated_at: string;
}

function rowToEntry(r: EntryRow): LorebookEntry {
  return {
    id: r.id,
    title: r.title,
    keys: r.keys,
    secondaryKeys: r.secondary_keys,
    selectiveLogic: r.selective_logic as LorebookEntry["selectiveLogic"],
    useProbability: r.use_probability,
    probability: r.probability,
    content: r.content,
    constant: r.constant,
    priority: r.priority,
    position: r.position as LorebookEntry["position"],
    depth: r.depth,
    scanDepth: r.scan_depth,
    enabled: r.enabled,
    caseInsensitive: r.case_insensitive,
    matchWholeWord: r.match_whole_word,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

/** Assemble full Lorebook objects (entries + characterIds) for the given rows. */
async function assemble(books: LorebookRow[]): Promise<Lorebook[]> {
  if (books.length === 0) return [];
  const ids = books.map((b) => b.id);
  const [entries, links] = await Promise.all([
    pgPool.query<EntryRow>(
      `SELECT * FROM lorebook_entry WHERE lorebook_id = ANY($1) ORDER BY created_at ASC`,
      [ids]
    ),
    pgPool.query<{ lorebook_id: string; character_id: string }>(
      `SELECT lorebook_id, character_id FROM lorebook_character WHERE lorebook_id = ANY($1)`,
      [ids]
    ),
  ]);
  const entriesByBook = new Map<string, LorebookEntry[]>();
  for (const e of entries.rows) {
    const list = entriesByBook.get(e.lorebook_id) ?? [];
    list.push(rowToEntry(e));
    entriesByBook.set(e.lorebook_id, list);
  }
  const charsByBook = new Map<string, string[]>();
  for (const l of links.rows) {
    const list = charsByBook.get(l.lorebook_id) ?? [];
    list.push(l.character_id);
    charsByBook.set(l.lorebook_id, list);
  }
  return books.map((b) => ({
    id: b.id,
    name: b.name,
    description: b.description,
    globallyEnabled: b.globally_enabled,
    characterIds: charsByBook.get(b.id) ?? [],
    entries: entriesByBook.get(b.id) ?? [],
    createdAt: Number(b.created_at),
    updatedAt: Number(b.updated_at),
  }));
}

/** Confirm a book belongs to the user; returns its row or throws 404. */
async function ownedBook(userId: string, id: string): Promise<LorebookRow> {
  const { rows } = await pgPool.query<LorebookRow>(
    `SELECT * FROM lorebook WHERE id = $1 AND user_id = $2`,
    [id, userId]
  );
  if (!rows[0]) throw new LorebookError(404, "Lorebook not found");
  return rows[0];
}

async function setCharacterLinks(lorebookId: string, characterIds: string[]): Promise<void> {
  await pgPool.query(`DELETE FROM lorebook_character WHERE lorebook_id = $1`, [lorebookId]);
  for (const cid of characterIds) {
    await pgPool.query(
      `INSERT INTO lorebook_character (lorebook_id, character_id) VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [lorebookId, cid]
    );
  }
}

async function insertEntry(lorebookId: string, e: LorebookEntry): Promise<void> {
  await pgPool.query(
    `INSERT INTO lorebook_entry
       (id, lorebook_id, title, keys, secondary_keys, selective_logic, use_probability,
        probability, content, constant, priority, position, depth, scan_depth, enabled,
        case_insensitive, match_whole_word, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
    [
      e.id, lorebookId, e.title, e.keys, e.secondaryKeys, e.selectiveLogic, e.useProbability,
      e.probability, e.content, e.constant, e.priority, e.position, e.depth, e.scanDepth,
      e.enabled, e.caseInsensitive, e.matchWholeWord, e.createdAt, e.updatedAt,
    ]
  );
}

async function touchBook(id: string): Promise<void> {
  await pgPool.query(`UPDATE lorebook SET updated_at = $2 WHERE id = $1`, [id, Date.now()]);
}

export async function listLorebooks(userId: string): Promise<Lorebook[]> {
  await ensureSchema();
  const { rows } = await pgPool.query<LorebookRow>(
    `SELECT * FROM lorebook WHERE user_id = $1 ORDER BY created_at ASC`,
    [userId]
  );
  return assemble(rows);
}

export async function getLorebook(userId: string, id: string): Promise<Lorebook | null> {
  await ensureSchema();
  const { rows } = await pgPool.query<LorebookRow>(
    `SELECT * FROM lorebook WHERE id = $1 AND user_id = $2`,
    [id, userId]
  );
  return rows[0] ? (await assemble(rows))[0] : null;
}

export async function createLorebook(userId: string, input: LorebookInput): Promise<Lorebook> {
  if (!input.name?.trim()) throw new LorebookError(400, "Lorebook name is required");
  await ensureSchema();
  const now = Date.now();
  const id = randomUUID();
  const characterIds = Array.isArray(input.characterIds) ? [...input.characterIds] : [];
  await pgPool.query(
    `INSERT INTO lorebook (id, user_id, name, description, globally_enabled, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$6)`,
    [id, userId, input.name.trim(), input.description?.trim() ?? "", Boolean(input.globallyEnabled), now]
  );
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
  await ensureSchema();
  const existing = await ownedBook(userId, id);
  const name = input.name?.trim() ?? existing.name;
  if (!name) throw new LorebookError(400, "Lorebook name is required");
  await pgPool.query(
    `UPDATE lorebook SET name=$3, description=$4, globally_enabled=$5, updated_at=$6
     WHERE id=$1 AND user_id=$2`,
    [
      id, userId, name,
      input.description?.trim() ?? existing.description,
      input.globallyEnabled ?? existing.globally_enabled,
      Date.now(),
    ]
  );
  if (Array.isArray(input.characterIds)) await setCharacterLinks(id, input.characterIds);
  const updated = await getLorebook(userId, id);
  return updated!;
}

export async function deleteLorebook(userId: string, id: string): Promise<void> {
  await ensureSchema();
  const del = await pgPool.query(`DELETE FROM lorebook WHERE id = $1 AND user_id = $2`, [id, userId]);
  if (del.rowCount === 0) throw new LorebookError(404, "Lorebook not found");
  // entries + character links cascade.
}

export async function addEntry(
  userId: string,
  bookId: string,
  input: LorebookEntryInput
): Promise<LorebookEntry> {
  await ensureSchema();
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
  await ensureSchema();
  await ownedBook(userId, bookId);
  const { rows } = await pgPool.query<EntryRow>(
    `SELECT * FROM lorebook_entry WHERE id = $1 AND lorebook_id = $2`,
    [entryId, bookId]
  );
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
  await pgPool.query(
    `UPDATE lorebook_entry SET title=$3, keys=$4, secondary_keys=$5, selective_logic=$6,
       use_probability=$7, probability=$8, content=$9, constant=$10, priority=$11,
       position=$12, depth=$13, scan_depth=$14, enabled=$15, case_insensitive=$16,
       match_whole_word=$17, updated_at=$18
     WHERE id=$1 AND lorebook_id=$2`,
    [
      entryId, bookId, merged.title, merged.keys, merged.secondaryKeys, merged.selectiveLogic,
      merged.useProbability, merged.probability, merged.content, merged.constant, merged.priority,
      merged.position, merged.depth, merged.scanDepth, merged.enabled, merged.caseInsensitive,
      merged.matchWholeWord, merged.updatedAt,
    ]
  );
  await touchBook(bookId);
  return merged;
}

export async function deleteEntry(
  userId: string,
  bookId: string,
  entryId: string
): Promise<void> {
  await ensureSchema();
  await ownedBook(userId, bookId);
  const del = await pgPool.query(
    `DELETE FROM lorebook_entry WHERE id = $1 AND lorebook_id = $2`,
    [entryId, bookId]
  );
  if (del.rowCount === 0) throw new LorebookError(404, "Entry not found");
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
  await ensureSchema();
  const { rows } = await pgPool.query<LorebookRow>(
    `SELECT DISTINCT l.* FROM lorebook l
       LEFT JOIN lorebook_character lc ON lc.lorebook_id = l.id
     WHERE l.user_id = $1 AND (l.globally_enabled OR lc.character_id = $2)
     ORDER BY l.created_at ASC`,
    [userId, characterId]
  );
  return assemble(rows);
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
  await ensureSchema();
  const name = wanted.toLowerCase().replace(/\.json$/, "");
  const { rows } = await pgPool.query<LorebookRow>(
    `SELECT * FROM lorebook WHERE user_id = $1 AND (id = $2 OR lower(name) = $3)
     ORDER BY (id = $2) DESC, created_at ASC LIMIT 1`,
    [userId, wanted, name]
  );
  return rows[0] ? (await assemble(rows))[0] : null;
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
