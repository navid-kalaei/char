import Link from "next/link";
import { requireAdmin } from "@/lib/auth/current-user";
import { Button } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/relative-time";
import { AdminTabs } from "../admin-tabs";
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
import { ItemPreview, ItemStatus, OldestOpen, ReasonChip } from "./ui";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

/**
 * `/admin/moderation` — the report-driven safety surface (community
 * architecture §4/§10.4, Epic J2; wireframe "Moderation Queue" §1–2).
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
 */

interface SearchParams {
  status?: string;
  sort?: string;
  type?: string;
  reason?: string;
}

function pick<T extends string>(raw: string | undefined, allowed: readonly T[]): T | undefined {
  return raw !== undefined && (allowed as readonly string[]).includes(raw) ? (raw as T) : undefined;
}

/** One filter link: keeps the other params, drops its own when re-selected. */
function filterHref(current: SearchParams, key: keyof SearchParams, value: string | null): string {
  const next = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...current, [key]: value })) {
    if (v) next.set(k, v);
  }
  const qs = next.toString();
  return qs ? `/admin/moderation?${qs}` : "/admin/moderation";
}

function FilterRow({
  label,
  current,
  paramKey,
  options,
  selected,
}: {
  label: string;
  current: SearchParams;
  paramKey: keyof SearchParams;
  options: { value: string | null; label: string }[];
  selected: string | undefined;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="w-14 shrink-0 text-xs text-muted-foreground">{label}</span>
      {options.map((o) => {
        const active = (o.value ?? undefined) === selected;
        return (
          <Link
            key={o.label}
            href={filterHref(current, paramKey, o.value)}
            aria-current={active ? "true" : undefined}
            className={cn(
              "rounded-full border px-2.5 py-0.5 text-xs transition-colors",
              active
                ? "border-primary bg-primary/10 text-foreground"
                : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
            )}
          >
            {o.label}
          </Link>
        );
      })}
    </div>
  );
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
  const targetKind = pick<CommunityTargetKind>(sp.type, COMMUNITY_TARGET_KINDS);
  const reason = pick<ReportReason>(sp.reason, REPORT_REASONS);
  const current: SearchParams = { status, sort, type: targetKind, reason };

  const items = await listQueue({ status, sort, targetKind, reason });
  const oldest = items.reduce<number | null>(
    (min, i) => (i.oldestOpenAt !== null && (min === null || i.oldestOpenAt < min) ? i.oldestOpenAt : min),
    null,
  );

  return (
    <main className="container mx-auto max-w-list py-10">
      <div className="mb-6">
        <Link href="/">
          <Button variant="ghost" size="sm">
            ← Discover
          </Button>
        </Link>
      </div>
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">Moderation</h1>
        <p className="text-sm text-muted-foreground">
          One row per reported item. Priority reasons (underage, non-consensual) carry a 24 h
          review SLA and sort first; everything else is oldest-waiting.
        </p>
      </header>
      <AdminTabs />

      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-medium">
          {items.length} {status} item{items.length === 1 ? "" : "s"}
          {items.length === QUEUE_LIMIT ? ` (first ${QUEUE_LIMIT})` : ""}
        </p>
        {oldest !== null ? (
          <p className="text-xs text-muted-foreground">
            oldest open: {formatRelativeTime(oldest, { suffix: false })}
          </p>
        ) : null}
      </div>

      <div className="mb-6 space-y-2 rounded-lg border p-3">
        <FilterRow
          label="Status"
          current={current}
          paramKey="status"
          selected={status}
          options={QUEUE_STATUSES.map((s) => ({
            value: s,
            label: s === "open" ? "Open" : "Resolved",
          }))}
        />
        <FilterRow
          label="Sort"
          current={current}
          paramKey="sort"
          selected={sort}
          options={QUEUE_SORTS.map((s) => ({ value: s, label: QUEUE_SORT_LABELS[s] }))}
        />
        <FilterRow
          label="Type"
          current={current}
          paramKey="type"
          selected={targetKind}
          options={[
            { value: null, label: "All" },
            ...COMMUNITY_TARGET_KINDS.map((k) => ({ value: k, label: TARGET_KIND_LABELS[k] })),
          ]}
        />
        <FilterRow
          label="Reason"
          current={current}
          paramKey="reason"
          selected={reason}
          options={[
            { value: null, label: "Any" },
            ...REPORT_REASONS.map((r) => ({ value: r, label: REPORT_REASON_LABELS[r] })),
          ]}
        />
      </div>

      {items.length === 0 ? (
        <div className="rounded-lg border p-10 text-center">
          <p className="text-sm font-medium">
            {status === "open" ? "Queue clear" : "Nothing resolved yet"}
          </p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            {status === "open"
              ? "No open reports match this filter. New reports land here the moment they’re filed — priority reasons first."
              : "Resolved items appear here once a report has been dismissed, removed or answered by a ban."}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                <th className="px-4 py-2 font-medium">Reported item</th>
                <th className="px-4 py-2 font-medium">Type</th>
                <th className="px-4 py-2 font-medium">Reports</th>
                <th className="px-4 py-2 font-medium">Top reason</th>
                <th className="px-4 py-2 font-medium">Oldest open</th>
                <th className="px-4 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr
                  key={`${item.targetKind}:${item.targetId}`}
                  className={cn(
                    "border-b last:border-0 hover:bg-muted/30",
                    item.autoFlagged && "border-l-2 border-l-amber-500/60",
                  )}
                >
                  <td className="max-w-xs px-4 py-3">
                    <ItemPreview item={item} />
                  </td>
                  <td className="px-4 py-3 capitalize text-muted-foreground">
                    {TARGET_KIND_LABELS[item.targetKind]}
                  </td>
                  <td className="px-4 py-3 tabular-nums">
                    {/* An auto-flag is not a community report — it is the cascade
                        asking for its own decision (§5), so it reads "auto". */}
                    {item.autoFlagged && item.reportCount === 1 ? (
                      <span className="text-muted-foreground">auto</span>
                    ) : (
                      item.reportCount
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <ReasonChip reason={item.topReason} plus={item.otherReasons} />
                  </td>
                  <td className="px-4 py-3 tabular-nums">
                    <OldestOpen item={item} />
                  </td>
                  <td className="px-4 py-3">
                    <ItemStatus item={item} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-4 text-xs text-muted-foreground">
        Reports group by item, so one row can resolve many at once. Every action — dismiss,
        remove, ban — writes an immutable audit entry with its full cascade.
      </p>
    </main>
  );
}
