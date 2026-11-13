import { randomUUID } from "crypto";
import { REPLY_TOKENS_CEILING } from "@/lib/prompts/context-budget";
import { and, asc, eq, gte, inArray, max, ne, notExists, sql } from "drizzle-orm";
import { newPublicId, type ResolvedRef } from "@/lib/short-id";
import { lineageRefsById } from "@/lib/characters/character-store";
// Relative + explicit /index (not "@/db"): this module is also loaded by the
// strip-only script loader (scripts/ts-register.mjs), which honours neither the
// "@/" alias nor a bare directory import. Tables are aliased with a `Table`
// suffix to avoid colliding with the pervasive local `chat` variable.
import {
  db,
  chat as chatTable,
  chatMessage as chatMessageTable,
  messageSwipe as messageSwipeTable,
  chatActive as chatActiveTable,
  chatDeleted as chatDeletedTable,
  chatArchive as chatArchiveTable,
  characterLineage,
  generatedImage,
  imageRenderTask,
  vectorMemory,
  type ImageRenderTaskStatus,
} from "@/db/index";
import { readArchivedChatIds, removeFromArchive } from "@/lib/chat/chat-archive";
import { messageSnippet } from "@/lib/chat/chat-snippet";
import {
  assertCiphertextFor,
  isPrivateChat,
  NOTE_TEXT,
  PlaintextRefused,
  TITLE_TEXT,
  PRIVATE_CHAT_CEILING,
  privateChatsEnabled,
  type PrivateChatSeed,
  type PrivateMessage,
} from "@/lib/chat/private-chat";
import { WrappedKeySchema } from "@/lib/private-chat/user-crypto-schema";
import { errForLog } from "@/lib/sentry-scrub";
import { reportError } from "@/lib/report-error";
import { CHAT_TITLE_MAX } from "@/lib/community/validators";
import { markChatDeleted, readDeletedChatIds } from "@/lib/chat/chat-trash";
// Safe direction-wise: published-chats.ts deliberately reads chat rows via the
// db handle, never via this module, so the pair stays acyclic.
import { tombstonePublishedChatBySource } from "@/lib/community/published-chats";
// Cross-process per-key serialization for every read-modify-write below: each
// mutator opens ONE db.transaction, takes the per-key advisory lock at the top,
// then reads + writes inside it (see withChatTx). Lock + read + write are atomic
// across all instances.
import { POINTERS_KEY, lockKey, withChatTx, type Tx } from "@/lib/chat/chat-locks";
// Throttled denormalized-stats refresh, scheduled after each write. NOTE: a
// deliberate runtime-safe import cycle — chat-stats imports listAllChatsForExport
// from here, and neither binding is used at module-eval time.
import { scheduleStatsRefresh } from "@/lib/chat/chat-stats";
import type { StoredRole } from "@/lib/inference/message-roles";
import { assertNotHeld, LegalHoldError } from "@/lib/community/legal-hold";
import { privateChatsEntitled } from "@/lib/privacy/entitlement";

export interface ChatMessage {
  /**
   * Stable per-message id (uuid), assigned once when the message is first
   * created and preserved across edits/swipes. Lets observability tie a
   * generation row (usage_event.message_id) to the exact message it produced,
   * which is what makes per-message token/latency export possible. Absent on
   * messages written before message-ids shipped — those simply carry no
   * generation metrics in the export.
   */
  id?: string;
  role: StoredRole;
  content: string;
  at: number;
  /**
   * ST-style response swipes: every alternative version of this message,
   * including the active one. Invariant: when present, `content` always equals
   * `swipes[swipe_id]` — so every consumer of `content` (prompt composition,
   * summarisation, vector indexing, previews) sees only the ACTIVE swipe.
   * Absent on ordinary single-version messages (all pre-swipe chats).
   */
  swipes?: string[];
  /** Index of the active swipe within `swipes`. */
  swipe_id?: number;
  /**
   * Excluded from the prompt (ST's "hide message" / is_system flag): the
   * message stays visible in the chat UI (greyed out) but is invisible to the
   * model — skipped by prompt composition, summarisation, lorebook matching,
   * and vector indexing. Absent on ordinary visible messages.
   */
  hidden?: boolean;
}

/**
 * The assembled chat — the row plus its messages. **INTERNAL.** It carries the
 * uuid `id`, which is the advisory-lock key (`mutateChat`), the billing dedup
 * key, four CASCADE foreign keys and eight no-FK soft references. Nothing that
 * crosses to a client may be this type: project it through `chatToWire` first,
 * which is the boundary where the id becomes the humane ref (§10 A2).
 *
 * Three levels, deliberately distinct names: `ChatRow` (the drizzle row),
 * `ChatSession` (this — row + messages, server-side), `ChatWire` (the client
 * projection).
 */
export interface ChatSession {
  id: string;
  /** Humane URL ref (short-id.ts) — the ONLY form /chat URLs accept. NOT NULL in
   *  the column and set by every store read and every fresh shell; required here
   *  so the wire projection can never be handed a chat it cannot address. */
  shortId: string;
  /** The PINNED snapshot this chat composes against (immutable cardId). Editing
   *  the character never disturbs a running chat — it stays on this snapshot. */
  characterId: string;
  /** Which character (identity), stable across edits. Groups the character's
   *  chats and drives "use latest". NOT NULL since migration 0061 — every
   *  creation path requires one, and the pre-lineage legacy rows are gone. */
  lineageId: string;
  title: string;
  messages: ChatMessage[];
  summary: string;
  summarisedThrough: number;
  /** Messages with index < this have been embedded into the vector store. */
  vectorIndexedThrough: number;
  /** Messages with index < this have been through the dynamic-entity extraction
   *  pass (chat_memory_entity). Mirrors summarisedThrough; rewound on
   *  edit/swipe/truncate so stale entities can be rolled back. */
  extractedThrough: number;
  /**
   * Circuit-breaker (memory-extraction Concern 7): count of CONSECUTIVE extractor
   * failures on this chat (a refusal/truncation/drift outcome or a hard error).
   * Reset to 0 on any committed success/empty turn and on any pointer rewind. At
   * `EXTRACTION_FAILURE_BREAKER` (memory-maintenance.ts) the per-turn auto pass
   * stops running so a persistently-failing chat can't keep burning tokens.
   */
  extractionFailures: number;
  createdAt: number;
  updatedAt: number;
  /**
   * Optimistic-concurrency version of the metadata row (item #15). Bumped on every
   * writeChatMeta and CAS-checked against the value read this cycle, so a metadata
   * write can't blind-clobber a concurrent one. Under the per-chat advisory lock
   * this never conflicts; it's the durable backstop. A brand-new shell starts at 0.
   */
  version: number;
  /**
   * Whether this chat is archived (hidden from history list + rail). Populated
   * by the listing helpers from the archive registry; reads of a single chat
   * via readChatById default this to false since the chat file itself carries
   * no archive state.
   */
  archived: boolean;
  /**
   * Per-chat author's note (ST parity: the note lives with the chat). "" means
   * unset — prompt composition then falls back to the user's default note from
   * app settings. Position/depth/role always come from settings.
   */
  authorsNote: string;
  /** Per-chat reply-length override (visible tokens); null = inherit the user
   *  default, 0 = model max. See resolveReplyCap. */
  replyTokensOverride: number | null;
  /**
   * SHA-256 of the SillyTavern .jsonl this chat was imported from; null for a chat
   * created natively. So: non-null ⟺ "this chat was imported", which is what the
   * memory-backfill affordance keys off (its history was deliberately left
   * unprocessed — see createImportedChat).
   */
  sourceHash: string | null;
  /** Private (zero-access) chat. Set once at creation, never flipped. Read it
   *  through `isPrivateChat()` (private-chat.ts), not directly. */
  private: boolean;
  /** A private chat's data key, wrapped by the user's master key in the
   *  browser (an `enc:v2:` envelope the server cannot open). Written once at
   *  creation, never updated; null on every normal chat. It crosses the wire —
   *  the browser needs it to open the chat. */
  wrappedDek: string | null;
}

/**
 * The CLIENT projection of a chat (§10 A2): one `id`, and it is the humane
 * short ref. The uuid never crosses — it is an internal key (advisory locks,
 * four CASCADE FKs, the billing dedup key), and a client that held one could do
 * nothing with it: every route, page and URL addresses a chat by its ref.
 *
 * Same split the studio already runs (`StudioSessionRow` vs the wire schema).
 * Anything returning chats from a route projects through `chatToWire`.
 */
export type ChatWire = Omit<ChatSession, "id" | "shortId"> & { id: string };

/** The one place a chat's internal id is dropped for the wire. */
export function chatToWire(chat: ChatSession): ChatWire {
  const { id: _uuid, shortId, ...rest } = chat;
  return { ...rest, id: shortId };
}

// All chat storage is per-user in Postgres, fully relational:
//   chat          — session metadata in real columns (no JSONB)
//   chat_message  — one row per turn, ordered by seq (FK ON DELETE CASCADE)
//   message_swipe — alternate generations of a message, by idx (FK CASCADE)
//   chat_active   — the per-character active-chat pointer
// A user only ever passes their own id (from the verified session), scoped by
// WHERE user_id, so one user's chats are unreachable from another's.
//
// The chat tree (chat / chat_message / message_swipe / chat_active, with FK
// CASCADE and the UNIQUE(chat_id, seq) constraint) is owned by drizzle
// migrations (migrations/0000_baseline.sql); the tables are guaranteed to exist
// by the boot-time migrator. Every read-modify-write mutator opens ONE advisory-
// locked transaction (withChatTx), reads its base inside it (readChatByIdWith(tx)),
// and writes through the same tx via persistChatTx / commitMessageChange (which call
// writeChatMeta/replaceMessages/insertMessageRow/updateMessageRow) — so lock + read
// + write are atomic across replicas (item #15). All use the Drizzle query builder.
// refreshUserChatStats runs raw SQL via db.execute (Better-Auth-owned `user` table).

// Read-row types derive from the schema — no hand-maintained interfaces.
type ChatRow = typeof chatTable.$inferSelect;
type MessageRow = typeof chatMessageTable.$inferSelect;
type SwipeRow = typeof messageSwipeTable.$inferSelect;

function rowToChat(r: ChatRow): ChatSession {
  return {
    id: r.id,
    shortId: r.shortId,
    characterId: r.characterId,
    lineageId: r.lineageId,
    title: r.title,
    messages: [],
    summary: r.summary,
    summarisedThrough: r.summarisedThrough,
    vectorIndexedThrough: r.vectorIndexedThrough,
    extractedThrough: r.extractedThrough,
    extractionFailures: r.extractionFailures,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    version: r.version,
    archived: false,
    authorsNote: r.authorsNote,
    replyTokensOverride: r.replyTokensOverride,
    sourceHash: r.sourceHash,
    private: r.private,
    wrappedDek: r.wrappedDek,
  };
}

/** message id -> its swipe contents in idx order. swipeRows must be ORDER BY idx. */
function groupSwipes(swipeRows: SwipeRow[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const s of swipeRows) {
    const list = out.get(s.messageId) ?? [];
    list.push(s.content);
    out.set(s.messageId, list);
  }
  return out;
}

function toMessage(m: MessageRow, swipesByMsg: Map<string, string[]>): ChatMessage {
  const swipes = swipesByMsg.get(m.id);
  return {
    id: m.id,
    role: m.role as ChatMessage["role"],
    content: m.content,
    at: m.at,
    ...(m.hidden ? { hidden: true } : {}),
    ...(swipes && swipes.length ? { swipes, swipe_id: m.swipeId ?? 0 } : {}),
  };
}

// Swipe columns the read paths project (idx order is applied by the caller).
const swipeReadCols = {
  messageId: messageSwipeTable.messageId,
  idx: messageSwipeTable.idx,
  content: messageSwipeTable.content,
};

/**
 * Resolve a /chat/[id]/[chatId] URL ref — the humane short id, the ONLY form
 * URLs accept — to the caller's OWN chat. Scoped by userId (fragility rule 6):
 * someone else's ref resolves to null exactly like a nonexistent one.
 */
export async function resolveChatRef(
  userId: string,
  ref: string,
): Promise<(ResolvedRef & { lineageId: string; private: boolean }) | null> {
  const rows = await db
    // `lineageId` rides along so a caller can tell "this chat lives under a
    // DIFFERENT character" from "no such chat" without a second read — the
    // /chats/<parent>/<leaf> page needs exactly that to 308 a wrong-but-valid
    // parent segment to canonical (§12 / §15.7) instead of dead-ending.
    // `private` rides along too: every sink route resolves its chat here first,
    // so the privacy check costs no extra read.
    .select({
      id: chatTable.id,
      shortId: chatTable.shortId,
      lineageId: chatTable.lineageId,
      private: chatTable.private,
    })
    .from(chatTable)
    .where(
      and(eq(chatTable.userId, userId), eq(chatTable.shortId, ref)),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** All of a user's chats (raw, unfiltered), messages + swipes assembled in batches. */
async function listChatRows(userId: string): Promise<ChatSession[]> {
  const rows = await db.select().from(chatTable).where(eq(chatTable.userId, userId));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const msgs = await db
    .select()
    .from(chatMessageTable)
    .where(inArray(chatMessageTable.chatId, ids))
    .orderBy(asc(chatMessageTable.chatId), asc(chatMessageTable.seq));
  const msgIds = msgs.map((m) => m.id);
  const swipeRows = msgIds.length
    ? await db
        .select(swipeReadCols)
        .from(messageSwipeTable)
        .where(inArray(messageSwipeTable.messageId, msgIds))
        .orderBy(asc(messageSwipeTable.messageId), asc(messageSwipeTable.idx))
    : [];
  const swipesByMsg = groupSwipes(swipeRows);
  const byChat = new Map<string, ChatMessage[]>();
  for (const m of msgs) {
    const list = byChat.get(m.chatId) ?? [];
    list.push(toMessage(m, swipesByMsg));
    byChat.set(m.chatId, list);
  }
  return rows.map((r) => {
    const chat = rowToChat(r);
    chat.messages = byChat.get(r.id) ?? [];
    return chat;
  });
}

/**
 * Timestamp used to order chats: the last message's time, or createdAt for a
 * chat with no messages. Deliberately NOT updatedAt — summarising or renaming a
 * chat bumps updatedAt but is not conversation activity, so using updatedAt
 * would reshuffle the history list on background writes.
 */
export function lastActivityAt(chat: ChatSession): number {
  const last = chat.messages[chat.messages.length - 1];
  return last?.at ?? chat.createdAt;
}

function byRecentActivity(a: ChatSession, b: ChatSession): number {
  const delta = lastActivityAt(b) - lastActivityAt(a);
  if (delta !== 0) return delta;
  // Deterministic tiebreaks so equal-activity chats never reshuffle between reads.
  if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function assertSafeId(id: string): string {
  if (!id || id.includes("/") || id.includes("\\") || id.includes("..")) {
    throw new Error("Invalid chat id");
  }
  return id;
}

// Active-chat pointer ops (chat_active table). The create-race for getOrCreate /
// startNewChat is serialized by withChatTx(POINTERS_KEY); these are the
// individual row reads/writes underneath.
// NOTE: chat_active.character_id holds a LINEAGE id (the active chat is per
// character-identity, not per snapshot, so it survives edits). Params named
// `lineageId` for clarity.
// The pointer ops take an `exec` (a transaction handle or the base `db`): the
// get-or-create / start-new / set-active / delete races run them INSIDE the
// POINTERS-key advisory-locked transaction (pass `tx`); the lock-free single read
// (getActiveChatId) uses the default `db`.
type Executor = Tx | typeof db;

async function readActivePointer(userId: string, lineageId: string, exec: Executor = db): Promise<string | null> {
  const rows = await exec
    .select({ chatId: chatActiveTable.chatId })
    .from(chatActiveTable)
    .where(and(eq(chatActiveTable.userId, userId), eq(chatActiveTable.characterId, lineageId)))
    .limit(1);
  return rows[0]?.chatId ?? null;
}

async function setActivePointer(userId: string, lineageId: string, chatId: string, exec: Executor = db): Promise<void> {
  await exec
    .insert(chatActiveTable)
    .values({ userId, characterId: lineageId, chatId })
    .onConflictDoUpdate({
      target: [chatActiveTable.userId, chatActiveTable.characterId],
      set: { chatId },
    });
}

async function clearActivePointer(userId: string, lineageId: string, exec: Executor = db): Promise<void> {
  await exec
    .delete(chatActiveTable)
    .where(and(eq(chatActiveTable.userId, userId), eq(chatActiveTable.characterId, lineageId)));
}

/** A fresh chat shell pinned to `characterId` (the current snapshot cardId) and
 *  grouped under `lineageId` (the character identity). */
function newChatShell(
  characterId: string,
  lineageId: string,
  isPrivate = false,
  wrappedDek: string | null = null,
): ChatSession {
  const now = Date.now();
  return {
    id: randomUUID(),
    shortId: newPublicId(),
    characterId,
    lineageId,
    title: "",
    messages: [],
    summary: "",
    summarisedThrough: 0,
    vectorIndexedThrough: 0,
    extractedThrough: 0,
    extractionFailures: 0,
    createdAt: now,
    updatedAt: now,
    version: 0,
    archived: false,
    authorsNote: "",
    replyTokensOverride: null,
    sourceHash: null, // natively created — only an import sets this
    private: isPrivate,
    wrappedDek,
  };
}

/** A chat's title until the user names it: its first user message as prose
 *  (markers stripped, cut on a word), sized to what a user-typed title may be
 *  (the publish field's cap, which prefills from it). Rows and chips truncate
 *  it in CSS to their own width (VT-097: "*I push … the rain of…" cut at 57). */
function deriveTitle(chat: ChatSession): string {
  if (chat.title.trim()) return chat.title;
  const firstUser = chat.messages.find((m) => m.role === "user");
  return messageSnippet(firstUser?.content, CHAT_TITLE_MAX - 1) || "New chat";
}

// ── Message-row helpers (targeted ops) ──────────────────────────────────────
// `Tx` (the Drizzle transaction handle) is imported from chat-locks; every write
// below runs inside the withChatTx advisory-locked transaction.

/** Write a message's swipe rows (caller has cleared any existing ones). */
async function insertSwipes(tx: Tx, messageId: string, swipes: string[]): Promise<void> {
  if (!swipes.length) return;
  await tx
    .insert(messageSwipeTable)
    .values(swipes.map((content, idx) => ({ messageId, idx, content })));
}

async function insertMessageRow(
  tx: Tx,
  chatId: string,
  seq: number,
  m: ChatMessage
): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- message id is assigned upstream (appendMessage/compose) before any row write
  const id = m.id!;
  await tx.insert(chatMessageTable).values({
    id,
    chatId,
    seq,
    role: m.role,
    content: m.content,
    at: m.at,
    hidden: m.hidden ?? false,
    swipeId: m.swipes ? m.swipe_id ?? 0 : null,
  });
  if (m.swipes && m.swipes.length) await insertSwipes(tx, id, m.swipes);
}

/** Update one message row + re-sync its (few) swipe rows, by id. */
async function updateMessageRow(tx: Tx, chatId: string, m: ChatMessage): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- an existing row is being updated by its id, which is always present on persisted messages
  const id = m.id!;
  await tx
    .update(chatMessageTable)
    .set({ content: m.content, hidden: m.hidden ?? false, swipeId: m.swipes ? m.swipe_id ?? 0 : null })
    .where(and(eq(chatMessageTable.id, id), eq(chatMessageTable.chatId, chatId)));
  await tx.delete(messageSwipeTable).where(eq(messageSwipeTable.messageId, id));
  if (m.swipes && m.swipes.length) await insertSwipes(tx, id, m.swipes);
}

/** Raised when writeChatMeta's version CAS fails — i.e. the metadata row moved
 *  since it was read this cycle. Under the per-chat advisory lock (withChatTx)
 *  this is unreachable; it's the durable backstop against a writer that skipped
 *  the lock, so "no blind clobber" holds structurally. */
class ChatMetaConflict extends Error {
  constructor() {
    super("Chat was modified concurrently. Reload and try again.");
    this.name = "ChatMetaConflict";
  }
}

/**
 * Upsert the chat METADATA row (its messages live in chat_message) with an
 * optimistic-concurrency CAS on `version`. A brand-new chat INSERTs at version 0.
 * An existing chat is UPDATEd only when its stored `version` still equals the one
 * we read (`chat.version`), bumping it by one; if the row moved underneath us the
 * DO UPDATE's WHERE filters it out, nothing is written, and we throw
 * ChatMetaConflict rather than silently clobber. Returns the row's NEW stored
 * version (0 on a fresh INSERT, prior+1 on UPDATE) so the caller can reflect it in
 * the returned session (see persistChatTx / commitMessageChange).
 */
async function writeChatMeta(tx: Tx, userId: string, chat: ChatSession): Promise<number> {
  const rows = await tx
    .insert(chatTable)
    .values({
      id: chat.id,
      // The shell's alias when it carries one (so the API response's shortId is
      // the one persisted); minted fresh otherwise. Either way it only lands on
      // a genuine INSERT — the DO UPDATE set list below deliberately omits it,
      // so a chat's short URL never moves.
      shortId: chat.shortId,
      userId,
      characterId: chat.characterId,
      lineageId: chat.lineageId,
      title: chat.title,
      summary: chat.summary,
      summarisedThrough: chat.summarisedThrough,
      vectorIndexedThrough: chat.vectorIndexedThrough,
      extractedThrough: chat.extractedThrough,
      extractionFailures: chat.extractionFailures,
      authorsNote: chat.authorsNote,
      replyTokensOverride: chat.replyTokensOverride,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      version: 0,
      // INSERT only — deliberately absent from the DO UPDATE `set:` below, so
      // no chat write can ever flip a chat's privacy or swap its data key.
      private: chat.private,
      wrappedDek: chat.wrappedDek,
    })
    .onConflictDoUpdate({
      target: chatTable.id,
      set: {
        characterId: chat.characterId,
        lineageId: chat.lineageId,
        title: chat.title,
        summary: chat.summary,
        summarisedThrough: chat.summarisedThrough,
        vectorIndexedThrough: chat.vectorIndexedThrough,
        extractedThrough: chat.extractedThrough,
        extractionFailures: chat.extractionFailures,
        authorsNote: chat.authorsNote,
        replyTokensOverride: chat.replyTokensOverride,
        updatedAt: chat.updatedAt,
        version: sql`${chatTable.version} + 1`,
      },
      // CAS: only overwrite if the row hasn't moved since we read it. On a fresh
      // INSERT there's no conflict and this is irrelevant.
      setWhere: eq(chatTable.version, chat.version),
    })
    .returning({ version: chatTable.version });
  // No row came back ⇒ the ON CONFLICT fired but the CAS WHERE was false (someone
  // wrote between our read and this write — impossible under the advisory lock).
  const row = rows[0];
  if (!row) throw new ChatMetaConflict();
  return row.version;
}

/** Replace ALL of a chat's message rows (only the whole-session write path). */
async function replaceMessages(
  tx: Tx,
  chatId: string,
  messages: ChatMessage[]
): Promise<void> {
  // CASCADE drops the message_swipe rows with the messages.
  await tx.delete(chatMessageTable).where(eq(chatMessageTable.chatId, chatId));
  for (const [i, message] of messages.entries()) {
    await insertMessageRow(tx, chatId, i, message);
  }
}

/**
 * Whole-session persist (metadata + replace-all messages). Runs inside the
 * caller's advisory-locked transaction `tx` (never opens its own). Used for
 * new-chat creation/seeding. Message MUTATIONS below don't use this — they write
 * only the row(s) they touch (see commitMessageChange), so editing or appending is
 * O(1), not O(messages). `syncMessages:false` writes metadata only. Callers
 * schedule the stats refresh AFTER the transaction commits.
 */
async function persistChatTx(
  tx: Tx,
  userId: string,
  chat: ChatSession,
  opts: { syncMessages?: boolean } = {}
): Promise<ChatSession> {
  assertSafeId(chat.id);
  const syncMessages = opts.syncMessages ?? true;
  const messages = chat.messages.map((m) => (m.id ? m : { ...m, id: randomUUID() }));
  const next: ChatSession = { ...chat, messages, updatedAt: Date.now() };
  const version = await writeChatMeta(tx, userId, next);
  if (syncMessages) await replaceMessages(tx, next.id, messages);
  return { ...next, version };
}

/**
 * Apply a targeted message-row change + refresh the chat metadata, in the caller's
 * advisory-locked transaction `tx`. `write` does the one INSERT/UPDATE/DELETE for
 * the affected row(s); the metadata row is bumped in the same transaction. The
 * caller has already mutated `chat` in memory, so the returned session reflects the
 * change without a re-read.
 */
async function commitMessageChange(
  tx: Tx,
  userId: string,
  chat: ChatSession,
  write: (tx: Tx) => Promise<void>
): Promise<ChatSession> {
  const next: ChatSession = { ...chat, updatedAt: Date.now() };
  await write(tx);
  const version = await writeChatMeta(tx, userId, next);
  return { ...next, version };
}

/**
 * Read one chat (metadata + assembled messages/swipes) through `exec` — the base
 * `db` for a standalone read, or the transaction handle when a mutator reads its
 * base INSIDE the advisory-locked transaction (so the read sees the latest
 * committed state and the subsequent write is atomic with it).
 */
async function readChatByIdWith(
  exec: Executor,
  userId: string,
  chatId: string
): Promise<ChatSession | null> {
  const rows = await exec
    .select()
    .from(chatTable)
    .where(and(eq(chatTable.id, chatId), eq(chatTable.userId, userId)))
    .limit(1);
  if (!rows[0]) return null;
  const chat = rowToChat(rows[0]);
  const msgs = await exec
    .select()
    .from(chatMessageTable)
    .where(eq(chatMessageTable.chatId, chatId))
    .orderBy(asc(chatMessageTable.seq));
  const msgIds = msgs.map((m) => m.id);
  const swipeRows = msgIds.length
    ? await exec
        .select(swipeReadCols)
        .from(messageSwipeTable)
        .where(inArray(messageSwipeTable.messageId, msgIds))
        .orderBy(asc(messageSwipeTable.messageId), asc(messageSwipeTable.idx))
    : [];
  const swipesByMsg = groupSwipes(swipeRows);
  chat.messages = msgs.map((m) => toMessage(m, swipesByMsg));
  return chat;
}

/** Read one chat by id (lock-free). Mutators use readChatByIdWith(tx, …). */
export async function readChatById(
  userId: string,
  chatId: string
): Promise<ChatSession | null> {
  return readChatByIdWith(db, userId, chatId);
}

/** The chat ROW only — `messages` is empty, and no message row is read. For a
 *  private turn and its budget, which work from metadata alone (the history
 *  arrives in the request). userId-scoped like every read here. */
export async function readChatMetaById(userId: string, chatId: string): Promise<ChatSession | null> {
  const rows = await db
    .select()
    .from(chatTable)
    .where(and(eq(chatTable.id, chatId), eq(chatTable.userId, userId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToChat(row) : null;
}

export type PrivateAppendResult =
  | { kind: "appended"; count: number }
  | { kind: "not_found" }
  | { kind: "not_private" }
  /** An id already exists — in this chat, another of this user's, or someone
   *  else's (the PK is global). One answer for all three; nothing is written. */
  | { kind: "conflict" };

/** Thrown inside the append transaction to roll it back on an id collision. */
class PrivateAppendConflict extends Error {}

/**
 * Append browser-encrypted messages to a PRIVATE chat, in order, under the
 * chat's advisory lock (`seq = MAX(seq)+1…`). Ciphertext only — the schema
 * (`PrivateMessagesBodySchema`) admits envelopes and nothing else, and this
 * re-checks. No title, no memory, no derived text: a private chat's rows are the
 * one place its text lives.
 *
 * Ids are client-minted, so a collision is possible and the PK is global:
 * `ON CONFLICT DO NOTHING` + a count check rolls the whole batch back without
 * ever reading — or revealing the owner of — the colliding row.
 */
export async function appendPrivateMessages(
  userId: string,
  chatId: string,
  messages: readonly PrivateMessage[],
): Promise<PrivateAppendResult> {
  let result: PrivateAppendResult;
  try {
    result = await withChatTx(lockKey(userId, chatId), async (tx): Promise<PrivateAppendResult> => {
      const rows = await tx
        .select({ id: chatTable.id, private: chatTable.private })
        .from(chatTable)
        .where(and(eq(chatTable.id, chatId), eq(chatTable.userId, userId)))
        .limit(1);
      const chat = rows[0];
      if (!chat) return { kind: "not_found" };
      if (!isPrivateChat(chat)) return { kind: "not_private" };
      assertCiphertextFor(chat, messages.flatMap((m) => [m.content, ...(m.swipes ?? [])]));
      const seqRows = await tx
        .select({ maxSeq: max(chatMessageTable.seq) })
        .from(chatMessageTable)
        .where(eq(chatMessageTable.chatId, chatId));
      const base = (seqRows[0]?.maxSeq ?? -1) + 1;
      const now = Date.now();
      const inserted = await tx
        .insert(chatMessageTable)
        .values(
          messages.map((m, i) => ({
            id: m.id,
            chatId,
            seq: base + i,
            role: m.role,
            content: m.content,
            at: Math.min(m.at ?? now, now),
            hidden: m.hidden ?? false,
            swipeId: m.swipes ? (m.swipeId ?? 0) : null,
          })),
        )
        .onConflictDoNothing({ target: chatMessageTable.id })
        .returning({ id: chatMessageTable.id });
      if (inserted.length !== messages.length) throw new PrivateAppendConflict();
      const swipeRows = messages.flatMap((m) =>
        (m.swipes ?? []).map((content, idx) => ({ messageId: m.id, idx, content })),
      );
      // 500 messages × 64 swipes would pass Postgres's 65535-param ceiling unbatched.
      for (const batch of chunk(swipeRows, BULK_INSERT_ROWS)) {
        await tx.insert(messageSwipeTable).values(batch);
      }
      // Metadata only (the lock makes the version bump race-free).
      await tx
        .update(chatTable)
        .set({ updatedAt: now, version: sql`${chatTable.version} + 1` })
        .where(and(eq(chatTable.id, chatId), eq(chatTable.userId, userId)));
      return { kind: "appended", count: messages.length };
    });
  } catch (err) {
    if (err instanceof PrivateAppendConflict) return { kind: "conflict" };
    throw err;
  }
  if (result.kind === "appended") scheduleStatsRefresh(userId);
  return result;
}

/**
 * The shared read-modify-write prefix for the message/metadata mutators below:
 * open one advisory-locked transaction for the chat's per-key lock, read it fresh
 * INSIDE that transaction, throw "Chat not found" if it's missing (or isn't this
 * user's), then run `fn` against the in-memory session and the same `tx`. `fn` is
 * responsible for the commit (persistChatTx / commitMessageChange, both of which
 * write through `tx`), so lock + read + write are one atomic, cross-process unit.
 * The stats refresh is scheduled after the transaction commits. Mutators that
 * no-op on a missing chat (setVectorIndexed) or lock on the pointer key
 * (get-or-create / start-new / set-active / delete) don't use this.
 */
async function mutateChat<T>(
  userId: string,
  chatId: string,
  fn: (chat: ChatSession, tx: Tx) => Promise<T>
): Promise<T> {
  const result = await withChatTx(lockKey(userId, chatId), async (tx) => {
    const chat = await readChatByIdWith(tx, userId, chatId);
    if (!chat) throw new Error("Chat not found");
    return fn(chat, tx);
  });
  scheduleStatsRefresh(userId);
  return result;
}

interface GetOrCreateOpts {
  /** Character's opening line (first_mes) — seeded as the first character
   * message when a brand-new chat session is created. Has no effect when an
   * existing session is returned. */
  seedFirstMessage?: string | null;
  /** Alternate greetings (alternate_greetings). When present alongside
   * seedFirstMessage, the seeded opener carries the full greeting set as
   * swipes (first_mes active), so the chat UI's swipe arrows cycle greetings
   * through the exact same mechanism as regenerated replies. */
  seedGreetings?: string[];
  /** Create the chat as a PRIVATE one (private-chat.ts). Only `startNewChat`
   *  honours it; a private chat never gets the canon seed (memory is off) nor
   *  the opener (a seeded row would be plaintext — see `openerSeed`). */
  private?: boolean;
  /** REQUIRED with `private`: the chat's data key wrapped in the browser (an
   *  envelope). Stored once, never updatable. */
  wrappedDek?: string;
  /** `startNewChat` only: always create — never hand back the empty draft. */
  fresh?: boolean;
  /** The character's built-in canon (name/personality/scenario). When present, a
   * brand-new chat one-time-seeds the protagonist into the memory entity store
   * (`seedCanonEntities`) so the extractor extends it rather than duplicating it —
   * see chat-memory-entities.ts. Idempotent + best-effort; ignored when an existing
   * session is returned. Dynamically imported at the call site to avoid a static
   * chats ↔ chat-memory-entities import cycle. */
  seedCanon?: {
    name: string;
    description?: string;
    personality?: string;
    scenario?: string;
  };
}

/** Seed the character's built-in canon into a freshly-created chat's memory store.
 *  Best-effort, dynamically imported to keep chat-memory-entities out of this
 *  module's static import graph (it already imports `readChatById` from here). */
async function seedCanonForShell(userId: string, chatId: string, opts: GetOrCreateOpts): Promise<void> {
  if (!opts.seedCanon?.name?.trim()) return;
  try {
    const { seedCanonEntities } = await import("@/lib/memory/chat-memory-entities");
    await seedCanonEntities(userId, chatId, opts.seedCanon);
  } catch (err) {
    console.warn("[chats] canon seed skipped", errForLog(err));
  }
}

/** The opener a new chat starts with: the card's first message and, only beside
 *  one, its alternate greetings — trimmed, blanks dropped. The ONE rule for both
 *  the server seed (normal chats) and the create response's `seed` (private
 *  chats, which the browser encrypts and appends). */
export function openerSeed(opts: Pick<GetOrCreateOpts, "seedFirstMessage" | "seedGreetings">): PrivateChatSeed {
  const first = opts.seedFirstMessage?.trim() || null;
  return {
    firstMessage: first,
    alternateGreetings: first ? (opts.seedGreetings ?? []).map((g) => g.trim()).filter(Boolean) : [],
  };
}

/** Seed a brand-new chat shell with the character's opener (+ greeting swipes). */
function seedOpener(shell: ChatSession, opts: GetOrCreateOpts): void {
  const { firstMessage: first, alternateGreetings: alternates } = openerSeed(opts);
  if (!first) return;
  shell.messages.push({
    id: randomUUID(),
    role: "character",
    content: first,
    at: shell.createdAt,
    ...(alternates.length > 0
      ? { swipes: [first, ...alternates], swipe_id: 0 }
      : {}),
  });
}

/**
 * Get-or-create the active chat for a character (by lineageId). New chats are
 * PINNED to `currentCardId` (the lineage's live snapshot) so a later edit never
 * disturbs them.
 */
export async function getOrCreateActiveChat(
  userId: string,
  lineageId: string,
  currentCardId: string,
  opts: GetOrCreateOpts = {}
): Promise<ChatSession> {
  let created = false;
  const chat = await withChatTx(lockKey(userId, POINTERS_KEY), async (tx) => {
    const activeId = await readActivePointer(userId, lineageId, tx);
    if (activeId) {
      const existing = await readChatByIdWith(tx, userId, activeId);
      if (existing) return existing;
    }

    const shell = newChatShell(currentCardId, lineageId);
    seedOpener(shell, opts);
    const persisted = await persistChatTx(tx, userId, shell);
    await setActivePointer(userId, lineageId, persisted.id, tx);
    created = true;
    return persisted;
  });
  // Canon-seed + stats run AFTER the pointer tx commits: the entity seed is
  // best-effort/idempotent and must not hold the lock across its own writes.
  if (created) {
    await seedCanonForShell(userId, chat.id, opts);
    scheduleStatsRefresh(userId);
  }
  return chat;
}

/** What createImportedChat needs to build a chat out of a parsed ST file. */
export interface ImportedChatInput {
  lineageId: string;
  /** The lineage's currentCardId — the snapshot the chat is PINNED to. */
  cardId: string;
  title: string;
  authorsNote: string;
  messages: Array<Omit<ChatMessage, "id">>;
  /** SHA-256 of the source file's bytes; the per-user idempotency key. */
  sourceHash: string;
}

export type ImportedChatResult =
  | { kind: "created"; chat: ChatSession }
  /** This user already imported these exact bytes; `chatId` is the existing chat. */
  | { kind: "duplicate"; chatId: string };

/**
 * Create a chat from an imported SillyTavern history, in ONE advisory-locked
 * transaction. This is deliberately NOT `startNewChat` + N × `appendMessage`:
 *
 *  - `appendMessage` takes the chat lock, re-reads the whole chat, does a MAX(seq)
 *    query and schedules a stats refresh PER MESSAGE. For a 1000-message import
 *    that's 1000 locks and 1000 stats refreshes.
 *  - `persistChatTx` would be closer, but it loops `insertMessageRow` (one INSERT
 *    per message, plus one per swipe set) and stomps `updatedAt` to Date.now().
 *
 * So we write the metadata row, then bulk-insert messages and swipes in batched
 * multi-row INSERTs. `seq` is the array index — dense from 0, satisfying
 * UNIQUE(chat_id, seq) by construction.
 *
 * NO OPENER IS SEEDED. The file's first line already IS the greeting; running
 * seedOpener here would prepend a duplicate first_mes.
 *
 * Memory pointers (see docs/architecture/chat-import-export.md):
 *  - summarised/extracted → N, so the user's next reply doesn't silently drag the
 *    whole imported history through the METERED summariser/extractor.
 *  - vectorIndexed → 0, because vector memory is embedded locally (free), and a
 *    chat whose own history it cannot recall is a broken import. The backfill is
 *    QUEUED (chat_memory_job), never done inline — see src/lib/memory-jobs.ts.
 */
export async function createImportedChat(
  userId: string,
  input: ImportedChatInput
): Promise<ImportedChatResult> {
  const messages: ChatMessage[] = input.messages.map((m) => ({ ...m, id: randomUUID() }));
  const now = Date.now();
  const lastAt = messages[messages.length - 1]?.at ?? now;
  const firstAt = messages[0]?.at ?? now;

  // The POINTERS lock (not a per-chat one): the chat row doesn't exist yet, so
  // there's nothing to lock on, and this serializes concurrent imports BY THE SAME
  // USER — which is what makes the duplicate check below race-free across replicas.
  const result = await withChatTx(lockKey(userId, POINTERS_KEY), async (tx): Promise<ImportedChatResult> => {
    const existing = await tx
      .select({ id: chatTable.id })
      .from(chatTable)
      .where(and(eq(chatTable.userId, userId), eq(chatTable.sourceHash, input.sourceHash)))
      .limit(1);

    const prior = existing[0];
    if (prior) {
      // A LIVE chat from these bytes → a true duplicate; the caller reports
      // "already imported" and writes nothing.
      const deleted = await readDeletedChatIds(userId);
      if (!deleted.has(prior.id)) return { kind: "duplicate", chatId: prior.id };
      // The prior import was DELETED (soft — the row survives). Without this the
      // partial unique index would refuse the re-import forever, and the user would
      // have no way to get their chat back. Release the dead row's claim on the hash.
      await tx
        .update(chatTable)
        .set({ sourceHash: null })
        .where(and(eq(chatTable.id, prior.id), eq(chatTable.userId, userId)));
    }

    const shell: ChatSession = {
      id: randomUUID(),
      shortId: newPublicId(),
      characterId: input.cardId,
      lineageId: input.lineageId,
      title: input.title,
      messages,
      summary: "",
      summarisedThrough: messages.length,
      vectorIndexedThrough: 0,
      extractedThrough: messages.length,
      extractionFailures: 0,
      createdAt: firstAt,
      // The imported chat's real last activity, so it sorts correctly in the
      // history list (byRecentActivity → lastActivityAt) instead of jumping to
      // the top as if it had just been written.
      updatedAt: lastAt,
      version: 0,
      archived: false,
      authorsNote: input.authorsNote,
      replyTokensOverride: null,
      // The idempotency key AND the "this chat was imported" signal the memory-backfill
      // affordance keys off (memory-backfill.ts).
      sourceHash: input.sourceHash,
      // An import always makes a normal chat ("Make private" converts it after).
      private: false,
      wrappedDek: null,
    };
    await insertChatWithMessages(tx, userId, shell, { sourceHash: input.sourceHash });
    return { kind: "created", chat: shell };
  });

  if (result.kind === "created") scheduleStatsRefresh(userId);
  return result;
}

/**
 * Materialise a WHOLE chat — row + every message + every swipe — inside the
 * caller's transaction, with batched multi-row INSERTs. Shared by the two paths
 * that create a chat with a history already in hand (ST import and the community
 * fork), for which the alternatives are both wrong: `persistChatTx` loops one
 * INSERT per message and stomps `updatedAt` to now, and appendMessage-per-message
 * would take the chat lock and refresh stats N times.
 *
 * `seq` is the array index — dense from 0, satisfying UNIQUE(chat_id, seq) by
 * construction. `extra` carries the columns that are written ONCE at creation and
 * are absent from writeChatMeta's `set:` list (import hash / fork provenance), so
 * no later chat write can clear them.
 */
async function insertChatWithMessages(
  tx: Tx,
  userId: string,
  shell: ChatSession,
  extra: {
    sourceHash?: string | null;
    forkedFromPublishedChatId?: string;
    forkedFromSeq?: number;
  } = {}
): Promise<void> {
  assertSafeId(shell.id);
  // On a fresh id this is a plain INSERT at version 0 (writeChatMeta with
  // syncMessages:false semantics — the message rows are done in bulk below).
  await tx.insert(chatTable).values({
    id: shell.id,
    shortId: shell.shortId,
    userId,
    characterId: shell.characterId,
    lineageId: shell.lineageId,
    title: shell.title,
    summary: shell.summary,
    summarisedThrough: shell.summarisedThrough,
    vectorIndexedThrough: shell.vectorIndexedThrough,
    extractedThrough: shell.extractedThrough,
    extractionFailures: shell.extractionFailures,
    authorsNote: shell.authorsNote,
    replyTokensOverride: shell.replyTokensOverride,
    createdAt: shell.createdAt,
    updatedAt: shell.updatedAt,
    version: 0,
    private: shell.private,
    wrappedDek: shell.wrappedDek,
    ...extra,
  });

  const messages = shell.messages;
  const messageRows = messages.map((m, i) => ({
    id: m.id ?? randomUUID(),
    chatId: shell.id,
    seq: i, // dense from 0 — the UNIQUE(chat_id, seq) contract
    role: m.role,
    content: m.content,
    at: m.at,
    hidden: m.hidden ?? false,
    swipeId: m.swipes ? m.swipe_id ?? 0 : null,
  }));
  const swipeRows = messages.flatMap((m) =>
    (m.swipes ?? []).map((content, idx) => ({ messageId: m.id ?? "", idx, content }))
  );

  // Batched so a very long chat can't blow Postgres's 65535-parameter ceiling
  // (8 columns × 1000 rows = 8000 params per statement).
  for (const batch of chunk(messageRows, BULK_INSERT_ROWS)) {
    await tx.insert(chatMessageTable).values(batch);
  }
  for (const batch of chunk(swipeRows, BULK_INSERT_ROWS)) {
    await tx.insert(messageSwipeTable).values(batch);
  }
}

/** What createForkedChat needs — the caller (community/forks.ts) has already
 *  resolved the gates, the pinned card and the frozen transcript slice. */
export interface ForkedChatInput {
  /** The forking user's lineage for the PINNED card (created/reused by the caller). */
  lineageId: string;
  /** The published chat's `character_card_id` — the version the fork pins (decision 4). */
  cardId: string;
  title: string;
  /** The carried-over transcript, in order. */
  messages: Array<Omit<ChatMessage, "id">>;
  /** Provenance: the source publication + the frozen seq the copy stops at. */
  forkedFromPublishedChatId: string;
  forkedFromSeq: number;
}

/**
 * Create a private chat as a FORK of a published one (community §3.2). The chat
 * is an ordinary private chat from here on — composer, edits, its own publishing
 * — carrying only the two provenance columns and the copied transcript.
 *
 * Memory pointers follow the import posture for the same reason: the carried-over
 * history must not silently drag through the METERED summariser/extractor on the
 * forker's first reply (they didn't write it and shouldn't pay to have it
 * digested), while the free local vector index starts at 0 so the fork can recall
 * what it inherited.
 */
export async function createForkedChat(
  userId: string,
  input: ForkedChatInput
): Promise<ChatSession> {
  const messages: ChatMessage[] = input.messages.map((m) => ({ ...m, id: randomUUID() }));
  const now = Date.now();
  const shell: ChatSession = {
    ...newChatShell(input.cardId, input.lineageId),
    title: input.title,
    messages,
    summarisedThrough: messages.length,
    extractedThrough: messages.length,
    createdAt: now,
    updatedAt: now,
  };
  // The POINTERS lock, like createImportedChat: the chat row doesn't exist yet,
  // and the active-pointer write below has to be atomic with the creation.
  await withChatTx(lockKey(userId, POINTERS_KEY), async (tx) => {
    await insertChatWithMessages(tx, userId, shell, {
      forkedFromPublishedChatId: input.forkedFromPublishedChatId,
      forkedFromSeq: input.forkedFromSeq,
    });
    await setActivePointer(userId, input.lineageId, shell.id, tx);
  });
  scheduleStatsRefresh(userId);
  return shell;
}

/**
 * The source-file hashes this user has already imported (live chats only — a
 * soft-deleted import doesn't count, because createImportedChat lets those be
 * re-imported). Scoped by userId in the query itself: one user's import history can
 * never be probed by another.
 */
export async function readImportedHashes(userId: string): Promise<Set<string>> {
  const rows = await db
    .select({ id: chatTable.id, sourceHash: chatTable.sourceHash })
    .from(chatTable)
    .where(and(eq(chatTable.userId, userId), sql`${chatTable.sourceHash} IS NOT NULL`));
  if (rows.length === 0) return new Set();
  const deleted = await readDeletedChatIds(userId);
  const out = new Set<string>();
  for (const row of rows) {
    if (row.sourceHash && !deleted.has(row.id)) out.add(row.sourceHash);
  }
  return out;
}

/** Rows per multi-row INSERT. Keeps us clear of Postgres's 65535-param limit. */
const BULK_INSERT_ROWS = 1000;

function chunk<T>(rows: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

/**
 * Why `startNewChat` refused a PRIVATE chat. `unavailable`: the launch switch
 * (`CHAR_PRIVATE_CHATS`) is off. `limit`: the user already holds
 * `PRIVATE_CHAT_CEILING` live private chats. `lapsed`: the user's Private
 * pass is not active (§11.2 — creating a new private chat is refused; reading,
 * exporting and copying out are not). The route maps these to 403
 * `private_unavailable` / 409 `private_chat_limit` / 403 `private_pass_lapsed`.
 */
export type PrivateChatRefusedReason = "unavailable" | "limit" | "key_required" | "lapsed";
export class PrivateChatRefused extends Error {
  // A declared field, not a constructor parameter property: this module is
  // also loaded by the strip-only script loader (scripts/ts-register.mjs).
  readonly reason: PrivateChatRefusedReason;
  constructor(reason: PrivateChatRefusedReason) {
    super(`private chat refused: ${reason}`);
    this.name = "PrivateChatRefused";
    this.reason = reason;
  }
}

/**
 * Start a new chat (or reuse an empty draft of the same snapshot and privacy).
 *
 * THE ONLY DOOR THAT CREATES A PRIVATE CHAT (`opts.private`), so both creation
 * gates live HERE, not in a route: the launch switch, and the per-user ceiling —
 * counted inside the same per-user POINTERS lock that creates the row, so two
 * concurrent requests cannot both pass it. Throws {@link PrivateChatRefused}.
 * Keep it the only door: any new private-chat creator must call this.
 */
export async function startNewChat(
  userId: string,
  lineageId: string,
  currentCardId: string,
  opts: GetOrCreateOpts = {}
): Promise<ChatSession> {
  let created = false;
  const wantPrivate = opts.private === true;
  // The switch gates asking for one at all (it never affects READING one).
  if (wantPrivate && !privateChatsEnabled()) throw new PrivateChatRefused("unavailable");
  // A private chat is born with its wrapped key (the DB check enforces it too).
  if (wantPrivate && !WrappedKeySchema.safeParse(opts.wrappedDek).success) throw new PrivateChatRefused("key_required");
  // §11.2: a lapsed pass refuses CREATING a private chat (never reading one).
  if (wantPrivate && !(await privateChatsEntitled(userId))) throw new PrivateChatRefused("lapsed");
  const chat = await withChatTx(lockKey(userId, POINTERS_KEY), async (tx) => {
    // If the current active chat is an empty draft (no user turns) pinned to the
    // SAME snapshot, reuse it instead of piling up identical empty seed sessions.
    // The snapshot must match: starting a chat from a specific version (or after
    // an edit) must not silently inherit a draft pinned to a different version.
    // `fresh` never reuses: "Make private" needs an EMPTY chat of its own (a
    // reused draft already holds its opener, and two tabs would share it).
    const activeId = opts.fresh ? null : await readActivePointer(userId, lineageId, tx);
    if (activeId) {
      const current = await readChatByIdWith(tx, userId, activeId);
      if (
        current &&
        current.characterId === currentCardId &&
        // …and of the same privacy: asking for a private chat must never hand
        // back a normal draft (or the reverse).
        isPrivateChat(current) === wantPrivate &&
        !current.messages.some((m) => m.role === "user")
      ) {
        return current;
      }
    }

    // The ceiling counts only when a row is about to be CREATED (reusing a
    // draft adds none), under the lock that serializes this user's creations.
    if (wantPrivate && (await countLivePrivateChats(userId, tx)) >= PRIVATE_CHAT_CEILING) {
      throw new PrivateChatRefused("limit");
    }
    const shell = newChatShell(currentCardId, lineageId, wantPrivate, wantPrivate ? (opts.wrappedDek ?? null) : null);
    // A private chat gets no server-written opener: the route hands the card's
    // opener back (`openerSeed`) for the browser to encrypt and append.
    if (!wantPrivate) seedOpener(shell, opts);
    const persisted = await persistChatTx(tx, userId, shell);
    await setActivePointer(userId, lineageId, persisted.id, tx);
    created = true;
    return persisted;
  });
  if (created) {
    // No canon seed for a private chat: chat_memory_entity is a plaintext sink.
    if (!wantPrivate) await seedCanonForShell(userId, chat.id, opts);
    scheduleStatsRefresh(userId);
  }
  return chat;
}

/** How many LIVE private chats this user holds — soft-deleted ones (ids in
 *  the `chat_deleted` registry) don't count, so "delete one to start another"
 *  is true. Served by the partial `chat_user_private_idx` + `chat_deleted_pkey`.
 *  EXPLAINed at 200k rows (rule 14). */
async function countLivePrivateChats(userId: string, exec: Executor): Promise<number> {
  const rows = await exec
    .select({ n: sql<number>`count(*)::int` })
    .from(chatTable)
    .where(
      and(
        eq(chatTable.userId, userId),
        // Bare column, not `= $n`: matches the partial index's predicate
        // (`WHERE "chat"."private"`) verbatim, so even a generic plan uses it.
        sql`${chatTable.private}`,
        notExists(
          exec
            .select({ one: sql`1` })
            .from(chatDeletedTable)
            .where(and(eq(chatDeletedTable.itemId, chatTable.id), eq(chatDeletedTable.userId, userId))),
        ),
      ),
    );
  return rows[0]?.n ?? 0;
}

export async function setActiveChat(
  userId: string,
  lineageId: string,
  chatId: string
): Promise<void> {
  // Read + validate + set-pointer in one POINTERS-locked tx (the read moved INSIDE
  // the lock; previously it happened before acquiring it).
  await withChatTx(lockKey(userId, POINTERS_KEY), async (tx) => {
    const chat = await readChatByIdWith(tx, userId, chatId);
    if (!chat) throw new Error("Chat not found");
    if (chat.lineageId !== lineageId) throw new Error("Chat belongs to a different character");
    await setActivePointer(userId, lineageId, chatId, tx);
  });
}

export async function getActiveChatId(
  userId: string,
  lineageId: string
): Promise<string | null> {
  return readActivePointer(userId, lineageId);
}

/**
 * "Use latest": re-pin an existing chat to the lineage's current snapshot. Only
 * changes which immutable card the chat composes against going forward; messages
 * are untouched. Returns the updated session.
 *
 * Guarded by `lineageId` (the caller's resolved character identity): re-pinning
 * to a snapshot from a *different* character is rejected, mirroring
 * `setActiveChat`. Without this a `use_latest` on lineage A carrying lineage B's
 * chatId would point chat-B at A's snapshot (wrong persona/greeting/avatar) while
 * it stays grouped under B.
 */
export async function setChatToCurrentSnapshot(
  userId: string,
  lineageId: string,
  chatId: string,
  currentCardId: string
): Promise<ChatSession> {
  return mutateChat(userId, chatId, async (chat, tx) => {
    if (chat.lineageId !== lineageId) throw new Error("Chat belongs to a different character");
    chat.characterId = currentCardId;
    return commitMessageChange(tx, userId, chat, async () => {});
  });
}

function hasUserTurn(chat: ChatSession): boolean {
  return chat.messages.some((m) => m.role === "user");
}

/**
 * The chat that "resume" should land on for a character: the most recently
 * active real conversation (one with a user turn), or the most recent chat of
 * any kind, or null if the character has none. Derived purely from message
 * timestamps so — unlike the active pointer — it can't go stale when you merely
 * *view* an older chat. This is what makes "the latest chat is selected" hold.
 */
export async function getResumeChatId(
  userId: string,
  lineageId: string
): Promise<string | null> {
  // Archived chats are hidden from the UI, so never resume into one.
  const chats = (await listChatsForCharacter(userId, lineageId)).filter((c) => !c.archived);
  const pick = chats.find(hasUserTurn) ?? chats[0];
  if (!pick) return null; // length guard: empty list has no resume target
  return pick.id;
}

/**
 * Resume target per character (keyed by lineageId), for list views (home page).
 * Real conversations win over empty drafts; among equals, the most recent by
 * activity wins. A null lineageId is skipped: runtime chats always carry one
 * (set at creation), so the only nulls are legacy pre-lineage chats that the
 * 0005 backfill couldn't map (their character was already gone) — there's no
 * character to resume into, and the map is keyed by lineageId regardless.
 */
export async function getResumeChatMap(userId: string): Promise<Map<string, string>> {
  const [chats, refs] = await Promise.all([
    listChats(userId).then((all) => all.filter((c) => !c.archived)), // recent first
    lineageRefsById(userId),
  ]);
  const anyPick = new Map<string, string>();
  const realPick = new Map<string, string>();
  for (const c of chats) {
    // Keyed by the character's REF and valued with the chat's — the two ids the
    // consumer (`Character.id`, `ChatWire.id`) actually holds since §10 A2. A
    // lineage with no ref is one the user no longer owns; skipping it is right,
    // and `?? c.lineageId` would silently reintroduce the wrong key.
    const ref = refs.get(c.lineageId);
    if (!ref) continue;
    if (!anyPick.has(ref)) anyPick.set(ref, c.shortId);
    if (hasUserTurn(c) && !realPick.has(ref)) realPick.set(ref, c.shortId);
  }
  return new Map([...anyPick, ...realPick]); // real conversations take precedence
}

/** Everything Discover needs about a character's resumable chat. */
export interface ResumeInfo {
  /** The chat to resume into (same pick rule as getResumeChatMap), by its
   *  humane ref — what `chatUrl()` takes and the only chat id on the wire. */
  chatRef: string;
  /** Most-recent activity across ALL of the character's chats (ms epoch). */
  at: number;
  /** One-line preview of the resume chat's last message; "" when it has none. */
  snippet: string;
  /** The resume chat has at least one user turn — a real conversation, not a
   *  freshly-opened greeting. Discover's "Jump back in" row shows only these. */
  started: boolean;
}

/**
 * Per-character resume state (keyed by lineageId) for Discover: the chat to
 * resume, its last-message snippet, and the character's last-activity time.
 * Mirrors getResumeChatMap — non-archived chats, same resume pick (real
 * conversations beat empty drafts), same null-lineage skip (legacy backfill
 * artifact only) — and folds in what the "Jump back in" cards and the "Recently
 * used" sort each need, so the page reads the chat list once instead of twice.
 * Characters with no chats simply don't appear.
 */
export async function getResumeInfoMap(userId: string): Promise<Map<string, ResumeInfo>> {
  const [chats, refs] = await Promise.all([
    listChats(userId).then((all) => all.filter((c) => !c.archived)), // recent first
    lineageRefsById(userId),
  ]);
  const out = new Map<string, ResumeInfo>();
  for (const c of chats) {
    // Ref-keyed — see getResumeChatMap.
    const ref = refs.get(c.lineageId);
    if (!ref) continue;
    const at = lastActivityAt(c);
    const prev = out.get(ref);
    // `at` is the character's max across every chat, independent of which chat
    // won the resume pick — a real-but-older conversation still resumes, but
    // "recently used" must reflect the newest touch.
    const maxAt = Math.max(at, prev?.at ?? 0);
    // listChats is recency-ordered, so the first chat seen is the newest; a
    // later one only takes over the resume slot by being a real conversation
    // where the incumbent isn't.
    const takeover = !prev || (hasUserTurn(c) && !prev.started);
    out.set(ref, takeover
      ? {
          chatRef: c.shortId,
          at: maxAt,
          // A private chat's text never leaves the client as a preview — the
          // server-rendered "Jump back in" card shows none (private-chat.ts).
          snippet: isPrivateChat(c) ? "" : messageSnippet(c.messages[c.messages.length - 1]?.content),
          started: hasUserTurn(c),
        }
      : { ...prev, at: maxAt });
  }
  return out;
}

export async function appendMessage(
  userId: string,
  chatId: string,
  message: Omit<ChatMessage, "at">
): Promise<ChatSession> {
  return mutateChat(userId, chatId, async (chat, tx) => {
    assertCiphertextFor(chat, [message.content, ...(message.swipes ?? [])]);
    // Assign a stable id unless the caller supplied one. New messages always get
    // an id; this is what later lets a usage_event row point back at this exact
    // message for per-message token/latency export.
    const msg: ChatMessage = { id: randomUUID(), ...message, at: Date.now() };
    // Compute seq atomically from the DB inside the advisory-locked tx. The read +
    // write are already lock-serialized cross-process, so this can't collide with a
    // concurrent append on another replica (the old `messages.length - 1`, derived
    // from an unlocked in-memory read, is what let two writers pick the same seq and
    // trip UNIQUE(chat_id, seq)). seq is dense (0..n-1) and equals the array index.
    const seqRows = await tx
      .select({ maxSeq: max(chatMessageTable.seq) })
      .from(chatMessageTable)
      .where(eq(chatMessageTable.chatId, chat.id));
    const seq = (seqRows[0]?.maxSeq ?? -1) + 1;
    chat.messages.push(msg);
    // A private chat's title is never derived from its text: it stays "" (the
    // UI names it "Private chat"), or whatever the client set.
    if (!chat.title && !isPrivateChat(chat)) chat.title = deriveTitle(chat);
    // One INSERT — appending never rewrites the prior messages.
    return commitMessageChange(tx, userId, chat, (c) => insertMessageRow(c, chat.id, seq, msg));
  });
}

export async function setSummary(
  userId: string,
  chatId: string,
  summary: string,
  coveredThrough: number
): Promise<ChatSession> {
  return mutateChat(userId, chatId, async (chat, tx) => {
    // A private chat has no server-side memory: no summary is ever written for
    // it, plaintext or not (the summariser is off; this is the store's belt).
    if (isPrivateChat(chat)) throw new PlaintextRefused();
    chat.summary = summary;
    chat.summarisedThrough = coveredThrough;
    return persistChatTx(tx, userId, chat, { syncMessages: false });
  });
}

/** Advance the high-water mark of messages embedded into the vector store. */
export async function setVectorIndexed(
  userId: string,
  chatId: string,
  indexedThrough: number
): Promise<void> {
  const advanced = await withChatTx(lockKey(userId, chatId), async (tx) => {
    const chat = await readChatByIdWith(tx, userId, chatId);
    if (!chat) return false;
    if (indexedThrough <= chat.vectorIndexedThrough) return false;
    chat.vectorIndexedThrough = indexedThrough;
    await persistChatTx(tx, userId, chat, { syncMessages: false });
    return true;
  });
  if (advanced) scheduleStatsRefresh(userId);
}

/** Advance the high-water mark of messages processed by the entity extractor. */
export async function setExtracted(
  userId: string,
  chatId: string,
  extractedThrough: number
): Promise<void> {
  const advanced = await withChatTx(lockKey(userId, chatId), async (tx) => {
    const chat = await readChatByIdWith(tx, userId, chatId);
    if (!chat) return false;
    if (extractedThrough <= chat.extractedThrough) return false;
    chat.extractedThrough = extractedThrough;
    await persistChatTx(tx, userId, chat, { syncMessages: false });
    return true;
  });
  if (advanced) scheduleStatsRefresh(userId);
}

/**
 * Rewind the METERED memory pointers to 0 so the lazy pipeline re-derives memory
 * over the chat's whole history — the "Build memory from this history" lever for an
 * imported chat, whose history was deliberately left unprocessed (createImportedChat).
 *
 * Only the metered pointers: `vectorIndexedThrough` is left alone because vector
 * indexing is local/free and is already backfilled by its own queued job — rewinding
 * it here would just make the worker re-embed what it already has.
 *
 * The caller is responsible for deleting the entity rows this un-covers
 * (`rollbackEntities(userId, chatId, 0)`) — same contract the edit/truncate paths have.
 */
export async function resetMeteredMemory(userId: string, chatId: string): Promise<void> {
  await mutateChat(userId, chatId, async (chat, tx) => {
    chat.summary = "";
    chat.summarisedThrough = 0;
    chat.extractedThrough = 0;
    chat.extractionFailures = 0; // a fresh start also clears the circuit breaker
    await persistChatTx(tx, userId, chat, { syncMessages: false });
  });
}

/**
 * Compare-and-swap the extraction pointer. Runs the whole re-check→commit→advance
 * inside the per-chat advisory-locked transaction so concurrent extractions can't
 * double-write or double-bill ACROSS replicas (Concern 8 + item #15): the extraction
 * LLM call itself runs OUTSIDE the lock (holding it across a model call would
 * serialize and block the next turn), then this closes the window atomically. The
 * CAS being cross-process is what fixes the two-replica double-bill: the loser reads
 * the already-advanced pointer and returns false, so it never bills.
 *
 * `commit` (the store write) and the pointer advance to `total` happen IFF the
 * pointer is STILL exactly at `fromSeq` — i.e. no concurrent turn advanced it past
 * our start, and no edit/truncate rewound it (both change `extractedThrough`).
 * Returns `true` when it committed (the caller should bill), `false` when it lost
 * the race / the window moved (the caller must skip billing — its model call is
 * wasted but nothing is double-counted). If `commit` throws, the pointer is NOT
 * advanced (the window retries next turn), mirroring the error path.
 */
export async function commitExtraction(
  userId: string,
  chatId: string,
  fromSeq: number,
  total: number,
  commit: () => Promise<void>
): Promise<boolean> {
  const committed = await withChatTx(lockKey(userId, chatId), async (tx) => {
    const chat = await readChatByIdWith(tx, userId, chatId);
    if (!chat) return false;
    // Someone else already advanced past (or rewound) our start → we lost. Don't
    // write, don't bill: the winner already processed an overlapping window, and
    // any tail it skipped is picked up by the next cadence from the new pointer.
    if (chat.extractedThrough !== fromSeq) return false;
    // `commit` writes the entity rows via its own db connection (not `tx`) — the
    // same non-atomicity as before (entity write + pointer advance were already
    // separate); billing gates on this fn returning true, i.e. after tx COMMIT.
    await commit();
    chat.extractedThrough = total;
    // A committed extraction (write OR a legit-empty window) is a SUCCESS — clear
    // the circuit-breaker streak (memory-extraction Concern 7). Only a persistent
    // run of failures with no intervening success trips the breaker.
    chat.extractionFailures = 0;
    await persistChatTx(tx, userId, chat, { syncMessages: false });
    return true;
  });
  if (committed) scheduleStatsRefresh(userId);
  return committed;
}

/**
 * Record ONE extractor failure (circuit-breaker, memory-extraction Concern 7):
 * bump the per-chat consecutive-failure counter and return the new value. Called
 * off the reply critical path when an extraction outcome is `failed` (refusal /
 * truncation / drift) or the call hard-errors — for BOTH managed and BYOK, so a
 * BYOK chat also stops hammering the user's key. Best-effort: the caller ignores
 * a throw so telemetry/plumbing can never break the memory path.
 */
export async function recordExtractionFailure(userId: string, chatId: string): Promise<number> {
  const count = await withChatTx(lockKey(userId, chatId), async (tx) => {
    const chat = await readChatByIdWith(tx, userId, chatId);
    if (!chat) return 0;
    chat.extractionFailures += 1;
    await persistChatTx(tx, userId, chat, { syncMessages: false });
    return chat.extractionFailures;
  });
  scheduleStatsRefresh(userId);
  return count;
}

/**
 * The active text of message `index` changed — derived memory built from the
 * old text is now stale from this point on. Re-summarise / re-embed forward.
 */
function invalidateDerivedFrom(chat: ChatSession, index: number): void {
  if (index < chat.summarisedThrough) {
    chat.summary = "";
    chat.summarisedThrough = 0;
  }
  if (index < chat.vectorIndexedThrough) chat.vectorIndexedThrough = index;
  // The entity store derives from the same history; rewind it too so a stale
  // entity extracted from the old text can be rolled back (the route then
  // deletes the affected extracted rows — see rollbackEntities).
  if (index < chat.extractedThrough) chat.extractedThrough = index;
  // A message-content change (edit / hide / swipe) means the extractor's next
  // slice differs — reset the circuit-breaker (Concern 7) UNCONDITIONALLY, even
  // when the pointer didn't rewind (a chat that never succeeded holds the pointer
  // at 0, so no edit index is < it). This is the recovery path out of a paused
  // state: editing an offending turn resumes auto-extraction. Bounded cost — at
  // most another breaker-length run of failures before it re-pauses.
  chat.extractionFailures = 0;
}

/**
 * Why an index-addressed message write was refused. `moved`: the message at
 * that index is not the one the caller named (a stale tab after a truncate +
 * append elsewhere) — for a private chat, writing anyway would store ciphertext
 * sealed to ANOTHER message's id there, unreadable. `missing`: a private chat's
 * text write came without the id. Routes map these to 409 `message_moved` /
 * 400 `message_id_required`.
 */
export class MessageAddressError extends Error {
  // A declared field, not a parameter property (strip-only script loader).
  readonly reason: "moved" | "missing";
  constructor(reason: "moved" | "missing") {
    super(reason === "moved" ? "That message has moved. Reload the chat." : "A message id is required.");
    this.name = "MessageAddressError";
    this.reason = reason;
  }
}

/** Checked INSIDE the chat's locked transaction, against the row just read: the
 *  message at the index is the one `expectedId` names. Optional for a normal
 *  chat; REQUIRED for a private chat's text writes (`textWrite`). */
function assertAddressed(
  chat: ChatSession,
  msg: ChatMessage,
  expectedId: string | undefined,
  textWrite: boolean,
): void {
  if (expectedId === undefined) {
    if (textWrite && isPrivateChat(chat)) throw new MessageAddressError("missing");
    return;
  }
  if (msg.id !== expectedId) throw new MessageAddressError("moved");
}

/** Replace the text of a single message in place (user or character turn).
 *  `expectedId`: see {@link assertAddressed}. */
export async function editMessage(
  userId: string,
  chatId: string,
  index: number,
  content: string,
  expectedId?: string
): Promise<ChatSession> {
  return mutateChat(userId, chatId, async (chat, tx) => {
    if (index < 0 || index >= chat.messages.length) {
      throw new Error("Message index out of range");
    }
    const msg = chat.messages[index];
    if (!msg) throw new Error("Message index out of range"); // range checked above
    assertAddressed(chat, msg, expectedId, true);
    assertCiphertextFor(chat, [content]);
    // Editing a swiped message edits its ACTIVE swipe — keep the swipes array
    // in sync so the content === swipes[swipe_id] invariant holds.
    const swipes = msg.swipes ? [...msg.swipes] : undefined;
    if (swipes) swipes[Math.min(msg.swipe_id ?? 0, swipes.length - 1)] = content;
    const updated = { ...msg, content, ...(swipes ? { swipes } : {}) };
    chat.messages[index] = updated;
    invalidateDerivedFrom(chat, index);
    return commitMessageChange(tx, userId, chat, (c) => updateMessageRow(c, chat.id, updated));
  });
}

/**
 * Toggle a message's hidden-from-prompt flag (ST's "exclude message from
 * prompt"). The message keeps its place in the chat; it just stops (or
 * resumes) being part of what the model sees.
 */
export async function setMessageHidden(
  userId: string,
  chatId: string,
  index: number,
  hidden: boolean,
  expectedId?: string
): Promise<ChatSession> {
  return mutateChat(userId, chatId, async (chat, tx) => {
    if (index < 0 || index >= chat.messages.length) {
      throw new Error("Message index out of range");
    }
    const current = chat.messages[index];
    if (!current) throw new Error("Message index out of range"); // range checked above
    assertAddressed(chat, current, expectedId, false);
    const msg = { ...current };
    if (hidden) msg.hidden = true;
    else delete msg.hidden;
    chat.messages[index] = msg;
    // What the prompt "sees" from this point changed — a summary or embedding
    // built from the old view would leak (or wrongly omit) the toggled text.
    invalidateDerivedFrom(chat, index);
    return commitMessageChange(tx, userId, chat, (c) => updateMessageRow(c, chat.id, msg));
  });
}

function swipeTarget(chat: ChatSession, index: number): ChatMessage {
  if (index < 0 || index >= chat.messages.length) {
    throw new Error("Message index out of range");
  }
  const msg = chat.messages[index];
  if (!msg) throw new Error("Message index out of range"); // range checked above
  if (msg.role !== "character") {
    throw new Error("Swipes only apply to character messages");
  }
  return msg;
}

/**
 * Append a new swipe (an alternative version of the reply) to a character
 * message and make it the active one. A message without swipe fields is
 * upgraded in place: its current text becomes swipe 0.
 */
export async function addSwipe(
  userId: string,
  chatId: string,
  index: number,
  content: string,
  expectedId?: string
): Promise<ChatSession> {
  return mutateChat(userId, chatId, async (chat, tx) => {
    const msg = swipeTarget(chat, index);
    assertAddressed(chat, msg, expectedId, true);
    assertCiphertextFor(chat, [content]);
    const swipes = [...(msg.swipes ?? [msg.content]), content];
    const updated = { ...msg, content, swipes, swipe_id: swipes.length - 1 };
    chat.messages[index] = updated;
    invalidateDerivedFrom(chat, index);
    return commitMessageChange(tx, userId, chat, (c) => updateMessageRow(c, chat.id, updated));
  });
}

/** Switch the active swipe of a character message (no new text generated). */
export async function selectSwipe(
  userId: string,
  chatId: string,
  index: number,
  swipeId: number,
  expectedId?: string
): Promise<ChatSession> {
  return mutateChat(userId, chatId, async (chat, tx) => {
    const msg = swipeTarget(chat, index);
    assertAddressed(chat, msg, expectedId, false);
    if (!msg.swipes || swipeId < 0 || swipeId >= msg.swipes.length) {
      throw new Error("Swipe index out of range");
    }
    // swipeId is in range (checked above); `?? msg.content` only guards the type.
    const updated = { ...msg, content: msg.swipes[swipeId] ?? msg.content, swipe_id: swipeId };
    chat.messages[index] = updated;
    invalidateDerivedFrom(chat, index);
    return commitMessageChange(tx, userId, chat, (c) => updateMessageRow(c, chat.id, updated));
  });
}

/**
 * Replace a character message's full swipe set. Used to hydrate the greeting
 * carousel on chats that predate seeded greeting swipes, so cycling greetings
 * runs through the same swipe mechanism as everything else.
 */
export async function setSwipes(
  userId: string,
  chatId: string,
  index: number,
  swipes: string[],
  swipeId: number,
  expectedId?: string
): Promise<ChatSession> {
  return mutateChat(userId, chatId, async (chat, tx) => {
    const msg = swipeTarget(chat, index);
    assertAddressed(chat, msg, expectedId, true);
    assertCiphertextFor(chat, swipes);
    const cleaned = swipes.filter((s) => typeof s === "string" && s.trim().length > 0);
    if (cleaned.length === 0 || swipeId < 0 || swipeId >= cleaned.length) {
      throw new Error("Swipe index out of range");
    }
    // swipeId is in range of `cleaned` (checked above); `?? msg.content` only
    // guards the type.
    const updated = {
      ...msg,
      content: cleaned[swipeId] ?? msg.content,
      swipes: cleaned,
      swipe_id: swipeId,
    };
    chat.messages[index] = updated;
    invalidateDerivedFrom(chat, index);
    return commitMessageChange(tx, userId, chat, (c) => updateMessageRow(c, chat.id, updated));
  });
}

/**
 * Drop every message from `fromIndex` onward (the "rewind"/branch primitive
 * behind regenerate and delete-from-here). Derived memory that covered the
 * removed turns is reset so it can't resurface them.
 */
export async function truncateMessages(
  userId: string,
  chatId: string,
  fromIndex: number
): Promise<ChatSession> {
  await assertNotHeld(userId, "truncateMessages"); // L1: a hard delete of messages
  return mutateChat(userId, chatId, async (chat, tx) => {
    if (fromIndex < 0) throw new Error("Bad index");
    chat.messages = chat.messages.slice(0, fromIndex);
    if (fromIndex <= chat.summarisedThrough) {
      chat.summary = "";
      chat.summarisedThrough = 0;
    }
    if (fromIndex < chat.vectorIndexedThrough) chat.vectorIndexedThrough = fromIndex;
    if (fromIndex < chat.extractedThrough) chat.extractedThrough = fromIndex;
    // Dropping turns (regenerate / delete-from-here) changes what the extractor
    // will read — reset the breaker (Concern 7) so a paused chat resumes; removing
    // the failing tail is itself the recovery signal.
    chat.extractionFailures = 0;
    // Delete only the dropped rows (seq is the message index).
    return commitMessageChange(tx, userId, chat, async (c) => {
      await c
        .delete(chatMessageTable)
        .where(and(eq(chatMessageTable.chatId, chat.id), gte(chatMessageTable.seq, fromIndex)));
    });
  });
}

export async function renameChat(
  userId: string,
  chatId: string,
  title: string
): Promise<ChatSession> {
  return mutateChat(userId, chatId, async (chat, tx) => {
    // A private chat's title is an envelope ("" clears it) — stored whole.
    assertCiphertextFor(chat, [title], TITLE_TEXT);
    chat.title = title.trim();
    return persistChatTx(tx, userId, chat, { syncMessages: false });
  });
}

/** Set (or clear, with "") this chat's author's note override. */
/**
 * Per-chat reply-length override. `null` clears it (inherit the user default);
 * `0` = model max. Validated to [0, REPLY_TOKENS_CEILING] by the PATCH schema;
 * re-clamped here so no other caller can persist a nonsense value.
 */
export async function setReplyTokensOverride(
  userId: string,
  chatId: string,
  value: number | null
): Promise<ChatSession> {
  return mutateChat(userId, chatId, async (chat, tx) => {
    chat.replyTokensOverride =
      value === null ? null : Math.min(REPLY_TOKENS_CEILING, Math.max(0, Math.floor(value)));
    return persistChatTx(tx, userId, chat, { syncMessages: false });
  });
}

export async function setAuthorsNote(
  userId: string,
  chatId: string,
  note: string
): Promise<ChatSession> {
  return mutateChat(userId, chatId, async (chat, tx) => {
    assertCiphertextFor(chat, [note], NOTE_TEXT);
    chat.authorsNote = note.trim();
    return persistChatTx(tx, userId, chat, { syncMessages: false });
  });
}

/**
 * Soft-delete a chat: permanently hide it from every Char surface (history
 * list, rail, resume, direct URL) WITHOUT removing its file from disk. The
 * conversation data still exists on the server — deletion is recorded in the
 * trash registry (see chat-trash.ts) rather than via an unlink. This is what
 * makes "Delete forever" safe by construction: there is no destructive write.
 */
export async function deleteChat(userId: string, chatId: string): Promise<void> {
  // Take the chat lock so the read + delete-mark is atomic against concurrent
  // appends, then update pointers under the pointer lock. Acquired in two SEPARATE
  // advisory-locked transactions, in a fixed order (chat then pointers) and never
  // nested, so the two locks can't deadlock. (markChatDeleted writes the trash
  // registry via its own connection — a distinct advisory key, no cycle.)
  const chat = await withChatTx(lockKey(userId, chatId), async (tx) => {
    const existing = await readChatByIdWith(tx, userId, chatId);
    if (!existing) return null;
    await markChatDeleted(userId, chatId);
    return existing;
  });
  if (!chat) return;
  if (chat.lineageId) {
    const lineageId = chat.lineageId;
    await withChatTx(lockKey(userId, POINTERS_KEY), async (tx) => {
      if ((await readActivePointer(userId, lineageId, tx)) === chatId) {
        await clearActivePointer(userId, lineageId, tx);
      }
    });
  }
  // A deleted chat is no longer "archived" — drop any archive entry so the two
  // registries stay disjoint and the chat can't reappear under either toggle.
  await removeFromArchive(userId, chatId);
  // Community §1.3: deleting the private chat tombstones its publication (same
  // posture as deletePersona → tombstoneOwnPersona — a live publication whose
  // only management surface is gone must not stay up unmanageable). The delete
  // confirm warns about this whenever the chat is published.
  await tombstonePublishedChatBySource(userId, chatId);
  scheduleStatsRefresh(userId);
}

/**
 * Wipe messages but keep the chat session shell around (preserves the id so
 * the user is not yanked to a new URL).
 */
export async function clearChat(userId: string, chatId: string): Promise<ChatSession> {
  await assertNotHeld(userId, "clearChat"); // L1: a hard delete of messages
  return mutateChat(userId, chatId, async (chat, tx) => {
    chat.messages = [];
    chat.summary = "";
    chat.summarisedThrough = 0;
    chat.vectorIndexedThrough = 0;
    chat.extractedThrough = 0;
    chat.extractionFailures = 0; // no history left → reset the breaker (Concern 7)
    chat.title = "";
    return commitMessageChange(tx, userId, chat, async (c) => {
      await c.delete(chatMessageTable).where(eq(chatMessageTable.chatId, chat.id));
    });
  });
}

export async function listChats(userId: string): Promise<ChatSession[]> {
  const [chats, archivedIds, deletedIds] = await Promise.all([
    listChatRows(userId),
    readArchivedChatIds(userId),
    readDeletedChatIds(userId),
  ]);
  const out: ChatSession[] = [];
  for (const chat of chats) {
    // Soft-deleted chats keep their row but are permanently hidden from every
    // listing, rail, and resume path.
    if (deletedIds.has(chat.id)) continue;
    chat.archived = archivedIds.has(chat.id);
    out.push(chat);
  }
  // Most-recent conversation first, with deterministic tiebreaks.
  out.sort(byRecentActivity);
  return out;
}

/** All of a character's chats (by lineageId), most-recent first. */
export async function listChatsForCharacter(
  userId: string,
  lineageId: string
): Promise<ChatSession[]> {
  const all = await listChats(userId);
  return all.filter((c) => c.lineageId === lineageId);
}

/** The active chat per character, in the ONE currency the surface holds:
 *  character ref → chat ref (§10 A2). The joins are the translation — a chat or
 *  lineage that no longer exists simply has no entry. */
export async function getActiveChatMap(userId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ characterRef: characterLineage.shortId, chatRef: chatTable.shortId })
    .from(chatActiveTable)
    .innerJoin(characterLineage, eq(characterLineage.id, chatActiveTable.characterId))
    .innerJoin(chatTable, eq(chatTable.id, chatActiveTable.chatId))
    .where(eq(chatActiveTable.userId, userId));
  return new Map(rows.map((r) => [r.characterRef, r.chatRef]));
}

/** A chat session plus its registry-derived lifecycle flags, for export. */
export type ChatSessionForExport = ChatSession & { deleted: boolean };

/**
 * Every chat session for a user, including archived AND soft-deleted ones, each
 * tagged with its registry state. Unlike listChats this hides nothing: an admin
 * export must reflect the complete picture of what's retained on disk (the ban
 * copy promises "their data is retained"), so a soft-deleted chat appears here
 * flagged `deleted: true` rather than silently dropped.
 *
 * This is a privileged, whole-account read. It takes `userId` like every other
 * fn here, and the ONLY caller that may pass an id other than the session's own
 * is the admin export route (gated by requireAdminApi) — mirroring how
 * /api/admin/usage is the sole place a target userId comes off the request.
 */
export async function listAllChatsForExport(
  userId: string
): Promise<ChatSessionForExport[]> {
  const [chats, archivedIds, deletedIds] = await Promise.all([
    listChatRows(userId),
    readArchivedChatIds(userId),
    readDeletedChatIds(userId),
  ]);
  const out: ChatSessionForExport[] = chats.map((chat) => ({
    ...chat,
    archived: archivedIds.has(chat.id),
    deleted: deletedIds.has(chat.id),
  }));
  out.sort(byRecentActivity);
  return out;
}

/**
 * Remove every chat belonging to a character — ALL of them, soft-deleted ones
 * included — through the same per-chat teardown as `hardDeleteChat`, so each
 * takes its vectors and registry rows with it (the bulk row delete this
 * replaced left every chat's `vector_memory` — raw message text — behind).
 * Images stay, detached. Used when a character is permanently deleted.
 */
export async function deleteChatsForCharacter(
  userId: string,
  lineageId: string
): Promise<void> {
  await assertNotHeld(userId, "deleteChatsForCharacter"); // L1: hard-deletes chats
  const rows = await db
    .select({ id: chatTable.id })
    .from(chatTable)
    .where(and(eq(chatTable.userId, userId), eq(chatTable.lineageId, lineageId)));
  // Sequential: each takes its own chat lock; a character has few chats.
  for (const r of rows) await teardownChat(userId, r.id, false);
  // The cascade removed any pointer at these chats; this drops one that
  // pointed at a chat already gone.
  await withChatTx(lockKey(userId, POINTERS_KEY), async (tx) => {
    await clearActivePointer(userId, lineageId, tx);
  });
}

/** What `hardDeleteChat` did to the chat's images. */
export interface HardDeleteResult {
  /** false = there was no such chat of this user (already gone: a retry). */
  deleted: boolean;
  images: { detached: number; deleted: number };
}

/**
 * HARD-delete one chat — the door "Make private" needs (§11.3): the soft
 * `deleteChat` keeps every message on the server. Removes, all scoped by
 * `userId`: the `chat` row (its cascade takes chat_message, message_swipe,
 * chat_memory_entity, chat_scene_state, chat_memory_job and chat_active), and
 * what the cascade cannot reach — the chat's `vector_memory` (no FK) and its
 * `chat_archive` / `chat_deleted` registry rows (FK-free). Tombstones the
 * publication first. Images anchored to it are detached (generated_image.
 * chat_id → NULL, they stay in My images) unless `deleteImages`, which deletes
 * each through the image door (`deleteUserImage` — its own holds, R2 bytes,
 * gallery tombstone). Idempotent: a second call finds nothing.
 *
 * L1: `assertNotHeld` is the FIRST statement — before the unpublish, before
 * any write — and is asserted again inside the transaction, so a hold placed
 * meanwhile rolls everything back. A held account keeps the chat whole.
 *
 * `expectVersion` (Make private): delete only if the chat's `version` still
 * equals it — every write to a chat bumps it (writeChatMeta, the private
 * append) — else {@link ChatChangedError} and NOTHING is written.
 */
export async function hardDeleteChat(
  userId: string,
  chatId: string,
  opts: { deleteImages?: boolean; expectVersion?: number } = {}
): Promise<HardDeleteResult> {
  await assertNotHeld(userId, "hardDeleteChat");
  return teardownChat(userId, chatId, opts.deleteImages === true, opts.expectVersion);
}

/** `hardDeleteChat`'s `expectVersion` no longer matches: the chat changed. */
export class ChatChangedError extends Error {
  constructor() {
    super("The chat changed since it was read.");
    this.name = "ChatChangedError";
  }
}

/** A render task past these never reads its prompt again (render-tasks.ts
 *  polls and delivers only `running`/`pending` rows). */
const FINISHED_RENDER_TASKS: ImageRenderTaskStatus[] = ["delivered", "failed", "expired"];

/** The images of this chat that show in My images (refused rows never do).
 *  Served by `generated_image_user_created_idx` (user_id leading). */
async function chatImageRefs(userId: string, chatId: string): Promise<string[]> {
  const rows = await db
    .select({ ref: generatedImage.shortId })
    .from(generatedImage)
    .where(
      and(
        eq(generatedImage.userId, userId),
        eq(generatedImage.chatId, chatId),
        ne(generatedImage.screenVerdict, "refuse"),
      ),
    );
  return rows.map((r) => r.ref);
}

/** `hardDeleteChat` minus the outer hold check — callers check once. */
async function teardownChat(
  userId: string,
  chatId: string,
  deleteImages: boolean,
  expectVersion?: number,
): Promise<HardDeleteResult> {
  // Images are found BEFORE the row goes (its delete NULLs the anchor) and
  // deleted only AFTER it commits: a refused or failed delete leaves them.
  const refs = await chatImageRefs(userId, chatId);
  // The unpublish, the prompts, and the chat with what its cascade can't
  // reach — atomically, under its lock (a concurrent append either lands
  // before and is deleted, or finds no chat).
  const deleted = await withChatTx(lockKey(userId, chatId), async (tx) => {
    await assertNotHeld(userId, "hardDeleteChat");
    // A tombstone; the publication's own rows stay — they're what other
    // people already read and forked, and the moderation record.
    await tombstonePublishedChatBySource(userId, chatId, tx);
    if (deleteImages) {
      // The prompts that made this chat's images, on its FINISHED render
      // tasks (a running one still needs its prompt to deliver). Before the
      // chat delete: its FK sets chat_id NULL. Refused images are untouched.
      await tx
        .update(imageRenderTask)
        .set({ prompt: "", userPrompt: null, negative: null })
        .where(
          and(
            eq(imageRenderTask.userId, userId),
            eq(imageRenderTask.chatId, chatId),
            inArray(imageRenderTask.status, FINISHED_RENDER_TASKS),
          ),
        );
    }
    const gone = await tx
      .delete(chatTable)
      .where(
        and(
          eq(chatTable.id, chatId),
          eq(chatTable.userId, userId),
          expectVersion === undefined ? undefined : eq(chatTable.version, expectVersion),
        ),
      )
      .returning({ id: chatTable.id });
    if (gone.length === 0 && expectVersion !== undefined) {
      const still = await tx
        .select({ id: chatTable.id })
        .from(chatTable)
        .where(and(eq(chatTable.id, chatId), eq(chatTable.userId, userId)))
        .limit(1);
      // Still there → it changed since it was read: throwing rolls back.
      if (still.length > 0) throw new ChatChangedError();
      return false;
    }
    await tx
      .delete(vectorMemory)
      .where(and(eq(vectorMemory.userId, userId), eq(vectorMemory.collectionId, chatId)));
    await tx
      .delete(chatArchiveTable)
      .where(and(eq(chatArchiveTable.userId, userId), eq(chatArchiveTable.itemId, chatId)));
    await tx
      .delete(chatDeletedTable)
      .where(and(eq(chatDeletedTable.userId, userId), eq(chatDeletedTable.itemId, chatId)));
    return gone.length > 0;
  });
  let imagesDeleted = 0;
  if (deleted) {
    scheduleStatsRefresh(userId);
    void eraseChatTraces(userId, chatId);
    if (deleteImages && refs.length > 0) {
      // Dynamic: images/library imports characters.ts, which imports this module.
      const { deleteUserImage } = await import("@/lib/images/library");
      for (const ref of refs) {
        try {
          if (await deleteUserImage(userId, ref)) imagesDeleted += 1;
        } catch (err) {
          // The chat is gone; an image that could not go stays, detached, and
          // is counted so (a one-image hold keeps it on purpose).
          if (!(err instanceof LegalHoldError)) reportError("chat.hard-delete.image", err, { userId });
        }
      }
    }
  }
  return { deleted, images: { detached: refs.length - imagesDeleted, deleted: imagesDeleted } };
}

/** "Make private"'s preflight + finalize counts. `transcriptChars` is every
 *  message's text plus every swipe, title and note — what a copy-out or a
 *  publish of the private chat would carry. Images = what shows in My images;
 *  `blockedImageCount` = the screen-refused rows (a moderation record). */
export async function chatCrossingCounts(
  userId: string,
  chatId: string
): Promise<{ messageCount: number; imageCount: number; blockedImageCount: number; transcriptChars: number }> {
  const [messageCount, refs, blocked, chars] = await Promise.all([
    countChatMessages(userId, chatId),
    chatImageRefs(userId, chatId),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(generatedImage)
      .where(
        and(
          eq(generatedImage.userId, userId),
          eq(generatedImage.chatId, chatId),
          eq(generatedImage.screenVerdict, "refuse"),
        ),
      ),
    db
      .select({
        n: sql<number>`(
          length(${chatTable.title}) + length(${chatTable.authorsNote})
          + COALESCE((SELECT sum(length(m.content)) FROM chat_message m WHERE m.chat_id = ${chatTable.id}), 0)
          + COALESCE((SELECT sum(length(s.content)) FROM message_swipe s
                        JOIN chat_message m ON m.id = s.message_id WHERE m.chat_id = ${chatTable.id}), 0)
        )::int`,
      })
      .from(chatTable)
      .where(and(eq(chatTable.id, chatId), eq(chatTable.userId, userId))),
  ]);
  return {
    messageCount,
    imageCount: refs.length,
    blockedImageCount: blocked[0]?.n ?? 0,
    transcriptChars: chars[0]?.n ?? 0,
  };
}

/** Best-effort: the chat's derived Langfuse traces (session `chat:<id>`).
 *  ponytail: one pass, no retry queue — what it misses (an outage, a pass cut
 *  short) ages out with the retention prune at RAW_BODY_RETENTION_DAYS, which
 *  is what the "Make private" modal promises. `llm_task_run` rows carry no
 *  session id, so their bodies wait for the same prune. */
async function eraseChatTraces(userId: string, chatId: string): Promise<void> {
  try {
    const { getPromptPlatform } = await import("@/lib/prompts/platform");
    await getPromptPlatform().deleteSessionTraces?.(userId, `chat:${chatId}`);
  } catch (err) {
    console.warn("[chats] trace erase failed", errForLog(err));
  }
}

/** Message rows of one of this user's chats (hidden included) — scoped through
 *  the owned parent (chat_message has no user_id). Served by
 *  `chat_message_chat_id_seq_key` + `chat_pkey`. */
export async function countChatMessages(userId: string, chatId: string): Promise<number> {
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(chatMessageTable)
    .innerJoin(chatTable, eq(chatTable.id, chatMessageTable.chatId))
    .where(and(eq(chatMessageTable.chatId, chatId), eq(chatTable.id, chatId), eq(chatTable.userId, userId)));
  return rows[0]?.n ?? 0;
}

/**
 * "Copy into a normal chat" (§11.2): a NEW normal chat on the private
 * original's lineage and pinned card, holding the transcript the browser
 * decrypted. The original is untouched. Memory pointers follow
 * `createForkedChat`: summarised/extracted → N (the copied history must not
 * drag through the METERED summariser/extractor on the first reply), the free
 * local vector index → 0 so the copy can recall its past. No opener is seeded:
 * the transcript already starts with it.
 */
export async function createNormalCopyOfChat(
  userId: string,
  source: { lineageId: string; characterId: string },
  input: { title: string; messages: Array<Omit<ChatMessage, "id" | "at">> }
): Promise<ChatSession> {
  const now = Date.now();
  // Ascending `at` so the copy sorts by its real order (the originals' times are
  // ciphertext-adjacent metadata the browser doesn't send).
  const messages: ChatMessage[] = input.messages.map((m, i) => ({ ...m, id: randomUUID(), at: now - input.messages.length + i + 1 }));
  const shell: ChatSession = {
    ...newChatShell(source.characterId, source.lineageId),
    title: input.title.trim(),
    messages,
    summarisedThrough: messages.length,
    extractedThrough: messages.length,
    createdAt: now,
    updatedAt: now,
  };
  await withChatTx(lockKey(userId, POINTERS_KEY), async (tx) => {
    await insertChatWithMessages(tx, userId, shell);
    await setActivePointer(userId, source.lineageId, shell.id, tx);
  });
  scheduleStatsRefresh(userId);
  return shell;
}
