import { Page } from "@/components/page";
import Link from "next/link";
import { requireAdmin } from "@/lib/auth/current-user";
import { Button } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/relative-time";
import {
  QUEUE_LIMIT,
  QUEUE_SORTS,
  QUEUE_SORT_LABELS,
  QUEUE_STATUSES,
  listQueue,
  type QueueSort,
  type QueueStatus,
} from "@/lib/community/moderation-queue";
import {
  COMMUNITY_TARGET_KINDS,
  REPORT_REASONS,
  REPORT_REASON_LABELS,
  TARGET_KIND_LABELS,
  type CommunityTargetKind,
  type ReportReason,
} from "@/lib/community/types";
import { Chip, ColHead, ItemPreview, ItemStatus, OldestOpen, ReasonChip, itemHref } from "./ui";
import { ModerationNav } from "./moderation-nav";
import { cn } from "@/lib/utils";
import { queryString, withParam } from "@/lib/url-params";

export const dynamic = "force-dynamic";

/**
 * `/admin/moderation` — the report-driven safety surface (community
 * architecture §4/§10.4, Epic J2; hi-fi "Moderation Queue" §1–2).
 *
 * ONE ROW PER REPORTED ITEM, not per report: the count aggregates every report
 * filed against it, the chip shows the worst reason with a `+N` for the rest,
 * and the clock is the age of the oldest report still open. Default order is
 * the §10.4 SLA sort — `underage`/`nonconsensual` first (24 h), then
 * oldest-waiting (72 h).
 *
 * The queue **renders** resolution state; it never writes it. `resolved_at` is
 * set by the 7a engine as part of a dismiss/remove/ban, which is also the only
 * thing that removes content — this page is UI over that engine.
 *
 * Admin-only twice over: the `/admin` layout's `requireAdmin()` and this page's
 * own (both enforce the 2FA gate), plus `withAdmin` on the action route.
 *
 * Desktop and tablet by design (owner, 2026-09-29): an internal tool, not
 * supported on phones, so the row grid does not reflow below the tablet width.
 */

/** The doc's row grid: preview · type · count · reason · clock · status.
 *  Below `lg` the tracks tighten so the whole row fits a 744px tablet: the
 *  desktop tracks need ~698px and left Top reason 0px there, drawing its chip
 *  over "Oldest open" (VT-072). */
const ROW_GRID =
  "grid grid-cols-[minmax(160px,1fr)_80px_64px_minmax(120px,1fr)_88px_80px] items-center gap-2 px-5 lg:grid-cols-[minmax(220px,300px)_96px_78px_minmax(0,1fr)_108px_96px] lg:gap-3";

interface SearchParams {
  status?: string;
  sort?: string;
  /** §11.7: ONE name for the target-kind union — the detail page's word too. */
  kind?: string;
  reason?: string;
}

function pick<T extends string>(raw: string | undefined, allowed: readonly T[]): T | undefined {
  return raw !== undefined && (allowed as readonly string[]).includes(raw) ? (raw as T) : undefined;
}

/** A labelled run of filter chips (§1a's "Sort / Type / Reason / Status"). */
function FilterRow({
  label,
  base,
  paramKey,
  options,
  selected,
}: {
  label: string;
  /** This page's current URL, query and all — each chip swaps ONE param on it. */
  base: string;
  paramKey: keyof SearchParams;
  options: { value: string | null; label: string }[];
  selected: string | undefined;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <ColHead className="mr-0.5">{label}</ColHead>
      {options.map((o) => {
        const active = (o.value ?? undefined) === selected;
        return (
          <Link
            key={o.label}
            href={withParam(base, paramKey, o.value)}
            aria-current={active ? "true" : undefined}
            className="rounded-full transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Chip tone={active ? "active" : "neutral"} className={active ? "" : "hover:bg-secondary"}>
              {o.label}
            </Chip>
          </Link>
        );
      })}
    </div>
  );
}

function Divider() {
  return <span aria-hidden className="h-4 w-px shrink-0 bg-border max-sm:hidden" />;
}

export default async function AdminModerationPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await requireAdmin();
  const sp = await searchParams;
  const status = pick<QueueStatus>(sp.status, QUEUE_STATUSES) ?? "open";
  const sort = pick<QueueSort>(sp.sort, QUEUE_SORTS) ?? "priority";
  const targetKind = pick<CommunityTargetKind>(sp.kind, COMMUNITY_TARGET_KINDS);
  const reason = pick<ReportReason>(sp.reason, REPORT_REASONS);
  // The canonical form of what is on screen — every chip is one `withParam` off
  // it (§8.10: this page used to own one of the five query-string serializers).
  const base = "/admin/moderation" + queryString({ status, sort, kind: targetKind, reason });

  const items = await listQueue({ status, sort, targetKind, reason });
  const oldest = items.reduce<number | null>(
    (min, i) => (i.oldestOpenAt !== null && (min === null || i.oldestOpenAt < min) ? i.oldestOpenAt : min),
    null,
  );

  return (
    <Page>
      <ModerationNav current="queue" />

      <div className="overflow-hidden rounded-xl border">
        <div className="flex flex-col gap-3 border-b px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-[19px] font-bold tracking-tight">Report queue</h1>
            <div className="ml-auto">
              <FilterRow
                label="Sort"
                base={base}
                paramKey="sort"
                selected={sort}
                options={QUEUE_SORTS.map((s) => ({ value: s, label: QUEUE_SORT_LABELS[s] }))}
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <FilterRow
              label="Type"
              base={base}
              paramKey="kind"
              selected={targetKind}
              options={[
                { value: null, label: "All" },
                ...COMMUNITY_TARGET_KINDS.map((k) => ({
                  value: k,
                  label: TARGET_KIND_LABELS[k],
                })),
              ]}
            />
            <Divider />
            <FilterRow
              label="Reason"
              base={base}
              paramKey="reason"
              selected={reason}
              options={[
                { value: null, label: "Any" },
                ...REPORT_REASONS.map((r) => ({ value: r, label: REPORT_REASON_LABELS[r] })),
              ]}
            />
            <Divider />
            <FilterRow
              label="Status"
              base={base}
              paramKey="status"
              selected={status}
              options={QUEUE_STATUSES.map((s) => ({
                value: s,
                label: s === "open" ? "Open" : "Resolved",
              }))}
            />
          </div>
        </div>

        {items.length === 0 ? (
          <QueueEmpty status={status} targetKind={targetKind} />
        ) : (
          <>
            <div className={cn(ROW_GRID, "border-b bg-sidebar py-2")}>
              <ColHead>Reported item</ColHead>
              <ColHead>Type</ColHead>
              <ColHead>Reports</ColHead>
              <ColHead>Top reason</ColHead>
              <ColHead>Oldest open</ColHead>
              <ColHead>Status</ColHead>
            </div>
            <div>
              {items.map((item) => (
                <Link
                  key={`${item.targetKind}:${item.targetId}`}
                  href={itemHref(item.targetKind, item.targetId)}
                  // §1a: the WHOLE row is the target, not just the title.
                  className={cn(
                    ROW_GRID,
                    "border-b py-3 transition-colors last:border-0 hover:bg-secondary/40",
                    // The auto-flagged fork/remix carries an amber left rule —
                    // it is a cascade asking for its own decision (§1d).
                    item.autoFlagged && "border-l-[3px] border-l-warning bg-warning/5",
                    item.status === "resolved" && "opacity-60",
                  )}
                >
                  <ItemPreview item={item} linked={false} />
                  <span>
                    <Chip>{TARGET_KIND_LABELS[item.targetKind]}</Chip>
                  </span>
                  <span>
                    {/* An auto-flag is not a community report — it is the
                        cascade asking for its own decision (§5), so it reads
                        "auto" rather than a count. */}
                    {item.autoFlagged && item.reportCount === 1 ? (
                      <span className="rounded border border-border bg-card px-1.5 py-px font-mono text-[10px] text-muted-foreground">
                        auto
                      </span>
                    ) : (
                      <span
                        className={cn(
                          "text-[17px] font-bold tabular-nums",
                          item.status === "resolved" && "text-[14px] text-muted-foreground line-through",
                        )}
                      >
                        {item.reportCount}
                      </span>
                    )}
                  </span>
                  <span className="min-w-0">
                    {item.autoFlagged && item.reportCount === 1 ? (
                      <Chip dashed>Parent removed</Chip>
                    ) : (
                      <ReasonChip reason={item.topReason} plus={item.otherReasons} />
                    )}
                  </span>
                  <OldestOpen item={item} />
                  <ItemStatus item={item} />
                </Link>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2 font-mono text-[10.5px] text-muted-foreground">
        <p>
          {items.length} {status} item{items.length === 1 ? "" : "s"}
          {items.length === QUEUE_LIMIT ? ` · first ${QUEUE_LIMIT} shown` : ""}
          {oldest !== null ? ` · oldest: ${formatRelativeTime(oldest, { suffix: false })}` : ""}
        </p>
        <p>
          reports group by item — one row can resolve many · every action is audit-logged with its
          full cascade
        </p>
      </div>
    </Page>
  );
}

/**
 * §2a — "the good state". One quiet green check, no urgency theatre, and the
 * filters stay visible above it: an empty result under a filter reuses this
 * frame, scoped ("No open image reports").
 */
function QueueEmpty({
  status,
  targetKind,
}: {
  status: QueueStatus;
  targetKind: CommunityTargetKind | undefined;
}) {
  const scope = targetKind ? ` ${TARGET_KIND_LABELS[targetKind]}` : "";
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      {/* The green ✓ is the §2a "good state" mark — it belongs to an EMPTY
          OPEN queue (nothing owed), not to an empty Resolved tab, where green
          would congratulate the admin for having decided nothing. */}
      {status === "open" ? (
        <span
          aria-hidden
          className="mb-4 flex size-13 items-center justify-center rounded-2xl border border-success/30 bg-success/10 text-2xl text-success"
        >
          ✓
        </span>
      ) : null}
      <p className="text-base font-semibold">
        {status === "open" ? "Queue clear" : "Nothing resolved yet"}
      </p>
      <p className="mt-2 max-w-xs text-xs leading-relaxed text-muted-foreground">
        {status === "open"
          ? `No open${scope} reports. New reports land here the moment they’re filed — priority reasons (underage, non-consensual) first.`
          : `No resolved${scope} items. Decisions appear here once a report has been dismissed, removed or answered by a ban.`}
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <Link href={`/admin/moderation?status=${status === "open" ? "resolved" : "open"}`}>
          <Button variant="outline" size="sm">
            {status === "open" ? "View resolved" : "View open"}
          </Button>
        </Link>
        <Link href="/admin/moderation/audit">
          <Button variant="outline" size="sm">
            Audit log
          </Button>
        </Link>
      </div>
    </div>
  );
}
