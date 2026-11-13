import { and, asc, count, desc, eq, exists, inArray, not, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import {
  characterCard,
  characterLineage,
  chat,
  chatActive,
  chatArchive,
  chatDeleted,
  chatMessage,
  db,
} from "@/db/index";
import { characterAvatarUrl } from "@/lib/api-urls";
import { accountDisplayName } from "@/lib/auth/current-user";
import { type ChatSort, type ChatView } from "@/lib/chat/chat-list-arrange";
import { PRIVATE_CHAT_TITLE, type ChatRow } from "@/lib/chat/chat-list-row";
import { isPrivateChat } from "@/lib/chat/private-chat";
import { isEnvelope } from "@/lib/private-chat/envelope";
import { getActiveChatMap } from "@/lib/chat/chats";
import { plainExcerpt } from "@/lib/community/excerpt";
import { livePublishedChatsBySource } from "@/lib/community/published-chats";
import { getStoryReactionCountMap } from "@/lib/community/reactions";
import { publishedChatUrl } from "@/lib/community/urls";
import { listPersonas } from "@/lib/personas/personas";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { applyTemplating } from "@/lib/prompts/templating";
import { formatRelativeTime } from "@/lib/relative-time";
import { escapeLike, searchTerms } from "@/lib/search-terms";
import { timeframeCutoff, type Timeframe } from "@/lib/timeframe";
import { assertNever } from "@/lib/utils";

const ACTIVITY_DATE = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

/** A chat whose character was deleted with `?keep=chats`: the conversations
 *  were kept on purpose, so they stay listed and openable under this label. */
const DELETED_CHARACTER_NAME = "Deleted character";

// ── The predicates, each derived in SQL (mobile M-24 for /chats) ────────────
//
// Every per-chat subquery below is bound by `chat_message`'s UNIQUE (chat_id,
// seq) index — the latest message is `ORDER BY seq DESC LIMIT 1`, the count an
// index-only scan — so no new index or denormalized column is needed.
// Subqueries go through the builder, never a raw `sql` string: a one-table
// select prints its columns unqualified, so a raw `= ${chat.id}` would bind to
// the subquery's own `id`.

/** Soft-deleted chats are hidden from every listing (`listChats`'s rule). */
function listed(userId: string) {
  return and(eq(chat.userId, userId), not(isDeleted(userId)));
}

/** In the user's trash (soft-deleted — the row survives). */
export function isDeleted(userId: string) {
  return exists(
    db
      .select({ one: sql`1` })
      .from(chatDeleted)
      .where(and(eq(chatDeleted.userId, userId), eq(chatDeleted.itemId, chat.id))),
  );
}

export function isArchived(userId: string) {
  return exists(
    db
      .select({ one: sql`1` })
      .from(chatArchive)
      .where(and(eq(chatArchive.userId, userId), eq(chatArchive.itemId, chat.id))),
  );
}

/** The character's ACTIVE chat — the one it opens to, never bulk-deleted. */
function isActiveChat(userId: string) {
  return exists(
    db
      .select({ one: sql`1` })
      .from(chatActive)
      .where(and(eq(chatActive.userId, userId), eq(chatActive.chatId, chat.id))),
  );
}

/** `previewFor`'s `isEmpty` rule, inverted: a chat with at least one USER turn
 *  is a conversation; one holding only the character's opener is a draft. */
const hasUserTurn = exists(
  db
    .select({ one: sql`1` })
    .from(chatMessage)
    .where(and(eq(chatMessage.chatId, chat.id), eq(chatMessage.role, "user"))),
);

/** The chat's latest message (by seq) — what the row's preview shows. */
export function latestMessage(col: PgColumn) {
  return db
    .select({ v: col })
    .from(chatMessage)
    .where(eq(chatMessage.chatId, chat.id))
    .orderBy(desc(chatMessage.seq))
    .limit(1);
}

/** `lastActivityAt`: the last message's time, or createdAt for a chat with no
 *  messages. Deliberately NOT updatedAt — a rename or a background summary must
 *  not reshuffle the list. */
export const activityAt = sql<number>`coalesce((${latestMessage(chatMessage.at)}), ${chat.createdAt})`;

export const messageCount = sql<number>`(${db.select({ n: count() }).from(chatMessage).where(eq(chatMessage.chatId, chat.id))})`;

/** What the row shows as the character — needs the lineage + card joins. */
const characterName = sql<string>`case when ${characterLineage.deletedAt} is null then coalesce(${characterCard.card}->>'name', '') else ${DELETED_CHARACTER_NAME} end`;

/** The row's title: the chat's own, else "Draft" / "New chat" (page.tsx's rule). */
const displayTitle = sql<string>`coalesce(nullif(${chat.title}, ''), case when ${hasUserTurn} then 'New chat' else 'Draft' end)`;

/** Which view a chat is in — every chat is in exactly one (`chatViewOf`):
 *  archived wins over empty, so an archived draft is archived, not a draft. */
function inView(userId: string, view: ChatView): SQL {
  switch (view) {
    case "conversations":
      return sql`(not ${isArchived(userId)} and ${hasUserTurn})`;
    case "drafts":
      return sql`(not ${isArchived(userId)} and not ${hasUserTurn})`;
    case "archived":
      return isArchived(userId);
    default:
      return assertNever(view);
  }
}

/** Last ACTIVE within the window (`timeframeCutoff`); `any` binds nothing. */
function withinWindow(time: Timeframe, now: number): SQL | undefined {
  const cutoff = timeframeCutoff(time, now);
  return cutoff === null ? undefined : sql`${activityAt} >= ${cutoff}`;
}

/**
 * What a /chats search reads: what the row SHOWS — the character, the title
 * and the latest message (the search box promises "Character, title, or
 * latest message", so an older message's words never match). Each term must
 * appear somewhere (`search-terms.ts`); case-insensitive, `%`/`_` literal.
 */
function matchesSearch(terms: readonly string[]): SQL | undefined {
  if (terms.length === 0) return undefined;
  // A private chat is searchable by its CHARACTER only (metadata): its title and
  // message text are never matched — and the CASE keeps the message subquery from
  // even being evaluated for it (private-encrypted-chats.md §5.3).
  const haystack = sql`concat_ws(' ', case when ${chat.private} then ${PRIVATE_CHAT_TITLE} else ${displayTitle} end, ${characterName}, case when ${chat.private} then '' else (${latestMessage(chatMessage.content)}) end)`;
  return and(...terms.map((t) => sql`${haystack} ilike ${`%${escapeLike(t)}%`}`));
}

/** The page's base: a chat with its character, for the name. A lineage row
 *  always exists (`chat.lineage_id` is NOT NULL and FK-backed), so the inner
 *  joins never drop a chat. */
function chatsWithCharacter() {
  return db
    .select({ id: chat.id })
    .from(chat)
    .innerJoin(characterLineage, eq(characterLineage.id, chat.lineageId))
    .innerJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId));
}

/** Every ORDER BY ends in the same deterministic tie-break as `listChats`
 *  (activity, then createdAt, then the id), so a row never moves between pages
 *  even when two chats share an activity timestamp. */
function orderFor(sort: ChatSort): SQL[] {
  const recent = [desc(activityAt), desc(chat.createdAt), asc(chat.id)];
  switch (sort) {
    case "recent":
      return recent;
    case "oldest":
      return [asc(activityAt), asc(chat.createdAt), asc(chat.id)];
    case "messages":
      return [desc(messageCount), ...recent];
    case "character":
      return [sql`lower(${characterName})`, ...recent];
    default:
      return assertNever(sort);
  }
}

export interface ChatListQuery {
  view: ChatView;
  sort: ChatSort;
  time: Timeframe;
  /** Free text, already clipped by `normalizeQuery`; "" = no search. */
  q: string;
  offset: number;
  limit: number;
  /** The server's clock (`displayNowMs`) — the window is measured against it. */
  now: number;
}

/**
 * One page of the /chats list: view, window, search and sort evaluated over
 * the user's WHOLE history in Postgres, in one request, with the counts the
 * header needs from the same predicates. The page renders page 0 from this;
 * `GET /api/chats` serves every later one (the /characters shape, M-24).
 */
export async function loadChatListPage(
  userId: string,
  { view, sort, time, q, offset, limit, now }: ChatListQuery,
): Promise<{ items: ChatRow[]; total: number; counts: Record<ChatView, number>; clearableDrafts: number }> {
  const where = and(listed(userId), inView(userId, view), withinWindow(time, now), matchesSearch(searchTerms(q)));
  const [page, totals, tabs] = await Promise.all([
    chatsWithCharacter().where(where).orderBy(...orderFor(sort)).limit(limit).offset(offset),
    // Same joins and predicate as the page, so "N of M" counts what it lists.
    db
      .select({ n: count() })
      .from(chat)
      .innerJoin(characterLineage, eq(characterLineage.id, chat.lineageId))
      .innerJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId))
      .where(where),
    // The tab counts partition the user's chats — deliberately UNFILTERED by
    // search or window (`chatViewCounts`): a count that moved as you typed
    // would read as the list losing rows. The clearable-drafts count rides the
    // same scan: drafts the bulk delete would REALLY delete, never the chat a
    // character opens to.
    db
      .select({
        conversations: sql<number>`count(*) filter (where ${inView(userId, "conversations")})`.mapWith(Number),
        drafts: sql<number>`count(*) filter (where ${inView(userId, "drafts")})`.mapWith(Number),
        archived: sql<number>`count(*) filter (where ${inView(userId, "archived")})`.mapWith(Number),
        clearable: sql<number>`count(*) filter (where ${inView(userId, "drafts")} and not ${isActiveChat(userId)})`.mapWith(Number),
      })
      .from(chat)
      .where(listed(userId)),
  ]);
  const tab = tabs[0] ?? { conversations: 0, drafts: 0, archived: 0, clearable: 0 };
  return {
    items: await chatRows(userId, page.map((r) => r.id)),
    total: totals[0]?.n ?? 0,
    counts: { conversations: tab.conversations, drafts: tab.drafts, archived: tab.archived },
    clearableDrafts: tab.clearable,
  };
}

/** The drafts "Clear drafts" deletes: every live, unarchived chat without a
 *  user turn that is NOT its character's active chat — over the user's whole
 *  history, not the page the browser holds. */
export async function clearableDraftIds(userId: string): Promise<string[]> {
  const rows = await db
    .select({ id: chat.id })
    .from(chat)
    .where(and(listed(userId), inView(userId, "drafts"), not(isActiveChat(userId))))
    .orderBy(asc(chat.id));
  return rows.map((r) => r.id);
}

/** The page's rows, shaped — only for the ids the page query picked, in that
 *  order. The preview, count and flags are the same expressions the page
 *  query sorted and searched by, so a row can never disagree with its page. */
async function chatRows(userId: string, ids: string[]): Promise<ChatRow[]> {
  if (ids.length === 0) return [];
  const [rows, personaStore, accountName, activeMap, publishedBySource, reactions] = await Promise.all([
    db
      .select({
        id: chat.id,
        chatRef: chat.shortId,
        characterRef: characterLineage.shortId,
        cardId: characterLineage.currentCardId,
        characterDeleted: sql<boolean>`${characterLineage.deletedAt} is not null`,
        characterName,
        title: chat.title,
        private: chat.private,
        wrappedDek: chat.wrappedDek,
        updatedAt: chat.updatedAt,
        activityAt: activityAt.mapWith(Number),
        messageCount: messageCount.mapWith(Number),
        lastRole: sql<string | null>`(${latestMessage(chatMessage.role)})`,
        // Never even read a private chat's text.
        lastContent: sql<string | null>`case when ${chat.private} then null else (${latestMessage(chatMessage.content)}) end`,
        isEmpty: sql<boolean>`not ${hasUserTurn}`,
        archived: sql<boolean>`${isArchived(userId)}`,
      })
      .from(chat)
      .innerJoin(characterLineage, eq(characterLineage.id, chat.lineageId))
      .innerJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId))
      .where(and(eq(chat.userId, userId), inArray(chat.id, ids))),
    listPersonas(userId),
    accountDisplayName(userId),
    getActiveChatMap(userId),
    livePublishedChatsBySource(userId),
    getStoryReactionCountMap(),
  ]);
  const activePersona = personaStore.personas.find((p) => p.id === personaStore.activeId) ?? null;
  const userName = resolveUserName(activePersona?.name, accountName);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    if (!r) return [];
    // `previewFor`: the latest message, "You: " when it is the user's.
    const preview = r.lastContent
      ? `${r.lastRole === "user" ? "You: " : ""}${applyTemplating(r.lastContent, r.characterName, userName)}`
      : "";
    const isPrivate = isPrivateChat(r);
    // A private chat is never published (publishChat refuses it), and its row
    // carries no text-derived field.
    const publication = isPrivate ? null : (publishedBySource.get(r.id) ?? null);
    return [
      {
        characterRef: r.characterRef,
        chatRef: r.chatRef,
        characterName: r.characterName,
        characterAvatar: r.characterDeleted ? "" : characterAvatarUrl(r.cardId),
        title: isPrivate ? PRIVATE_CHAT_TITLE : r.title || (r.isEmpty ? "Draft" : "New chat"),
        preview: isPrivate ? "" : plainExcerpt(preview),
        messageCount: r.messageCount,
        updatedAt: r.updatedAt,
        activityAt: r.activityAt,
        activityLabel: formatRelativeTime(r.activityAt),
        activityTitle: `Last active ${ACTIVITY_DATE.format(new Date(r.activityAt))}`,
        isActive: activeMap.get(r.characterRef) === r.chatRef,
        private: isPrivate,
        // Ciphertext, so it may cross; only the browser can turn it into a title.
        ...(isPrivate
          ? { wrappedDek: r.wrappedDek ?? "", encryptedTitle: isEnvelope(r.title) ? r.title : "" }
          : {}),
        isEmpty: r.isEmpty,
        archived: r.archived,
        published: publication
          ? {
              url: publishedChatUrl(publication.publicId, publication.title),
              anonymous: publication.anonymous,
              viewCount: publication.viewCount,
              forkCount: publication.forkCount,
              reactionCount: reactions[publication.publicId] ?? 0,
            }
          : null,
      },
    ];
  });
}
