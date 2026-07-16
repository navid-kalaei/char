import { getCharacter, getCharacterSnapshot } from "@/lib/characters/characters";
import { listAllChatsForExport, type ChatSessionForExport } from "@/lib/chat/chats";
import { chatUsageRowsForUser, type ChatUsageRow } from "@/lib/billing/usage-log";
import type { StoredRole } from "@/lib/inference/message-roles";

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

interface ExportedChatMessage {
  /** Stable message id; absent on messages created before message-ids shipped. */
  id?: string;
  role: StoredRole;
  content: string;
  at: number;
  hidden?: boolean;
  /** Present only when the message has alternates (swipes). */
  swipes?: string[];
  swipe_id?: number;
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

function toExportedMessage(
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
  const chats = await listAllChatsForExport(targetUser.id);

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
  // by the pinned cardId (which is snapshot-grained and not a key into the now
  // lineage-keyed getCharacter; after an edit/revert it's a historical cardId
  // that no lineage's currentCardId equals → would always resolve null). The
  // pinned snapshot gives the exact name the chat composes against. Orphaned
  // chats (null lineageId, owner no longer has the character) fall back to the
  // tolerant cardId shim, best-effort. Cached per (lineageId, cardId).
  const nameCache = new Map<string, string | null>();
  async function characterName(
    lineageId: string | null,
    cardId: string
  ): Promise<string | null> {
    const key = `${lineageId ?? ""}:${cardId}`;
    const cached = nameCache.get(key);
    if (cached !== undefined) return cached;
    let name: string | null = null;
    try {
      const c = lineageId
        ? await getCharacterSnapshot(targetUser.id, lineageId, cardId)
        : await getCharacter(targetUser.id, cardId);
      name = c?.name ?? null;
    } catch {
      name = null;
    }
    nameCache.set(key, name);
    return name;
  }

  const exported: ExportedChat[] = [];
  for (const chat of chats) {
    const models = segmentsByChat.get(chat.id) ?? [];
    exported.push({
      id: chat.id,
      characterId: chat.characterId,
      characterName: await characterName(chat.lineageId, chat.characterId),
      title: chat.title,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      archived: chat.archived,
      deleted: chat.deleted,
      summary: chat.summary,
      messageCount: chat.messages.length,
      modelSwitched: models.length > 1,
      models,
      messages: chat.messages.map((m) =>
        toExportedMessage(m, m.id ? genByMessage.get(m.id) : undefined)
      ),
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
