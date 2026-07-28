/**
 * View counting (community architecture §4, slice 6a) — the server-side half of
 * the ranking currency, and the thing every "Most viewed" chip and stats row
 * since slice 4 has been rendering a 0 for.
 *
 * The §4 definition, and where each clause lives:
 *
 *  - **one view per (viewer, target) per 24 h** → the `entity_view` dedupe row
 *    plus a single `INSERT … ON CONFLICT DO UPDATE … WHERE at < cutoff`. The
 *    window check is IN the statement, so two concurrent views of the same page
 *    cannot both decide "not counted yet" (a read-then-write would);
 *  - **viewer hash = userId, or a salted IP hash logged-out** → `viewerHash()`,
 *    reusing `hashIp` (already salted with the app secret — an IP is PII, and a
 *    counter has no business being able to name anyone);
 *  - **author self-views excluded** → the caller passes the author's id, which
 *    it already has loaded; a creator refreshing their own page moves nothing;
 *  - **dedupe rows prunable** → `pruneEntityViews`. Deleting a row older than
 *    the window only lets that viewer be counted again, which is what would have
 *    happened anyway.
 *
 * Recorded during the public page's own render (all four are `force-dynamic`),
 * not from a client beacon: no new public mutation endpoint, no PUBLIC_PATHS
 * edit, and views still count with JavaScript off. The cost is that crawlers
 * would count — so obvious bots are skipped by user agent, and the 24 h dedupe
 * caps whatever gets through at one per crawler IP per day.
 *
 * NEVER throws: a counter is decoration on a page that must render regardless.
 */

import { headers } from "next/headers";
import { and, eq, lt, sql } from "drizzle-orm";
import { db, entityView, publishedChat, publishedImage, publishedCharacter } from "@/db/index";
import { clientIpFromHeaders, hashIp } from "@/lib/client-ip";
import { type ViewTargetKind } from "@/lib/community/types";
import { nowMs } from "@/lib/now";
import { reportError } from "@/lib/report-error";
import { assertNever } from "@/lib/utils";

/** The §4 dedupe window. One number — the write and the prune share it. */
export const VIEW_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Obvious crawlers, which must be able to READ every public page (§8.1 — we
 * want the index) but must not feed the ranking currency. Deliberately a short
 * list of the honest ones that self-identify: this is not a bot-detection
 * system, it is a "don't count the ones that announce themselves" filter, and
 * the dedupe window is what bounds everything else.
 */
// Kept SHORT on purpose. An earlier draft also matched `headlesschrome`, which
// blocked every automated QA pass and any real user on a headless build — the
// filter is for agents that announce themselves as crawlers, and anything
// broader trades false negatives (a bot slipping through, capped at one view a
// day anyway) for false positives (a person's view silently discarded).
const BOT_UA = /bot|crawler|spider|facebookexternalhit|slurp/i;

export interface ViewRequestContext {
  /** The verified session's user id, or null for a logged-out visitor. */
  viewerId: string | null;
  /** Raw client IP (already extracted from the request headers), hashed here. */
  ip: string | null;
  userAgent: string | null;
}

/**
 * The request half of a view, read from a server component's own headers — so a
 * page records a view with `await viewContext(viewerId)` and nothing else.
 */
export async function viewContext(viewerId: string | null): Promise<ViewRequestContext> {
  const h = await headers();
  return {
    viewerId,
    ip: clientIpFromHeaders(h),
    userAgent: h.get("user-agent"),
  };
}

/**
 * The §4 viewer hash. Namespaced (`u:` / `ip:`) so a userId can never collide
 * with an IP hash, and so a row's origin stays readable when pruning.
 *
 * A logged-out visitor with no usable IP (a direct connection — local dev, or a
 * misconfigured proxy) falls back to ONE shared bucket rather than counting
 * every hit: undercounting is a wrong number, overcounting is an inflatable one.
 */
function viewerHash(ctx: ViewRequestContext): string {
  if (ctx.viewerId) return `u:${ctx.viewerId}`;
  return ctx.ip ? `ip:${hashIp(ctx.ip)}` : "ip:unknown";
}

/**
 * Count one view of `target`, unless it is a repeat inside the window, the
 * viewer is the author, or the visitor is an announced bot.
 *
 * Returns true when the counter was actually bumped (the tests assert on this;
 * nothing in the UI branches on it).
 */
export async function recordView(
  kind: ViewTargetKind,
  targetId: string,
  authorUserId: string | null,
  ctx: ViewRequestContext,
): Promise<boolean> {
  try {
    if (!targetId) return false;
    // §4: the author's own views never count — otherwise every creator's page
    // ranks itself up by being edited and re-checked.
    if (authorUserId && ctx.viewerId === authorUserId) return false;
    if (ctx.userAgent && BOT_UA.test(ctx.userAgent)) return false;

    const at = nowMs();
    const cutoff = at - VIEW_WINDOW_MS;
    // ONE statement decides "is this a new view?": the row is inserted when the
    // viewer has never been here, or its `at` is moved forward when the last
    // counted view is older than the window. Anything else updates nothing and
    // returns no row — which is precisely "already counted today".
    const counted = await db
      .insert(entityView)
      .values({ targetKind: kind, targetId, viewerHash: viewerHash(ctx), at })
      .onConflictDoUpdate({
        target: [entityView.targetKind, entityView.targetId, entityView.viewerHash],
        set: { at },
        setWhere: lt(entityView.at, cutoff),
      })
      .returning({ at: entityView.at });

    if (counted.length === 0) return false;
    await bumpCounter(kind, targetId);
    return true;
  } catch (err) {
    // A counter must never take a public page down with it.
    reportError("community.view.record", err, { kind });
    return false;
  }
}

/** The denormalized counter lives on the target row — one exhaustive switch, so
 *  a new view target kind is a compile error rather than a silent no-op. */
async function bumpCounter(kind: ViewTargetKind, targetId: string): Promise<void> {
  switch (kind) {
    case "character":
      await db
        .update(publishedCharacter)
        .set({ viewCount: sql`${publishedCharacter.viewCount} + 1` })
        .where(eq(publishedCharacter.publicId, targetId));
      return;
    case "chat":
      await db
        .update(publishedChat)
        .set({ viewCount: sql`${publishedChat.viewCount} + 1` })
        .where(eq(publishedChat.publicId, targetId));
      return;
    case "image":
      await db
        .update(publishedImage)
        .set({ viewCount: sql`${publishedImage.viewCount} + 1` })
        .where(eq(publishedImage.publicId, targetId));
      return;
    default:
      return assertNever(kind);
  }
}

/**
 * Drop dedupe rows whose window has expired. Pure housekeeping — the counters
 * are already denormalized, so this loses nothing. Bounded per call so a first
 * run on a large table can't hold a long transaction.
 *
 * Not scheduled yet: at current volume the table is small, and the retention
 * loop that would own it lands with the slice-7 moderation sweep.
 * ponytail: call this from the existing daily prune loop when the table grows.
 */
export async function pruneEntityViews(now = nowMs(), limit = 10_000): Promise<number> {
  const cutoff = now - VIEW_WINDOW_MS;
  const deleted = await db
    .delete(entityView)
    .where(
      and(
        lt(entityView.at, cutoff),
        sql`(${entityView.targetKind}, ${entityView.targetId}, ${entityView.viewerHash}) IN (
          SELECT target_kind, target_id, viewer_hash FROM entity_view
          WHERE at < ${cutoff} LIMIT ${limit}
        )`,
      ),
    )
    .returning({ at: entityView.at });
  return deleted.length;
}
