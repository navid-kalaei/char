import { randomUUID } from "crypto";
import type { PoolClient } from "pg";
import { pgPool } from "./auth/db";
import { withTransaction } from "./db/doc-store";
import { readArchivedChatIds, removeFromArchive } from "./chat-archive";
import { markChatDeleted, readDeletedChatIds, removeFromTrash } from "./chat-trash";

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
  role: "user" | "character";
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

export interface ChatSession {
  id: string;
  characterId: string;
  title: string;
  messages: ChatMessage[];
  summary: string;
  summarisedThrough: number;
  /** Messages with index < this have been embedded into the vector store. */
  vectorIndexedThrough: number;
  createdAt: number;
  updatedAt: number;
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
}

// All chat storage is per-user in Postgres, fully relational:
//   chat          — session metadata in real columns (no JSONB)
//   chat_message  — one row per turn, ordered by seq (FK ON DELETE CASCADE)
//   message_swipe — alternate generations of a message, by idx (FK CASCADE)
//   chat_active   — the per-character active-chat pointer
// A user only ever passes their own id (from the verified session), scoped by
// WHERE user_id, so one user's chats are unreachable from another's.
const CREATE_CHAT = `
  CREATE TABLE IF NOT EXISTS chat (
    id                    TEXT   PRIMARY KEY,
    user_id               TEXT   NOT NULL,
    character_id          TEXT   NOT NULL,
    title                 TEXT   NOT NULL DEFAULT '',
    summary               TEXT   NOT NULL DEFAULT '',
    summarised_through    INT    NOT NULL DEFAULT 0,
    vector_indexed_through INT   NOT NULL DEFAULT 0,
    authors_note          TEXT   NOT NULL DEFAULT '',
    created_at            BIGINT NOT NULL,
    updated_at            BIGINT NOT NULL
  )`;
const IDX_CHAT_USER = `CREATE INDEX IF NOT EXISTS chat_user_idx ON chat (user_id)`;
const IDX_CHAT_CHAR = `CREATE INDEX IF NOT EXISTS chat_user_char_idx ON chat (user_id, character_id)`;
const CREATE_MESSAGE = `
  CREATE TABLE IF NOT EXISTS chat_message (
    id       TEXT    PRIMARY KEY,
    chat_id  TEXT    NOT NULL REFERENCES chat(id) ON DELETE CASCADE,
    seq      INT     NOT NULL,
    role     TEXT    NOT NULL,
    content  TEXT    NOT NULL,
    at       BIGINT  NOT NULL,
    hidden   BOOLEAN NOT NULL DEFAULT false,
    swipe_id INT,
    UNIQUE (chat_id, seq)
  )`;
const IDX_MESSAGE_CHAT = `CREATE INDEX IF NOT EXISTS chat_message_chat_idx ON chat_message (chat_id)`;
const CREATE_SWIPE = `
  CREATE TABLE IF NOT EXISTS message_swipe (
    message_id TEXT NOT NULL REFERENCES chat_message(id) ON DELETE CASCADE,
    idx        INT  NOT NULL,
    content    TEXT NOT NULL,
    PRIMARY KEY (message_id, idx)
  )`;
const CREATE_ACTIVE = `
  CREATE TABLE IF NOT EXISTS chat_active (
    user_id      TEXT NOT NULL,
    character_id TEXT NOT NULL,
    chat_id      TEXT NOT NULL,
    PRIMARY KEY (user_id, character_id)
  )`;

let chatSchema: Promise<void> | null = null;
function ensureChatSchema(): Promise<void> {
  if (!chatSchema) {
    chatSchema = (async () => {
      await pgPool.query(CREATE_CHAT);
      await pgPool.query(IDX_CHAT_USER);
      await pgPool.query(IDX_CHAT_CHAR);
      await pgPool.query(CREATE_MESSAGE);
      await pgPool.query(IDX_MESSAGE_CHAT);
      await pgPool.query(CREATE_SWIPE);
      await pgPool.query(CREATE_ACTIVE);
    })().catch((err) => {
      chatSchema = null;
      throw err;
    });
  }
  return chatSchema;
}

interface ChatRow {
  id: string;
  character_id: string;
  title: string;
  summary: string;
  summarised_through: number;
  vector_indexed_through: number;
  authors_note: string;
  created_at: string;
  updated_at: string;
}

function rowToChat(r: ChatRow): ChatSession {
  return {
    id: r.id,
    characterId: r.character_id,
    title: r.title,
    messages: [],
    summary: r.summary,
    summarisedThrough: r.summarised_through,
    vectorIndexedThrough: r.vector_indexed_through,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    archived: false,
    authorsNote: r.authors_note,
  };
}

interface MessageRow {
  id: string;
  chat_id: string;
  seq: number;
  role: string;
  content: string;
  at: string;
  hidden: boolean;
  swipe_id: number | null;
}
interface SwipeRow {
  message_id: string;
  idx: number;
  content: string;
}

/** message_id -> its swipe contents in idx order. swipeRows must be ORDER BY idx. */
function groupSwipes(swipeRows: SwipeRow[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const s of swipeRows) {
    const list = out.get(s.message_id) ?? [];
    list.push(s.content);
    out.set(s.message_id, list);
  }
  return out;
}

function toMessage(m: MessageRow, swipesByMsg: Map<string, string[]>): ChatMessage {
  const swipes = swipesByMsg.get(m.id);
  return {
    id: m.id,
    role: m.role as ChatMessage["role"],
    content: m.content,
    at: Number(m.at),
    ...(m.hidden ? { hidden: true } : {}),
    ...(swipes && swipes.length ? { swipes, swipe_id: m.swipe_id ?? 0 } : {}),
  };
}

/** All of a user's chats (raw, unfiltered), messages + swipes assembled in batches. */
async function listChatRows(userId: string): Promise<ChatSession[]> {
  await ensureChatSchema();
  const { rows } = await pgPool.query<ChatRow>(`SELECT * FROM chat WHERE user_id = $1`, [userId]);
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const { rows: msgs } = await pgPool.query<MessageRow>(
    `SELECT * FROM chat_message WHERE chat_id = ANY($1) ORDER BY chat_id, seq ASC`,
    [ids]
  );
  const msgIds = msgs.map((m) => m.id);
  const swipeRows = msgIds.length
    ? (
        await pgPool.query<SwipeRow>(
          `SELECT message_id, idx, content FROM message_swipe WHERE message_id = ANY($1) ORDER BY message_id, idx ASC`,
          [msgIds]
        )
      ).rows
    : [];
  const swipesByMsg = groupSwipes(swipeRows);
  const byChat = new Map<string, ChatMessage[]>();
  for (const m of msgs) {
    const list = byChat.get(m.chat_id) ?? [];
    list.push(toMessage(m, swipesByMsg));
    byChat.set(m.chat_id, list);
  }
  return rows.map((r) => {
    const chat = rowToChat(r);
    chat.messages = byChat.get(r.id) ?? [];
    return chat;
  });
}

// ---- Per-key write serialization -------------------------------------------
// Every chat/pointer mutation is a read-modify-write against a single JSON
// file. Without serialization two concurrent requests for the same chat read
// the same base and then race their writes — the second clobbers the first and
// a message is silently lost. The built-in offender lives in chat/route.ts: the
// user turn is appended (awaited) while the assistant turn is appended
// fire-and-forget from the stream's finally; a second user message arriving
// mid-stream races the assistant append. A per-key async mutex makes each
// read-modify-write cycle atomic. Single-process only, which matches how this
// app runs (one Next.js node instance).
//
// Lock keys are namespaced by userId so user A's lock on chat X never serializes
// against — or worse, is mistaken for — user B's chat X. The map is process
// global; the userId prefix keeps each tenant's locks disjoint.
const POINTERS_KEY = "\0pointers";
const writeChains = new Map<string, Promise<unknown>>();

function lockKey(userId: string, key: string): string {
  return `${userId} ${key}`;
}

function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prior = (writeChains.get(key) ?? Promise.resolve()).catch(() => {});
  const run = prior.then(fn);
  const tail = run.catch(() => {});
  writeChains.set(key, tail);
  // Drop the entry once settled so the map can't grow without bound — but only
  // if we're still the latest link (a newer waiter may already own the slot).
  void tail.then(() => {
    if (writeChains.get(key) === tail) writeChains.delete(key);
  });
  return run;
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
// startNewChat is still serialized by withLock(POINTERS_KEY); these are the
// individual row reads/writes underneath.
async function readActivePointer(userId: string, characterId: string): Promise<string | null> {
  await ensureChatSchema();
  const { rows } = await pgPool.query<{ chat_id: string }>(
    `SELECT chat_id FROM chat_active WHERE user_id = $1 AND character_id = $2`,
    [userId, characterId]
  );
  return rows[0]?.chat_id ?? null;
}

async function setActivePointer(userId: string, characterId: string, chatId: string): Promise<void> {
  await ensureChatSchema();
  await pgPool.query(
    `INSERT INTO chat_active (user_id, character_id, chat_id) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, character_id) DO UPDATE SET chat_id = EXCLUDED.chat_id`,
    [userId, characterId, chatId]
  );
}

async function clearActivePointer(userId: string, characterId: string): Promise<void> {
  await ensureChatSchema();
  await pgPool.query(`DELETE FROM chat_active WHERE user_id = $1 AND character_id = $2`, [
    userId,
    characterId,
  ]);
}

function newChatShell(characterId: string): ChatSession {
  const now = Date.now();
  return {
    id: randomUUID(),
    characterId,
    title: "",
    messages: [],
    summary: "",
    summarisedThrough: 0,
    vectorIndexedThrough: 0,
    createdAt: now,
    updatedAt: now,
    archived: false,
    authorsNote: "",
  };
}

function deriveTitle(chat: ChatSession): string {
  if (chat.title.trim()) return chat.title;
  const firstUser = chat.messages.find((m) => m.role === "user");
  if (firstUser) {
    const clean = firstUser.content.replace(/\s+/g, " ").trim();
    return clean.length > 60 ? clean.slice(0, 57) + "…" : clean;
  }
  return "New chat";
}

// ---- Denormalized chat stats (Postgres as source of truth for the admin) ----
// chatCount/messageCount are mirrored onto the user row so the admin list can
// sort + paginate by them in SQL without touching the filesystem. The chat
// files remain the source of truth for content; these columns are a derived
// projection kept fresh on every write (and re-buildable via the backfill
// script). This is the first slice of moving chat metadata into the DB.

/** Compute a user's visible chat + message totals straight from disk. */
export async function computeUserChatStats(
  userId: string
): Promise<{ chatCount: number; messageCount: number }> {
  const chats = await listAllChatsForExport(userId);
  let chatCount = 0;
  let messageCount = 0;
  for (const c of chats) {
    if (c.deleted) continue; // match the count the user themselves sees
    chatCount++;
    messageCount += c.messages.length;
  }
  return { chatCount, messageCount };
}

/** Recompute and persist a user's stats onto their user row. */
export async function refreshUserChatStats(userId: string): Promise<void> {
  const { chatCount, messageCount } = await computeUserChatStats(userId);
  await pgPool.query(
    `UPDATE "user" SET "chatCount" = $2, "messageCount" = $3 WHERE "id" = $1`,
    [userId, chatCount, messageCount]
  );
}

// Fire-and-forget, throttled refresh so a burst of writes (streaming a reply,
// cycling swipes) collapses to at most one recompute per window, with a
// trailing run so the final state is always captured. Never awaited by callers
// — stale-by-seconds admin counts are fine; a failed refresh just retries on
// the next write (and the backfill script fixes any drift).
const STATS_THROTTLE_MS = 4000;
const statsState = new Map<string, { last: number; timer: NodeJS.Timeout | null }>();

function runStatsRefresh(userId: string): void {
  void refreshUserChatStats(userId).catch((err) =>
    console.warn("[chat-stats] refresh failed", userId, err?.message ?? err)
  );
}

function scheduleStatsRefresh(userId: string): void {
  const now = Date.now();
  const st = statsState.get(userId) ?? { last: 0, timer: null };
  if (now - st.last >= STATS_THROTTLE_MS) {
    st.last = now;
    statsState.set(userId, st);
    runStatsRefresh(userId);
  } else if (!st.timer) {
    // Within the cooldown — schedule one trailing run at the window's end.
    st.timer = setTimeout(() => {
      const s = statsState.get(userId);
      if (s) {
        s.timer = null;
        s.last = Date.now();
      }
      runStatsRefresh(userId);
    }, STATS_THROTTLE_MS - (now - st.last));
    st.timer.unref?.(); // don't keep the process alive for a stats write
    statsState.set(userId, st);
  }
  // else: a trailing run is already pending and will cover this write too.
}

// ── Message-row helpers (targeted ops) ──────────────────────────────────────
/** Write a message's swipe rows (caller has cleared any existing ones). */
async function insertSwipes(client: PoolClient, messageId: string, swipes: string[]): Promise<void> {
  for (let i = 0; i < swipes.length; i++) {
    await client.query(
      `INSERT INTO message_swipe (message_id, idx, content) VALUES ($1, $2, $3)`,
      [messageId, i, swipes[i]]
    );
  }
}

async function insertMessageRow(
  client: PoolClient,
  chatId: string,
  seq: number,
  m: ChatMessage
): Promise<void> {
  await client.query(
    `INSERT INTO chat_message (id, chat_id, seq, role, content, at, hidden, swipe_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [m.id, chatId, seq, m.role, m.content, m.at, m.hidden ?? false, m.swipes ? m.swipe_id ?? 0 : null]
  );
  if (m.swipes && m.swipes.length) await insertSwipes(client, m.id!, m.swipes);
}

/** Update one message row + re-sync its (few) swipe rows, by id. */
async function updateMessageRow(client: PoolClient, chatId: string, m: ChatMessage): Promise<void> {
  await client.query(
    `UPDATE chat_message SET content = $3, hidden = $4, swipe_id = $5 WHERE id = $1 AND chat_id = $2`,
    [m.id, chatId, m.content, m.hidden ?? false, m.swipes ? m.swipe_id ?? 0 : null]
  );
  await client.query(`DELETE FROM message_swipe WHERE message_id = $1`, [m.id]);
  if (m.swipes && m.swipes.length) await insertSwipes(client, m.id!, m.swipes);
}

/** Upsert the chat METADATA row (its messages live in chat_message). */
async function writeChatMeta(client: PoolClient, userId: string, chat: ChatSession): Promise<void> {
  await client.query(
    `INSERT INTO chat (id, user_id, character_id, title, summary, summarised_through,
       vector_indexed_through, authors_note, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (id) DO UPDATE SET
       character_id = EXCLUDED.character_id, title = EXCLUDED.title, summary = EXCLUDED.summary,
       summarised_through = EXCLUDED.summarised_through,
       vector_indexed_through = EXCLUDED.vector_indexed_through,
       authors_note = EXCLUDED.authors_note, updated_at = EXCLUDED.updated_at`,
    [
      chat.id, userId, chat.characterId, chat.title, chat.summary, chat.summarisedThrough,
      chat.vectorIndexedThrough, chat.authorsNote, chat.createdAt, chat.updatedAt,
    ]
  );
}

/** Replace ALL of a chat's message rows (only the whole-session write path). */
async function replaceMessages(
  client: PoolClient,
  chatId: string,
  messages: ChatMessage[]
): Promise<void> {
  // CASCADE drops the message_swipe rows with the messages.
  await client.query(`DELETE FROM chat_message WHERE chat_id = $1`, [chatId]);
  for (let i = 0; i < messages.length; i++) {
    await insertMessageRow(client, chatId, i, messages[i]);
  }
}

/**
 * Whole-session persist (metadata + replace-all messages in one transaction).
 * Used for new-chat creation/seeding. Message MUTATIONS below don't use this —
 * they write only the row(s) they touch (see commitMessageChange), so editing or
 * appending is O(1), not O(messages). `syncMessages:false` writes metadata only.
 */
async function persistChat(
  userId: string,
  chat: ChatSession,
  opts: { syncMessages?: boolean } = {}
): Promise<ChatSession> {
  await ensureChatSchema();
  assertSafeId(chat.id);
  const syncMessages = opts.syncMessages ?? true;
  const messages = chat.messages.map((m) => (m.id ? m : { ...m, id: randomUUID() }));
  const next: ChatSession = { ...chat, messages, updatedAt: Date.now() };
  await withTransaction(async (client) => {
    await writeChatMeta(client, userId, next);
    if (syncMessages) await replaceMessages(client, next.id, messages);
  });
  scheduleStatsRefresh(userId);
  return next;
}

/**
 * Apply a targeted message-row change + refresh the chat metadata, atomically.
 * `write` does the one INSERT/UPDATE/DELETE for the affected row(s); the metadata
 * row is bumped in the same transaction. The caller has already mutated `chat`
 * in memory, so the returned session reflects the change without a re-read.
 */
async function commitMessageChange(
  userId: string,
  chat: ChatSession,
  write: (client: PoolClient) => Promise<void>
): Promise<ChatSession> {
  await ensureChatSchema();
  const next: ChatSession = { ...chat, updatedAt: Date.now() };
  await withTransaction(async (client) => {
    await write(client);
    await writeChatMeta(client, userId, next);
  });
  scheduleStatsRefresh(userId);
  return next;
}

export async function readChatById(
  userId: string,
  chatId: string
): Promise<ChatSession | null> {
  await ensureChatSchema();
  const { rows } = await pgPool.query<ChatRow>(
    `SELECT * FROM chat WHERE id = $1 AND user_id = $2`,
    [chatId, userId]
  );
  if (!rows[0]) return null;
  const chat = rowToChat(rows[0]);
  const { rows: msgs } = await pgPool.query<MessageRow>(
    `SELECT * FROM chat_message WHERE chat_id = $1 ORDER BY seq ASC`,
    [chatId]
  );
  const msgIds = msgs.map((m) => m.id);
  const swipeRows = msgIds.length
    ? (
        await pgPool.query<SwipeRow>(
          `SELECT message_id, idx, content FROM message_swipe WHERE message_id = ANY($1) ORDER BY message_id, idx ASC`,
          [msgIds]
        )
      ).rows
    : [];
  const swipesByMsg = groupSwipes(swipeRows);
  chat.messages = msgs.map((m) => toMessage(m, swipesByMsg));
  return chat;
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
}

/** Seed a brand-new chat shell with the character's opener (+ greeting swipes). */
function seedOpener(shell: ChatSession, opts: GetOrCreateOpts): void {
  const first = opts.seedFirstMessage?.trim();
  if (!first) return;
  const alternates = (opts.seedGreetings ?? []).map((g) => g.trim()).filter(Boolean);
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
 * Get-or-create the active chat for a character. If the legacy single-file
 * format (data/chats/<characterId>.json) exists for this character we migrate
 * it to a uuid-keyed file and point at it.
 */
export async function getOrCreateActiveChat(
  userId: string,
  characterId: string,
  opts: GetOrCreateOpts = {}
): Promise<ChatSession> {
  return withLock(lockKey(userId, POINTERS_KEY), async () => {
    const activeId = await readActivePointer(userId, characterId);
    if (activeId) {
      const existing = await readChatById(userId, activeId);
      if (existing) return existing;
    }

    const shell = newChatShell(characterId);
    seedOpener(shell, opts);
    await persistChat(userId, shell);
    await setActivePointer(userId, characterId, shell.id);
    return shell;
  });
}

export async function startNewChat(
  userId: string,
  characterId: string,
  opts: GetOrCreateOpts = {}
): Promise<ChatSession> {
  return withLock(lockKey(userId, POINTERS_KEY), async () => {
    // If the current active chat is an empty draft (no user turns), reuse it
    // instead of piling up identical empty seed sessions.
    const activeId = await readActivePointer(userId, characterId);
    if (activeId) {
      const current = await readChatById(userId, activeId);
      if (current && !current.messages.some((m) => m.role === "user")) {
        return current;
      }
    }

    const shell = newChatShell(characterId);
    seedOpener(shell, opts);
    await persistChat(userId, shell);
    await setActivePointer(userId, characterId, shell.id);
    return shell;
  });
}

export async function setActiveChat(
  userId: string,
  characterId: string,
  chatId: string
): Promise<void> {
  const chat = await readChatById(userId, chatId);
  if (!chat) throw new Error("Chat not found");
  if (chat.characterId !== characterId) throw new Error("Chat belongs to a different character");
  await withLock(lockKey(userId, POINTERS_KEY), async () => {
    await setActivePointer(userId, characterId, chatId);
  });
}

export async function getActiveChatId(
  userId: string,
  characterId: string
): Promise<string | null> {
  return readActivePointer(userId, characterId);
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
  characterId: string
): Promise<string | null> {
  // Archived chats are hidden from the UI, so never resume into one.
  const chats = (await listChatsForCharacter(userId, characterId)).filter((c) => !c.archived);
  if (chats.length === 0) return null;
  return (chats.find(hasUserTurn) ?? chats[0]).id;
}

/**
 * Resume target per character, for list views (home page). Real conversations
 * win over empty drafts; among equals, the most recent by activity wins.
 */
export async function getResumeChatMap(userId: string): Promise<Record<string, string>> {
  const chats = (await listChats(userId)).filter((c) => !c.archived); // recent activity first
  const anyPick: Record<string, string> = {};
  const realPick: Record<string, string> = {};
  for (const c of chats) {
    if (!(c.characterId in anyPick)) anyPick[c.characterId] = c.id;
    if (hasUserTurn(c) && !(c.characterId in realPick)) realPick[c.characterId] = c.id;
  }
  return { ...anyPick, ...realPick }; // real conversations take precedence
}

/**
 * Per-character last-activity timestamp, for "recently used" ordering on list
 * views (the Discover sort). Mirrors getResumeChatMap — non-archived chats,
 * keyed by character — but exposes the most-recent activity time instead of a
 * chat id. Characters with no chats simply don't appear (treat as 0).
 */
export async function getCharacterActivityMap(
  userId: string
): Promise<Record<string, number>> {
  const chats = (await listChats(userId)).filter((c) => !c.archived);
  const out: Record<string, number> = {};
  for (const c of chats) {
    const at = lastActivityAt(c);
    if (at > (out[c.characterId] ?? 0)) out[c.characterId] = at;
  }
  return out;
}

export async function appendMessage(
  userId: string,
  chatId: string,
  message: Omit<ChatMessage, "at">
): Promise<ChatSession> {
  return withLock(lockKey(userId, chatId), async () => {
    const chat = await readChatById(userId, chatId);
    if (!chat) throw new Error("Chat not found");
    // Assign a stable id unless the caller supplied one. New messages always get
    // an id; this is what later lets a usage_event row point back at this exact
    // message for per-message token/latency export.
    const msg: ChatMessage = { id: randomUUID(), ...message, at: Date.now() };
    chat.messages.push(msg);
    if (!chat.title) chat.title = deriveTitle(chat);
    // One INSERT — appending never rewrites the prior messages.
    return commitMessageChange(userId, chat, (c) =>
      insertMessageRow(c, chat.id, chat.messages.length - 1, msg)
    );
  });
}

export async function setSummary(
  userId: string,
  chatId: string,
  summary: string,
  coveredThrough: number
): Promise<ChatSession> {
  return withLock(lockKey(userId, chatId), async () => {
    const chat = await readChatById(userId, chatId);
    if (!chat) throw new Error("Chat not found");
    chat.summary = summary;
    chat.summarisedThrough = coveredThrough;
    return persistChat(userId, chat, { syncMessages: false });
  });
}

/** Advance the high-water mark of messages embedded into the vector store. */
export async function setVectorIndexed(
  userId: string,
  chatId: string,
  indexedThrough: number
): Promise<void> {
  await withLock(lockKey(userId, chatId), async () => {
    const chat = await readChatById(userId, chatId);
    if (!chat) return;
    if (indexedThrough <= chat.vectorIndexedThrough) return;
    chat.vectorIndexedThrough = indexedThrough;
    await persistChat(userId, chat, { syncMessages: false });
  });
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
}

/** Replace the text of a single message in place (user or character turn). */
export async function editMessage(
  userId: string,
  chatId: string,
  index: number,
  content: string
): Promise<ChatSession> {
  return withLock(lockKey(userId, chatId), async () => {
    const chat = await readChatById(userId, chatId);
    if (!chat) throw new Error("Chat not found");
    if (index < 0 || index >= chat.messages.length) {
      throw new Error("Message index out of range");
    }
    const msg = chat.messages[index];
    // Editing a swiped message edits its ACTIVE swipe — keep the swipes array
    // in sync so the content === swipes[swipe_id] invariant holds.
    const swipes = msg.swipes ? [...msg.swipes] : undefined;
    if (swipes) swipes[Math.min(msg.swipe_id ?? 0, swipes.length - 1)] = content;
    chat.messages[index] = { ...msg, content, ...(swipes ? { swipes } : {}) };
    invalidateDerivedFrom(chat, index);
    return commitMessageChange(userId, chat, (c) => updateMessageRow(c, chat.id, chat.messages[index]));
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
  hidden: boolean
): Promise<ChatSession> {
  return withLock(lockKey(userId, chatId), async () => {
    const chat = await readChatById(userId, chatId);
    if (!chat) throw new Error("Chat not found");
    if (index < 0 || index >= chat.messages.length) {
      throw new Error("Message index out of range");
    }
    const msg = { ...chat.messages[index] };
    if (hidden) msg.hidden = true;
    else delete msg.hidden;
    chat.messages[index] = msg;
    // What the prompt "sees" from this point changed — a summary or embedding
    // built from the old view would leak (or wrongly omit) the toggled text.
    invalidateDerivedFrom(chat, index);
    return commitMessageChange(userId, chat, (c) => updateMessageRow(c, chat.id, msg));
  });
}

function swipeTarget(chat: ChatSession, index: number): ChatMessage {
  if (index < 0 || index >= chat.messages.length) {
    throw new Error("Message index out of range");
  }
  const msg = chat.messages[index];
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
  content: string
): Promise<ChatSession> {
  return withLock(lockKey(userId, chatId), async () => {
    const chat = await readChatById(userId, chatId);
    if (!chat) throw new Error("Chat not found");
    const msg = swipeTarget(chat, index);
    const swipes = [...(msg.swipes ?? [msg.content]), content];
    chat.messages[index] = { ...msg, content, swipes, swipe_id: swipes.length - 1 };
    invalidateDerivedFrom(chat, index);
    return commitMessageChange(userId, chat, (c) => updateMessageRow(c, chat.id, chat.messages[index]));
  });
}

/** Switch the active swipe of a character message (no new text generated). */
export async function selectSwipe(
  userId: string,
  chatId: string,
  index: number,
  swipeId: number
): Promise<ChatSession> {
  return withLock(lockKey(userId, chatId), async () => {
    const chat = await readChatById(userId, chatId);
    if (!chat) throw new Error("Chat not found");
    const msg = swipeTarget(chat, index);
    if (!msg.swipes || swipeId < 0 || swipeId >= msg.swipes.length) {
      throw new Error("Swipe index out of range");
    }
    chat.messages[index] = { ...msg, content: msg.swipes[swipeId], swipe_id: swipeId };
    invalidateDerivedFrom(chat, index);
    return commitMessageChange(userId, chat, (c) => updateMessageRow(c, chat.id, chat.messages[index]));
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
  swipeId: number
): Promise<ChatSession> {
  return withLock(lockKey(userId, chatId), async () => {
    const chat = await readChatById(userId, chatId);
    if (!chat) throw new Error("Chat not found");
    const msg = swipeTarget(chat, index);
    const cleaned = swipes.filter((s) => typeof s === "string" && s.trim().length > 0);
    if (cleaned.length === 0 || swipeId < 0 || swipeId >= cleaned.length) {
      throw new Error("Swipe index out of range");
    }
    chat.messages[index] = {
      ...msg,
      content: cleaned[swipeId],
      swipes: cleaned,
      swipe_id: swipeId,
    };
    invalidateDerivedFrom(chat, index);
    return commitMessageChange(userId, chat, (c) => updateMessageRow(c, chat.id, chat.messages[index]));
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
  return withLock(lockKey(userId, chatId), async () => {
    const chat = await readChatById(userId, chatId);
    if (!chat) throw new Error("Chat not found");
    if (fromIndex < 0) throw new Error("Bad index");
    chat.messages = chat.messages.slice(0, fromIndex);
    if (fromIndex <= chat.summarisedThrough) {
      chat.summary = "";
      chat.summarisedThrough = 0;
    }
    if (fromIndex < chat.vectorIndexedThrough) chat.vectorIndexedThrough = fromIndex;
    // Delete only the dropped rows (seq is the message index).
    return commitMessageChange(userId, chat, async (c) => {
      await c.query(`DELETE FROM chat_message WHERE chat_id = $1 AND seq >= $2`, [chat.id, fromIndex]);
    });
  });
}

export async function renameChat(
  userId: string,
  chatId: string,
  title: string
): Promise<ChatSession> {
  return withLock(lockKey(userId, chatId), async () => {
    const chat = await readChatById(userId, chatId);
    if (!chat) throw new Error("Chat not found");
    chat.title = title.trim();
    return persistChat(userId, chat, { syncMessages: false });
  });
}

/** Set (or clear, with "") this chat's author's note override. */
export async function setAuthorsNote(
  userId: string,
  chatId: string,
  note: string
): Promise<ChatSession> {
  return withLock(lockKey(userId, chatId), async () => {
    const chat = await readChatById(userId, chatId);
    if (!chat) throw new Error("Chat not found");
    chat.authorsNote = note.trim();
    return persistChat(userId, chat, { syncMessages: false });
  });
}

/**
 * Soft-delete a chat: permanently hide it from every loob surface (history
 * list, rail, resume, direct URL) WITHOUT removing its file from disk. The
 * conversation data still exists on the server — deletion is recorded in the
 * trash registry (see chat-trash.ts) rather than via an unlink. This is what
 * makes "Delete forever" safe by construction: there is no destructive write.
 */
export async function deleteChat(userId: string, chatId: string): Promise<void> {
  // Take the chat lock so the read + delete-mark is atomic against concurrent
  // appends, then update pointers under the pointer lock. Acquired sequentially
  // (never nested) so the two locks can't deadlock.
  const chat = await withLock(lockKey(userId, chatId), async () => {
    const existing = await readChatById(userId, chatId);
    if (!existing) return null;
    await markChatDeleted(userId, chatId);
    return existing;
  });
  if (!chat) return;
  await withLock(lockKey(userId, POINTERS_KEY), async () => {
    if ((await readActivePointer(userId, chat.characterId)) === chatId) {
      await clearActivePointer(userId, chat.characterId);
    }
  });
  // A deleted chat is no longer "archived" — drop any archive entry so the two
  // registries stay disjoint and the chat can't reappear under either toggle.
  await removeFromArchive(userId, chatId);
  scheduleStatsRefresh(userId);
}

/**
 * Wipe messages but keep the chat session shell around (preserves the id so
 * the user is not yanked to a new URL).
 */
export async function clearChat(userId: string, chatId: string): Promise<ChatSession> {
  return withLock(lockKey(userId, chatId), async () => {
    const chat = await readChatById(userId, chatId);
    if (!chat) throw new Error("Chat not found");
    chat.messages = [];
    chat.summary = "";
    chat.summarisedThrough = 0;
    chat.vectorIndexedThrough = 0;
    chat.title = "";
    return commitMessageChange(userId, chat, async (c) => {
      await c.query(`DELETE FROM chat_message WHERE chat_id = $1`, [chat.id]);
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

export async function listChatsForCharacter(
  userId: string,
  characterId: string
): Promise<ChatSession[]> {
  const all = await listChats(userId);
  return all.filter((c) => c.characterId === characterId);
}

export async function getActiveChatMap(userId: string): Promise<Record<string, string>> {
  await ensureChatSchema();
  const { rows } = await pgPool.query<{ character_id: string; chat_id: string }>(
    `SELECT character_id, chat_id FROM chat_active WHERE user_id = $1`,
    [userId]
  );
  const out: Record<string, string> = {};
  for (const r of rows) out[r.character_id] = r.chat_id;
  return out;
}

/**
 * Cheap count of a user's visible (non-deleted) chats. Just a readdir + the
 * deleted registry — no per-file parse — so the admin user list can show a
 * chats column for every user without paying the full read cost. Soft-deleted
 * chats are excluded to match what the user themselves would see.
 */
export async function countChatsForUser(userId: string): Promise<number> {
  await ensureChatSchema();
  const deletedIds = await readDeletedChatIds(userId);
  const { rows } = await pgPool.query<{ id: string }>(`SELECT id FROM chat WHERE user_id = $1`, [
    userId,
  ]);
  return rows.filter((r) => !deletedIds.has(r.id)).length;
}

/**
 * The set of user ids that have at least one chat — used by the admin "Has
 * chats" filter to narrow the SQL user query. A single SELECT DISTINCT.
 */
export async function userIdsWithChats(): Promise<Set<string>> {
  await ensureChatSchema();
  const { rows } = await pgPool.query<{ user_id: string }>(`SELECT DISTINCT user_id FROM chat`);
  return new Set(rows.map((r) => r.user_id));
}

/** Batch {userId -> visible chat count}; per-user failures degrade to 0. */
export async function chatCountsForUsers(
  userIds: string[]
): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  await Promise.all(
    userIds.map(async (id) => {
      try {
        out[id] = await countChatsForUser(id);
      } catch {
        out[id] = 0;
      }
    })
  );
  return out;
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
 * Remove every char-side chat row belonging to a character and drop its active
 * pointer. Used when a character is permanently deleted so we don't leave
 * orphaned chats that resolve to a bare id in the history list. Reclaims ALL of
 * the character's chats, including soft-deleted ones.
 */
export async function deleteChatsForCharacter(
  userId: string,
  characterId: string
): Promise<void> {
  await ensureChatSchema();
  const { rows } = await pgPool.query<{ id: string }>(
    `SELECT id FROM chat WHERE user_id = $1 AND character_id = $2`,
    [userId, characterId]
  );
  await pgPool.query(`DELETE FROM chat WHERE user_id = $1 AND character_id = $2`, [
    userId,
    characterId,
  ]);
  await Promise.all(rows.map((r) => removeFromArchive(userId, r.id)));
  await Promise.all(rows.map((r) => removeFromTrash(userId, r.id)));
  await withLock(lockKey(userId, POINTERS_KEY), async () => {
    await clearActivePointer(userId, characterId);
  });
  scheduleStatsRefresh(userId);
}
