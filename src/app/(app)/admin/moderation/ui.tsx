// Presentational bits shared by the queue and its detail view (slice 7b).
// Server components — nothing here is interactive; the actions are the one
// client island (`moderation-actions.tsx`).

import Link from "next/link";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatRelativeTime } from "@/lib/relative-time";
import type { QueueItem } from "@/lib/community/moderation-queue";
import {
  REPORT_REASON_LABELS,
  TARGET_KIND_LABELS,
  isPriorityReason,
  type ReportReason,
} from "@/lib/community/types";

/** Where a grouped item's detail lives. The id can carry a `:` (`chat_message`
 *  is `<storyId>:<seq>`), so it rides the query string rather than the path. */
export function itemHref(targetKind: string, targetId: string): string {
  return `/admin/moderation/item?kind=${encodeURIComponent(targetKind)}&id=${encodeURIComponent(targetId)}`;
}

/**
 * The reason chip. The §10.4 priority pair (`underage`, `nonconsensual`) reads
 * filled/destructive so the 24 h rows jump the scan — the wireframe's point,
 * and the same two reasons the sort keys on.
 */
export function ReasonChip({ reason, plus }: { reason: ReportReason; plus?: number }) {
  return (
    <span className="inline-flex items-center gap-1">
      <StatusBadge variant={isPriorityReason(reason) ? "error" : "warning"} size="xs">
        {REPORT_REASON_LABELS[reason]}
      </StatusBadge>
      {plus && plus > 0 ? (
        <span className="text-[10px] text-muted-foreground">+{plus}</span>
      ) : null}
    </span>
  );
}

/** Thumb + label + author — "enough to recognise without opening" (§1b). */
export function ItemPreview({ item, linked = true }: { item: QueueItem; linked?: boolean }) {
  const label = item.display.label ?? `Untitled ${TARGET_KIND_LABELS[item.targetKind]}`;
  const inner = (
    <span className="flex items-center gap-3">
      {item.display.imageUrl ? (
        /* eslint-disable-next-line @next/next/no-img-element --
           admin-only 36px thumb over arbitrary hashes/avatar routes; the
           optimizer buys nothing on an internal tool and would need every
           source host allow-listed. */
        <img
          src={item.display.imageUrl}
          alt=""
          className="size-9 shrink-0 rounded-md border object-cover"
        />
      ) : (
        <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-muted text-[10px] uppercase text-muted-foreground">
          {TARGET_KIND_LABELS[item.targetKind].slice(0, 3)}
        </span>
      )}
      <span className="min-w-0">
        <span className="block truncate font-medium">{label}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {item.author
            ? item.author.handle
              ? `by @${item.author.handle}`
              : `by ${item.author.name}`
            : "author account gone"}
        </span>
      </span>
    </span>
  );
  return linked ? (
    <Link href={itemHref(item.targetKind, item.targetId)} className="block hover:underline">
      {inner}
    </Link>
  ) : (
    inner
  );
}

/** Open / resolved, plus §5's "parent removed" auto-flag badge. */
export function ItemStatus({ item }: { item: QueueItem }) {
  return (
    <span className="flex flex-wrap items-center gap-1">
      <StatusBadge variant={item.status === "open" ? "info" : "active"} size="xs">
        {item.status === "open" ? "Open" : "Resolved"}
      </StatusBadge>
      {item.autoFlagged ? (
        <StatusBadge variant="warning" size="xs" className="whitespace-nowrap">
          ⚑ Parent removed
        </StatusBadge>
      ) : null}
    </span>
  );
}

/** Age of the oldest still-open report — the SLA clock. */
export function OldestOpen({ item }: { item: QueueItem }) {
  return item.oldestOpenAt === null ? (
    <span className="text-muted-foreground">—</span>
  ) : (
    <span title={new Date(item.oldestOpenAt).toISOString()}>
      {formatRelativeTime(item.oldestOpenAt, { suffix: false })}
    </span>
  );
}
