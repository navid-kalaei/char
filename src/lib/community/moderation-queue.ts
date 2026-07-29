/**
 * The moderation queue's READ side (community architecture §4/§10.4, Epic J2 —
 * slice 7b). Everything here is a projection of two tables the 7a engine owns:
 * `content_report` (what was reported, and whether it is resolved) and
 * `moderation_action` (what an admin did about it).
 *
 * **This module never writes.** Resolution state comes from
 * `content_report.resolved_*`, which `removal.ts` sets as part of a dismiss /
 * remove / ban; the queue renders it. A second place that could close a report
 * is a second answer to "is this handled", and the two would drift the first
 * time an action half-failed.
 *
 * J2's shape: **one row per reported ITEM**, not per report. A grouped item
 * carries the report count, the worst reason (with a `+N` for the rest), the
 * age of the oldest still-open report, and whether anything is still open.
 *
 * Scale posture: the grouping scans `content_report`, which is human-scale by
 * construction (every row is a rate-limited human action, and the §10.4 SLA
 * means the open set is worked down daily). Same reading as `resolveOpenReports`
 * in removal.ts.
 * EXPLAIN'd at 200k rows (rule 14): a type-filtered grouping is an index scan
 * on `content_report_target_idx`; the unfiltered one is a HashAggregate over a
 * seq scan (~80 ms at 200k), which is inherent — grouping every row IS the
 * query, and no index removes that.
 * <!-- ponytail: full grouped scan + a JS fold, capped at QUEUE_LIMIT. If the
 *      report table ever outgrows that, the fix is a materialized per-target
 *      summary row, not pagination over this. -->
 */

import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import {
  comment,
  contentReport,
  db,
  moderationAction,
  publishedCharacter,
  publishedChat,
  publishedImage,
  publishedPersona,
} from "@/db/index";
import { user } from "@/db/schema/auth";
import { AUTO_FLAG_NOTE } from "@/lib/community/removal";
import { attributionUsers } from "@/lib/community/profiles";
import {
  resolveTargets,
  targetDisplayKey,
  type TargetDisplay,
} from "@/lib/community/notifications";
import { publicTargetPath } from "@/lib/community/reports";
import { targetOwner } from "@/lib/community/targets";
import {
  COMMUNITY_TARGET_KINDS,
  MODERATION_ACTIONS,
  REPORT_REASONS,
  isPriorityReason,
  parseChatMessageTargetId,
  type CommunityTargetKind,
  type ModerationActionKind,
  type ModerationTargetKind,
  type ReportReason,
} from "@/lib/community/types";
import { CascadeAuditSchema, type CascadeAudit } from "@/lib/community/validators";

/** How many grouped items one queue render shows. Capped and DISCLOSED rather
 *  than paginated — the same posture as the inbox's 50 and the gallery's 24. */
export const QUEUE_LIMIT = 100;

/** How many prior admin actions the detail view shows for an item's author. */
export const HISTORY_LIMIT = 10;

/** The queue's status filter. An item is OPEN while ANY of its reports is
 *  unresolved — one un-actioned report is still a decision owed. */
export const QUEUE_STATUSES = ["open", "resolved"] as const;
export type QueueStatus = (typeof QUEUE_STATUSES)[number];

/**
 * Queue ordering. `priority` is the §10.4 SLA sort and the default: the two
 * 24 h reasons (`underage`, `nonconsensual`) jump the queue, everything else
 * falls back to oldest-waiting (72 h). `reports` is the wireframe's
 * "Most reported" chip.
 */
export const QUEUE_SORTS = ["priority", "reports"] as const;
export type QueueSort = (typeof QUEUE_SORTS)[number];

export const QUEUE_SORT_LABELS: Record<QueueSort, string> = {
  priority: "Priority · oldest waiting",
  reports: "Most reported",
};

/** Reason severity = its index in the ONE list (`REPORT_REASONS` is already
 *  ordered worst-first, which is also what makes the priority pair the first
 *  two). Used to pick a grouped item's "top reason". */
function severity(reason: ReportReason): number {
  return REPORT_REASONS.indexOf(reason);
}

export interface QueueItem {
  targetKind: CommunityTargetKind;
  targetId: string;
  /** Total reports filed against this item, open and resolved. */
  reportCount: number;
  openCount: number;
  /** The worst reason cited, then the count of OTHER distinct reasons (`+N`). */
  topReason: ReportReason;
  otherReasons: number;
  /** Every distinct reason cited — what the reason filter matches on. */
  reasons: ReportReason[];
  /** Oldest still-open report; null once everything is resolved. */
  oldestOpenAt: number | null;
  /** Newest report of any state — what a resolved row is dated by. */
  lastReportAt: number;
  status: QueueStatus;
  /** Any report cites `underage`/`nonconsensual` → the 24 h SLA row. */
  priority: boolean;
  /** §5's auto-flag: a published fork/remix of something just removed
   *  (`content_report.note === AUTO_FLAG_NOTE`). Needs its own decision. */
  autoFlagged: boolean;
  /** Preview — shared with the inbox's resolver so both name a target the same. */
  display: TargetDisplay;
  author: { userId: string; name: string; handle: string | null; banned: boolean } | null;
}

interface QueueFilters {
  targetKind?: CommunityTargetKind;
  reason?: ReportReason;
  status?: QueueStatus;
  sort?: QueueSort;
}

/** One (target, reason) bucket straight out of Postgres. */
interface ReasonGroup {
  targetKind: string;
  targetId: string;
  reason: string;
  total: number;
  open: number;
  oldestOpen: number | null;
  lastAt: number;
  autoFlagged: boolean;
}

async function groupReports(targetKind?: CommunityTargetKind): Promise<ReasonGroup[]> {
  const rows = await db
    .select({
      targetKind: contentReport.targetKind,
      targetId: contentReport.targetId,
      reason: contentReport.reason,
      total: sql<number>`COUNT(*)::int`,
      open: sql<number>`COUNT(*) FILTER (WHERE ${contentReport.resolvedAt} IS NULL)::int`,
      oldestOpen: sql<
        number | null
      >`MIN(${contentReport.createdAt}) FILTER (WHERE ${contentReport.resolvedAt} IS NULL)`,
      lastAt: sql<number>`MAX(${contentReport.createdAt})`,
      autoFlagged: sql<boolean>`bool_or(${contentReport.note} = ${AUTO_FLAG_NOTE})`,
    })
    .from(contentReport)
    .where(targetKind ? eq(contentReport.targetKind, targetKind) : undefined)
    .groupBy(contentReport.targetKind, contentReport.targetId, contentReport.reason);
  return rows.map((r) => ({ ...r, oldestOpen: r.oldestOpen === null ? null : Number(r.oldestOpen) }));
}

/** Fold the per-reason buckets into one item per (kind, id). */
function foldGroups(groups: ReasonGroup[]): Omit<QueueItem, "display" | "author">[] {
  const byTarget = new Map<string, ReasonGroup[]>();
  for (const g of groups) {
    // The CHECK pins the column to the union; narrow, don't cast wide (rule 10)
    // — a value the union lost simply stops appearing in the queue.
    if (!(COMMUNITY_TARGET_KINDS as readonly string[]).includes(g.targetKind)) continue;
    if (!(REPORT_REASONS as readonly string[]).includes(g.reason)) continue;
    const k = targetDisplayKey(g.targetKind as CommunityTargetKind, g.targetId);
    const list = byTarget.get(k);
    if (list) list.push(g);
    else byTarget.set(k, [g]);
  }

  const items: Omit<QueueItem, "display" | "author">[] = [];
  for (const list of byTarget.values()) {
    const first = list[0];
    if (!first) continue;
    const reasons = list.map((g) => g.reason as ReportReason);
    // Worst first, ties broken by how many people cited it (the wireframe's
    // "most-severe/most-cited").
    const ranked = [...list].sort((a, b) => {
      const s = severity(a.reason as ReportReason) - severity(b.reason as ReportReason);
      return s !== 0 ? s : b.total - a.total;
    });
    const top = ranked[0];
    if (!top) continue;
    const openCount = list.reduce((n, g) => n + g.open, 0);
    const oldestOpens = list.flatMap((g) => (g.oldestOpen === null ? [] : [g.oldestOpen]));
    items.push({
      targetKind: first.targetKind as CommunityTargetKind,
      targetId: first.targetId,
      reportCount: list.reduce((n, g) => n + g.total, 0),
      openCount,
      topReason: top.reason as ReportReason,
      otherReasons: list.length - 1,
      reasons,
      oldestOpenAt: oldestOpens.length > 0 ? Math.min(...oldestOpens) : null,
      lastReportAt: Math.max(...list.map((g) => g.lastAt)),
      status: openCount > 0 ? "open" : "resolved",
      priority: reasons.some(isPriorityReason),
      autoFlagged: list.some((g) => g.autoFlagged),
    });
  }
  return items;
}

/**
 * §10.4's sort. Priority items first (24 h SLA), then the oldest-waiting —
 * which is the whole ordering contract the SLA rests on. `reports` swaps the
 * second key for the report count; priority still leads, because a single
 * `underage` report outranks nine spam ones by policy, not by volume.
 */
function sortItems<T extends { priority: boolean; oldestOpenAt: number | null; reportCount: number; lastReportAt: number }>(
  items: T[],
  sort: QueueSort,
): T[] {
  return [...items].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority ? -1 : 1;
    if (sort === "reports" && a.reportCount !== b.reportCount) return b.reportCount - a.reportCount;
    // Resolved items have no open age — date them by their last report so the
    // "Resolved" tab still reads newest-decision-first.
    if (a.oldestOpenAt !== null && b.oldestOpenAt !== null) return a.oldestOpenAt - b.oldestOpenAt;
    if (a.oldestOpenAt !== null) return -1;
    if (b.oldestOpenAt !== null) return 1;
    return b.lastReportAt - a.lastReportAt;
  });
}

/**
 * Attach the preview + the author to a page of items. `resolveTargets` is the
 * inbox's batched resolver (one query per KIND present); owners resolve one
 * lookup each, which is the honest cost of a polymorphic target set.
 * <!-- ponytail: N indexed PK lookups for N ≤ QUEUE_LIMIT rows on an
 *      admin-only page. Batch per kind if the queue ever gets long enough to
 *      feel it. -->
 */
async function decorate(
  items: Omit<QueueItem, "display" | "author">[],
): Promise<QueueItem[]> {
  const displays = await resolveTargets(items);
  const owners = await Promise.all(
    items.map((i) => targetOwner(i.targetKind, i.targetId).catch(() => null)),
  );
  const users = await attributionUsers(owners.flatMap((o) => (o ? [o] : [])));
  return items.map((item, i) => {
    // A `chat_message` resolves through its STORY, exactly as the inbox does.
    const displayId =
      item.targetKind === "chat_message"
        ? (parseChatMessageTargetId(item.targetId)?.publishedChatId ?? item.targetId)
        : item.targetId;
    const ownerId = owners[i] ?? null;
    const owner = ownerId ? users.get(ownerId) : undefined;
    return {
      ...item,
      display: displays.get(targetDisplayKey(item.targetKind, displayId)) ?? {
        label: null,
        href: null,
        imageUrl: null,
      },
      author: ownerId && owner ? { userId: ownerId, ...owner } : null,
    };
  });
}

/**
 * The queue (J2). Filters are applied where they belong: the target KIND in
 * SQL (it is the grouped column), status and reason in the fold — filtering
 * reason in SQL would silently shrink the counts the row is meant to show.
 */
export async function listQueue(filters: QueueFilters = {}): Promise<QueueItem[]> {
  const folded = foldGroups(await groupReports(filters.targetKind));
  const status = filters.status ?? "open";
  const filtered = folded.filter(
    // An item matches a reason filter if ANY of its reports cites it — not only
    // the one that happens to have won the top chip.
    (i) => i.status === status && (!filters.reason || i.reasons.includes(filters.reason)),
  );
  return decorate(sortItems(filtered, filters.sort ?? "priority").slice(0, QUEUE_LIMIT));
}

/** The count behind the nav badge / "N open items" header. */
export async function countOpenItems(): Promise<number> {
  return foldGroups(await groupReports()).filter((i) => i.status === "open").length;
}

export interface QueueReport {
  id: string;
  reason: ReportReason;
  note: string | null;
  createdAt: number;
  reporter: { name: string; handle: string | null } | null;
  resolvedAt: number | null;
  resolution: string | null;
  /** §5's auto-flag marker, per report row. */
  autoFlag: boolean;
}

export interface ModerationHistoryEntry {
  id: string;
  action: ModerationActionKind;
  targetKind: ModerationTargetKind;
  targetId: string;
  reason: ReportReason;
  at: number;
  cascade: CascadeAudit | null;
}

export interface QueueDetail {
  item: QueueItem;
  reports: QueueReport[];
  /** Prior admin actions against THIS item — "already handled" at a glance. */
  itemHistory: ModerationHistoryEntry[];
  /** Prior admin actions against anything the author owns (the wireframe's
   *  "2 prior" — repeat offenders have to be obvious). */
  authorHistory: ModerationHistoryEntry[];
  /** Deep-anchored public path (`#msg-`, `#comment-`), null when unreachable. */
  liveHref: string | null;
}

/** One reported item, everything needed to decide. Null when nothing was ever
 *  reported against that (kind, id) — the queue only knows reported things. */
export async function getQueueItem(
  targetKind: CommunityTargetKind,
  targetId: string,
): Promise<QueueDetail | null> {
  const folded = foldGroups(
    (await groupReports(targetKind)).filter((g) => g.targetId === targetId),
  );
  const base = folded[0];
  if (!base) return null;
  const [decorated] = await decorate([base]);
  if (!decorated) return null;

  const [rows, itemHistory, liveHref] = await Promise.all([
    db
      .select()
      .from(contentReport)
      .where(
        and(eq(contentReport.targetKind, targetKind), eq(contentReport.targetId, targetId)),
      )
      .orderBy(desc(contentReport.createdAt)),
    listActions(
      and(
        eq(moderationAction.targetKind, targetKind),
        eq(moderationAction.targetId, targetId),
      ),
    ),
    publicTargetPath(targetKind, targetId).catch(() => null),
  ]);

  const reporters = await attributionUsers(rows.map((r) => r.reporterUserId));
  const reports: QueueReport[] = rows.flatMap((r) => {
    if (!(REPORT_REASONS as readonly string[]).includes(r.reason)) return [];
    const reporter = reporters.get(r.reporterUserId);
    return [
      {
        id: r.id,
        reason: r.reason as ReportReason,
        note: r.note,
        createdAt: r.createdAt,
        reporter: reporter ? { name: reporter.name, handle: reporter.handle } : null,
        resolvedAt: r.resolvedAt,
        resolution: r.resolution,
        autoFlag: r.note === AUTO_FLAG_NOTE,
      },
    ];
  });

  const authorHistory = decorated.author
    ? await listAuthorActions(decorated.author.userId)
    : [];

  return { item: decorated, reports, itemHistory, authorHistory, liveHref };
}

/** Shared read + zod parse of the audit log (rule 4: `cascade` is stored JSONB,
 *  so it is an external boundary even though we wrote it). */
async function listActions(where: ReturnType<typeof and>): Promise<ModerationHistoryEntry[]> {
  const rows = await db
    .select()
    .from(moderationAction)
    .where(where)
    .orderBy(desc(moderationAction.at))
    .limit(HISTORY_LIMIT);
  return rows.flatMap((r) => {
    if (!(MODERATION_ACTIONS as readonly string[]).includes(r.action)) return [];
    if (!(REPORT_REASONS as readonly string[]).includes(r.reason)) return [];
    const cascade = CascadeAuditSchema.safeParse(r.cascade);
    return [
      {
        id: r.id,
        action: r.action as ModerationActionKind,
        targetKind: r.targetKind as ModerationTargetKind,
        targetId: r.targetId,
        reason: r.reason as ReportReason,
        at: r.at,
        cascade: cascade.success ? cascade.data : null,
      },
    ];
  });
}

/**
 * Every admin action taken against anything this user owns — the wireframe's
 * "Moderation history · 2 prior".
 *
 * `moderation_action` carries no author column (its target is a public id, and
 * ownership lives on the published tables), so the author is matched through
 * one owned-id subquery per kind. That is deliberate over denormalizing an
 * author onto the audit row: the audit log is append-only and must keep meaning
 * what it said, and ownership can change hands (a bio/account target IS the
 * user id, and a `chat_message` target is its story's id with a `:seq` suffix).
 *
 * EXPLAIN'd at 200k rows (rule 14): the `moderation_action` side is a BitmapOr
 * over `moderation_action_target_idx`, and every owner subquery is an index
 * scan (`published_character_source_idx`, `published_chat_source_idx`,
 * `published_persona_source_idx`, `published_image_publisher_idx`) — except
 * `comment.user_id`, which has no index and seq-scans (10.8 ms at 200k).
 * <!-- ponytail: left unindexed. It is the same predicate the account sweep
 *      (`tombstoneUserComments`) already uses, and this read happens once per
 *      admin detail-page view. Index `comment(user_id)` if either gets hot. -->
 */
async function listAuthorActions(authorUserId: string): Promise<ModerationHistoryEntry[]> {
  const owned = (kind: ModerationTargetKind, idCol: PgColumn, ownerCol: PgColumn) =>
    and(
      eq(moderationAction.targetKind, kind),
      sql`${moderationAction.targetId} IN (SELECT ${idCol} FROM ${idCol.table} WHERE ${ownerCol} = ${authorUserId})`,
    );

  return listActions(
    // drizzle's or(), never a raw `sql\`a OR b\`` inside and() — an
    // unparenthesized OR re-associates the whole WHERE (targets.ts's trap).
    or(
      // `bio` and `account` targets ARE the user id (§4 / §5).
      and(
        inArray(moderationAction.targetKind, ["bio", "account"]),
        eq(moderationAction.targetId, authorUserId),
      ),
      owned("character", publishedCharacter.publicId, publishedCharacter.sourceUserId),
      owned("chat", publishedChat.publicId, publishedChat.publisherUserId),
      owned("persona", publishedPersona.publicId, publishedPersona.sourceUserId),
      owned("image", publishedImage.publicId, publishedImage.publisherUserId),
      owned("comment", comment.id, comment.userId),
      // A `chat_message` action's target is `<storyId>:<seq>` (§4).
      and(
        eq(moderationAction.targetKind, "chat_message"),
        sql`split_part(${moderationAction.targetId}, ':', 1) IN (SELECT ${publishedChat.publicId} FROM ${publishedChat} WHERE ${publishedChat.publisherUserId} = ${authorUserId})`,
      ),
    ),
  );
}
