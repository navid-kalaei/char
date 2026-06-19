import { getCharacter } from "./characters";
import { listAllChatsForExport, type ChatSessionForExport } from "./chats";

/**
 * Admin-side export of one user's entire chat history. This is the only path
 * that reads chats for a user other than the requester, so it is reachable ONLY
 * from the admin route (requireAdminApi) — the target userId is never derived
 * from a non-admin session. Everything here takes the target userId explicitly
 * and never trusts client-supplied content.
 */

export interface ExportedChatMessage {
  role: "user" | "character";
  content: string;
  at: number;
  hidden?: boolean;
  /** Present only when the message has alternates (swipes). */
  swipes?: string[];
  swipe_id?: number;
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
  messages: ExportedChatMessage[];
}

export interface ExportedUser {
  id: string;
  email: string | null;
  name: string | null;
}

export interface ChatExport {
  format: "loob.chat-export";
  version: 1;
  exportedAt: string;
  exportedBy: ExportedUser;
  user: ExportedUser;
  chatCount: number;
  chats: ExportedChat[];
}

function toExportedMessage(m: ChatSessionForExport["messages"][number]): ExportedChatMessage {
  const out: ExportedChatMessage = { role: m.role, content: m.content, at: m.at };
  if (m.hidden) out.hidden = true;
  if (m.swipes && m.swipes.length > 1) {
    out.swipes = m.swipes;
    out.swipe_id = m.swipe_id ?? 0;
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

  const nameCache = new Map<string, string | null>();
  async function characterName(characterId: string): Promise<string | null> {
    if (nameCache.has(characterId)) return nameCache.get(characterId)!;
    let name: string | null = null;
    try {
      const c = await getCharacter(targetUser.id, characterId);
      name = c?.name ?? null;
    } catch {
      name = null;
    }
    nameCache.set(characterId, name);
    return name;
  }

  const exported: ExportedChat[] = [];
  for (const chat of chats) {
    exported.push({
      id: chat.id,
      characterId: chat.characterId,
      characterName: await characterName(chat.characterId),
      title: chat.title,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      archived: chat.archived,
      deleted: chat.deleted,
      summary: chat.summary,
      messageCount: chat.messages.length,
      messages: chat.messages.map(toExportedMessage),
    });
  }

  return {
    format: "loob.chat-export",
    version: 1,
    exportedAt: nowIso,
    exportedBy,
    user: targetUser,
    chatCount: exported.length,
    chats: exported,
  };
}

/**
 * A filesystem-safe download filename for an export. Derives from the user's
 * email local-part / id (never raw, to avoid header injection or odd chars).
 */
export function exportFilename(user: ExportedUser, nowIso: string): string {
  const base =
    (user.email?.split("@")[0] || user.id || "user")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "user";
  const date = nowIso.slice(0, 10); // YYYY-MM-DD
  return `loob-chats-${base}-${date}.json`;
}
