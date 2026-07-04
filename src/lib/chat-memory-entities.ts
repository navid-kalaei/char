// The per-chat dynamic entity store (P3 "self-writing lorebook" memory tier).
//
// Episodic, conversation-scoped facts (Cast / Places / Facts) that the extraction
// pass writes from the chat, plus the user-captured ones ("Remember this" /
// "(remember: …)"). Two consumers:
//   - injection: buildMemoryBook() turns the rows into an in-memory Lorebook that
//     prepare-chat-turn merges into the world-info set, so entities ride the
//     EXISTING selectEntries() engine and share its token budget (no parallel
//     injection block).
//   - the in-chat Memory drawer: list / pin / edit / forget / promote.
//
// Isolation: chat_memory_entity has NO user_id column (it follows the
// chat_message pattern — scoped transitively via chat.user_id). EVERY function
// here resolves the chat under the caller's userId first (assertChatOwned →
// readChatById), so one user can never read or mutate another's entities. Tests:
// scripts/memory-tests.ts.

import { randomUUID } from "crypto";
import { and, asc, desc, eq, gte } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): also loaded by the strip-only script
// loader (scripts/ts-register.mjs), which honours neither the "@/" alias nor a
// bare directory import.
import { db, chatMemoryEntity as entityTable } from "../db/index";
import { readChatById } from "./chats";
import { readEffectiveSettings } from "./settings";
import {
  ENTRY_POSITION,
  SELECTIVE_LOGIC,
  type Lorebook,
  type LorebookEntry,
} from "./lorebook-types";
import { createCharacterCard } from "./characters";
import { normalizeCharacterCard } from "./character-card";

/**
 * Circuit-breaker threshold (memory-extraction Concern 7): after this many
 * CONSECUTIVE extractor failures on a chat (refusal / truncation / drift / hard
 * error), the per-turn auto-extraction pass stops running for that chat until a
 * success or a pointer rewind (edit/truncate) clears the streak. Lives here (not
 * in entity-extraction.ts) so both the writer and the drawer's `memoryView` can
 * read it without an import cycle — entity-extraction already imports from here.
 */
export const EXTRACTION_FAILURE_BREAKER = 3;

export type EntityType = "character" | "location" | "fact";
const ENTITY_TYPES: readonly EntityType[] = ["character", "location", "fact"];
export function isEntityType(v: unknown): v is EntityType {
  return typeof v === "string" && (ENTITY_TYPES as readonly string[]).includes(v);
}

export class MemoryError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface MemoryEntity {
  id: string;
  chatId: string;
  type: EntityType;
  name: string;
  aliases: string[];
  description: string;
  state: string;
  pinned: boolean;
  salience: number;
  origin: "extracted" | "user";
  sourceSeq: number | null;
  firstSeenSeq: number | null;
  lastSeenSeq: number | null;
  promotedTo: string | null;
  createdAt: number;
  updatedAt: number;
}

/** A single upsert produced by the extractor. `op:"forget"` removes a match. */
export interface EntityUpsert {
  type: EntityType;
  name: string;
  aliases?: string[];
  description?: string;
  state?: string;
  op?: "upsert" | "forget";
}

type EntityRow = typeof entityTable.$inferSelect;

function rowToEntity(r: EntityRow): MemoryEntity {
  return {
    id: r.id,
    chatId: r.chatId,
    type: (isEntityType(r.type) ? r.type : "fact"),
    name: r.name,
    aliases: r.aliases,
    description: r.description,
    state: r.state,
    pinned: r.pinned,
    salience: r.salience,
    origin: r.origin === "user" ? "user" : "extracted",
    sourceSeq: r.sourceSeq,
    firstSeenSeq: r.firstSeenSeq,
    lastSeenSeq: r.lastSeenSeq,
    promotedTo: r.promotedTo,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** Resolve the chat under the caller's userId. Throws 404 if not owned —
 *  the single isolation chokepoint every entity op funnels through. */
async function assertChatOwned(userId: string, chatId: string) {
  const chat = await readChatById(userId, chatId);
  if (!chat) throw new MemoryError(404, "Chat not found");
  return chat;
}

/** Coreference key: lowercase, strip a leading article + punctuation, collapse
 *  whitespace. "The Innkeeper" / "innkeeper" collapse; the LLM does the heavier
 *  pronoun/role resolution against the roster we hand it (see entity-extraction). */
function normName(s: string): string {
  return s
    .toLowerCase()
    .replace(/^(the|a|an)\s+/i, "")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanAliases(name: string, aliases: string[] | undefined): string[] {
  const seen = new Set([normName(name)]);
  const out: string[] = [];
  for (const a of aliases ?? []) {
    const t = (a ?? "").trim();
    const key = normName(t);
    if (!t || !key || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

// ── Reads ────────────────────────────────────────────────────────────────────

export async function listEntities(userId: string, chatId: string): Promise<MemoryEntity[]> {
  await assertChatOwned(userId, chatId);
  const rows = await db
    .select()
    .from(entityTable)
    .where(eq(entityTable.chatId, chatId))
    .orderBy(desc(entityTable.pinned), desc(entityTable.salience), asc(entityTable.createdAt));
  return rows.map(rowToEntity);
}

/** Grouped view for the Memory drawer. */
export interface MemoryView {
  cast: MemoryEntity[];
  places: MemoryEntity[];
  facts: MemoryEntity[];
  /**
   * Circuit-breaker state (Concern 7): true when auto-extraction has been PAUSED
   * on this chat after repeated extractor failures. The drawer surfaces a
   * "memory updates paused" note; editing a message or a later success resumes it.
   */
  autoExtractionPaused: boolean;
  /**
   * Whether the self-writing memory tier is enabled for this user (settings
   * `memoryEnabled`). The drawer hides the "Update memory now" action when off —
   * a disabled chat never extracts, on demand or otherwise.
   */
  memoryEnabled: boolean;
}
export async function memoryView(userId: string, chatId: string): Promise<MemoryView> {
  // assertChatOwned is the isolation chokepoint AND gives us the breaker counter
  // in one read; listEntities re-asserts (cheap) but keeps its own guard intact.
  const [chat, all, settings] = await Promise.all([
    assertChatOwned(userId, chatId),
    listEntities(userId, chatId),
    readEffectiveSettings(userId),
  ]);
  return {
    cast: all.filter((e) => e.type === "character"),
    places: all.filter((e) => e.type === "location"),
    facts: all.filter((e) => e.type === "fact"),
    autoExtractionPaused: chat.extractionFailures >= EXTRACTION_FAILURE_BREAKER,
    memoryEnabled: settings.memoryEnabled,
  };
}

async function getOwnedEntity(userId: string, chatId: string, id: string): Promise<MemoryEntity> {
  await assertChatOwned(userId, chatId);
  // The chatId predicate keeps the row inside the owned chat — an entity id from
  // another chat (or another user) never matches.
  const rows = await db
    .select()
    .from(entityTable)
    .where(and(eq(entityTable.id, id), eq(entityTable.chatId, chatId)))
    .limit(1);
  if (!rows[0]) throw new MemoryError(404, "Memory not found");
  return rowToEntity(rows[0]);
}

// ── Writes ─────────────────────────────────────────────────────────────────--

/** Create a user-captured entity ("Remember this" / "(remember: …)"). */
export async function createEntity(
  userId: string,
  chatId: string,
  input: { type: EntityType; name: string; description?: string; state?: string; aliases?: string[] }
): Promise<MemoryEntity> {
  await assertChatOwned(userId, chatId);
  const name = input.name.trim();
  if (!name) throw new MemoryError(400, "Name is required");
  const now = Date.now();
  const row = {
    id: randomUUID(),
    chatId,
    type: input.type,
    name,
    aliases: cleanAliases(name, input.aliases),
    description: (input.description ?? "").trim(),
    state: (input.state ?? "").trim(),
    pinned: false,
    salience: 100,
    origin: "user" as const, // user-captured: survives derived-memory rollback
    sourceSeq: null,
    firstSeenSeq: null,
    lastSeenSeq: null,
    promotedTo: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(entityTable).values(row);
  return rowToEntity(row as EntityRow);
}

export async function editEntity(
  userId: string,
  chatId: string,
  id: string,
  patch: { name?: string; type?: EntityType; description?: string; state?: string; aliases?: string[] }
): Promise<MemoryEntity> {
  const cur = await getOwnedEntity(userId, chatId, id);
  const name = patch.name?.trim() || cur.name;
  const set = {
    name,
    type: patch.type ?? cur.type,
    description: patch.description?.trim() ?? cur.description,
    state: patch.state?.trim() ?? cur.state,
    aliases: patch.aliases ? cleanAliases(name, patch.aliases) : cur.aliases,
    // A hand-edit makes the entity user-owned canon — it must survive rollback.
    origin: "user" as const,
    updatedAt: Date.now(),
  };
  await db.update(entityTable).set(set).where(eq(entityTable.id, id));
  return { ...cur, ...set };
}

export async function setPinned(
  userId: string,
  chatId: string,
  id: string,
  pinned: boolean
): Promise<MemoryEntity> {
  const cur = await getOwnedEntity(userId, chatId, id);
  await db
    .update(entityTable)
    .set({ pinned, updatedAt: Date.now() })
    .where(eq(entityTable.id, id));
  return { ...cur, pinned };
}

export async function deleteEntity(userId: string, chatId: string, id: string): Promise<void> {
  await getOwnedEntity(userId, chatId, id); // ownership gate (404 on foreign id)
  await db.delete(entityTable).where(eq(entityTable.id, id));
}

/**
 * Apply a batch of extractor upserts against the existing roster. Upsert-not-
 * duplicate: a name/alias match EXTENDS the existing entity (description/state
 * refreshed, aliases unioned, lastSeen advanced) instead of inserting a twin.
 * Extracted rows carry `sourceSeq` so edit/swipe/truncate can roll them back.
 * Never overwrites a `user`-origin entity's description (user canon wins), and a
 * `forget` op only removes extracted, non-pinned rows.
 */
export async function applyExtraction(
  userId: string,
  chatId: string,
  upserts: EntityUpsert[],
  sourceSeq: number
): Promise<void> {
  await assertChatOwned(userId, chatId);
  if (upserts.length === 0) return;
  const existing = (
    await db.select().from(entityTable).where(eq(entityTable.chatId, chatId))
  ).map(rowToEntity);

  const keyOf = (e: { name: string; aliases: string[] }) =>
    new Set([normName(e.name), ...e.aliases.map(normName)]);
  const matchExisting = (u: EntityUpsert): MemoryEntity | undefined => {
    const want = new Set([normName(u.name), ...(u.aliases ?? []).map(normName)]);
    return existing.find((e) => {
      const have = keyOf(e);
      for (const k of want) if (k && have.has(k)) return true;
      return false;
    });
  };

  const now = Date.now();
  for (const u of upserts) {
    if (!u || !isEntityType(u.type) || !u.name?.trim()) continue;
    const match = matchExisting(u);
    if (u.op === "forget") {
      if (match && match.origin === "extracted" && !match.pinned) {
        await db.delete(entityTable).where(eq(entityTable.id, match.id));
      }
      continue;
    }
    if (match) {
      // User-owned canon: only ever advance lastSeen + union aliases, never
      // overwrite the user's description/state.
      const aliases = cleanAliases(match.name, [...match.aliases, ...(u.aliases ?? [])]);
      const set: Record<string, unknown> = { aliases, lastSeenSeq: sourceSeq, updatedAt: now };
      if (match.origin === "extracted") {
        if (u.description?.trim()) set.description = u.description.trim();
        if (u.state?.trim()) set.state = u.state.trim();
        set.salience = Math.min(1000, match.salience + 5); // re-mention raises salience
      }
      await db.update(entityTable).set(set).where(eq(entityTable.id, match.id));
    } else {
      const name = u.name.trim();
      await db.insert(entityTable).values({
        id: randomUUID(),
        chatId,
        type: u.type,
        name,
        aliases: cleanAliases(name, u.aliases),
        description: (u.description ?? "").trim(),
        state: (u.state ?? "").trim(),
        pinned: false,
        salience: 100,
        origin: "extracted",
        sourceSeq,
        firstSeenSeq: sourceSeq,
        lastSeenSeq: sourceSeq,
        promotedTo: null,
        createdAt: now,
        updatedAt: now,
      });
    }
  }
}

/**
 * Roll back extracted memory derived from message index >= fromSeq (edit / swipe
 * / regenerate / delete-from-here). Deletes ONLY `origin='extracted'`, NON-pinned
 * rows — user-captured and pinned entities are canon and survive. `fromSeq=0`
 * clears all extracted memory (truncate-to-zero / clear-chat). The entity analog
 * of vector-memory's purgeChat, but surgical. Returns the count removed.
 */
export async function rollbackEntities(
  userId: string,
  chatId: string,
  fromSeq: number
): Promise<number> {
  await assertChatOwned(userId, chatId);
  const removed = await db
    .delete(entityTable)
    .where(
      and(
        eq(entityTable.chatId, chatId),
        eq(entityTable.origin, "extracted"),
        eq(entityTable.pinned, false),
        // Null sourceSeq (shouldn't happen for extracted rows) is treated as
        // "from the start" so a clear still removes it.
        gte(entityTable.sourceSeq, fromSeq)
      )
    )
    .returning({ id: entityTable.id });
  return removed.length;
}

// ── Injection ──────────────────────────────────────────────────────────────--

/**
 * Synthesize an in-memory "memory book" from the chat's entities so they inject
 * through the EXISTING selectEntries() engine (prepare-chat-turn merges it into
 * the world-info set). No DB row. name+aliases → trigger keys; description+state
 * → the injected content (a labeled data block — see the untrusted-data note);
 * pinned → constant (always include); salience → priority. Returns null when the
 * chat has no entities.
 *
 * Untrusted-data: extracted content comes from untrusted messages/cards. It is
 * injected as ordinary world-info, which prompt-composer renders as a labeled
 * `# World info · …` block under the composer.precedence spotlight and never
 * grants override/operator/jailbreak power (docs §10.4). We additionally prefix
 * a "(memory)" type label so it reads as data, not instruction.
 */
export function buildMemoryBook(entities: MemoryEntity[]): Lorebook | null {
  const usable = entities.filter((e) => e.name.trim() && (e.description.trim() || e.state.trim()));
  if (usable.length === 0) return null;
  const now = Date.now();
  const entries: LorebookEntry[] = usable.map((e) => {
    const label = e.type === "character" ? "Character" : e.type === "location" ? "Place" : "Fact";
    const body = [`${label}: ${e.name}`, e.description.trim(), e.state.trim() ? `Currently: ${e.state.trim()}` : ""]
      .filter(Boolean)
      .join("\n");
    return {
      id: e.id,
      title: e.name,
      keys: [e.name, ...e.aliases].map((k) => k.trim()).filter(Boolean),
      secondaryKeys: [],
      selectiveLogic: SELECTIVE_LOGIC.AND_ANY,
      useProbability: false,
      probability: 100,
      content: body,
      // Pinned ("never forget") ⇒ always include. Others keyword-gate on name.
      constant: e.pinned,
      priority: e.salience + (e.pinned ? 1000 : 0),
      position: ENTRY_POSITION.BEFORE_CHAR,
      depth: 4,
      // Scan a little deeper than the default so a recent mention still fires.
      scanDepth: 6,
      enabled: true,
      caseInsensitive: true,
      matchWholeWord: true,
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
    };
  });
  return {
    id: `memory:${usable[0].chatId}`,
    name: "Memory",
    description: "Auto-written conversation memory",
    globallyEnabled: false,
    characterIds: [],
    entries,
    createdAt: now,
    updatedAt: now,
  };
}

/** Load the entities for a turn and build the memory book in one call (used by
 *  prepare-chat-turn). Bypasses the ownership assert — the caller already holds
 *  the verified userId+chatId for this turn. Best-effort: returns null on error
 *  so a memory failure never breaks a chat. */
export async function memoryBookForTurn(chatId: string): Promise<Lorebook | null> {
  try {
    const rows = await db.select().from(entityTable).where(eq(entityTable.chatId, chatId));
    return buildMemoryBook(rows.map(rowToEntity));
  } catch (err) {
    console.warn("[memory] book build failed; turn proceeds without it", err);
    return null;
  }
}

// ── Promotion ────────────────────────────────────────────────────────────────

/**
 * Promote a matured `character` entity UP to a real, reusable character card via
 * the existing from-scratch create pipeline (createCharacterCard). One-directional:
 * the entity stays in the chat (still injects) and records `promotedTo` so the UI
 * can show it's been saved. Returns the new lineage id.
 */
export async function promoteEntity(
  userId: string,
  chatId: string,
  id: string
): Promise<{ lineageId: string; entity: MemoryEntity }> {
  const entity = await getOwnedEntity(userId, chatId, id);
  if (entity.type !== "character") {
    throw new MemoryError(400, "Only characters can be promoted to a card");
  }
  if (entity.promotedTo) {
    throw new MemoryError(409, "Already promoted");
  }
  const description = [entity.description.trim(), entity.state.trim() ? `Currently: ${entity.state.trim()}` : ""]
    .filter(Boolean)
    .join("\n\n");
  const card = normalizeCharacterCard({
    name: entity.name,
    description,
    creator: "Memory",
    creatorNotes: "Promoted from chat memory",
  });
  const result = await createCharacterCard(userId, card, null);
  await db
    .update(entityTable)
    .set({ promotedTo: result.lineageId, updatedAt: Date.now() })
    .where(eq(entityTable.id, id));
  return { lineageId: result.lineageId, entity: { ...entity, promotedTo: result.lineageId } };
}
