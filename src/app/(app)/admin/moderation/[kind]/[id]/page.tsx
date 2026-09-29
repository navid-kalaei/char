import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth/current-user";
import { Button } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/relative-time";
import {
  cascadePreview,
  getQueueItem,
  type ModerationHistoryEntry,
} from "@/lib/community/moderation-queue";
import { COMMUNITY_TARGET_KINDS, TARGET_KIND_LABELS } from "@/lib/community/types";
import type { CommunityTargetKind } from "@/lib/community/types";

/** `<kind>` is a `COMMUNITY_TARGET_KIND` verbatim (§15.11) — anything else is an
 *  unresolvable path identity. */
function isTargetKind(raw: string): raw is CommunityTargetKind {
  return (COMMUNITY_TARGET_KINDS as readonly string[]).includes(raw);
}
import { profileUrl } from "@/lib/community/urls";
import { ModerationActions } from "../../moderation-actions";
import { AuditEntryRow, Chip, ColHead, ItemStatus, ItemThumb, ReasonChip } from "../../ui";
import { cn } from "@/lib/utils";
import { adminUserUrl } from "@/lib/app-urls";

export const dynamic = "force-dynamic";

/**
 * The queue's detail view (hi-fi §3): the reported item, every report against
 * it with reason + note + reporter, the author with their prior moderation
 * history, a link to the live page, and the three actions in a persistent
 * action bar that states what any of them resolves.
 *
 * Identity is `/admin/moderation/<kind>/<id>` — a PATH, since the URL redesign
 * (§11.1/§8.3). It used to ride the query string (`?kind=&id=`), the only page
 * on the platform whose resource identity did; the objection was that a
 * `chat_message` target id is the composite `<storyId>:<seq>`, which
 * `encodeURIComponent` handles in a segment exactly as it did in a param.
 * `<kind>` is a `COMMUNITY_TARGET_KIND` verbatim, underscore and all (§15.11).
 *
 * "Content as users see it" is served by the preview + the **View live page**
 * escape hatch rather than by re-rendering seven public surfaces inside admin:
 * the public page IS the rendering, and a second copy of it here would be the
 * thing that drifts from what the reporter actually saw.
 *
 * The two failure modes are DIFFERENT, and §11.11 makes them answer
 * differently:
 *
 *  - an unresolvable PATH IDENTITY — a `<kind>` outside the union — is a 404,
 *    decided in `generateMetadata` (below) so the status line is set before the
 *    first flush. `/admin` has a `loading.tsx`, so a `notFound()` thrown from
 *    the page BODY would arrive after the Suspense shell as an HTTP 200
 *    (auth.md §13 — the trap slice 1b hit on /u/[handle]); metadata resolves
 *    first, which is the same escape hatch the public pages use.
 *  - a well-formed target with no reports renders its OWN empty state at 200.
 *    That is the common case — a stale link to an item whose reports were
 *    already resolved — and "no reports against this" plus a way back to the
 *    queue is the true statement where a generic 404 is not.
 *
 * Desktop and tablet, like the queue (owner, 2026-09-29): the two panes do not
 * stack, and phones are not supported (VT-070, won't fix).
 */
/** The 404 half of §11.11, decided BEFORE the first flush (see the note above).
 *  A `<kind>` outside the union is unresolvable with no query at all. */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ kind: string; id: string }>;
}) {
  const { kind } = await params;
  if (!isTargetKind(decodeURIComponent(kind))) notFound();
  return { title: "Reported item · Char", robots: { index: false } };
}

export default async function ModerationItemPage({
  params,
}: {
  params: Promise<{ kind: string; id: string }>;
}) {
  await requireAdmin();
  const raw = await params;
  const kind = decodeURIComponent(raw.kind);
  const id = decodeURIComponent(raw.id);
  // generateMetadata already 404'd an unknown kind; this narrows the type.
  if (!isTargetKind(kind)) notFound();
  const detail = await getQueueItem(kind, id);
  if (!detail) return <NotInQueue kind={kind} id={id} />;
  const { item, reports, itemHistory, authorHistory, liveHref } = detail;
  const authorLabel = item.author
    ? item.author.handle
      ? `@${item.author.handle}`
      : item.author.name
    : null;
  // §4's counts: what a removal here would take with it, and what a ban would.
  const counts = await cascadePreview(
    item.targetKind,
    item.targetId,
    item.author?.userRef ?? null,
  );

  return (
    <main className="container mx-auto max-w-list py-8">
      <div className="overflow-hidden rounded-xl border">
        {/* §3's top bar: back · title · what it is · how bad · id · escape hatch */}
        <div className="flex flex-wrap items-center gap-3 border-b bg-sidebar px-5 py-3">
          <Link
            href="/admin/moderation"
            className="font-mono text-[10.5px] text-muted-foreground hover:text-foreground"
          >
            ‹ Queue
          </Link>
          <h1 className="text-base font-bold tracking-tight">
            {item.display.label ?? `Untitled ${TARGET_KIND_LABELS[item.targetKind]}`}
          </h1>
          <Chip>{TARGET_KIND_LABELS[item.targetKind]}</Chip>
          <ReasonChip reason={item.topReason} plus={item.otherReasons} />
          <ItemStatus item={item} />
          <div className="ml-auto flex items-center gap-3">
            <span className="font-mono text-[10.5px] text-muted-foreground">
              item #{item.targetId}
            </span>
            {liveHref ? (
              <Link href={liveHref} target="_blank" rel="noreferrer">
                <Button variant="outline" size="sm">
                  View live page ↗
                </Button>
              </Link>
            ) : (
              <span className="font-mono text-[10.5px] text-muted-foreground">
                no reachable public page
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)_392px]">
          {/* Left — the content, as close to what the public sees as an admin
              tool can get without re-implementing seven public surfaces. */}
          <section className="border-r p-5">
            <ColHead>Content as users see it</ColHead>
            <div className="mt-2.5 overflow-hidden rounded-xl border bg-card">
              <div className="flex gap-3.5 p-4">
                <ItemThumb item={item} size="lg" />
                <div className="min-w-0 flex-1">
                  <p className="text-[17px] font-bold">
                    {item.display.label ?? `Untitled ${TARGET_KIND_LABELS[item.targetKind]}`}
                  </p>
                  <p className="mt-1 font-mono text-[10.5px] text-muted-foreground">
                    {TARGET_KIND_LABELS[item.targetKind]}
                    {authorLabel ? ` · by ${authorLabel}` : " · author account gone"}
                  </p>
                  {item.autoFlagged ? (
                    <p className="mt-2.5 flex items-start gap-2 rounded-md border border-warning/30 bg-warning/6 px-3 py-2 text-[12.5px] leading-snug text-foreground/85">
                      <span aria-hidden className="text-warning">
                        ⚑
                      </span>
                      <span>
                        Auto-flagged, <b>not auto-removed</b>: this is published work derived from
                        something moderation removed. It may have diverged into something fine, or
                        inherit the same problem — it needs its own decision.
                      </span>
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="border-t px-4 py-3.5">
                <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                  {liveHref
                    ? "Open the live page to judge the content exactly as the public sees it — greeting, images, tags and all. This panel deliberately does not re-render it: a second copy here is the thing that drifts from what the reporter saw."
                    : "This target has no reachable public page — it was already removed, or its kind (a comment, a bio) has no page of its own. Judge it from the reports."}
                </p>
              </div>
            </div>
          </section>

          {/* Right — every report, then the author with their history. */}
          <aside className="flex min-w-0 flex-col">
            <div className="p-5">
              <div className="mb-3 flex items-baseline gap-2">
                <ColHead>Reports</ColHead>
                <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-warning px-1.5 text-[10.5px] font-bold text-background tabular-nums">
                  {item.reportCount}
                </span>
                <span className="ml-auto font-mono text-[10.5px] text-muted-foreground">
                  {item.openCount} open
                  {item.oldestOpenAt !== null
                    ? ` · oldest ${formatRelativeTime(item.oldestOpenAt, { suffix: false })}`
                    : ""}
                </span>
              </div>
              <ul className="flex flex-col gap-2.5">
                {reports.map((r) => (
                  <li key={r.id} className="rounded-md border bg-card px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      {r.autoFlag ? <Chip dashed>Parent removed</Chip> : <ReasonChip reason={r.reason} />}
                      <span className="ml-auto font-mono text-[10.5px] text-muted-foreground">
                        {r.autoFlag
                          ? "cascade"
                          : r.reporter
                            ? r.reporter.handle
                              ? `@${r.reporter.handle}`
                              : r.reporter.name
                            : "reporter gone"}{" "}
                        · {formatRelativeTime(r.createdAt, { suffix: false })}
                      </span>
                    </div>
                    {r.note ? (
                      <p className="mt-1.5 text-xs leading-relaxed text-foreground/80">
                        “{r.note}”
                      </p>
                    ) : null}
                    {r.resolvedAt !== null ? (
                      <p className="mt-1.5 font-mono text-[10.5px] text-muted-foreground">
                        resolved · {r.resolution ?? "closed"}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>

            <div className="mt-auto border-t bg-sidebar p-5">
              <ColHead>Author</ColHead>
              {item.author && authorLabel ? (
                <>
                  <div className="mt-2.5 flex items-center gap-3">
                    {item.author.avatarUrl ? (
                      /* eslint-disable-next-line @next/next/no-img-element --
                         admin-only 40px avatar over the /img/[hash] route; same
                         reasoning as the queue thumb. */
                      <img
                        src={item.author.avatarUrl}
                        alt=""
                        className="size-10 shrink-0 rounded-full border object-cover"
                      />
                    ) : (
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-full border bg-secondary text-xs font-semibold uppercase text-muted-foreground">
                        {authorLabel.replace("@", "").slice(0, 2)}
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-semibold">{authorLabel}</p>
                      <p className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">
                        {item.author.banned ? "banned account" : "active account"} ·{" "}
                        {authorHistory.length} prior action
                        {authorHistory.length === 1 ? "" : "s"}
                      </p>
                    </div>
                    {item.author.handle ? (
                      <Link href={profileUrl(item.author.handle)} target="_blank" rel="noreferrer">
                        <Button variant="ghost" size="sm">
                          Profile ↗
                        </Button>
                      </Link>
                    ) : null}
                    <Link href={adminUserUrl(item.author.userRef)}>
                      <Button variant="ghost" size="sm">
                        Record →
                      </Button>
                    </Link>
                  </div>

                  <HistoryCard
                    title="Moderation history"
                    entries={authorHistory}
                    empty="No prior actions against this author."
                    severe
                  />
                </>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">
                  The author account is gone — a ban has nothing to act on.
                </p>
              )}

              <HistoryCard
                title="This item"
                entries={itemHistory}
                empty="No admin action taken on this item yet."
              />
            </div>
          </aside>
        </div>

        {/* §3's persistent action bar. "Resolving actions" is also what the
            route-guard suite asserts is ABSENT on the not-in-queue state. */}
        <div className="border-t bg-sidebar px-5 py-3.5">
          <ModerationActions
            targetKind={item.targetKind}
            targetId={item.targetId}
            topReason={item.topReason}
            openReports={item.openCount}
            counts={counts}
            author={
              item.author && authorLabel
                ? {
                    userRef: item.author.userRef,
                    label: authorLabel,
                    avatarUrl: item.author.avatarUrl,
                  }
                : null
            }
          />
        </div>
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
    <main className="container mx-auto max-w-list py-8">
      <div className="overflow-hidden rounded-xl border">
        <div className="border-b bg-sidebar px-5 py-3">
          <Link
            href="/admin/moderation"
            className="font-mono text-[10.5px] text-muted-foreground hover:text-foreground"
          >
            ‹ Queue
          </Link>
        </div>
        <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <p className="text-base font-semibold">Not in the queue</p>
          <p className="mt-2 max-w-sm text-xs leading-relaxed text-muted-foreground">
            Nothing has been reported against this item, or its reports were already resolved. The
            queue only knows about reported content.
          </p>
          {kind || id ? (
            <p className="mt-3 font-mono text-[10.5px] text-muted-foreground">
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
      </div>
    </main>
  );
}

/**
 * §5's entry pattern, scoped: the audit log as it applies to this item or this
 * author. The author's card is red-tinted when it has entries — repeat
 * offenders have to be obvious at a glance.
 */
function HistoryCard({
  title,
  entries,
  empty,
  severe = false,
}: {
  title: string;
  entries: ModerationHistoryEntry[];
  empty: string;
  severe?: boolean;
}) {
  const tinted = severe && entries.length > 0;
  return (
    <div
      className={cn(
        "mt-3 overflow-hidden rounded-md border bg-card",
        tinted && "border-destructive/30",
      )}
    >
      <div
        className={cn(
          "flex items-center gap-2 border-b px-3 py-2",
          tinted && "border-destructive/20 bg-destructive/7",
        )}
      >
        <span
          className={cn(
            "text-xs font-semibold",
            tinted ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {title}
        </span>
        {entries.length > 0 ? (
          <span
            className={cn(
              "ml-auto inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10.5px] font-bold tabular-nums",
              tinted
                ? "bg-destructive text-destructive-foreground"
                : "bg-secondary text-foreground/85",
            )}
          >
            {entries.length} prior
          </span>
        ) : null}
      </div>
      {entries.length === 0 ? (
        <p className="px-3 py-2.5 text-xs text-muted-foreground">{empty}</p>
      ) : (
        <div className="px-3">
          {entries.map((e) => (
            <div key={e.id} className="border-b last:border-0">
              <AuditEntryRow entry={e} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
