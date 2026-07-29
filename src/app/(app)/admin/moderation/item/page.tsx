import Link from "next/link";
import { requireAdmin } from "@/lib/auth/current-user";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatRelativeTime } from "@/lib/relative-time";
import { getQueueItem, type ModerationHistoryEntry } from "@/lib/community/moderation-queue";
import {
  COMMUNITY_TARGET_KINDS,
  REPORT_REASON_LABELS,
  TARGET_KIND_LABELS,
  type CommunityTargetKind,
} from "@/lib/community/types";
import { profileUrl } from "@/lib/community/urls";
import { ModerationActions } from "../moderation-actions";
import { ItemPreview, ItemStatus, ReasonChip } from "../ui";

export const dynamic = "force-dynamic";

/**
 * The queue's detail view (wireframe §3): the reported item, every report
 * against it with reason + note + reporter, the author with their prior
 * moderation history, a link to the live page, and the three actions.
 *
 * The item rides the QUERY STRING rather than a path segment because a
 * `chat_message` target id is `<storyId>:<seq>` — a composite that would have
 * to be double-encoded through a dynamic segment on every link.
 *
 * "Content as users see it" is served by the preview + the **View live page**
 * escape hatch rather than by re-rendering seven public surfaces inside admin:
 * the public page IS the rendering, and a second copy of it here would be the
 * thing that drifts from what the reporter actually saw.
 *
 * An unresolvable (kind, id) renders its OWN empty state rather than calling
 * `notFound()`. Two reasons, one practical and one honest: `/admin` has a
 * `loading.tsx`, so the Suspense shell flushes before `notFound()` could set a
 * status and the 404 would arrive as an HTTP 200 anyway (auth.md §13); and the
 * real case here is a stale link to an item whose reports were already
 * resolved — "no reports against this" plus a way back to the queue is the
 * true statement, where a generic 404 page is not.
 */
export default async function ModerationItemPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; id?: string }>;
}) {
  await requireAdmin();
  const { kind, id } = await searchParams;
  const knownKind =
    kind && (COMMUNITY_TARGET_KINDS as readonly string[]).includes(kind)
      ? (kind as CommunityTargetKind)
      : null;
  const detail = knownKind && id ? await getQueueItem(knownKind, id) : null;
  if (!detail) return <NotInQueue kind={kind} id={id} />;
  const { item, reports, itemHistory, authorHistory, liveHref } = detail;
  const authorLabel = item.author
    ? item.author.handle
      ? `@${item.author.handle}`
      : item.author.name
    : null;

  return (
    <main className="container mx-auto max-w-list py-10">
      <div className="mb-6 flex items-center justify-between gap-3">
        <Link href="/admin/moderation">
          <Button variant="ghost" size="sm">
            ‹ Queue
          </Button>
        </Link>
        {liveHref ? (
          <Link href={liveHref} target="_blank" rel="noreferrer">
            <Button variant="outline" size="sm">
              View live page ↗
            </Button>
          </Link>
        ) : (
          <span className="text-xs text-muted-foreground">No reachable public page</span>
        )}
      </div>

      <header className="mb-6 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">
            {item.display.label ?? `Untitled ${TARGET_KIND_LABELS[item.targetKind]}`}
          </h1>
          <StatusBadge variant="info" size="xs">
            {TARGET_KIND_LABELS[item.targetKind]}
          </StatusBadge>
          <ReasonChip reason={item.topReason} plus={item.otherReasons} />
          <ItemStatus item={item} />
        </div>
        <p className="font-mono text-xs text-muted-foreground">{item.targetId}</p>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section className="space-y-6">
          <div className="rounded-lg border p-4">
            <h2 className="mb-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Reported item
            </h2>
            <ItemPreview item={item} linked={false} />
            <p className="mt-3 text-xs text-muted-foreground">
              Open the live page to judge the content exactly as the public sees it.
            </p>
          </div>

          <div className="rounded-lg border p-4">
            <h2 className="mb-3 flex items-baseline gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Reports
              <span className="text-sm normal-case tabular-nums text-foreground">
                {item.reportCount}
              </span>
              <span className="normal-case">
                · {item.openCount} open
              </span>
            </h2>
            <ul className="space-y-3">
              {reports.map((r) => (
                <li key={r.id} className="border-b pb-3 last:border-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <ReasonChip reason={r.reason} />
                    <span className="text-muted-foreground">
                      {r.autoFlag
                        ? "auto-flagged by a cascade"
                        : r.reporter
                          ? r.reporter.handle
                            ? `@${r.reporter.handle}`
                            : r.reporter.name
                          : "reporter account gone"}
                    </span>
                    <span className="text-muted-foreground">
                      · {formatRelativeTime(r.createdAt)}
                    </span>
                    {r.resolvedAt !== null ? (
                      <StatusBadge variant="active" size="xs">
                        {r.resolution ?? "resolved"}
                      </StatusBadge>
                    ) : null}
                  </div>
                  {r.note ? (
                    <p className="mt-1 text-sm text-muted-foreground">“{r.note}”</p>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <h2 className="mb-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Resolving actions
            </h2>
            <ModerationActions
              targetKind={item.targetKind}
              targetId={item.targetId}
              topReason={item.topReason}
              openReports={item.openCount}
              author={
                item.author && authorLabel
                  ? { userId: item.author.userId, label: authorLabel }
                  : null
              }
            />
          </div>
        </section>

        <aside className="space-y-6">
          <div className="rounded-lg border p-4">
            <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Author
            </h2>
            {item.author && authorLabel ? (
              <>
                <p className="font-medium">{authorLabel}</p>
                {item.author.banned ? (
                  <StatusBadge variant="error" size="xs" className="mt-1">
                    banned
                  </StatusBadge>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-2">
                  {item.author.handle ? (
                    <Link href={profileUrl(item.author.handle)} target="_blank" rel="noreferrer">
                      <Button variant="ghost" size="sm">
                        Profile ↗
                      </Button>
                    </Link>
                  ) : null}
                  <Link href={`/admin/users/${item.author.userId}`}>
                    <Button variant="ghost" size="sm">
                      Admin record →
                    </Button>
                  </Link>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                The author account is gone — a ban has nothing to act on.
              </p>
            )}
          </div>

          <HistoryCard
            title="This item"
            entries={itemHistory}
            empty="No admin action taken yet."
          />
          <HistoryCard
            title="Author moderation history"
            entries={authorHistory}
            empty="No prior actions against this author."
          />
        </aside>
      </div>
    </main>
  );
}

/**
 * Nothing in the queue points at this (kind, id) — a stale link, a hand-typed
 * URL, or an item whose reports another admin already resolved and pruned. It
 * is deliberately NOT actionable: there is no report to close and no cascade to
 * state, so the only thing offered is the way back.
 */
function NotInQueue({ kind, id }: { kind?: string; id?: string }) {
  return (
    <main className="container mx-auto max-w-list py-10">
      <div className="mb-6">
        <Link href="/admin/moderation">
          <Button variant="ghost" size="sm">
            ‹ Queue
          </Button>
        </Link>
      </div>
      <div className="rounded-lg border p-10 text-center">
        <p className="text-sm font-medium">Not in the queue</p>
        <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
          Nothing has been reported against this item, or its reports were already resolved.
          The queue only knows about reported content.
        </p>
        {kind || id ? (
          <p className="mt-3 font-mono text-xs text-muted-foreground">
            {kind ?? "(no kind)"} · {id ?? "(no id)"}
          </p>
        ) : null}
        <div className="mt-4">
          <Link href="/admin/moderation">
            <Button variant="outline" size="sm">
              Back to the queue
            </Button>
          </Link>
        </div>
      </div>
    </main>
  );
}

/** The audit log, scoped (wireframe §5's entry pattern: who · what · when ·
 *  which reports resolved · reason, plus the cascade it triggered). */
function HistoryCard({
  title,
  entries,
  empty,
}: {
  title: string;
  entries: ModerationHistoryEntry[];
  empty: string;
}) {
  return (
    <div className="rounded-lg border p-4">
      <h2 className="mb-2 flex items-baseline gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {title}
        {entries.length > 0 ? (
          <span className="normal-case text-foreground">{entries.length} prior</span>
        ) : null}
      </h2>
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="space-y-2 text-sm">
          {entries.map((e) => (
            <li key={e.id} className="border-b pb-2 last:border-0 last:pb-0">
              <p>
                <span className="font-medium uppercase">{e.action}</span>{" "}
                <span className="text-muted-foreground">
                  {TARGET_KIND_LABELS[e.targetKind as CommunityTargetKind] ?? e.targetKind} ·{" "}
                  {REPORT_REASON_LABELS[e.reason]}
                </span>
              </p>
              <p className="text-xs text-muted-foreground">
                {formatRelativeTime(e.at)}
                {e.cascade
                  ? ` · ${e.cascade.removed.length} removed, ${e.cascade.flagged.length} flagged, ${e.cascade.resolvedReports.length} reports closed`
                  : ""}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
