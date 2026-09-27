/**
 * Reactions (community architecture §4, slice 3b) — the first shared social
 * table, and the platform's ranking currency.
 *
 * Two invariants shape everything here:
 *
 *  1. **One per emoji per user**, enforced by the PRIMARY KEY
 *     `(target_kind, target_id, emoji, user_id)` — not by a read-then-write in
 *     the route. A double-tap CONFLICTS; it can never double-count.
 *  2. **Counts only, never who** (decision 17). Nothing in this module returns
 *     another user's identity: the read projects `COUNT(*) GROUP BY emoji` plus
 *     a boolean for the *viewer's own* rows. There is deliberately no
 *     "who reacted" query to accidentally call later.
 *
 * Reactions are public data keyed by a PUBLIC id, so there is no per-user
 * scoping to do on the read (rule 6 applies to the write: the row's `user_id`
 * always comes from the verified session, never the body).
 */

import { revalidateTag, unstable_cache } from "next/cache";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, reaction } from "@/db/index";
import { notifyTargetOwner } from "@/lib/community/notifications";
import {
  GENERAL_REACTIONS,
  REACTION_EMOJI,
  isNegativeReaction,
  type ReactionEmoji,
  type ReactionTargetKind,
} from "@/lib/community/types";
import { DISCOVER_REVALIDATE_SEC } from "@/lib/discover/discover-constants";
import { nowMs } from "@/lib/now";

export interface ReactionTarget {
  kind: ReactionTargetKind;
  /** The target's PUBLIC id — never a private row id. */
  id: string;
}

/** What a surface renders: per-emoji totals + which ones the VIEWER picked. */
export interface ReactionState {
  counts: Partial<Record<ReactionEmoji, number>>;
  mine: ReactionEmoji[];
}

export const EMPTY_REACTIONS: ReactionState = { counts: {}, mine: [] };

/** Narrow a stored emoji string back onto the union (the CHECK constraint pins
 *  the column, but the driver hands us `string` — narrow, never cast). */
function asEmoji(value: string): ReactionEmoji | null {
  return (REACTION_EMOJI as readonly string[]).includes(value) ? (value as ReactionEmoji) : null;
}

/**
 * One target's reaction state for one viewer. ONE query does both halves: the
 * per-emoji count and, via a FILTER, whether this viewer is in each bucket —
 * so the viewer's own rows never need a second round trip and no row-level
 * identity leaves the database.
 *
 * `viewerId` null (logged-out) yields `mine: []`; the bar still renders counts.
 */
export async function readReactions(
  target: ReactionTarget,
  viewerId: string | null,
): Promise<ReactionState> {
  const rows = await db
    .select({
      emoji: reaction.emoji,
      n: sql<number>`COUNT(*)::int`,
      mine: sql<boolean>`COUNT(*) FILTER (WHERE ${reaction.userId} = ${viewerId ?? ""}) > 0`,
    })
    .from(reaction)
    .where(and(eq(reaction.targetKind, target.kind), eq(reaction.targetId, target.id)))
    .groupBy(reaction.emoji);

  const state: ReactionState = { counts: {}, mine: [] };
  for (const row of rows) {
    const emoji = asEmoji(row.emoji);
    if (!emoji) continue; // a retired emoji stops rendering rather than crashing
    state.counts[emoji] = row.n;
    if (row.mine) state.mine.push(emoji);
  }
  return state;
}

/**
 * Toggle one (viewer, target, emoji) reaction and return the target's fresh
 * state. Insert-or-delete driven by the PK: the INSERT's own conflict is what
 * tells us the reaction already existed, so there is no read-then-write window
 * where two taps could both decide "not reacted yet".
 */
export async function toggleReaction(
  userId: string,
  target: ReactionTarget,
  emoji: ReactionEmoji,
): Promise<ReactionState & { reacted: boolean }> {
  const inserted = await db
    .insert(reaction)
    .values({ targetKind: target.kind, targetId: target.id, emoji, userId, at: nowMs() })
    .onConflictDoNothing()
    .returning({ emoji: reaction.emoji });

  const reacted = inserted.length > 0;
  if (reacted) {
    // Slice 6b: the creator hears "3 new reactions", never WHO. `userId` IS
    // passed — it is what stops you notifying yourself — but `notify()` drops it
    // on the floor for this kind, so decision 17 holds no matter what we pass.
    // Only an ADD notifies: an un-react is not news, and the count never
    // decrements (it means "how much happened since you last looked").
    // A negative (😡 🤬, story messages only) never reaches the author's inbox:
    // the reader is reacting to the story, and an inbox badge for 🤬 would turn
    // the reaction into a message aimed at the person.
    if (!isNegativeReaction(emoji)) {
      await notifyTargetOwner({
        kind: "reacted",
        targetKind: target.kind,
        targetId: target.id,
        actorUserId: userId,
      });
    }
  } else {
    await db
      .delete(reaction)
      .where(
        and(
          eq(reaction.targetKind, target.kind),
          eq(reaction.targetId, target.id),
          eq(reaction.emoji, emoji),
          eq(reaction.userId, userId),
        ),
      );
  }
  // A message reaction changes its story's /s total; bust the index's cached
  // map so the count is live after a tap, not a window later (the
  // PUBLIC_LIBRARY_TAG shape). `{ expire: 0 }`, NOT "max": "max" is
  // stale-while-revalidate in Next 16, so the very next view still served the
  // old total (measured — the suite's row check caught it). Other kinds never
  // feed that map.
  if (target.kind === "chat_message") revalidateTag(STORY_REACTIONS_TAG, { expire: 0 });
  return { ...(await readReactions(target, userId)), reacted };
}

/**
 * Reaction state for MANY targets of one kind in one query — the published-chat
 * page mounts a ReactionBar per message, and per-target reads would be N round
 * trips for a transcript. Same projection rules as `readReactions` (counts +
 * the viewer's own picks, never who). Targets with no rows are simply absent
 * from the map — render `EMPTY_REACTIONS`.
 */
export async function readReactionsForTargets(
  kind: ReactionTargetKind,
  ids: string[],
  viewerId: string | null,
): Promise<Map<string, ReactionState>> {
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({
      targetId: reaction.targetId,
      emoji: reaction.emoji,
      n: sql<number>`COUNT(*)::int`,
      mine: sql<boolean>`COUNT(*) FILTER (WHERE ${reaction.userId} = ${viewerId ?? ""}) > 0`,
    })
    .from(reaction)
    .where(
      and(
        eq(reaction.targetKind, kind),
        // ONE array param via sql.param — see countReactionsForTargets (rule 15).
        sql`${reaction.targetId} = ANY(${sql.param(unique)}::text[])`,
      ),
    )
    .groupBy(reaction.targetId, reaction.emoji);

  const map = new Map<string, ReactionState>();
  for (const row of rows) {
    const emoji = asEmoji(row.emoji);
    if (!emoji) continue;
    let state = map.get(row.targetId);
    if (!state) {
      state = { counts: {}, mine: [] };
      map.set(row.targetId, state);
    }
    state.counts[emoji] = row.n;
    if (row.mine) state.mine.push(emoji);
  }
  return map;
}

/**
 * Total reactions across a set of targets — the profile header's "reactions
 * received" aggregate. Bounded by the caller's already-loaded id list (the page
 * has the user's published personas in hand), so this is an index probe per id
 * on the PK's leading columns, never a scan of the whole table.
 */
export async function countReactionsForTargets(
  kind: ReactionTargetKind,
  ids: string[],
): Promise<number> {
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length === 0) return 0;
  const rows = await db
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(reaction)
    .where(
      and(
        eq(reaction.targetKind, kind),
        // ONE array param, not `inArray` (which renders n placeholders) — same
        // reasoning as attributionUsers. `sql.param` is load-bearing: a bare
        // `${arr}` compiles to the invalid `ANY(($1,$2)::text[])` (rule 15).
        sql`${reaction.targetId} = ANY(${sql.param(unique)}::text[])`,
      ),
    );
  return rows[0]?.n ?? 0;
}

/* ── Per-story totals for the /s index ───────────────────────────────────── */

/**
 * Live reaction total per PUBLISHED CHAT — the `/s` index row's ♥ count. A
 * story has no reactions of its own (§4: only its messages are targets, under
 * `publishedChatId:seq` ids — see `chatMessageTargetId`), so the row's number
 * is the sum over its messages, exactly what the story page's header sums per
 * request. This is the `discover-stories.ts` shape: ONE un-parameterised
 * aggregate over the whole `chat_message` range of the PK (an index-only walk
 * — no per-row probe, no array param), grouped by the id prefix, cached on the
 * shared Discover window so 240 rows cost one query per window, not per view.
 *
 * Tagged, and busted by `toggleReaction` on every message reaction, so the
 * window only bounds staleness from a write this process did NOT see (another
 * replica) — a tap shows on the index at once.
 *
 * `{}` on any failure — a missing count is decoration, a 500 on the index is
 * not (the discover-stories rule-7 exception, same reasoning).
 * ponytail: whole-range aggregate every window; move to a denormalized
 * `reaction_count` on `published_chat` (maintained in `toggleReaction`) when
 * the reaction table is in the millions or a "Most reacted" sort ships.
 */
const STORY_REACTIONS_TAG = "story-reactions";

async function queryStoryReactionCounts(): Promise<Record<string, number>> {
  try {
    const story = sql<string>`split_part(${reaction.targetId}, ':', 1)`;
    const rows = await db
      .select({ story, n: sql<number>`COUNT(*)::int` })
      .from(reaction)
      .where(
        and(
          eq(reaction.targetKind, "chat_message" satisfies ReactionTargetKind),
          // The public total is the LOVED total (types.ts `lovedTotal`): the
          // story-only negatives are reactions, not love.
          inArray(reaction.emoji, [...GENERAL_REACTIONS]),
        ),
      )
      .groupBy(story);
    const map: Record<string, number> = {};
    for (const r of rows) map[r.story] = r.n;
    return map;
  } catch {
    return {};
  }
}

/** Cached map of published-chat public id → reaction total (see above). */
export function getStoryReactionCountMap(): Promise<Record<string, number>> {
  return unstable_cache(queryStoryReactionCounts, [STORY_REACTIONS_TAG], {
    revalidate: DISCOVER_REVALIDATE_SEC,
    tags: [STORY_REACTIONS_TAG],
  })();
}
