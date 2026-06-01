import { promises as fs } from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { readArchivedChatIds, removeFromArchive } from "./chat-archive";
import { markChatDeleted, readDeletedChatIds, removeFromTrash } from "./chat-trash";

export interface ChatMessage {
  role: "user" | "character";
  content: string;
  at: number;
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
}

const DATA_DIR = path.join(process.cwd(), "data");
const CHATS_DIR = path.join(DATA_DIR, "chats");
const POINTERS_PATH = path.join(DATA_DIR, "active-chats.json");

interface ActivePointers {
  /** characterId -> chatId */
  active: Record<string, string>;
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
const POINTERS_KEY = "\0pointers";
const writeChains = new Map<string, Promise<unknown>>();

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

// Unique temp path per write so two writers never collide on a shared
// "<file>.tmp" even if they somehow run unserialized. Rename is atomic on
// POSIX, so a reader sees either the old or new file, never a half-written one.
let tmpCounter = 0;
async function atomicWriteJson(target: string, data: unknown): Promise<void> {
  const tmp = `${target}.${process.pid}.${tmpCounter++}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), "utf-8");
  await fs.rename(tmp, target);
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
  // Deterministic tiebreaks so equal-activity chats never reshuffle between
  // reads (fs.readdir order is not stable across machines/filesystems).
  if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function safeFilename(id: string): string {
  if (!id || id.includes("/") || id.includes("\\") || id.includes("..")) {
    throw new Error("Invalid chat id");
  }
  return id;
}

function pathFor(id: string): string {
  return path.join(CHATS_DIR, `${safeFilename(id)}.json`);
}

async function ensureDir() {
  await fs.mkdir(CHATS_DIR, { recursive: true });
}

async function readPointers(): Promise<ActivePointers> {
  try {
    const raw = await fs.readFile(POINTERS_PATH, "utf-8");
    const parsed = JSON.parse(raw) as Partial<ActivePointers>;
    return { active: parsed.active ?? {} };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { active: {} };
    throw err;
  }
}

async function writePointers(p: ActivePointers): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await atomicWriteJson(POINTERS_PATH, p);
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

async function persistChat(chat: ChatSession): Promise<ChatSession> {
  await ensureDir();
  const next: ChatSession = { ...chat, updatedAt: Date.now() };
  await atomicWriteJson(pathFor(chat.id), next);
  return next;
}

export async function readChatById(chatId: string): Promise<ChatSession | null> {
  try {
    const raw = await fs.readFile(pathFor(chatId), "utf-8");
    const parsed = JSON.parse(raw) as Partial<ChatSession>;
    if (!parsed.characterId) return null;
    return {
      id: parsed.id ?? chatId,
      characterId: parsed.characterId,
      title: parsed.title ?? "",
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      summary: parsed.summary ?? "",
      summarisedThrough: parsed.summarisedThrough ?? 0,
      vectorIndexedThrough: parsed.vectorIndexedThrough ?? 0,
      createdAt: parsed.createdAt ?? Date.now(),
      updatedAt: parsed.updatedAt ?? Date.now(),
      archived: false,
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

interface GetOrCreateOpts {
  /** Character's opening line (first_mes) — seeded as the first character
   * message when a brand-new chat session is created. Has no effect when an
   * existing session is returned. */
  seedFirstMessage?: string | null;
}

/**
 * Get-or-create the active chat for a character. If the legacy single-file
 * format (data/chats/<characterId>.json) exists for this character we migrate
 * it to a uuid-keyed file and point at it.
 */
export async function getOrCreateActiveChat(
  characterId: string,
  opts: GetOrCreateOpts = {}
): Promise<ChatSession> {
  return withLock(POINTERS_KEY, async () => {
    const pointers = await readPointers();
    const activeId = pointers.active[characterId];
    if (activeId) {
      const existing = await readChatById(activeId);
      if (existing) return existing;
    }

    // Migrate legacy file if present.
    const legacy = await readLegacyChat(characterId);
    if (legacy) {
      const migrated: ChatSession = {
        ...legacy,
        id: randomUUID(),
        characterId,
        title: deriveTitle(legacy),
      };
      await persistChat(migrated);
      pointers.active[characterId] = migrated.id;
      await writePointers(pointers);
      await removeLegacyChat(characterId).catch(() => {});
      return migrated;
    }

    const shell = newChatShell(characterId);
    if (opts.seedFirstMessage?.trim()) {
      shell.messages.push({
        role: "character",
        content: opts.seedFirstMessage.trim(),
        at: shell.createdAt,
      });
    }
    await persistChat(shell);
    pointers.active[characterId] = shell.id;
    await writePointers(pointers);
    return shell;
  });
}

async function readLegacyChat(characterId: string): Promise<ChatSession | null> {
  try {
    const raw = await fs.readFile(pathFor(characterId), "utf-8");
    const parsed = JSON.parse(raw) as Partial<ChatSession> & { characterId?: string };
    // Treat as legacy only if id field is missing (new format always sets id to a UUID).
    if (parsed.id) return null;
    return {
      id: characterId,
      characterId,
      title: parsed.title ?? "",
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      summary: parsed.summary ?? "",
      summarisedThrough: parsed.summarisedThrough ?? 0,
      vectorIndexedThrough: parsed.vectorIndexedThrough ?? 0,
      createdAt: parsed.createdAt ?? Date.now(),
      updatedAt: parsed.updatedAt ?? Date.now(),
      archived: false,
    };
  } catch {
    return null;
  }
}

async function removeLegacyChat(characterId: string): Promise<void> {
  try {
    await fs.unlink(pathFor(characterId));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

export async function startNewChat(
  characterId: string,
  opts: GetOrCreateOpts = {}
): Promise<ChatSession> {
  return withLock(POINTERS_KEY, async () => {
    const pointers = await readPointers();

    // If the current active chat is an empty draft (no user turns), reuse it
    // instead of piling up identical empty seed sessions.
    const activeId = pointers.active[characterId];
    if (activeId) {
      const current = await readChatById(activeId);
      if (current && !current.messages.some((m) => m.role === "user")) {
        return current;
      }
    }

    const shell = newChatShell(characterId);
    if (opts.seedFirstMessage?.trim()) {
      shell.messages.push({
        role: "character",
        content: opts.seedFirstMessage.trim(),
        at: shell.createdAt,
      });
    }
    await persistChat(shell);
    pointers.active[characterId] = shell.id;
    await writePointers(pointers);
    return shell;
  });
}

export async function setActiveChat(characterId: string, chatId: string): Promise<void> {
  const chat = await readChatById(chatId);
  if (!chat) throw new Error("Chat not found");
  if (chat.characterId !== characterId) throw new Error("Chat belongs to a different character");
  await withLock(POINTERS_KEY, async () => {
    const pointers = await readPointers();
    pointers.active[characterId] = chatId;
    await writePointers(pointers);
  });
}

export async function getActiveChatId(characterId: string): Promise<string | null> {
  const pointers = await readPointers();
  return pointers.active[characterId] ?? null;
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
export async function getResumeChatId(characterId: string): Promise<string | null> {
  // Archived chats are hidden from the UI, so never resume into one.
  const chats = (await listChatsForCharacter(characterId)).filter((c) => !c.archived);
  if (chats.length === 0) return null;
  return (chats.find(hasUserTurn) ?? chats[0]).id;
}

/**
 * Resume target per character, for list views (home page). Real conversations
 * win over empty drafts; among equals, the most recent by activity wins.
 */
export async function getResumeChatMap(): Promise<Record<string, string>> {
  const chats = (await listChats()).filter((c) => !c.archived); // recent activity first
  const anyPick: Record<string, string> = {};
  const realPick: Record<string, string> = {};
  for (const c of chats) {
    if (!(c.characterId in anyPick)) anyPick[c.characterId] = c.id;
    if (hasUserTurn(c) && !(c.characterId in realPick)) realPick[c.characterId] = c.id;
  }
  return { ...anyPick, ...realPick }; // real conversations take precedence
}

export async function appendMessage(
  chatId: string,
  message: Omit<ChatMessage, "at">
): Promise<ChatSession> {
  return withLock(chatId, async () => {
    const chat = await readChatById(chatId);
    if (!chat) throw new Error("Chat not found");
    chat.messages.push({ ...message, at: Date.now() });
    if (!chat.title) chat.title = deriveTitle(chat);
    return persistChat(chat);
  });
}

export async function setSummary(
  chatId: string,
  summary: string,
  coveredThrough: number
): Promise<ChatSession> {
  return withLock(chatId, async () => {
    const chat = await readChatById(chatId);
    if (!chat) throw new Error("Chat not found");
    chat.summary = summary;
    chat.summarisedThrough = coveredThrough;
    return persistChat(chat);
  });
}

/** Advance the high-water mark of messages embedded into the vector store. */
export async function setVectorIndexed(
  chatId: string,
  indexedThrough: number
): Promise<void> {
  await withLock(chatId, async () => {
    const chat = await readChatById(chatId);
    if (!chat) return;
    if (indexedThrough <= chat.vectorIndexedThrough) return;
    chat.vectorIndexedThrough = indexedThrough;
    await persistChat(chat);
  });
}

/** Replace the text of a single message in place (user or character turn). */
export async function editMessage(
  chatId: string,
  index: number,
  content: string
): Promise<ChatSession> {
  return withLock(chatId, async () => {
    const chat = await readChatById(chatId);
    if (!chat) throw new Error("Chat not found");
    if (index < 0 || index >= chat.messages.length) {
      throw new Error("Message index out of range");
    }
    chat.messages[index] = { ...chat.messages[index], content };
    // Derived memory built from the old text is now stale for this point on.
    // Re-summarise / re-embed from the edit forward.
    if (index < chat.summarisedThrough) {
      chat.summary = "";
      chat.summarisedThrough = 0;
    }
    if (index < chat.vectorIndexedThrough) chat.vectorIndexedThrough = index;
    return persistChat(chat);
  });
}

/**
 * Drop every message from `fromIndex` onward (the "rewind"/branch primitive
 * behind regenerate and delete-from-here). Derived memory that covered the
 * removed turns is reset so it can't resurface them.
 */
export async function truncateMessages(
  chatId: string,
  fromIndex: number
): Promise<ChatSession> {
  return withLock(chatId, async () => {
    const chat = await readChatById(chatId);
    if (!chat) throw new Error("Chat not found");
    if (fromIndex < 0) throw new Error("Bad index");
    chat.messages = chat.messages.slice(0, fromIndex);
    if (fromIndex <= chat.summarisedThrough) {
      chat.summary = "";
      chat.summarisedThrough = 0;
    }
    if (fromIndex < chat.vectorIndexedThrough) chat.vectorIndexedThrough = fromIndex;
    return persistChat(chat);
  });
}

export async function renameChat(chatId: string, title: string): Promise<ChatSession> {
  return withLock(chatId, async () => {
    const chat = await readChatById(chatId);
    if (!chat) throw new Error("Chat not found");
    chat.title = title.trim();
    return persistChat(chat);
  });
}

/**
 * Soft-delete a chat: permanently hide it from every loob surface (history
 * list, rail, resume, direct URL) WITHOUT removing its file from disk. The
 * conversation data still exists on the server — deletion is recorded in the
 * trash registry (see chat-trash.ts) rather than via an unlink. This is what
 * makes "Delete forever" safe by construction: there is no destructive write.
 */
export async function deleteChat(chatId: string): Promise<void> {
  // Take the chat lock so the read + delete-mark is atomic against concurrent
  // appends, then update pointers under the pointer lock. Acquired sequentially
  // (never nested) so the two locks can't deadlock.
  const chat = await withLock(chatId, async () => {
    const existing = await readChatById(chatId);
    if (!existing) return null;
    await markChatDeleted(chatId);
    return existing;
  });
  if (!chat) return;
  await withLock(POINTERS_KEY, async () => {
    const pointers = await readPointers();
    if (pointers.active[chat.characterId] === chatId) {
      delete pointers.active[chat.characterId];
      await writePointers(pointers);
    }
  });
  // A deleted chat is no longer "archived" — drop any archive entry so the two
  // registries stay disjoint and the chat can't reappear under either toggle.
  await removeFromArchive(chatId);
}

/**
 * Wipe messages but keep the chat session shell around (preserves the id so
 * the user is not yanked to a new URL).
 */
export async function clearChat(chatId: string): Promise<ChatSession> {
  return withLock(chatId, async () => {
    const chat = await readChatById(chatId);
    if (!chat) throw new Error("Chat not found");
    chat.messages = [];
    chat.summary = "";
    chat.summarisedThrough = 0;
    chat.vectorIndexedThrough = 0;
    chat.title = "";
    return persistChat(chat);
  });
}

export async function listChats(): Promise<ChatSession[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(CHATS_DIR);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const [archivedIds, deletedIds] = await Promise.all([
    readArchivedChatIds(),
    readDeletedChatIds(),
  ]);
  const out: ChatSession[] = [];
  for (const file of entries) {
    if (!file.endsWith(".json")) continue;
    if (file.endsWith(".tmp.json")) continue;
    const id = file.replace(/\.json$/i, "");
    // Soft-deleted chats keep their file on disk but are permanently hidden
    // from every listing, rail, and resume path — skip them here so no
    // consumer ever sees one.
    if (deletedIds.has(id)) continue;
    const chat = await readChatById(id);
    if (chat) {
      chat.archived = archivedIds.has(chat.id);
      out.push(chat);
    }
  }
  // Most-recent conversation first, with deterministic tiebreaks so the order
  // is stable across reads (see byRecentActivity / lastActivityAt).
  out.sort(byRecentActivity);
  return out;
}

export async function listChatsForCharacter(characterId: string): Promise<ChatSession[]> {
  const all = await listChats();
  return all.filter((c) => c.characterId === characterId);
}

export async function getActiveChatMap(): Promise<Record<string, string>> {
  const pointers = await readPointers();
  return { ...pointers.active };
}

/**
 * Every chat file for a character regardless of archive/soft-delete state.
 * For cleanup paths (character hard-delete) that must not skip hidden chats.
 */
async function listAllChatsUnfiltered(characterId: string): Promise<ChatSession[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(CHATS_DIR);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const out: ChatSession[] = [];
  for (const file of entries) {
    if (!file.endsWith(".json") || file.endsWith(".tmp.json")) continue;
    const chat = await readChatById(file.replace(/\.json$/i, ""));
    if (chat && chat.characterId === characterId) out.push(chat);
  }
  return out;
}

/**
 * Remove every loob-side chat session belonging to a character and drop its
 * active pointer. Used when a character is permanently deleted so we don't
 * leave orphaned chats that resolve to a bare id in the history list.
 */
export async function deleteChatsForCharacter(characterId: string): Promise<void> {
  // Hard character delete must reclaim ALL of the character's chat files,
  // including soft-deleted ones (which listChats deliberately hides). Scan the
  // directory directly rather than via listChatsForCharacter so an orphaned
  // file can't survive its character.
  const chats = await listAllChatsUnfiltered(characterId);
  await Promise.all(
    chats.map((chat) =>
      fs.unlink(pathFor(chat.id)).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== "ENOENT") throw err;
      })
    )
  );
  await Promise.all(chats.map((chat) => removeFromArchive(chat.id)));
  await Promise.all(chats.map((chat) => removeFromTrash(chat.id)));
  await withLock(POINTERS_KEY, async () => {
    const pointers = await readPointers();
    if (pointers.active[characterId] !== undefined) {
      delete pointers.active[characterId];
      await writePointers(pointers);
    }
  });
}
