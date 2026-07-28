import type { Metadata } from "next";
import Link from "next/link";
import {
  Bell,
  GitFork,
  Heart,
  MessageSquare,
  ShieldAlert,
  Sparkles,
  Shuffle,
  type LucideIcon,
} from "lucide-react";
import { requireUserId } from "@/lib/auth/current-user";
import { RefreshBadge } from "./refresh-badge";
import { listInbox, markAllRead, INBOX_PAGE_SIZE } from "@/lib/community/notifications";
import type { NotificationKind } from "@/lib/community/types";
import { formatRelativeTime } from "@/lib/relative-time";

/**
 * `/inbox` — the notification list (community §7, Epic E, retention wireframe
 * §3b–3d).
 *
 * Like `/favorites`, it sits in the `(app)` route group, which IS the access
 * story: that layout redirects a logged-out visitor to /login and enforces the
 * 18+ and onboarding gates, so this page adds no fifth gate mount (auth.md §13
 * — the route-group trap). `requireUserId()` on top is what scopes every read.
 *
 * **Opening it marks everything read** — the same posture as 6a's view counter:
 * the read happens in the page's own render, so there is no beacon, no mutation
 * endpoint, no `PUBLIC_PATHS` edit, and it works with JS off. The list is read
 * BEFORE the mark, so this visit still shows which rows were new. (That is also
 * why the bell links here with `prefetch={false}` — a hover-prefetch that
 * rendered this page would clear the badge without anyone looking at it.)
 *
 * `RefreshBadge` then re-renders the shell so the bell agrees: the badge is a
 * server prop on a layout Next reuses across soft navigations, so reading here
 * would otherwise leave a stale count behind. See that file for the measurement.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Notifications · Char",
  // Private page — never indexed, and it is behind a session anyway.
  robots: { index: false },
};

/** One glyph per event type — the wireframe's left-hand affordance. A `Record`
 *  over the union, so a new kind is a compile error, not a blank row. */
const ICONS: Record<NotificationKind, LucideIcon> = {
  reacted: Heart,
  commented: MessageSquare,
  forked: GitFork,
  fork_published: GitFork,
  remixed: Shuffle,
  remix_published: Shuffle,
  content_removed: ShieldAlert,
  character_updated: Sparkles,
};

export default async function InboxPage() {
  const userId = await requireUserId();
  const entries = await listInbox(userId);
  const unread = entries.filter((e) => e.unread).length;
  // AFTER the read — see the header note.
  if (unread > 0) await markAllRead(userId);

  return (
    <main className="container mx-auto max-w-list py-10">
      <header className="flex items-baseline gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Notifications</h1>
        {unread > 0 ? (
          <p className="text-sm text-muted-foreground">{unread} unread</p>
        ) : null}
      </header>

      <RefreshBadge cleared={unread > 0} />

      {entries.length === 0 ? (
        // §3c: no CTA — there is nothing for the user to DO here. It reassures
        // and previews what will land.
        <div className="flex flex-col items-center gap-4 py-20 text-center">
          <span
            aria-hidden
            className="flex h-14 w-14 items-center justify-center rounded-2xl border-2 border-dashed border-border text-muted-foreground"
          >
            <Bell className="h-6 w-6" />
          </span>
          <div className="space-y-2">
            <p className="text-base font-semibold">You&rsquo;re all caught up</p>
            <p className="mx-auto max-w-xs text-sm text-muted-foreground">
              Reactions, comments, forks, and remixes of your work will show up here.
            </p>
          </div>
        </div>
      ) : (
        <>
          <ul className="mt-6 divide-y divide-border rounded-xl border border-border">
            {entries.map((entry) => {
              const Icon = ICONS[entry.kind];
              const body = (
                <>
                  <span
                    aria-hidden
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                      entry.kind === "content_removed"
                        ? "border border-dashed border-border text-muted-foreground"
                        : "bg-secondary text-muted-foreground"
                    }`}
                  >
                    <Icon className="h-4 w-4" strokeWidth={2} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm leading-snug">
                      <strong className="font-semibold">{entry.lead}</strong> {entry.rest}
                    </span>
                    {entry.kind === "content_removed" ? (
                      <span className="mt-1.5 block rounded-md border border-border bg-card px-2 py-1 text-xs text-muted-foreground">
                        Removed under the content rules.{" "}
                        <Link href="/terms" className="underline">
                          Content rules
                        </Link>
                      </span>
                    ) : null}
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {entry.label} · {formatRelativeTime(entry.at, { suffix: false })}
                    </span>
                  </span>
                  {entry.imageUrl ? (
                    // Content-addressed / card-keyed bytes — no cache-buster.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={entry.imageUrl}
                      alt=""
                      width={34}
                      height={44}
                      loading="lazy"
                      className="h-11 w-[34px] shrink-0 rounded-md border border-border object-cover"
                    />
                  ) : null}
                </>
              );
              // The whole row is the tap target (§3b). An entry whose target has
              // no page (a removed comment) renders as a plain row rather than a
              // dead link.
              const className = `flex w-full items-start gap-3 px-4 py-3.5 text-left ${
                entry.unread ? "bg-secondary/40" : ""
              }`;
              return (
                <li key={entry.id} className="relative first:rounded-t-xl last:rounded-b-xl">
                  {entry.unread ? (
                    <span
                      aria-hidden
                      className="absolute left-1.5 top-6 h-1.5 w-1.5 rounded-full bg-primary"
                    />
                  ) : null}
                  {entry.href ? (
                    <Link
                      href={entry.href}
                      className={`${className} transition-colors hover:bg-secondary/70`}
                    >
                      {body}
                    </Link>
                  ) : (
                    <div className={className}>{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
          {entries.length >= INBOX_PAGE_SIZE ? (
            <p className="py-4 text-xs text-muted-foreground">
              Showing your {INBOX_PAGE_SIZE} most recent notifications.
            </p>
          ) : null}
        </>
      )}
    </main>
  );
}
