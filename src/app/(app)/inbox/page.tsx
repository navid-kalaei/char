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
  story_published: ScrollText,
  build_ready: Sparkles,
};

export default async function InboxPage() {
  const userId = await requireUserId();
  const entries = await listInbox(userId);
  const unread = entries.filter((e) => e.unread).length;
  // AFTER the read — see the header note.
  if (unread > 0) await markAllRead(userId);

  return (
    <main className="container mx-auto max-w-list py-10">
      {/* DESIGN-DEVIATION: §3b's header carries a "Mark all read" action. This
          page marks itself read in its own render (see the note above), so that
          control would be a button whose work is already done by the time it
          paints. The unread count still names what THIS visit found new. */}
      <header className="flex items-baseline gap-2.5 border-b border-border pb-3.5">
        <h1 className="text-2xl font-bold tracking-tight">Notifications</h1>
        {unread > 0 ? (
          <p className="font-mono text-[10px] text-muted-foreground/70">{unread} unread</p>
        ) : null}
      </header>

      <RefreshBadge cleared={unread > 0} />

      {entries.length === 0 ? (
        // §3c: no CTA — there is nothing for the user to DO here. It reassures
        // and previews what will land.
        <div className="flex flex-col items-center gap-4 py-20 text-center">
          <span
            aria-hidden
            className="flex size-[52px] items-center justify-center rounded-2xl border-[1.5px] border-dashed border-border text-muted-foreground"
          >
            <Bell className="size-5" />
          </span>
          <div className="space-y-2">
            <p className="text-[15px] font-semibold">You’re all caught up</p>
            <p className="mx-auto max-w-[220px] text-xs leading-relaxed text-muted-foreground">
              Reactions, comments, forks, and remixes of your work — and new stories with
              characters you chat with — will show up here.
            </p>
          </div>
        </div>
      ) : (
        <>
          {/* §3b: one flat reverse-chronological list — no tabs, no filters, no
              card frame. Hairlines separate the rows; the unread ones carry the
              blue dot and a faint blue plane. */}
          <ul className="divide-y divide-border/70">
            {entries.map((entry) => {
              const Icon = ICONS[entry.kind];
              const removed = entry.kind === "content_removed";
              // Open question 28 (closed): an actorless row (aggregated
              // reactions name no single actor) leads with the TARGET's art
              // instead of a grey glyph, and the right-hand thumb drops — one
              // image, in the slot the eye scans first. Rows with an actor keep
              // face-left / art-right; the takedown row keeps its red glyph
              // (severity outranks art) and so keeps the right-hand thumb too.
              const leadArt = entry.actorAvatarUrl ?? (removed ? null : entry.imageUrl);
              const trailArt = leadArt === entry.imageUrl ? null : entry.imageUrl;
              const body = (
                <>
                  {leadArt ? (
                    // The actor's face — or, actorless, the target's art — is
                    // the row's affordance. Content-addressed bytes — no
                    // cache-buster.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={leadArt}
                      alt=""
                      width={26}
                      height={26}
                      loading="lazy"
                      className={`size-[26px] shrink-0 border border-border object-cover ${
                        entry.actorAvatarUrl ? "rounded-full" : "rounded-md"
                      }`}
                    />
                  ) : (
                    <span
                      aria-hidden
                      className={`flex size-[26px] shrink-0 items-center justify-center ${
                        removed
                          ? // RED, and only here: a takedown is the severe moment.
                            "rounded-lg border-[1.5px] border-dashed border-destructive/50 bg-destructive/10 text-destructive"
                          : "rounded-full bg-secondary text-muted-foreground"
                      }`}
                    >
                      <Icon className="size-3.5" strokeWidth={2} />
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block text-[12.5px] leading-snug ${
                        entry.unread ? "" : "text-foreground/85"
                      }`}
                    >
                      <strong className="font-semibold">{entry.lead}</strong> {entry.rest}
                    </span>
                    <span className="mt-1 block font-mono text-[10px] text-muted-foreground/70">
                      {`${entry.label} · ${formatRelativeTime(entry.at, { suffix: false })}`}
                    </span>
                  </span>
                  {trailArt ? (
                    // Content-addressed / card-keyed bytes — no cache-buster.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={trailArt}
                      alt=""
                      width={34}
                      height={44}
                      loading="lazy"
                      className={`h-11 w-[34px] shrink-0 rounded-md border border-border object-cover ${
                        entry.unread ? "" : "opacity-80"
                      }`}
                    />
                  ) : null}
                </>
              );
              // The whole row is the tap target (§3b). An entry whose target has
              // no page (a removed comment) renders as a plain row rather than a
              // dead link. Read rows take the dot's gutter as padding, so both
              // states line up on the same left edge.
              //
              // The tint and padding live on the <li>, NOT on the anchor: the
              // moderation panel's "Guidelines ›" is itself a link, and an <a>
              // inside an <a> is invalid HTML that React fails hydration on
              // (caught in this step's browser pass). So the row link covers the
              // sentence and the panel sits beside it, not inside it.
              return (
                <li
                  key={entry.id}
                  className={`relative py-3.5 pr-3 transition-colors ${
                    entry.unread ? "bg-primary/[0.06] pl-4" : "pl-6"
                  } ${entry.href ? "hover:bg-secondary/50" : ""}`}
                >
                  {entry.unread ? (
                    <span
                      aria-hidden
                      className="absolute left-1.5 top-[22px] size-2 rounded-full bg-primary"
                    />
                  ) : null}
                  {entry.href ? (
                    <Link href={entry.href} className="flex w-full items-start gap-3 text-left">
                      {body}
                    </Link>
                  ) : (
                    <div className="flex w-full items-start gap-3 text-left">{body}</div>
                  )}
                  {removed ? (
                    // §3b: the reason CATEGORY plus the way to read the rule, in
                    // the row itself — never a separate destination. Aligned
                    // under the sentence (26px glyph + 12px gap).
                    // DESIGN-DEVIATION: §3b draws this panel BETWEEN the sentence
                    // and the "moderation · 2h" meta line. It has to sit outside
                    // the row's anchor (the nesting above), which puts it after
                    // the meta instead. The alternative — dropping the row's own
                    // link — would remove behaviour to win a reorder.
                    <p className="ml-[38px] mr-11 mt-1.5 rounded-lg border border-destructive/30 bg-destructive/[0.06] px-2.5 py-1.5 text-[11px] text-foreground/85">
                      {entry.reasonLabel ? `Reason: ${entry.reasonLabel}. ` : null}
                      <Link href="/terms" className="text-primary underline">
                        Guidelines ›
                      </Link>
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {entries.length >= INBOX_PAGE_SIZE ? (
            <p className="py-4 font-mono text-[10px] text-muted-foreground/70">
              Showing your {INBOX_PAGE_SIZE} most recent notifications.
            </p>
          ) : null}
        </>
      )}
    </main>
  );
}
