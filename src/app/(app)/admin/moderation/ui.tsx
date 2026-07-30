// Presentational bits shared by the queue, its detail view and the audit log
// (slice 7b; hi-fi "Moderation Queue" §1/§3/§5). Server components — nothing
// here is interactive; the actions are the one client island
// (`moderation-actions.tsx`).
//
// The hi-fi doc renders this surface as a dense internal tool: mono captions,
// 10px uppercase column heads, chips instead of plain text, and a status DOT
// rather than a pill. Those four shapes are the whole visual vocabulary, so
// they live here once and every screen imports them.

import Link from "next/link";
import { formatRelativeTime } from "@/lib/relative-time";
import type { AuditEntry, ModerationHistoryEntry, QueueItem } from "@/lib/community/moderation-queue";
import {
  REPORT_REASON_LABELS,
  TARGET_KIND_LABELS,
  isPriorityReason,
  type ReportReason,
} from "@/lib/community/types";
import { cn } from "@/lib/utils";

/** Where a grouped item's detail lives. The id can carry a `:` (`chat_message`
 *  is `<storyId>:<seq>`), so it rides the query string rather than the path. */
export function itemHref(targetKind: string, targetId: string): string {
  return `/admin/moderation/item?kind=${encodeURIComponent(targetKind)}&id=${encodeURIComponent(targetId)}`;
}

/** The doc's 10px uppercase column/section head. */
export function ColHead({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "text-[10px] font-semibold uppercase tracking-[0.09em] text-muted-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * The doc's one chip shape (`.chip`): neutral by default, blue when it is the
 * active selection, red when the thing it names is severe, dashed when it is a
 * machine-assigned label rather than a human's word (auto-flags, depths).
 */
export function Chip({
  tone = "neutral",
  dashed = false,
  className,
  children,
}: {
  tone?: "neutral" | "active" | "severe";
  dashed?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11.5px]",
        dashed ? "border-dashed" : "",
        tone === "active"
          ? "border-primary/45 bg-primary/15 font-medium text-primary"
          : tone === "severe"
            ? "border-destructive/40 bg-destructive/15 font-semibold text-destructive"
            : "border-border bg-card text-foreground/85",
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * The reason chip. The §10.4 priority pair (`underage`, `nonconsensual`) reads
 * filled/destructive so the 24 h rows jump the scan — the doc's point, and the
 * same two reasons the sort keys on. Red appears here because the REASON is
 * severe, which is the one non-destructive place the doc allows it.
 */
export function ReasonChip({ reason, plus }: { reason: ReportReason; plus?: number }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Chip tone={isPriorityReason(reason) ? "severe" : "neutral"}>
        {REPORT_REASON_LABELS[reason]}
      </Chip>
      {plus && plus > 0 ? (
        <span className="font-mono text-[10.5px] text-muted-foreground">+{plus}</span>
      ) : null}
    </span>
  );
}

/** The doc's poster thumb (38×48) — real art where we have it, a neutral kind
 *  tile where the target has no image (a story and a persona never do). */
export function ItemThumb({ item, size = "sm" }: { item: QueueItem; size?: "sm" | "lg" }) {
  const box = size === "lg" ? "h-[104px] w-[84px] rounded-[10px]" : "h-12 w-[38px] rounded-md";
  return item.display.imageUrl ? (
    /* eslint-disable-next-line @next/next/no-img-element --
       admin-only thumb over arbitrary hashes/avatar routes; the optimizer buys
       nothing on an internal tool and would need every source host
       allow-listed. */
    <img
      src={item.display.imageUrl}
      alt=""
      className={cn("shrink-0 border border-border object-cover object-top", box)}
    />
  ) : (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center border border-border bg-secondary text-[9px] font-semibold uppercase tracking-wide text-muted-foreground",
        box,
      )}
    >
      {TARGET_KIND_LABELS[item.targetKind].slice(0, 3)}
    </span>
  );
}

/** Thumb + label + author — "enough to recognise without opening" (§1b). */
export function ItemPreview({ item, linked = true }: { item: QueueItem; linked?: boolean }) {
  const label = item.display.label ?? `Untitled ${TARGET_KIND_LABELS[item.targetKind]}`;
  const inner = (
    <span className="flex min-w-0 items-center gap-2.5">
      <ItemThumb item={item} />
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-semibold">{label}</span>
        {item.autoFlagged ? (
          // §1d: the row states its ORIGIN — a cascade flagged it, nobody
          // reported it.
          <span className="mt-0.5 flex items-center gap-1.5 font-mono text-[10.5px] text-warning/85">
            <span aria-hidden>⚑</span> auto-flagged · parent removed
          </span>
        ) : (
          <span className="block truncate font-mono text-[10.5px] text-muted-foreground">
            {item.author
              ? item.author.handle
                ? `by @${item.author.handle}`
                : `by ${item.author.name}`
              : "author account gone"}
          </span>
        )}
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

/** Open / resolved as the doc's dot + word: amber = a decision is owed, grey =
 *  answered. No pill — a pill would compete with the reason chip beside it. */
export function ItemStatus({ item }: { item: QueueItem }) {
  const open = item.status === "open";
  return (
    <span className="flex items-center gap-2">
      <span
        aria-hidden
        className={cn("size-2 shrink-0 rounded-full", open ? "bg-warning" : "bg-muted-foreground/40")}
      />
      <span className={cn("text-xs", open ? "" : "text-muted-foreground")}>
        {open ? "Open" : "Resolved"}
      </span>
    </span>
  );
}

/** Age of the oldest still-open report — the SLA clock. */
export function OldestOpen({ item }: { item: QueueItem }) {
  return item.oldestOpenAt === null ? (
    <span className="font-mono text-[10.5px] text-muted-foreground">—</span>
  ) : (
    <span className="text-[13px] font-semibold" title={new Date(item.oldestOpenAt).toISOString()}>
      {formatRelativeTime(item.oldestOpenAt, { suffix: false })}
    </span>
  );
}

// ── The audit entry (§5) ────────────────────────────────────────────────────

/**
 * §5's verb, coloured by weight: red for REMOVED/BANNED, amber for SCRUBBED,
 * grey for DISMISSED. A `remove` that took nothing down but cleared fields IS a
 * scrub (that is exactly what a bio removal does), so the verb is read off the
 * cascade rather than off the action name alone.
 */
function verbOf(e: ModerationHistoryEntry): { word: string; className: string } {
  if (e.action === "ban") return { word: "BANNED", className: "text-destructive" };
  if (e.action === "dismiss") return { word: "DISMISSED", className: "text-muted-foreground" };
  const scrubOnly =
    e.cascade !== null && e.cascade.removed.length === 0 && e.cascade.scrubbed.length > 0;
  return scrubOnly
    ? { word: "SCRUBBED", className: "text-warning" }
    : { word: "REMOVED", className: "text-destructive" };
}

/** "6 images + 3 chats removed · 4 remixes flagged" — the cascade, counted. */
function cascadeLine(e: ModerationHistoryEntry): string | null {
  const c = e.cascade;
  if (!c) return null;
  const byKind = new Map<string, number>();
  for (const r of c.removed) byKind.set(r.kind, (byKind.get(r.kind) ?? 0) + 1);
  const parts: string[] = [];
  const removed = [...byKind].map(([kind, n]) => `${n} ${plural(kind, n)}`);
  if (removed.length > 0) parts.push(`${removed.join(" + ")} removed`);
  if (c.scrubbed.length > 0) parts.push(`${c.scrubbed.length} scrubbed`);
  if (c.flagged.length > 0) parts.push(`${c.flagged.length} flagged “parent removed”`);
  if (c.purgedUrls.length > 0)
    parts.push(`${c.purgedUrls.length} CDN URL${c.purgedUrls.length === 1 ? "" : "s"} purged`);
  return parts.length > 0 ? `cascade: ${parts.join(" · ")}` : null;
}

function plural(kind: string, n: number): string {
  const noun = TARGET_KIND_LABELS[kind as keyof typeof TARGET_KIND_LABELS] ?? kind;
  return n === 1 ? noun : `${noun}s`;
}

/** A short, stable id for the log — full uuids would drown the entry. */
function shortId(id: string): string {
  return `#${id.slice(0, 8)}`;
}

/**
 * One immutable audit entry, §5's pattern: who · what · when · which reports it
 * resolved · reason, plus the cascade it triggered. Used by the audit log and
 * by the detail view's two history cards, so the log reads identically wherever
 * it is quoted.
 */
export function AuditEntryRow({ entry }: { entry: AuditEntry | ModerationHistoryEntry }) {
  const verb = verbOf(entry);
  const cascade = cascadeLine(entry);
  const reports = entry.cascade?.resolvedReports ?? [];
  const admin = "admin" in entry ? entry.admin : null;
  const label = "targetLabel" in entry ? entry.targetLabel : null;
  const who = admin ? (admin.handle ? `@${admin.handle}` : admin.name) : "an admin";
  const severe = isPriorityReason(entry.reason);
  const depth =
    entry.targetKind === "persona" && entry.cascade
      ? entry.cascade.removed.some((r) => r.kind === "chat")
        ? "depth: scrub + cascade"
        : "depth: scrub-only"
      : null;

  return (
    <div className="flex gap-3 py-3">
      <span className="w-[92px] shrink-0 font-mono text-[10.5px] leading-relaxed text-muted-foreground">
        {new Date(entry.at).toISOString().slice(0, 10)}
        <br />
        {new Date(entry.at).toISOString().slice(11, 19)}Z
      </span>
      <div className="min-w-0 flex-1 text-xs leading-relaxed text-foreground/85">
        <p className="break-words">
          <span className="font-semibold text-primary">{who}</span>{" "}
          <b className={cn("font-bold", verb.className)}>{verb.word}</b>{" "}
          <span className="text-muted-foreground">
            {TARGET_KIND_LABELS[entry.targetKind as keyof typeof TARGET_KIND_LABELS] ??
              entry.targetKind}
          </span>{" "}
          {label ? (
            <span className="rounded bg-secondary px-1.5 py-px text-foreground">“{label}”</span>
          ) : null}{" "}
          <span className="font-mono text-[10.5px] text-muted-foreground/70">
            {shortId(entry.targetId)}
          </span>
          {depth ? (
            <span className="ml-1.5 font-mono text-[10.5px] text-muted-foreground/70">{depth}</span>
          ) : null}
        </p>
        {cascade ? <p className="text-muted-foreground">{cascade}</p> : null}
        <p className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground">
          <span>resolved reports</span>
          <span className="font-mono text-foreground/70">
            {reports.length === 0
              ? "none"
              : reports.slice(0, 3).map(shortId).join(" ") +
                (reports.length > 3 ? ` +${reports.length - 3}` : "")}
          </span>
          <span>· reason</span>
          <span
            className={cn(
              "rounded px-1.5 py-px font-mono text-[10.5px]",
              severe
                ? "bg-destructive text-destructive-foreground"
                : "bg-secondary text-foreground/85",
            )}
          >
            {REPORT_REASON_LABELS[entry.reason]}
          </span>
        </p>
      </div>
    </div>
  );
}
