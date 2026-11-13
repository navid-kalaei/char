import { and, asc, count, desc, eq, exists, inArray, isNull, not, notExists, sql } from "drizzle-orm";
import {
  characterArchive,
  characterCard,
  characterLineage,
  chat,
  chatArchive,
  chatDeleted,
  chatMessage,
  creatorCastMember,
  db,
} from "@/db/index";
import { studioSession } from "@/db/schema/studio";
import { buildCharacterPeek } from "@/components/discover/peek-data";
import { getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { listPersonas } from "@/lib/personas/personas";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { chatUrl } from "@/lib/app-urls";
import { avatarPathOrNull, getCharactersByLineageIds } from "@/lib/characters/characters";
import { originIdeasByLineage } from "@/lib/characters/creator-store";
import type { LibraryCard } from "@/lib/characters/library-card";
import type { LibraryOrder, LibrarySort } from "@/lib/characters/library-sort";
import { listPublishedSourceIds } from "@/lib/characters/public-library";
import { livePublishedByLineage } from "@/lib/characters/published-catalog";
import { avatarProvenanceByLineage } from "@/lib/community/published-characters";
import { applyTemplating } from "@/lib/prompts/templating";
import { escapeLike, normalizeQuery, searchTerms } from "@/lib/search-terms";
import { assertNever } from "@/lib/utils";

type SessionUser = NonNullable<Awaited<ReturnType<typeof getSession>>>["user"];

/** Who is looking — the card's admin controls and publish copy depend on it. */
export interface LibraryViewer {
  userId: string;
  /** `isActiveAdmin` (admin AND 2FA-satisfied), decided by the caller. */
  isAdmin: boolean;
  /** `{{user}}` for templating (`resolveUserName`). */
  userName: string;
  publisher: { name: string; handle: string | null };
}

/** The viewer for a resolved session — ONE derivation for the page and the API,
 *  so page 1 and page 2 can never disagree about admin controls or `{{user}}`. */
export async function libraryViewerFor(user: SessionUser): Promise<LibraryViewer> {
  const personaStore = await listPersonas(user.id);
  const active = personaStore.personas.find((p) => p.id === personaStore.activeId) ?? null;
  return {
    userId: user.id,
    // isActiveAdmin, NOT `role === "admin"` (auth.md §12 rule 4): the raw check
    // would offer admin powers to an admin who has not satisfied 2FA.
    isAdmin: isActiveAdmin(user),
    userName: resolveUserName(active?.name, user.name),
    publisher: { name: user.name || "You", handle: user.handle ?? null },
  };
}

// ── Which lineages the grid lists, and in what order (all in SQL) ────────────

/** Owned, live, born (no draft cast member still writing into it). */
function liveBornLineages(userId: string) {
  return and(
    eq(characterLineage.userId, userId),
    isNull(characterLineage.deletedAt),
    notExists(
      db
        .select({ one: sql`1` })
        .from(creatorCastMember)
        .where(
          and(
            eq(creatorCastMember.userId, userId),
            eq(creatorCastMember.lineageId, characterLineage.id),
            eq(creatorCastMember.status, "draft"),
          ),
        ),
    ),
  );
}

function isArchived(userId: string) {
  return exists(
    db
      .select({ one: sql`1` })
      .from(characterArchive)
      .where(and(eq(characterArchive.userId, userId), eq(characterArchive.itemId, characterLineage.id))),
  );
}

/** A chat that counts: not deleted, and the user has said something in it. */
function realChats(userId: string) {
  return and(
    eq(chat.userId, userId),
    notExists(
      db
        .select({ one: sql`1` })
        .from(chatDeleted)
        .where(and(eq(chatDeleted.userId, userId), eq(chatDeleted.itemId, chat.id))),
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(chatMessage)
        .where(and(eq(chatMessage.chatId, chat.id), eq(chatMessage.role, "user"))),
    ),
  );
}

const nameKey = sql`lower(${characterCard.card}->>'name')`;

/**
 * What a library search reads (M-26): what the card and its peek SHOW — the
 * name, the tags (the lineage override, else the card's), the description,
 * personality, scenario, the identity hook and the desire lists. The same
 * fields as Discover's `characterSearchText` (`characters/search-text.ts`).
 * Each term must appear somewhere (`search-terms.ts`, the rule /chats and /s
 * use); case-insensitive, `%`/`_` taken literally.
 */
function matchesSearch(terms: readonly string[]) {
  if (terms.length === 0) return undefined;
  const card = characterCard.card;
  const desire = sql`${card}->'data'->'extensions'->'desire'`;
  const haystack = sql`concat_ws(' ',
    ${card}->>'name',
    coalesce(${card}->'data'->>'description', ${card}->>'description'),
    coalesce(${characterLineage.tagsOverride}::text, ${card}->'data'->>'tags', ${card}->>'tags'),
    coalesce(${card}->'data'->>'personality', ${card}->>'personality'),
    coalesce(${card}->'data'->>'scenario', ${card}->>'scenario'),
    ${card}->'data'->'extensions'->'identity'->>'hook',
    ${desire}->>'kinks', ${desire}->>'turnOns', ${desire}->>'turnOffs')`;
  return and(...terms.map((t) => sql`${haystack} ilike ${`%${escapeLike(t)}%`}`));
}

/**
 * A search's name rank (the studio picker's ranking, in SQL): the whole query
 * as a name prefix (0), anywhere in the name (1), or only in the card's other
 * text (2). It leads the ORDER BY; the sort breaks ties inside a rank. `""` =
 * no search, no rank.
 */
function nameRank(phrase: string) {
  if (phrase === "") return [];
  const p = escapeLike(phrase);
  return [sql`CASE WHEN ${nameKey} LIKE ${`${p}%`} THEN 0 WHEN ${nameKey} LIKE ${`%${p}%`} THEN 1 ELSE 2 END`];
}

/**
 * The card's "fav" flag (`recordToCharacter`: `entry.fav ?? data.extensions.fav`),
 * for the studio picker's bounded Favorites section. Only JSON `true` / `"true"`
 * count — stricter than the JS `Boolean()`, which would also take `"false"`.
 */
function isFavorite() {
  const card = characterCard.card;
  return sql`coalesce(nullif(${card}->'fav', 'null'::jsonb), ${card}->'data'->'extensions'->'fav') in ('true'::jsonb, '"true"'::jsonb)`;
}

/**
 * One page of lineage ids in grid order, plus the counts the page header
 * needs. Newest = added; A–Z = card name; Last chatted = the latest message in
 * the character's most recent REAL chat, never-chatted last; `studio` (the
 * studio picker's, `?shape=studio` only) = the latest studio session, then
 * Last chatted. A search leads with `nameRank`. Ties fall back to the name,
 * then the id, so a row never moves between pages.
 *
 * ONE WHERE and ONE order for both shapes of `GET /api/characters` — the
 * /characters cards and the studio picker rows page the same ids.
 */
export async function pageLineageIds(
  userId: string,
  order: LibraryOrder,
  {
    offset,
    limit,
    q,
    favoritesOnly = false,
  }: {
    offset: number;
    limit: number;
    /** Free-text search (M-26); "" = none. */
    q: string;
    /** Server-only (the studio's Favorites section); never a URL param. */
    favoritesOnly?: boolean;
  },
): Promise<{ ids: string[]; total: number; archivedCount: number }> {
  const listed = and(
    liveBornLineages(userId),
    not(isArchived(userId)),
    matchesSearch(searchTerms(q)),
    favoritesOnly ? isFavorite() : undefined,
  );
  const rank = nameRank(normalizeQuery(q).toLowerCase());
  const lastChatted = () =>
    db
      .select({
        lineageId: chat.lineageId,
        at: sql<number>`max(${chatMessage.at})`.as("last_chatted_at"),
      })
      .from(chat)
      .innerJoin(chatMessage, eq(chatMessage.chatId, chat.id))
      .where(realChats(userId))
      .groupBy(chat.lineageId)
      .as("last_chatted");
  const base = db
    .select({ id: characterLineage.id })
    .from(characterLineage)
    .innerJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId));
  let rows: Promise<{ id: string }[]>;
  switch (order) {
    case "newest":
      rows = base
        .where(listed)
        .orderBy(...rank, desc(characterLineage.addedAt), nameKey, asc(characterLineage.id))
        .limit(limit)
        .offset(offset);
      break;
    case "az":
      rows = base
        .where(listed)
        .orderBy(...rank, nameKey, desc(characterLineage.addedAt), asc(characterLineage.id))
        .limit(limit)
        .offset(offset);
      break;
    case "chatted": {
      const chatted = lastChatted();
      rows = base
        .leftJoin(chatted, eq(chatted.lineageId, characterLineage.id))
        .where(listed)
        .orderBy(...rank, sql`${chatted.at} desc nulls last`, nameKey, asc(characterLineage.id))
        .limit(limit)
        .offset(offset);
      break;
    }
    case "studio": {
      const chatted = lastChatted();
      const studio = db
        .select({
          lineageId: studioSession.characterLineageId,
          at: sql<number>`max(${studioSession.updatedAt})`.as("last_studio_at"),
        })
        .from(studioSession)
        .where(eq(studioSession.userId, userId))
        .groupBy(studioSession.characterLineageId)
        .as("last_studio");
      rows = base
        .leftJoin(studio, eq(studio.lineageId, characterLineage.id))
        .leftJoin(chatted, eq(chatted.lineageId, characterLineage.id))
        .where(listed)
        .orderBy(
          ...rank,
          sql`${studio.at} desc nulls last`,
          sql`${chatted.at} desc nulls last`,
          nameKey,
          asc(characterLineage.id),
        )
        .limit(limit)
        .offset(offset);
      break;
    }
    default:
      return assertNever(order);
  }
  const [page, totals, archived] = await Promise.all([
    rows,
    // Same join and predicate as the page, so a search's "N of M" counts matches.
    db
      .select({ n: count() })
      .from(characterLineage)
      .innerJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId))
      .where(listed),
    db.select({ n: count() }).from(characterLineage).where(and(liveBornLineages(userId), isArchived(userId))),
  ]);
  return {
    ids: page.map((r) => r.id),
    total: totals[0]?.n ?? 0,
    archivedCount: archived[0]?.n ?? 0,
  };
}

/** Per lineage: the latest message of its REAL chats (ms) — the `chatted`
 *  order's key, for a page's rows (the studio picker's "last used"). */
export async function lastChattedAt(userId: string, lineageIds: readonly string[]): Promise<Map<string, number>> {
  if (lineageIds.length === 0) return new Map();
  const rows = await db
    .select({ lineageId: chat.lineageId, at: sql<number>`max(${chatMessage.at})`.mapWith(Number) })
    .from(chat)
    .innerJoin(chatMessage, eq(chatMessage.chatId, chat.id))
    .where(and(realChats(userId), inArray(chat.lineageId, [...lineageIds])))
    .groupBy(chat.lineageId);
  return new Map(rows.map((r) => [r.lineageId, r.at]));
}

/**
 * Per lineage: how many real chats it has, and which chat its card resumes —
 * the newest unarchived real chat, else the newest unarchived one at all (the
 * `getResumeChatMap` rule, which loaded every chat with every message).
 */
async function chatStats(
  userId: string,
  lineageIds: string[],
): Promise<Map<string, { realCount: number; resumeRef: string | null }>> {
  if (lineageIds.length === 0) return new Map();
  // A chat's activity is its last message, or its creation when it has none
  // (`lastActivityAt`).
  // Subqueries go through the builder, never a raw `sql` string: a one-table
  // select prints its columns unqualified, so a raw `= ${chat.id}` would bind to
  // the subquery's own `id`.
  const lastMessageAt = db
    .select({ at: sql`max(${chatMessage.at})` })
    .from(chatMessage)
    .where(eq(chatMessage.chatId, chat.id));
  const activity = sql<number>`coalesce((${lastMessageAt}), ${chat.createdAt})`;
  const rows = await db
    .select({
      lineageId: chat.lineageId,
      shortId: chat.shortId,
      activity: activity.mapWith(Number),
      createdAt: chat.createdAt,
      real: sql<boolean>`${exists(
        db
          .select({ one: sql`1` })
          .from(chatMessage)
          .where(and(eq(chatMessage.chatId, chat.id), eq(chatMessage.role, "user"))),
      )}`,
      archived: sql<boolean>`${exists(
        db
          .select({ one: sql`1` })
          .from(chatArchive)
          .where(and(eq(chatArchive.userId, userId), eq(chatArchive.itemId, chat.id))),
      )}`,
    })
    .from(chat)
    .where(
      and(
        eq(chat.userId, userId),
        inArray(chat.lineageId, lineageIds),
        notExists(
          db
            .select({ one: sql`1` })
            .from(chatDeleted)
            .where(and(eq(chatDeleted.userId, userId), eq(chatDeleted.itemId, chat.id))),
        ),
      ),
    )
    .orderBy(desc(activity), desc(chat.createdAt), asc(chat.id));
  const out = new Map<string, { realCount: number; resumeRef: string | null; anyRef: string | null }>();
  for (const r of rows) {
    const s = out.get(r.lineageId) ?? { realCount: 0, resumeRef: null, anyRef: null };
    if (r.real) s.realCount++;
    if (!r.archived) {
      s.anyRef ??= r.shortId;
      if (r.real) s.resumeRef ??= r.shortId;
    }
    out.set(r.lineageId, s);
  }
  return new Map(
    [...out].map(([id, s]) => [id, { realCount: s.realCount, resumeRef: s.resumeRef ?? s.anyRef }]),
  );
}

/**
 * The viewer's LIVE clones of these cards — a user "has" a public character
 * when they own a lineage over the SAME immutable snapshot (identity is
 * per-user, §3.1; the clone shares the card id). Per card: the lineage's
 * humane ref and the chat it resumes into (`chatStats`' pick). Discover's
 * search page resolves `saved` / `href` through this, the per-page form of the
 * page's whole-library `ownByCard` map; the predicate is the library's own
 * (owned, born, unarchived).
 */
export async function ownedClonesByCard(
  userId: string,
  cardIds: readonly string[],
): Promise<Map<string, { ref: string; chatRef: string | null }>> {
  if (cardIds.length === 0) return new Map();
  const rows = await db
    .select({
      id: characterLineage.id,
      ref: characterLineage.shortId,
      cardId: characterLineage.currentCardId,
    })
    .from(characterLineage)
    .where(
      and(
        liveBornLineages(userId),
        not(isArchived(userId)),
        inArray(characterLineage.currentCardId, [...cardIds]),
      ),
    )
    .orderBy(asc(characterLineage.addedAt), asc(characterLineage.id));
  const stats = await chatStats(
    userId,
    rows.map((r) => r.id),
  );
  const out = new Map<string, { ref: string; chatRef: string | null }>();
  // Two own lineages over one card: the first added holds the slot.
  for (const r of rows) {
    if (out.has(r.cardId)) continue;
    out.set(r.cardId, { ref: r.ref, chatRef: stats.get(r.id)?.resumeRef ?? null });
  }
  return out;
}

// ── The cards ────────────────────────────────────────────────────────────────

/**
 * One page of the /characters grid (mobile M-24): sorted, filtered and paged
 * in SQL, then shaped into wire cards. The server page renders the first page
 * from this; `GET /api/characters` serves every later one.
 */
export async function loadLibraryPage(
  viewer: LibraryViewer,
  sort: LibrarySort,
  { offset, limit, q = "" }: { offset: number; limit: number; /** Free-text search (M-26). */ q?: string },
): Promise<{ items: LibraryCard[]; total: number; archivedCount: number }> {
  const { userId, isAdmin, userName, publisher } = viewer;
  const { ids, total, archivedCount } = await pageLineageIds(userId, sort, { offset, limit, q });
  const [rows, stats, live, publishedIds, origins] = await Promise.all([
    getCharactersByLineageIds(userId, ids),
    chatStats(userId, ids),
    // Keyed by lineage uuid; small (one row per live publication).
    livePublishedByLineage(userId),
    // Admin curation is gated HERE: non-admins never receive the state, so the
    // controls can't render for them (and the admin door rejects them anyway).
    isAdmin ? listPublishedSourceIds(userId) : Promise.resolve(new Set<string>()),
    originIdeasByLineage(userId, ids),
  ]);
  // §10.2 answered up front so the publish flow opens AT the avatar step for an
  // imported portrait instead of after a refusal.
  const provenance = await avatarProvenanceByLineage(
    userId,
    rows.map(({ lineageId, character: c }) => ({ lineageId, avatarHash: c.avatarHash ?? null })),
  );

  // `Character.id` is the humane ref; every map above is keyed by lineage id.
  const items = rows.map(({ lineageId, character: c }): LibraryCard => {
    const stat = stats.get(lineageId);
    const href = stat?.resumeRef ? chatUrl(c.id, stat.resumeRef) : chatUrl(c.id);
    const pub = live.get(lineageId);
    const origin = origins.get(lineageId) ?? null;
    const blurb = applyTemplating(c.summary.blurb, c.name, userName);
    return {
      characterRef: c.id,
      name: c.name,
      href,
      avatarPath: c.avatarPath,
      chatCount: stat?.realCount ?? 0,
      blurb,
      tags: c.tags,
      fallbackText:
        blurb || c.tags.length > 0 ? "" : applyTemplating(c.shortDescription, c.name, userName),
      peek: buildCharacterPeek(c, userName, { saved: true, href, origin }),
      actions: {
        ...(isAdmin
          ? {
              publish: {
                published: publishedIds.has(c.id),
                priceMicro: pub?.priceMicro ?? null,
                ...(pub ? { featured: { publicId: pub.publicId, on: pub.featured } } : {}),
              },
              editTags: { tags: c.tags },
            }
          : {}),
        communityPublish: {
          published: !!pub,
          url: pub?.url ?? null,
          nextSeq: (pub?.currentSeq ?? 0) + 1,
          // Sticky default: the checkbox opens showing the CURRENT opt-in, so a
          // republish never silently flips it.
          allowImageGeneration: pub?.allowImageGeneration ?? false,
          // Unknown (no lineage row) reads as "let the server say".
          avatarGenerated: provenance.get(lineageId) ?? true,
          publisher,
          target: {
            name: c.name,
            description: c.description,
            personality: c.personality ?? "",
            tags: c.tags,
            avatarPath: avatarPathOrNull(c),
            originIdea: applyTemplating(origin?.text, c.name, userName),
          },
        },
      },
    };
  });
  return { items, total, archivedCount };
}
