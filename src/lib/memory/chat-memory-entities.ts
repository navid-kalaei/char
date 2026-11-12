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
import { z } from "zod";
// Relative + explicit /index (not "@/db"): also loaded by the strip-only script
// loader (scripts/ts-register.mjs), which honours neither the "@/" alias nor a
// bare directory import.
import { db, chatMemoryEntity as entityTable, chatSceneState as sceneTable } from "@/db/index";
import { isUniqueViolation } from "@/lib/db/errors";
import { newPublicId } from "@/lib/short-id";
import { readChatById } from "@/lib/chat/chats";
import { isPrivateChat } from "@/lib/chat/private-chat";
import { readEffectiveSettings } from "@/lib/settings/settings";
import {
  ENTRY_POSITION,
  SELECTIVE_LOGIC,
  type Lorebook,
  type LorebookEntry,
} from "@/lib/lorebooks/lorebook-types";
import { createCharacterCard } from "@/lib/characters/characters";
import { normalizeCharacterCard } from "@/lib/characters/character-card";
import { ENTITY_TYPES, type EntityType } from "@/lib/memory/entity-types";

// Circuit-breaker threshold (Concern 7) — single-sourced in the pure
// memory-maintenance module, which also owns the `extractionPaused` predicate the
// extractor, this module's `memoryView`, and the combined-pass gate all share.
// Re-exported here because callers have always imported it from this module.
export { EXTRACTION_FAILURE_BREAKER } from "@/lib/memory/memory-maintenance";
import { extractionPaused } from "@/lib/memory/memory-maintenance";

// ── Salience tuning (audit #8: named, not bare literals) ────────────────────
// Salience ranks entities for roster/injection priority. All local to this file.
/** Starting salience for a newly-captured entity (user- or extraction-origin). */
const SALIENCE_SEED = 100;
/** Ceiling so a frequently re-mentioned entity's salience can't grow unbounded. */
const SALIENCE_CAP = 1000;
/** Bump applied each time an existing entity is re-mentioned. */
const SALIENCE_INCREMENT = 5;
/** Priority boost for a pinned ("never forget") entity in the injection sort.
 *  Set to SALIENCE_CAP BY CONSTRUCTION so any pinned entity outranks any
 *  unpinned one (max unpinned priority is SALIENCE_CAP) — the numeric equality
 *  is intentional, not a coincidence. */
const PINNED_PRIORITY_BOOST = SALIENCE_CAP;
/** Max chars for a canon identity blob — a compact anchor, since the full card
 *  description already lives in the system prompt. CHARS, not tokens: only
 *  coincidentally equals SUMMARY_MAX_TOKENS — do NOT unify (different unit). */
const CANON_MAX_CHARS = 600;

// ── Memory-book entry shape (audit #10: named, not bare literals) ────────────
// How a memory entity is projected into a SillyTavern-style world-book entry.
/** Always-fire probability for a memory entry (we gate via keys/constant, not %). */
const MEMORY_BOOK_PROBABILITY = 100;
/** Injection depth — how many messages from the end the entry is inserted. */
const MEMORY_BOOK_DEPTH = 4;
/** Keyword scan depth — a little deeper than ST's default (which is DEPTH) so a
 *  recent mention still triggers the entry. */
const MEMORY_BOOK_SCAN_DEPTH = 6;

// The closed entity-type vocabulary. The SINGLE source for `isEntityType` (runtime
// guard), the `EntityType` union derived from it, the route `z.enum`s, the DERIVED
// prose shape hint in entity-extraction.ts (EXTRACTION_SHAPE_HINT), and the
// client-side MemoryEntitySchema in lib/validators.ts — so the prompt's `type`
// enum, the store, and the browser can never drift apart. It lives in a pure leaf
// module because this one imports the db and validators.ts is client-bundled;
// re-exported here so existing server-side import paths are unchanged.
export { ENTITY_TYPES, type EntityType } from "@/lib/memory/entity-types";
export function isEntityType(v: unknown): v is EntityType {
  return typeof v === "string" && (ENTITY_TYPES as readonly string[]).includes(v);
}

// ── Scene state (roadmap P2) ─────────────────────────────────────────────────
// The per-chat structured scene object — location / time / in-progress /
// `present` (who is physically in the scene) — maintained by the SAME extraction
// pass that writes the entity store and stored as append-only, seq-keyed
// snapshots in chat_scene_state (rollback = delete rows >= index, restoring the
// prior snapshot). Injected always-on at low depth by prompt-composer, where
// `present` drives the presence-conditional continuity reminder.

/** Field caps (chars / list length) — the single source both the zod contract
 *  below and the write-time clamp derive from, so they can't drift. They bound
 *  the composed scene block to ~250 tokens worst case by construction
 *  (SCENE_STATE_CAP in the composer is a backstop, not the working limit). */
export const SCENE_CAPS = {
  location: 300,
  time: 200,
  inProgress: 600,
  note: 600,
  presentCount: 20,
  presentName: 120,
} as const;

/** The JSONB contract for a chat_scene_state row. `note` is USER-only — the
 *  "(scene: …)" verb payload, carried verbatim and shown to the extractor next
 *  pass so it reconciles it into structured fields; the extractor itself never
 *  emits it. */
export const SceneStateSchema = z.object({
  location: z.string().max(SCENE_CAPS.location).optional(),
  time: z.string().max(SCENE_CAPS.time).optional(),
  inProgress: z.string().max(SCENE_CAPS.inProgress).optional(),
  present: z.array(z.string().max(SCENE_CAPS.presentName)).max(SCENE_CAPS.presentCount).default([]),
  note: z.string().max(SCENE_CAPS.note).optional(),
});
export type SceneState = z.infer<typeof SceneStateSchema>;

export interface SceneSnapshot {
  scene: SceneState;
  seq: number;
  origin: "extracted" | "user";
}

/** Clamp a scene to the caps instead of rejecting — model output may overrun a
 *  `.max` and a snapshot write must degrade, not throw mid-commit. */
function clampScene(s: SceneState): SceneState {
  const cut = (v: string | undefined, max: number) => {
    const t = (v ?? "").trim();
    if (!t) return undefined;
    return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
  };
  return {
    location: cut(s.location, SCENE_CAPS.location),
    time: cut(s.time, SCENE_CAPS.time),
    inProgress: cut(s.inProgress, SCENE_CAPS.inProgress),
    present: (s.present ?? [])
      .map((n) => (n ?? "").trim())
      .filter(Boolean)
      .slice(0, SCENE_CAPS.presentCount)
      .map((n) => (n.length > SCENE_CAPS.presentName ? n.slice(0, SCENE_CAPS.presentName) : n)),
    note: cut(s.note, SCENE_CAPS.note),
  };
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
  /** Humane short ref — the client-visible id (§10 A2). */
  ref: string;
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
    ref: r.shortId,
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

/** Ownership + "this chat may have server-side memory": a private chat's text is
 *  never derived into, or stored as, entities (private-encrypted-chats.md §5.3).
 *  Every WRITE path goes through this, so no caller can bypass the route check. */
async function assertMemoryChat(userId: string, chatId: string) {
  const chat = await assertChatOwned(userId, chatId);
  if (isPrivateChat(chat)) throw new MemoryError(409, "Memory isn't available in a private chat.");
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
  /** Current scene snapshot (roadmap P2) — null when none tracked yet. */
  scene: SceneState | null;
}
export async function memoryView(userId: string, chatId: string): Promise<MemoryView> {
  // assertChatOwned is the isolation chokepoint AND gives us the breaker counter
  // in one read; listEntities re-asserts (cheap) but keeps its own guard intact.
  const [chat, all, settings, sceneSnap] = await Promise.all([
    assertChatOwned(userId, chatId),
    listEntities(userId, chatId),
    readEffectiveSettings(userId),
    sceneForTurn(chatId), // ownership covered by assertChatOwned above
  ]);
  // A private chat has no memory tier: the normal empty shape with the tier
  // reported off, so the chat room renders instead of showing a load error.
  if (isPrivateChat(chat)) {
    return { cast: [], places: [], facts: [], autoExtractionPaused: false, memoryEnabled: false, scene: null };
  }
  return {
    cast: all.filter((e) => e.type === "character"),
    places: all.filter((e) => e.type === "location"),
    facts: all.filter((e) => e.type === "fact"),
    autoExtractionPaused: extractionPaused(chat.extractionFailures, settings),
    memoryEnabled: settings.memoryEnabled,
    scene: sceneSnap?.scene ?? null,
  };
}

async function getOwnedEntity(userId: string, chatId: string, id: string): Promise<MemoryEntity> {
  await assertMemoryChat(userId, chatId); // used only by edit / pin / delete / promote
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
  input: Omit<EntityUpsert, "op">
): Promise<MemoryEntity> {
  await assertMemoryChat(userId, chatId);
  const name = input.name.trim();
  if (!name) throw new MemoryError(400, "Name is required");
  const now = Date.now();
  const row = {
    id: randomUUID(),
    shortId: newPublicId(),
    chatId,
    type: input.type,
    name,
    aliases: cleanAliases(name, input.aliases),
    description: (input.description ?? "").trim(),
    state: (input.state ?? "").trim(),
    pinned: false,
    salience: SALIENCE_SEED,
    origin: "user" as const, // user-captured: survives derived-memory rollback
    sourceSeq: null,
    firstSeenSeq: null,
    lastSeenSeq: null,
    promotedTo: null,
    createdAt: now,
    updatedAt: now,
  };
  try {
    await db.insert(entityTable).values(row);
  } catch (err) {
    if (isUniqueViolation(err))
      throw new MemoryError(409, `An entity named "${name}" already exists in this chat`);
    throw err;
  }
  return rowToEntity(row);
}

/**
 * Resolve an entity's humane SHORT ref (the `[entityId]` segment of
 * `/api/chats/[id]/memory/[entityId]`) to its internal id.
 *
 * This table has no `user_id` — every row is scoped transitively through
 * `chat.user_id` — so ownership is asserted on the CHAT first and the lookup is
 * then narrowed to that chat. A ref belonging to someone else's chat therefore
 * cannot resolve here even if it exists, and an unknown ref answers the same
 * way: null (A10, no existence oracle).
 */
export async function resolveEntityRef(
  userId: string,
  chatId: string,
  ref: string,
): Promise<string | null> {
  await assertChatOwned(userId, chatId);
  const rows = await db
    .select({ id: entityTable.id })
    .from(entityTable)
    .where(and(eq(entityTable.chatId, chatId), eq(entityTable.shortId, ref)))
    .limit(1);
  return rows[0]?.id ?? null;
}

export async function editEntity(
  userId: string,
  chatId: string,
  id: string,
  patch: Partial<Omit<EntityUpsert, "op">>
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
  try {
    await db.update(entityTable).set(set).where(eq(entityTable.id, id));
  } catch (err) {
    if (isUniqueViolation(err))
      throw new MemoryError(409, `An entity named "${name}" already exists in this chat`);
    throw err;
  }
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
 * `forget` op only removes the SINGLE best-matched extracted, non-pinned row
 * (Concern 4b: never an arbitrary overlapping one, never pinned/user canon).
 */
export async function applyExtraction(
  userId: string,
  chatId: string,
  upserts: EntityUpsert[],
  sourceSeq: number
): Promise<void> {
  await assertMemoryChat(userId, chatId);
  if (upserts.length === 0) return;
  // Deterministic order (Concern 4b): the resolver below scores every overlapping
  // row and, crucially, breaks score ties by DB order — so it must be stable, not
  // whatever order Postgres returns. `createdAt, id` makes the oldest row win a tie.
  const existing = (
    await db
      .select()
      .from(entityTable)
      .where(eq(entityTable.chatId, chatId))
      .orderBy(asc(entityTable.createdAt), asc(entityTable.id))
  ).map(rowToEntity);

  const keyOf = (e: { name: string; aliases: string[] }) =>
    new Set([normName(e.name), ...e.aliases.map(normName)].filter(Boolean));
  // Best-match resolution (Concern 4b): the old matcher returned the FIRST existing
  // row sharing ANY normalized name/alias over an unordered select, so an upsert
  // whose alias overlapped two entities merged into a DB-arbitrary one (silently
  // collapsing two distinct entities) and a `forget` on a common alias deleted an
  // arbitrary overlapping row. Instead, score EVERY overlapping candidate and pick
  // the closest: an exact normalized-name equality outranks a name-appears-in-aliases
  // hit, which outranks raw alias-overlap count. Ties resolve by the deterministic
  // order above (oldest wins). Returns undefined when nothing overlaps — NO fuzzy
  // match is added (that would make mis-merge worse without this disambiguation;
  // see the roadmap's Concern 4b "Don't").
  const matchExisting = (u: EntityUpsert): MemoryEntity | undefined => {
    const uName = normName(u.name);
    const want = new Set([uName, ...(u.aliases ?? []).map(normName)].filter(Boolean));
    if (want.size === 0) return undefined;
    let best: MemoryEntity | undefined;
    let bestScore = 0;
    for (const e of existing) {
      const have = keyOf(e);
      let overlap = 0;
      for (const k of want) if (have.has(k)) overlap++;
      if (overlap === 0) continue;
      const exactName = uName && normName(e.name) === uName ? 1 : 0;
      const nameHit = uName && have.has(uName) ? 1 : 0;
      // Weighted so an exact name match always beats an alias-only overlap, and a
      // name-in-aliases hit beats a bare alias overlap, regardless of counts.
      const score = overlap + nameHit * 10 + exactName * 100;
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  };

  const now = Date.now();
  // Match-branch merge, shared by the normal path and the on-conflict fallback
  // below. User-owned canon: only ever advance lastSeen + union aliases, never
  // overwrite the user's description/state. Record the upsert's OWN name as an
  // alias too (Concern 4b): a variant name ("Annie" merging onto "Anna") must be
  // remembered, or a later bare "Annie" mention wouldn't match and would
  // duplicate — reconciliation has to be durable, not per-turn. cleanAliases
  // dedups against the canonical name, so an identical name is a no-op.
  const extend = async (match: MemoryEntity, u: EntityUpsert): Promise<void> => {
    const aliases = cleanAliases(match.name, [...match.aliases, ...(u.aliases ?? []), u.name]);
    const set: Record<string, unknown> = { aliases, lastSeenSeq: sourceSeq, updatedAt: now };
    if (match.origin === "extracted") {
      if (u.description?.trim()) set.description = u.description.trim();
      if (u.state?.trim()) set.state = u.state.trim();
      set.salience = Math.min(SALIENCE_CAP, match.salience + SALIENCE_INCREMENT); // re-mention raises salience
    }
    await db.update(entityTable).set(set).where(eq(entityTable.id, match.id));
  };
  for (const u of upserts) {
    if (!u || !isEntityType(u.type) || !u.name?.trim()) continue;
    const match = matchExisting(u);
    if (u.op === "forget") {
      // Forget safety (Concern 4b): `match` is the BEST-scored overlapping row, so a
      // `forget` on a common alias ("mom", "the doctor") can only ever target the
      // closest entity — not an arbitrary DB-order sibling. The origin/pinned guard
      // then keeps it from ever deleting user-captured or pinned canon.
      if (match && match.origin === "extracted" && !match.pinned) {
        await db.delete(entityTable).where(eq(entityTable.id, match.id));
      }
      continue;
    }
    if (match) {
      await extend(match, u);
    } else {
      const name = u.name.trim();
      const inserted = await db
        .insert(entityTable)
        .values({
          id: randomUUID(),
          shortId: newPublicId(),
          chatId,
          type: u.type,
          name,
          aliases: cleanAliases(name, u.aliases),
          description: (u.description ?? "").trim(),
          state: (u.state ?? "").trim(),
          pinned: false,
          salience: SALIENCE_SEED,
          origin: "extracted",
          sourceSeq,
          firstSeenSeq: sourceSeq,
          lastSeenSeq: sourceSeq,
          promotedTo: null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: [entityTable.chatId, entityTable.name] })
        .returning({ id: entityTable.id });
      if (inserted.length === 0) {
        // Unique-index backstop (fragility sweep 2026-07-19 #9): a concurrent
        // writer inserted this exact name between our roster read and this
        // insert (or the same batch carried the name twice). Merge into that
        // row instead of dying on the violation.
        const rows = await db
          .select()
          .from(entityTable)
          .where(and(eq(entityTable.chatId, chatId), eq(entityTable.name, name)))
          .limit(1);
        const winner = rows[0];
        if (winner) await extend(rowToEntity(winner), u);
      }
    }
  }
}

/** The character's built-in canon, read off its card for the one-time seed. */
export interface CanonSeed {
  name: string;
  description?: string;
  personality?: string;
  scenario?: string;
}

/** Cap a canon blob so a verbose card can't dominate the injection/roster budget.
 *  The full card description already lives in the system prompt; the memory entity
 *  only needs a compact identity anchor. */
function clampCanon(s: string | undefined, max = CANON_MAX_CHARS): string {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

/**
 * One-time, deterministic seed of a character's built-in canon into a chat's entity
 * store at creation (roadmap "Smaller gaps": *built-in canon is never extracted*).
 * The card's personality/scenario are metadata the live extractor never sees, so a
 * long RP would emit a DUPLICATE of the protagonist instead of extending it. We
 * write the protagonist as a single `character` row from the card — name +
 * personality/description as the identity, scenario as the opening `state` — so it's
 * in the extractor's roster from turn 0 (the model EXTENDS it, no twin) and injects
 * by name. NO model call: side-cast/places buried in scenario prose are left to
 * normal extraction (see the deterministic-vs-LLM decision in the roadmap).
 *
 * `origin:"extracted"` with `sourceSeq=0` (not `user`): it behaves like an ordinary
 * turn-0 extracted anchor, so extraction can still evolve the protagonist's
 * state/description as the story moves, and it survives mid-chat edits (0 < any edit
 * boundary) while a full truncate-to-zero clears it like any derived memory.
 *
 * Idempotent — a no-op once a row with the protagonist's normalized name/alias
 * already exists (seeded or extracted), so it is safe to call on every get-or-create.
 * Best-effort: never throws; a seed failure can't break chat creation. Returns the
 * seeded entity, or null when it was skipped.
 */
export async function seedCanonEntities(
  userId: string,
  chatId: string,
  canon: CanonSeed
): Promise<MemoryEntity | null> {
  try {
    if (isPrivateChat(await assertChatOwned(userId, chatId))) return null;
    const name = (canon.name ?? "").trim();
    const key = normName(name);
    if (!name || !key) return null;

    const existing = await db
      .select({ name: entityTable.name, aliases: entityTable.aliases })
      .from(entityTable)
      .where(eq(entityTable.chatId, chatId));
    // Already seeded, or the protagonist already surfaced via extraction → nothing
    // to do. Match on the same normalized name/alias key space the resolver uses.
    const taken = existing.some((e) =>
      new Set([normName(e.name), ...e.aliases.map(normName)]).has(key)
    );
    if (taken) return null;

    const description = clampCanon(canon.personality || canon.description);
    const state = clampCanon(canon.scenario);
    const now = Date.now();
    const row = {
      id: randomUUID(),
      shortId: newPublicId(),
      chatId,
      type: "character" as const,
      name,
      aliases: [] as string[],
      description,
      state,
      pinned: false,
      salience: SALIENCE_SEED,
      // Turn-0 extracted anchor: dedups the roster AND stays evolvable by extraction.
      origin: "extracted" as const,
      sourceSeq: 0,
      firstSeenSeq: 0,
      lastSeenSeq: 0,
      promotedTo: null,
      createdAt: now,
      updatedAt: now,
    };
    // Seed races (two creates of the same chat) are idempotent skips — the
    // unique index refuses the twin and DO NOTHING keeps the seed best-effort.
    await db
      .insert(entityTable)
      .values(row)
      .onConflictDoNothing({ target: [entityTable.chatId, entityTable.name] });
    return rowToEntity(row);
  } catch (err) {
    console.warn("[memory] canon seed failed; chat proceeds without it", err);
    return null;
  }
}

/**
 * Roll back derived memory from message index >= fromSeq (edit / swipe /
 * regenerate / delete-from-here). ENTITIES: deletes only `origin='extracted'`,
 * NON-pinned rows — user-captured and pinned entities are canon and survive.
 * SCENE snapshots: deletes rows of ALL origins — a scene is positional (an
 * override at seq 40 is meaningless after truncating to 20), and deleting the
 * tail instantly restores the prior snapshot. `fromSeq=0` clears everything
 * derived (truncate-to-zero / clear-chat). Returns the entity count removed.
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
  await db
    .delete(sceneTable)
    .where(and(eq(sceneTable.chatId, chatId), gte(sceneTable.seq, fromSeq)));
  return removed.length;
}

// ── Scene state reads/writes ─────────────────────────────────────────────────

/** Latest snapshot for a chat, no ownership check (internal). Corrupt JSONB →
 *  null (log, never throw) so a bad row degrades to "no scene". */
async function currentSceneRow(chatId: string): Promise<SceneSnapshot | null> {
  const rows = await db
    .select()
    .from(sceneTable)
    .where(eq(sceneTable.chatId, chatId))
    // Latest write wins a same-seq tie (extraction commit vs. user override).
    .orderBy(desc(sceneTable.seq), desc(sceneTable.createdAt), desc(sceneTable.id))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const parsed = SceneStateSchema.safeParse(row.scene);
  if (!parsed.success) {
    console.warn("[memory] corrupt scene snapshot ignored", { chatId, id: row.id });
    return null;
  }
  return {
    scene: parsed.data,
    seq: row.seq,
    origin: row.origin === "user" ? "user" : "extracted",
  };
}

/** The current scene for an owned chat (Memory drawer / scene PATCH route). */
export async function readCurrentScene(
  userId: string,
  chatId: string
): Promise<SceneSnapshot | null> {
  await assertChatOwned(userId, chatId);
  return currentSceneRow(chatId);
}

/** memoryBookForTurn's twin for the composer: ownership pre-verified by the
 *  caller (prepare-chat-turn holds the turn's userId+chatId). Best-effort —
 *  returns null on any error so a scene failure never breaks a chat. */
export async function sceneForTurn(chatId: string): Promise<SceneSnapshot | null> {
  try {
    return await currentSceneRow(chatId);
  } catch (err) {
    console.warn("[memory] scene load failed; turn proceeds without it", err);
    return null;
  }
}

/** Append a scene snapshot — the ONE write chokepoint (extraction commit, the
 *  drawer's PATCH, the "(scene: …)" verb). Clamps to the caps, never throws on
 *  an oversized field. `seq`: extraction passes chunkEnd-1; user overrides pass
 *  the current message count. */
export async function appendSceneSnapshot(
  userId: string,
  chatId: string,
  scene: SceneState,
  seq: number,
  origin: "extracted" | "user"
): Promise<SceneState> {
  await assertMemoryChat(userId, chatId);
  const clamped = clampScene(scene);
  await db.insert(sceneTable).values({
    id: randomUUID(),
    chatId,
    seq,
    origin,
    scene: clamped,
    createdAt: Date.now(),
  });
  return clamped;
}

/**
 * Presence gate predicate (roadmap P2 / design doc §5 Layer 2). FAIL OPEN: with
 * no scene, or a scene whose `present` list is empty, the character counts as
 * present — the absence directive only ever fires on positive evidence. Matching
 * uses the same coreference key as entity dedup (normName), name-only: the bound
 * character's card name is what the extractor sees in transcript labels, so it
 * is what the model emits in `present`.
 */
export function characterPresentInScene(
  scene: SceneState | null | undefined,
  charName: string
): boolean {
  if (!scene || scene.present.length === 0) return true;
  const key = normName(charName);
  if (!key) return true;
  return scene.present.some((n) => normName(n) === key);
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
  const firstUsable = usable[0];
  if (!firstUsable) return null;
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
      probability: MEMORY_BOOK_PROBABILITY,
      content: body,
      // Pinned ("never forget") ⇒ always include. Others keyword-gate on name.
      constant: e.pinned,
      priority: e.salience + (e.pinned ? PINNED_PRIORITY_BOOST : 0),
      position: ENTRY_POSITION.BEFORE_CHAR,
      depth: MEMORY_BOOK_DEPTH,
      scanDepth: MEMORY_BOOK_SCAN_DEPTH,
      enabled: true,
      caseInsensitive: true,
      matchWholeWord: true,
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
    };
  });
  return {
    id: `memory:${firstUsable.chatId}`,
    name: "Memory",
    description: "Auto-written conversation memory",
    globallyEnabled: false,
    characterRefs: [],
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
