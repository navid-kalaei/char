import { and, asc, count, desc, eq, exists, ilike, inArray, not, or, sql, type SQL } from "drizzle-orm";
import type { SelectedFields } from "drizzle-orm/pg-core";
import { characterCard, chat, chatMessage, db } from "@/db/index";
import { chatModelTimelines } from "@/lib/analytics/admin-analytics";
import {
  adminChatLabel,
  type AdminChatListPage,
  type AdminChatTranscript,
} from "@/lib/chat/admin-chat-wire";
import { pinnedCharacterName, toExportedMessage } from "@/lib/chat/chat-export";
import { activityAt, isArchived, isDeleted, messageCount } from "@/lib/chat/chat-list-page";
import { PRIVATE_CHAT_TITLE } from "@/lib/chat/chat-list-row";
import { readChatById } from "@/lib/chat/chats";
import { isPrivateChat } from "@/lib/chat/private-chat";
import { escapeLike, searchTerms } from "@/lib/search-terms";

/**
 * The admin chat viewer's reads (`/admin/users/[userId]/chats`): one page of a
 * user's chats, searched and ordered in Postgres, and ONE transcript on
 * demand. It used to ship `buildUserChatExport` — every message of every chat —
 * to the browser and filter there. Callers are admin-gated
 * (`requireAdmin`/`withAdmin`); `targetUserId` is the uuid THEY resolved from
 * the path ref, and every read below is scoped by it (rule 6).
 *
 * Deleted (and archived) chats are INCLUDED, flagged — the export
 * (`listAllChatsForExport`) includes them and this viewer has always been its
 * read-only mirror.
 */

/** The pinned snapshot's name (`pinnedCharacterName` reads the same card). */
const characterName = sql<string | null>`${characterCard.card}->>'name'`;

/** The chat's first user line — the label when it has no title. */
const firstUserLine = sql<string | null>`case when ${chat.private} then null else (${db
  .select({ v: chatMessage.content })
  .from(chatMessage)
  .where(and(eq(chatMessage.chatId, chat.id), eq(chatMessage.role, "user")))
  .orderBy(asc(chatMessage.seq))
  .limit(1)}) end`;

/**
 * Every term appears SOMEWHERE — the title, the character name, or the body of
 * ANY message (this surface promises full-text, unlike /chats). Per term, so
 * "dragon tavern" matches a chat titled "Dragon" whose message 200 mentions a
 * tavern. The body EXISTS is bound by `chat_message_chat_idx`: it scans one
 * user's messages, never the table (EXPLAIN in the Prompt 6 leftovers).
 *
 * A PRIVATE chat matches on its character's name only — never its title or any
 * message body (§5.3: the admin viewer is blind to private text).
 */
function matchesSearch(terms: readonly string[]): SQL | undefined {
  if (terms.length === 0) return undefined;
  return and(
    ...terms.map((t) => {
      const pattern = `%${escapeLike(t)}%`;
      return or(
        sql`concat_ws(' ', case when ${chat.private} then '' else ${chat.title} end, ${characterName}) ilike ${pattern}`,
        and(
          not(chat.private),
          exists(
            db
              .select({ one: sql`1` })
              .from(chatMessage)
              .where(and(eq(chatMessage.chatId, chat.id), ilike(chatMessage.content, pattern))),
          ),
        ),
      );
    }),
  );
}

/** A chat with its pinned card (left: a dangling card degrades to a null name). */
function chatsWithCard<T extends SelectedFields>(cols: T) {
  return db.select(cols).from(chat).leftJoin(characterCard, eq(characterCard.cardId, chat.characterId));
}

export async function listUserChatsForAdmin(
  targetUserId: string,
  { q, offset, limit }: { q: string; offset: number; limit: number },
): Promise<AdminChatListPage> {
  const where = and(eq(chat.userId, targetUserId), matchesSearch(searchTerms(q)));
  const [page, totals] = await Promise.all([
    chatsWithCard({ id: chat.id })
      .where(where)
      // Last activity, then the same tie-breaks as `listChats`, so a row never
      // moves between pages when two chats share a timestamp.
      .orderBy(desc(activityAt), desc(chat.createdAt), asc(chat.id))
      .limit(limit)
      .offset(offset),
    // Same joins + predicate, so `total` counts what the pages list.
    chatsWithCard({ n: count() }).where(where),
  ]);
  const ids = page.map((r) => r.id);
  if (ids.length === 0) return { items: [], total: totals[0]?.n ?? 0 };
  const [rows, timelines] = await Promise.all([
    chatsWithCard({
      id: chat.id,
      chatRef: chat.shortId,
      // Masked in SQL: a private chat's title never leaves the database.
      title: sql<string>`case when ${chat.private} then '' else ${chat.title} end`,
      private: chat.private,
      characterId: chat.characterId,
      characterName,
      firstUserLine,
      messageCount: messageCount.mapWith(Number),
      lastActivityAt: activityAt.mapWith(Number),
      archived: sql<boolean>`${isArchived(targetUserId)}`,
      deleted: sql<boolean>`${isDeleted(targetUserId)}`,
    }).where(and(eq(chat.userId, targetUserId), inArray(chat.id, ids))),
    chatModelTimelines(targetUserId, ids),
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const items = ids.flatMap((id) => {
    const r = byId.get(id);
    if (!r) return [];
    return [
      {
        chatRef: r.chatRef,
        // A private chat's label is fixed; its title and first line are masked in SQL.
        title: isPrivateChat(r) ? PRIVATE_CHAT_TITLE : adminChatLabel(r.title, r.firstUserLine),
        characterId: r.characterId,
        characterName: r.characterName,
        messageCount: r.messageCount,
        lastActivityAt: r.lastActivityAt,
        modelSummary: [...new Set((timelines[r.chatRef] ?? []).map((t) => t.model))],
        archived: r.archived,
        deleted: r.deleted,
        private: isPrivateChat(r),
      },
    ];
  });
  return { items, total: totals[0]?.n ?? 0 };
}

/**
 * ONE chat, as the viewer renders it: the export's message shape (swipes,
 * hidden) and the model timeline the switch markers are drawn from. Null for a
 * ref that is not this user's (another user's chat reads exactly like a
 * missing one). Every call is an admin reading another user's private
 * conversation, so it leaves the same `[admin]` breadcrumb the export does.
 */
export async function loadAdminChatTranscript(
  adminId: string,
  targetUserId: string,
  chatRef: string,
): Promise<AdminChatTranscript | null> {
  const found = await db
    .select({
      id: chat.id,
      lineageId: chat.lineageId,
      shortId: chat.shortId,
      characterId: chat.characterId,
      createdAt: chat.createdAt,
      private: chat.private,
      messageCount: messageCount.mapWith(Number),
      archived: sql<boolean>`${isArchived(targetUserId)}`,
      deleted: sql<boolean>`${isDeleted(targetUserId)}`,
    })
    .from(chat)
    .where(and(eq(chat.userId, targetUserId), eq(chat.shortId, chatRef)))
    .limit(1);
  const head = found[0];
  if (!head) return null;
  // A private chat: metadata only. The transcript is never even loaded, so no
  // text (title, summary, messages) can reach the response by a later edit.
  if (isPrivateChat(head)) {
    const [name, timelines] = await Promise.all([
      pinnedCharacterName(targetUserId, head.lineageId, head.characterId),
      chatModelTimelines(targetUserId, [head.id]),
    ]);
    console.info(`[admin] chat read (private, metadata only) — admin=${adminId} target=${targetUserId} chat=${chatRef}`);
    return {
      chat: {
        chatRef: head.shortId,
        title: PRIVATE_CHAT_TITLE,
        characterId: head.characterId,
        characterName: name,
        messageCount: head.messageCount,
        createdAt: head.createdAt,
        summary: "",
        archived: head.archived,
        deleted: head.deleted,
        private: true,
        messages: [],
      },
      timeline: timelines[head.shortId] ?? [],
    };
  }
  const full = await readChatById(targetUserId, head.id);
  if (!full) return null;
  const [name, timelines] = await Promise.all([
    pinnedCharacterName(targetUserId, head.lineageId, full.characterId),
    chatModelTimelines(targetUserId, [head.id]),
  ]);
  console.info(`[admin] chat read — admin=${adminId} target=${targetUserId} chat=${chatRef}`);
  return {
    chat: {
      chatRef: full.shortId,
      title: adminChatLabel(full.title, full.messages.find((m) => m.role === "user")?.content),
      characterId: full.characterId,
      characterName: name,
      messageCount: full.messages.length,
      createdAt: full.createdAt,
      summary: full.summary,
      archived: head.archived,
      deleted: head.deleted,
      private: false,
      messages: full.messages.map((m) => toExportedMessage(m)),
    },
    timeline: timelines[full.shortId] ?? [],
  };
}
