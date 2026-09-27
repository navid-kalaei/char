import type { Metadata } from "next";
import Link from "next/link";
import {
  Bell,
  GitFork,
  Heart,
  MessageSquare,
  ScrollText,
  ShieldAlert,
  Sparkles,
  Shuffle,
  type LucideIcon,
} from "lucide-react";
import { requireUserId } from "@/lib/auth/current-user";
import { RefreshBadge } from "./refresh-badge";
import { listInbox, markAllRead, INBOX_PAGE_SIZE } from "@/lib/community/notifications";
import type { NotificationKind } from "@/lib/community/types";
import type { InboxEntry } from "@/lib/community/notifications";
import { formatRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { MS_PER_DAY, displayNowMs } from "@/lib/now";
import { NotificationArt } from "./notification-art";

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
  story_published: ScrollText,
  build_ready: Sparkles,
};

/** Where "This week" ends — the same 7 days after which `formatRelativeTime`
 *  switches from "3d ago" to a date, so a section's rows read alike. */
const WEEK_MS = 7 * MS_PER_DAY;

export default async function InboxPage() {
  const userId = await requireUserId();
  const entries = await listInbox(userId);
  const unread = entries.filter((e) => e.unread).length;
  // AFTER the read — see the header note.
  if (unread > 0) await markAllRead(userId);

  // Sectioned by AGE, not by read state: `RefreshBadge` re-renders this page a
  // beat after paint with every row read, so a "New" section would empty itself
  // under the reader's eyes. The unread dot carries "new" instead.
  const weekAgo = displayNowMs() - WEEK_MS;
  const sections = [
    { title: "This week", rows: entries.filter((e) => e.at >= weekAgo) },
    { title: "Earlier", rows: entries.filter((e) => e.at < weekAgo) },
  ].filter((s) => s.rows.length > 0);

  return (
    <main className="container mx-auto max-w-list py-10">
      {/* DESIGN-DEVIATION: §3b's header carries a "Mark all read" action. This
          page marks itself read in its own render (see the note above), so that
          control would be a button whose work is already done by the time it
          paints. The unread count still names what THIS visit found new. */}
      <header className="mb-6 flex items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Notifications</h1>
        {unread > 0 ? (
          <span className="rounded-full bg-primary/15 px-2 py-0.5 text-xs font-semibold tabular-nums text-primary">
            {unread} new
          </span>
        ) : null}
      </header>

      <RefreshBadge cleared={unread > 0} />

      {entries.length === 0 ? (
        // §3c: no CTA — there is nothing for the user to DO here. It reassures
        // and previews what will land.
        <div className="flex flex-col items-center gap-4 rounded-xl border border-dashed bg-card/40 px-6 py-16 text-center">
          <span
            aria-hidden
            className="flex size-12 items-center justify-center rounded-full bg-secondary text-muted-foreground"
          >
            <Bell className="size-5" />
          </span>
          <div className="space-y-1.5">
            <p className="font-semibold">You’re all caught up</p>
            <p className="mx-auto max-w-xs text-sm text-muted-foreground">
              Reactions, comments, forks, and remixes of your work — and new stories with
              characters you chat with — will show up here.
            </p>
          </div>
        </div>
      ) : (
        // ph-no-capture: rows carry character names, story titles and
        // generated art — user content the replay must not record.
        <div className="ph-no-capture space-y-8">
          {sections.map((section) => (
            <section key={section.title} aria-labelledby={`inbox-${section.title}`}>
              <h2
                id={`inbox-${section.title}`}
                className="mb-2 px-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground"
              >
                {section.title}
              </h2>
              {/* §3b: one flat reverse-chronological list — no tabs, no
                  filters. The unread rows carry the blue dot and a faint blue
                  plane. */}
              <ul className="divide-y divide-border overflow-hidden rounded-xl border bg-card">
                {section.rows.map((entry) => (
                  <InboxRow key={entry.id} entry={entry} />
                ))}
              </ul>
            </section>
          ))}
          {entries.length >= INBOX_PAGE_SIZE ? (
            <p className="text-center text-xs text-muted-foreground">
              Showing your {INBOX_PAGE_SIZE} most recent notifications.
            </p>
          ) : null}
        </div>
      )}
    </main>
  );
}

function InboxRow({ entry }: { entry: InboxEntry }) {
  const Icon = ICONS[entry.kind];
  const removed = entry.kind === "content_removed";
  // Open question 28 (closed): an actorless row (aggregated reactions name no
  // single actor) leads with the TARGET's art instead of a grey glyph, and the
  // right-hand thumb drops — one image, in the slot the eye scans first. Rows
  // with an actor keep face-left / art-right; the takedown row keeps its red
  // glyph (severity outranks art) and so keeps the right-hand thumb too.
  const leadArt = entry.actorAvatarUrl ?? (removed ? null : entry.imageUrl);
  const trailArt = leadArt === entry.imageUrl ? null : entry.imageUrl;

  const glyph = (
    <span
      className={cn(
        "flex size-10 items-center justify-center rounded-full",
        removed
          ? // RED, and only here: a takedown is the severe moment.
            "bg-destructive/15 text-destructive"
          : "bg-secondary text-muted-foreground",
      )}
    >
      <Icon className="size-[18px]" />
    </span>
  );

  const body = (
    <>
      {/* The lead: the actor's face — or, actorless, the target's art — with
          the event glyph badged on its corner, so the type still reads at a
          glance. A missing image falls back to the bare glyph, unbadged. */}
      <span aria-hidden title={entry.label} className="relative shrink-0">
        {leadArt ? (
          <NotificationArt
            src={leadArt}
            fallback={glyph}
            className={cn(
              "size-10 bg-secondary object-cover",
              entry.actorAvatarUrl ? "rounded-full" : "rounded-lg",
            )}
          >
            <span className="absolute -bottom-1 -right-1 flex size-5 items-center justify-center rounded-full bg-secondary text-muted-foreground ring-2 ring-card">
              <Icon className="size-3" />
            </span>
          </NotificationArt>
        ) : (
          glyph
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block text-sm leading-snug",
            entry.unread ? "text-foreground" : "text-foreground/80",
          )}
        >
          <strong className="font-semibold text-foreground">{entry.lead}</strong> {entry.rest}
        </span>
        <time
          dateTime={new Date(entry.at).toISOString()}
          className={cn(
            "mt-1 block text-xs",
            entry.unread ? "font-medium text-primary" : "text-muted-foreground",
          )}
        >
          {formatRelativeTime(entry.at)}
        </time>
      </span>
      {trailArt ? (
        <NotificationArt
          src={trailArt}
          className="h-12 w-9 shrink-0 rounded-md bg-secondary object-cover"
        />
      ) : null}
      {entry.unread ? (
        <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary">
          <span className="sr-only">Unread</span>
        </span>
      ) : null}
    </>
  );

  const rowClass = "flex items-start gap-3 px-4 py-3.5";
  // The whole row is the tap target (§3b). An entry whose target has no page
  // (a removed comment) renders as a plain row rather than a dead link.
  //
  // The tint lives on the <li>, NOT on the anchor: the moderation panel's
  // "Guidelines ›" is itself a link, and an <a> inside an <a> is invalid HTML
  // that React fails hydration on. So the row link covers the sentence and the
  // panel sits beside it, not inside it.
  return (
    <li
      className={cn(
        "transition-colors",
        entry.unread && "bg-primary/[0.06]",
        entry.href && "hover:bg-accent/40 focus-within:bg-accent/40",
      )}
    >
      {entry.href ? (
        <Link
          href={entry.href}
          className={cn(
            rowClass,
            "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          )}
        >
          {body}
        </Link>
      ) : (
        <div className={rowClass}>{body}</div>
      )}
      {removed ? (
        // §3b: the reason CATEGORY plus the way to read the rule, in the row
        // itself — never a separate destination. Aligned under the sentence
        // (16px pad + 40px lead + 12px gap).
        // DESIGN-DEVIATION: §3b draws this panel BETWEEN the sentence and the
        // time. It has to sit outside the row's anchor (the nesting above),
        // which puts it after the time instead. The alternative — dropping the
        // row's own link — would remove behaviour to win a reorder.
        <p className="-mt-1 mb-3.5 ml-[68px] mr-4 rounded-lg border border-destructive/30 bg-destructive/[0.06] px-3 py-2 text-xs text-foreground/85">
          {entry.reasonLabel ? `Reason: ${entry.reasonLabel}. ` : null}
          <Link href="/terms" className="font-medium text-primary underline-offset-2 hover:underline">
            Read the guidelines
          </Link>
        </p>
      ) : null}
    </li>
  );
}
