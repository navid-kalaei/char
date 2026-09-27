// Message highlights (community slice 5c — character wireframe §01): the
// most-reacted moments across a character's public chats, the section that makes
// the page feel inhabited before a visitor has read a single story.
//
// The ranking currency is `reaction`, whose PK is
// `(target_kind, target_id, emoji, user_id)` — so "count the reactions per
// message" is an index-only aggregate over the `chat_message` slice of that PK,
// with the character's chat ids as a filter on `split_part(target_id, ':', 1)`
// (the §4 composite id, parsed by the ONE parser in types.ts on the way back).
//
// Driving from `reaction` rather than from the messages is deliberate: a
// character can have thousands of published messages and only dozens of
// reactions, so the scarce table is the one to scan.
//
// EXPLAIN'd at 200k rows (rule 14): Index Only Scan on the reaction PK with the
// chat-id list as a filter — never a seq scan, and no heap fetches.
// ponytail: the aggregate reads the whole `chat_message` slice of that index, so
// it scales with PLATFORM-wide message reactions, not with this character's. Fine
// at launch volume; the upgrade when it isn't is a functional index on
// `split_part(target_id, ':', 1)` or a per-message counter with slice 6's
// counting infrastructure.

import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db, publishedChat, publishedChatMessage, reaction } from "@/db/index";
import { GENERAL_REACTIONS, parseChatMessageTargetId } from "@/lib/community/types";
import { publishedChatUrl } from "@/lib/community/urls";

/** How many moments the section shows (the wireframe's stack of quotes). */
export const HIGHLIGHT_LIMIT = 3;

/** How many candidates the aggregate returns before the sort picks its top few.
 *  Larger than HIGHLIGHT_LIMIT so the "Most viewed" ordering has something to
 *  re-order; small enough that the follow-up message read stays a handful of
 *  index probes. */
const CANDIDATES = 24;

/** How the highlights section is ordered (wireframe §01's two chips). Same
 *  shape as PUBLISHED_CHAT_SORTS, deliberately a separate list: highlights have
 *  no "New" (a chronological list of quotes is just the transcript). */
export const HIGHLIGHT_SORTS = ["reacted", "viewed"] as const;
export type HighlightSort = (typeof HIGHLIGHT_SORTS)[number];

export const HIGHLIGHT_SORT_LABELS: Record<HighlightSort, string> = {
  reacted: "Most reacted",
  viewed: "Most viewed",
};

export function parseHighlightSort(raw: string | undefined): HighlightSort {
  return (HIGHLIGHT_SORTS as readonly string[]).includes(raw ?? "")
    ? (raw as HighlightSort)
    : "reacted";
}

export interface Highlight {
  /** The §4 composite target id — the reaction bar's key, unchanged. */
  targetId: string;
  publishedChatId: string;
  seq: number;
  role: string;
  content: string;
  chatTitle: string;
  /** Deep link INTO the story, at this message. */
  url: string;
  /** The story's frozen length — what "Branch from here" needs. */
  messageCount: number;
  characterName: string;
  reactionCount: number;
}

/**
 * The character's most-reacted public messages. `sort` re-orders the same
 * candidate set: "viewed" ranks by the parent story's `view_count`, which reads
 * 0 for everything until slice 6 ships counting — so today the two chips agree,
 * and the day counting lands this becomes a real ordering with no code change.
 * (5a's rule: the chip is honest — no fake per-message "0 views" is ever shown.)
 */
export async function listHighlights(
  characterPublicId: string,
  sort: HighlightSort,
): Promise<Highlight[]> {
  // The character's LIVE stories. Tombstoned ones drop out here, which is §5's
  // "a removed chat's highlights vanish by query" — no cascade to write.
  const chats = await db
    .select({
      publicId: publishedChat.publicId,
      title: publishedChat.title,
      messageCount: publishedChat.messageCount,
      characterName: publishedChat.characterName,
      viewCount: publishedChat.viewCount,
    })
    .from(publishedChat)
    .where(
      and(
        eq(publishedChat.characterPublicId, characterPublicId),
        sql`${publishedChat.removedAt} IS NULL`,
      ),
    );
  if (chats.length === 0) return [];
  const chatById = new Map(chats.map((c) => [c.publicId, c]));

  const counted = await db
    .select({ targetId: reaction.targetId, n: sql<number>`count(*)::int` })
    .from(reaction)
    .where(
      and(
        eq(reaction.targetKind, "chat_message"),
        // Loved reactions only: a message buried in 😡 is not a highlight.
        inArray(reaction.emoji, [...GENERAL_REACTIONS]),
        // The §4 composite id's left half. `inArray` over a raw expression, not a
        // string-built `= ANY(...)`: drizzle expands a JS array in a `sql`
        // template into n placeholders, which is invalid inside ANY (rule 15).
        inArray(sql`split_part(${reaction.targetId}, ':', 1)`, [...chatById.keys()]),
      ),
    )
    .groupBy(reaction.targetId)
    .orderBy(desc(sql`count(*)`))
    .limit(CANDIDATES);
  if (counted.length === 0) return [];

  const parsed = counted
    .map((row) => ({ ...row, parsed: parseChatMessageTargetId(row.targetId) }))
    .filter((row): row is typeof row & { parsed: { publishedChatId: string; seq: number } } =>
      row.parsed !== null,
    );

  // The message bodies. One IN over the composite key's halves; the candidate set
  // is bounded by CANDIDATES, so this is a small index lookup on the PK.
  const messages = await db
    .select({
      publishedChatId: publishedChatMessage.publishedChatId,
      seq: publishedChatMessage.seq,
      role: publishedChatMessage.role,
      content: publishedChatMessage.content,
    })
    .from(publishedChatMessage)
    .where(
      // EXACT pairs, not `chatId IN (…) AND seq IN (…)` — that cross-product
      // would read up to n² rows to use n of them, and each pair here is a
      // single probe on the (published_chat_id, seq) primary key.
      or(
        ...parsed.map((p) =>
          and(
            eq(publishedChatMessage.publishedChatId, p.parsed.publishedChatId),
            eq(publishedChatMessage.seq, p.parsed.seq),
          ),
        ),
      ),
    );
  const messageByKey = new Map(messages.map((m) => [`${m.publishedChatId}:${m.seq}`, m]));

  const highlights: Highlight[] = [];
  for (const row of parsed) {
    const message = messageByKey.get(row.targetId);
    const chat = chatById.get(row.parsed.publishedChatId);
    if (!message || !chat) continue;
    highlights.push({
      targetId: row.targetId,
      publishedChatId: chat.publicId,
      seq: row.parsed.seq,
      role: message.role,
      content: message.content,
      chatTitle: chat.title,
      url: `${publishedChatUrl(chat.publicId, chat.title)}#msg-${row.parsed.seq}`,
      messageCount: chat.messageCount,
      characterName: chat.characterName,
      reactionCount: row.n,
    });
  }

  if (sort === "viewed") {
    highlights.sort(
      (a, b) =>
        (chatById.get(b.publishedChatId)?.viewCount ?? 0) -
          (chatById.get(a.publishedChatId)?.viewCount ?? 0) || b.reactionCount - a.reactionCount,
    );
  }
  return highlights.slice(0, HIGHLIGHT_LIMIT);
}
