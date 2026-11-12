import { getCharacterSnapshot } from "@/lib/characters/characters";
import { asc, desc, eq, sql } from "drizzle-orm";
import { chat as chatTable, db } from "@/db/index";
import { activityAt, isArchived, isDeleted, messageCount } from "@/lib/chat/chat-list-page";
import { readChatById, type ChatMessage, type ChatSessionForExport } from "@/lib/chat/chats";
import { PRIVATE_CHAT_TITLE } from "@/lib/chat/chat-list-row";
import { isPrivateChat } from "@/lib/chat/private-chat";
import { chatUsageRowsForUser, type ChatUsageRow } from "@/lib/billing/usage-log";

/**
 * Admin-side export of one user's entire chat history. This is the only path
 * that reads chats for a user other than the requester, so it is reachable ONLY
 * from the admin route (withAdmin) — the target userId is never derived
 * from a non-admin session. Everything here takes the target userId explicitly
 * and never trusts client-supplied content.
 */

/**
 * One model generation that produced (a swipe of) a message. A plain reply has
 * a single generation; each regeneration/swipe adds another, mapped to its
 * `swipeId` slot. Derived from usage_event, so it only exists for messages
 * generated after message-ids + per-message metrics shipped. Token counts may
 * be provider-reported or our estimate — `tokenSource` says which.
 */
export interface ExportedMessageGeneration {
  model: string;
  provider: string;
  /** When this generation ran (usage_event timestamp, epoch ms). */
  atMs: number;
  /** Which swipe slot of the message this generation filled (0 = first reply). */
  swipeId: number | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  tokenSource: string;
  /** Server-observed time-to-first-token in ms; null if not measured. */
  ttftMs: number | null;
  /** Server-observed total generation wall time in ms; null if not measured. */
  generationDurationMs: number | null;
}

/** A stored `ChatMessage`, plus the per-message generation metrics only the admin
 *  export carries. Extends rather than restates it — the two must not drift. */
export interface ExportedChatMessage extends ChatMessage {
  /** The model generation(s) behind this message — present on character
   * messages generated after per-message metrics shipped. Usually length 1;
   * length > 1 when the reply was regenerated/swiped. */
  generations?: ExportedMessageGeneration[];
}

/**
 * A distinct model used within a chat, with the timestamp it FIRST ran (for the
 * 2nd+ segment that's the switch moment) and its summed usage. Ordered by first
 * use. Empty when the chat has no recorded generations (e.g. orphaned pre-auth
 * chats, or generations that predate this data).
 */
export interface ExportedChatModelSegment {
  model: string;
  provider: string;
  firstAtMs: number;
  /** Number of generations (replies + regenerations/swipes) on this model. */
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ExportedChat {
  /** The chat's humane SHORT ref (§10 A2). This document is a user-downloadable
   *  artifact and the admin viewer's selection key — a uuid here would resolve
   *  nowhere, while a ref pastes straight into /chats/<char>/<ref>. The
   *  `segmentsByChat` join below is keyed on the uuid, so it looks up by
   *  `chat.id` and only the emitted field is the ref. */
  id: string;
  characterId: string;
  characterName: string | null;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Lifecycle flags so a consumer knows a chat was hidden from the user's UI. */
  archived: boolean;
  deleted: boolean;
  summary: string;
  messageCount: number;
  /** A private (zero-access) chat is exported as metadata ONLY: `title` is the
   *  fixed "Private chat" label, `summary` is "", `messages` is [] — the count
   *  stays so the account's history is still accounted for. */
  private: boolean;
  /** True when more than one model was used across the chat's generations. */
  modelSwitched: boolean;
  /** Distinct models used, ordered by first use (see ExportedChatModelSegment). */
  models: ExportedChatModelSegment[];
  messages: ExportedChatMessage[];
}

export interface ExportedUser {
  id: string;
  email: string | null;
  name: string | null;
}

export interface ChatExport {
  format: "char.chat-export";
  /** v2 added per-chat `models`/`modelSwitched` and per-message `generations`. */
  version: 2;
  exportedAt: string;
  exportedBy: ExportedUser;
  user: ExportedUser;
  chatCount: number;
  chats: ExportedChat[];
}

export function toExportedMessage(
  m: ChatSessionForExport["messages"][number],
  generations?: ExportedMessageGeneration[]
): ExportedChatMessage {
  const out: ExportedChatMessage = { role: m.role, content: m.content, at: m.at };
  if (m.id) out.id = m.id;
  if (m.hidden) out.hidden = true;
  if (m.swipes && m.swipes.length > 1) {
    out.swipes = m.swipes;
    out.swipe_id = m.swipe_id ?? 0;
  }
  if (generations && generations.length > 0) out.generations = generations;
  return out;
}

/**
 * Roll up chat-usage rows into per-chat model segments. Rows MUST be oldest-
 * first (chatUsageRowsForUser orders by created_at ASC), so the first time a
 * model is seen in a chat its timestamp is the earliest — i.e. the switch
 * moment for every segment after the first. Pure: no DB, fully unit-testable.
 */
export function modelSegmentsByChat(
  rows: ChatUsageRow[]
): Map<string, ExportedChatModelSegment[]> {
  const byChat = new Map<string, Map<string, ExportedChatModelSegment>>();
  for (const r of rows) {
    let models = byChat.get(r.chatId);
    if (!models) {
      models = new Map();
      byChat.set(r.chatId, models);
    }
    const seg = models.get(r.model);
    if (!seg) {
      models.set(r.model, {
        model: r.model,
        provider: r.provider,
        firstAtMs: r.atMs,
        requests: 1,
        promptTokens: r.promptTokens,
        completionTokens: r.completionTokens,
        totalTokens: r.totalTokens,
      });
    } else {
      seg.requests += 1;
      seg.promptTokens += r.promptTokens;
      seg.completionTokens += r.completionTokens;
      seg.totalTokens += r.totalTokens;
    }
  }
  const out = new Map<string, ExportedChatModelSegment[]>();
  for (const [chatId, models] of byChat) {
    out.set(chatId, [...models.values()].sort((a, b) => a.firstAtMs - b.firstAtMs));
  }
  return out;
}

/**
 * Group chat-usage rows by the message they produced. Rows without a message_id
 * (summariser, or messages predating message-ids) are skipped. Pure helper.
 */
export function generationsByMessage(
  rows: ChatUsageRow[]
): Map<string, ExportedMessageGeneration[]> {
  const out = new Map<string, ExportedMessageGeneration[]>();
  for (const r of rows) {
    if (!r.messageId) continue;
    let list = out.get(r.messageId);
    if (!list) {
      list = [];
      out.set(r.messageId, list);
    }
    list.push({
      model: r.model,
      provider: r.provider,
      atMs: r.atMs,
      swipeId: r.swipeId,
      promptTokens: r.promptTokens,
      completionTokens: r.completionTokens,
      totalTokens: r.totalTokens,
      tokenSource: r.tokenSource,
      ttftMs: r.ttftMs,
      generationDurationMs: r.generationDurationMs,
    });
  }
  return out;
}

/** The name a chat composes against — its PINNED snapshot's — or null when it
 *  can't be resolved (a since-deleted card), never a throw. Shared with the
 *  admin viewer's transcript so the two read the same name. */
export async function pinnedCharacterName(
  userId: string,
  lineageId: string,
  cardId: string
): Promise<string | null> {
  try {
    return (await getCharacterSnapshot(userId, lineageId, cardId))?.name ?? null;
  } catch {
    return null;
  }
}

/**
 * Build the full export document for a single user's chats. Character display
 * names are resolved best-effort (one lookup per distinct character, cached);
 * an unresolvable character (e.g. since-deleted card) falls back to a null name
 * so the export never fails on a dangling reference.
 */
export async function buildUserChatExport(
  targetUser: ExportedUser,
  exportedBy: ExportedUser,
  nowIso: string
): Promise<ChatExport> {
  // One light row per chat (archived + deleted included, like the old
  // `listAllChatsForExport`), newest activity first. A PRIVATE chat's messages,
  // title and summary are never read at all — only its count and ids; every other
  // chat's transcript is loaded one at a time.
  // ponytail: N+1 reads on an admin-only export; a `skipPrivate` option on
  // chats.ts's bulk loader would make it one query.
  const chatRows = await db
    .select({
      id: chatTable.id,
      shortId: chatTable.shortId,
      characterId: chatTable.characterId,
      lineageId: chatTable.lineageId,
      createdAt: chatTable.createdAt,
      updatedAt: chatTable.updatedAt,
      private: chatTable.private,
      messageCount: messageCount.mapWith(Number),
      archived: sql<boolean>`${isArchived(targetUser.id)}`,
      deleted: sql<boolean>`${isDeleted(targetUser.id)}`,
    })
    .from(chatTable)
    .where(eq(chatTable.userId, targetUser.id))
    .orderBy(desc(activityAt), desc(chatTable.createdAt), asc(chatTable.id));

  // Model/usage enrichment is supplementary observability — never fail an export
  // because the usage log couldn't be read. A miss degrades to empty segments /
  // no per-message generations, exactly like a chat that has no usage rows.
  let usageRows: ChatUsageRow[] = [];
  try {
    usageRows = await chatUsageRowsForUser(targetUser.id);
  } catch (err) {
    console.warn("[chat-export] usage enrichment skipped:", err);
  }
  const segmentsByChat = modelSegmentsByChat(usageRows);
  const genByMessage = generationsByMessage(usageRows);

  // Resolve names by the chat's IDENTITY (lineageId) → its PINNED snapshot, not
  // by the pinned cardId (which is snapshot-grained: after an edit/revert it is
  // a historical cardId no lineage's currentCardId equals, so it would always
  // resolve null). The pinned snapshot gives the exact name the chat composes
  // against. Cached per (lineageId, cardId).
  const nameCache = new Map<string, string | null>();
  async function characterName(lineageId: string, cardId: string): Promise<string | null> {
    const key = `${lineageId}:${cardId}`;
    const cached = nameCache.get(key);
    if (cached !== undefined) return cached;
    const name = await pinnedCharacterName(targetUser.id, lineageId, cardId);
    nameCache.set(key, name);
    return name;
  }

  const exported: ExportedChat[] = [];
  for (const row of chatRows) {
    const models = segmentsByChat.get(row.id) ?? [];
    const isPrivate = isPrivateChat(row);
    const full = isPrivate ? null : await readChatById(targetUser.id, row.id);
    if (!isPrivate && !full) continue; // deleted between the two reads
    exported.push({
      id: row.shortId,
      characterId: row.characterId,
      characterName: await characterName(row.lineageId, row.characterId),
      title: full ? full.title : PRIVATE_CHAT_TITLE,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      archived: row.archived,
      deleted: row.deleted,
      summary: full ? full.summary : "",
      messageCount: full ? full.messages.length : row.messageCount,
      private: isPrivate,
      modelSwitched: models.length > 1,
      models,
      messages: full
        ? full.messages.map((m) => toExportedMessage(m, m.id ? genByMessage.get(m.id) : undefined))
        : [],
    });
  }

  return {
    format: "char.chat-export",
    version: 2,
    exportedAt: nowIso,
    exportedBy,
    user: targetUser,
    chatCount: exported.length,
    chats: exported,
  };
}

/**
 * Reduce an arbitrary string to a filename-safe slug: lowercase, and nothing but
 * [a-z0-9_-]. This is the ONLY thing standing between an attacker-controlled string
 * (a chat title, an email local-part) and a `Content-Disposition` header, so it is an
 * ALLOWLIST — a CR, an LF, a quote or a `;` cannot survive it, so neither can header
 * injection. Every export route derives its filename through this; none interpolates
 * a raw title.
 *
 * Returns "" when nothing survives, so callers must supply their own fallback.
 */
export function slugForFilename(raw: string, maxLength = 40): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
}

/**
 * A filesystem-safe download filename for an export. Derives from the user's
 * email local-part / id (never raw, to avoid header injection or odd chars).
 */
export function exportFilename(user: ExportedUser, nowIso: string): string {
  const base = slugForFilename(user.email?.split("@")[0] || user.id || "user") || "user";
  const date = nowIso.slice(0, 10); // YYYY-MM-DD
  return `char-chats-${base}-${date}.json`;
}

/**
 * Download filename for the user-facing, ST-compatible export of ONE chat. The chat
 * title is attacker-controlled (it comes from an imported filename, or the user's own
 * rename), so it goes through slugForFilename — never into the header raw.
 */
export function stChatExportFilename(title: string, nowIso: string): string {
  const base = slugForFilename(title) || "chat";
  const date = nowIso.slice(0, 10); // YYYY-MM-DD
  return `char-${base}-${date}.jsonl`;
}
