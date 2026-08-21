/**
 * Comments (community architecture §4, slice 4b) — the third shared social
 * table, and the first one with structure of its own.
 *
 * Three rules shape this module:
 *
 *  1. **One level of threading, enforced HERE.** `parent_id` may only point at a
 *     ROOT comment (`parent_id IS NULL`) of the SAME target. A CHECK constraint
 *     can't express "my parent's parent is null", so the server is the authority
 *     — and a reply-to-a-reply from a hand-rolled request is rejected, not
 *     silently nested. Without this the render is a lie: the component only ever
 *     draws two levels, so a third-level row would vanish from the page while
 *     living in the table.
 *  2. **Removal is a tombstone, never a delete** (§1.3). A removed comment keeps
 *     its slot so its replies keep an anchor and a moderation removal is visible
 *     rather than silent — but its BODY never leaves the database again. The
 *     read below projects `body` conditionally, so a removed comment's text
 *     cannot reach a client even by accident.
 *  3. **Not screened** (§10.1: comments/bios/reactions are high volume with a
 *     small blast radius — report-driven, with the `comment` report target kind
 *     and the rate limit as the brakes).
 *
 * Public reads take no viewer scoping (comments are public data keyed by a public
 * id); the WRITE always takes `user_id` from the verified session (rule 6).
 */

import { randomUUID } from "crypto";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { db, comment } from "@/db/index";
import { notifyTargetOwner } from "@/lib/community/notifications";
import { attributionUsers } from "@/lib/community/profiles";
import { publicTargetExists } from "@/lib/community/targets";
import type {
  CommentSort,
  CommentTargetKind,
  RemovalKind,
} from "@/lib/community/types";
import { nowMs } from "@/lib/now";
import { newPublicId } from "@/lib/short-id";

/**
 * How many ROOT comments one page renders. No pagination surface exists in the
 * wireframe, so the cap is disclosed in the UI when hit rather than hidden.
 * <!-- ponytail: flat cap + "showing the first N" note; add cursor pagination when a
 *      thread actually crosses it -->
 */
export const COMMENT_ROOT_LIMIT = 100;

/** How many replies are loaded across the whole page (all roots together). */
const COMMENT_REPLY_LIMIT = 500;

// ── Reads ────────────────────────────────────────────────────────────────────

/** One rendered comment. `body` is null exactly when the row is tombstoned —
 *  that's the placeholder's discriminant, and the reason no removed text ships. */
export interface CommentView {
  id: string;
  body: string | null;
  createdAt: number;
  /** Null for a deleted account (attribution flattens — §1.3) or a tombstone.
   *  `avatarUrl` comes from `attributionUsers()` like every other chip on the
   *  platform — same provenance-verified read, so a comment row and the author's
   *  profile can never disagree about their avatar. */
  author: { userId: string; name: string; handle: string | null; avatarUrl: string | null } | null;
  removedKind: RemovalKind | null;
  /** True when the VIEWER wrote it — drives the Delete affordance. */
  isMine: boolean;
}

export interface CommentThread extends CommentView {
  replies: CommentView[];
}

export interface CommentList {
  threads: CommentThread[];
  /** LIVE comments only (roots + replies) — the header count. */
  total: number;
  /** True when the root cap clipped the thread (disclosed in the UI). */
  truncated: boolean;
}

export const EMPTY_COMMENTS: CommentList = { threads: [], total: 0, truncated: false };

const commentCols = {
  // §10 A2: the client-visible comment id IS the humane short ref. It is the id
  // the delete path takes, the id a reply names as its parent, the id the
  // `#comment-<id>` anchor renders, and — because a comment is a polymorphic
  // community TARGET — the id reactions/reports/moderation address it by. One
  // currency across all of them; the uuid PK never leaves the server.
  id: comment.shortId,
  // The internal PK, selected alongside the wire ref purely to thread replies:
  // `comment.parent_id` is an FK to THIS column, so grouping has to key on it.
  // It never reaches `CommentView` — `toView` below projects it away.
  rowId: comment.id,
  userId: comment.userId,
  body: comment.body,
  parentId: comment.parentId,
  createdAt: comment.createdAt,
  removedKind: comment.removedKind,
};

type CommentRow = {
  /** The humane short ref — what the wire and every client call carry. */
  id: string;
  /** The internal PK. Threading-only (see `commentCols`); never serialized. */
  rowId: string;
  userId: string | null;
  body: string;
  parentId: string | null;
  createdAt: number;
  removedKind: string | null;
};

/**
 * One target's whole visible thread, in the requested order.
 *
 * Two queries, not one: the root page has to be ORDERed and LIMITed on its own
 * terms, and replies then load for exactly those roots. A single capped query
 * over both levels could clip a root's replies away and render a thread that
 * looks complete but isn't.
 */
export async function listComments(
  targetKind: CommentTargetKind,
  targetId: string,
  sort: CommentSort,
  viewerId: string | null,
): Promise<CommentList> {
  // `top` = most-replied first (comments carry no reactions in v1, §4 — replies
  // are the only engagement signal there is), ties oldest-first so the ordering
  // is total and stable. `new` = newest first.
  // <!-- ponytail: the reply-count subquery runs for every root of the target before
  //      the LIMIT; fine into the thousands, denormalize a counter if a thread ever
  //      gets big enough to matter -->
  const replyCount = sql<number>`(
    SELECT COUNT(*)::int FROM ${comment} r
    WHERE r.parent_id = ${comment.id} AND r.removed_at IS NULL
  )`;
  const roots = (await db
    .select({ ...commentCols, replyCount })
    .from(comment)
    .where(
      and(
        eq(comment.targetKind, targetKind),
        eq(comment.targetId, targetId),
        isNull(comment.parentId),
      ),
    )
    .orderBy(
      ...(sort === "top"
        ? [desc(replyCount), asc(comment.createdAt)]
        : [desc(comment.createdAt)]),
    )
    .limit(COMMENT_ROOT_LIMIT + 1)) as Array<CommentRow & { replyCount: number }>;

  const truncated = roots.length > COMMENT_ROOT_LIMIT;
  const page = truncated ? roots.slice(0, COMMENT_ROOT_LIMIT) : roots;
  if (page.length === 0) return EMPTY_COMMENTS;

  const rootIds = page.map((r) => r.rowId);
  const replies = (await db
    .select(commentCols)
    .from(comment)
    // ONE array param via sql.param — a bare `${arr}` compiles to the invalid
    // `ANY(($1,$2)::text[])` (rule 15, same as attributionUsers).
    .where(sql`${comment.parentId} = ANY(${sql.param(rootIds)}::text[])`)
    // Replies always read chronologically: a reply thread is a conversation.
    .orderBy(asc(comment.createdAt))
    .limit(COMMENT_REPLY_LIMIT)) as CommentRow[];

  // One attribution lookup for the whole page (never per row).
  const authors = await attributionUsers(
    [...page, ...replies].map((r) => r.userId).filter((id): id is string => !!id),
  );

  const toView = (r: CommentRow): CommentView => {
    const removedKind = (r.removedKind as RemovalKind | null) ?? null;
    const author = r.userId ? authors.get(r.userId) : undefined;
    return {
      id: r.id,
      // Rule 2: a tombstoned comment's text never leaves the database.
      body: removedKind === null ? r.body : null,
      createdAt: r.createdAt,
      author:
        // Moderation removals scrub attribution (§5 matrix); an author delete
        // keeps it, and a banned/deleted account flattens to no chip.
        removedKind === "moderation" || !r.userId || !author || author.banned
          ? null
          : {
              userId: r.userId,
              name: author.name,
              handle: author.handle,
              avatarUrl: author.avatarUrl,
            },
      removedKind,
      isMine: !!viewerId && r.userId === viewerId,
    };
  };

  const repliesByRoot = new Map<string, CommentView[]>();
  for (const r of replies) {
    if (!r.parentId) continue; // the WHERE guarantees this; narrow, don't assert
    const list = repliesByRoot.get(r.parentId) ?? [];
    list.push(toView(r));
    repliesByRoot.set(r.parentId, list);
  }

  // Keyed on the INTERNAL id on both sides — `parent_id` is an FK, so grouping
  // it against the wire ref would silently find no replies at all.
  const threads = page.map((r) => ({
    ...toView(r),
    replies: repliesByRoot.get(r.rowId) ?? [],
  }));
  const total =
    threads.filter((t) => t.removedKind === null).length +
    threads.reduce((n, t) => n + t.replies.filter((r) => r.removedKind === null).length, 0);

  return { threads, total, truncated };
}

/** LIVE comment count for one target — for a surface that shows the number
 *  without rendering the thread (slice 5's cards). */
export async function countComments(
  targetKind: CommentTargetKind,
  targetId: string,
): Promise<number> {
  const rows = await db
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(comment)
    .where(
      and(
        eq(comment.targetKind, targetKind),
        eq(comment.targetId, targetId),
        isNull(comment.removedAt),
      ),
    );
  return rows[0]?.n ?? 0;
}

/**
 * LIVE comment counts for MANY targets of one kind in one query — the private
 * library annotates each published image with its thread size, and per-target
 * `countComments` calls would be N round trips. Targets with no live comments
 * are absent from the map — read with `?? 0`.
 */
export async function countCommentsForTargets(
  targetKind: CommentTargetKind,
  ids: string[],
): Promise<Map<string, number>> {
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ targetId: comment.targetId, n: sql<number>`COUNT(*)::int` })
    .from(comment)
    .where(
      and(
        eq(comment.targetKind, targetKind),
        // ONE array param via sql.param — a bare `${arr}` compiles to the
        // invalid `ANY(($1,$2)::text[])` (rule 15, see reactions.ts).
        sql`${comment.targetId} = ANY(${sql.param(unique)}::text[])`,
        isNull(comment.removedAt),
      ),
    )
    .groupBy(comment.targetId);
  return new Map(rows.map((r) => [r.targetId, r.n]));
}

// ── Writes ───────────────────────────────────────────────────────────────────

export interface CreateCommentInput {
  targetKind: CommentTargetKind;
  targetId: string;
  body: string;
  /** A ROOT comment's id, for a reply. One level max (rule 1). */
  parentId?: string;
}

export type CreateCommentResult =
  | { ok: true; id: string }
  | { ok: false; code: "not_found" | "parent_not_found" | "too_deep"; message: string };

export async function createComment(
  userId: string,
  input: CreateCommentInput,
): Promise<CreateCommentResult> {
  // The target must be a live public item — otherwise a signed-in user could
  // grow comment rows pointing at nothing (same reasoning as reactions/reports).
  if (!(await publicTargetExists(input.targetKind, input.targetId))) {
    return { ok: false, code: "not_found", message: "That content isn't available." };
  }

  // The internal id of the parent, resolved from the ref the client sent. The
  // FK column stores the uuid, so the ref is resolved ONCE here rather than
  // letting a short ref reach `parent_id` and silently break threading.
  let parentInternalId: string | null = null;
  if (input.parentId !== undefined) {
    const parentRows = await db
      .select({
        id: comment.id,
        parentId: comment.parentId,
        targetKind: comment.targetKind,
        targetId: comment.targetId,
        removedAt: comment.removedAt,
      })
      .from(comment)
      .where(eq(comment.shortId, input.parentId))
      .limit(1);
    const parent = parentRows[0];
    // A parent on ANOTHER target is as absent as one that doesn't exist — the
    // check is what stops a reply being smuggled onto a thread it can't be seen
    // in. A removed parent takes no new replies (its slot is a record now).
    if (
      !parent ||
      parent.removedAt !== null ||
      parent.targetKind !== input.targetKind ||
      parent.targetId !== input.targetId
    ) {
      return { ok: false, code: "parent_not_found", message: "That comment is no longer there." };
    }
    if (parent.parentId !== null) {
      return {
        ok: false,
        code: "too_deep",
        message: "Replies go one level deep — reply to the top comment instead.",
      };
    }
    parentInternalId = parent.id;
  }

  const id = randomUUID();
  const shortId = newPublicId();
  await db.insert(comment).values({
    id,
    shortId,
    targetKind: input.targetKind,
    targetId: input.targetId,
    userId,
    body: input.body,
    parentId: parentInternalId,
    createdAt: nowMs(),
  });
  // Slice 6b: the CONTENT's owner hears about it, for a root comment and a
  // reply alike.
  // ponytail: a reply does not additionally notify the parent COMMENT's author
  // — that is a "replied" event the §4 union doesn't have, and adding it means
  // a `comment` target that resolves to no page. Worth revisiting if threads
  // get busy enough that people miss replies.
  await notifyTargetOwner({
    kind: "commented",
    targetKind: input.targetKind,
    targetId: input.targetId,
    actorUserId: userId,
  });
  // The REF, not the uuid — it is what the client will address this comment by.
  return { ok: true, id: shortId };
}

/**
 * "Delete" your own comment — a tombstone, owner-scoped in the WHERE (an
 * `author` removal, so the placeholder reads "deleted by author"). Already-removed
 * rows are excluded, so a double tap is a clean 404 rather than a re-stamp.
 */
export async function deleteOwnComment(userId: string, ref: string): Promise<boolean> {
  const rows = await db
    .update(comment)
    .set({ removedAt: nowMs(), removedKind: "author" satisfies RemovalKind })
    .where(and(eq(comment.shortId, ref), eq(comment.userId, userId), isNull(comment.removedAt)))
    .returning({ id: comment.id });
  return rows.length > 0;
}

/** §5 account deletion: tombstone every comment this account wrote (hooked into
 *  retireDeletedUser beside tombstoneUserChats). Returns the comment ids —
 *  the removal cascade's audit (slice 7a) records them. */
export async function tombstoneUserComments(userId: string): Promise<string[]> {
  const rows = await db
    .update(comment)
    .set({ removedAt: nowMs(), removedKind: "account" satisfies RemovalKind })
    .where(and(eq(comment.userId, userId), isNull(comment.removedAt)))
    .returning({ id: comment.id });
  return rows.map((r) => r.id);
}
