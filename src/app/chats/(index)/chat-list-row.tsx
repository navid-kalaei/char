import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { ChatActions } from "@/components/chat-actions";
import { StoryStats } from "@/components/community/story-rows";
import type { ChatSort } from "@/lib/chat/chat-list-arrange";
import type { ChatRow } from "@/lib/chat/chat-list-row";
import { cn } from "@/lib/utils";
import { chatUrl } from "@/lib/app-urls";
import { avatarSized } from "@/lib/api-urls";
import { AVATAR_PEEK_WIDTH } from "@/lib/images/avatar-sizes";

/**
 * One row of the chat list — presentation only. `ChatsView` owns which rows
 * show and in what order; this owns what a row looks like, so the orchestrator
 * stays about state. The WHOLE row opens the chat (one link — the character
 * name is the row's lead, so it must not be a second, silent destination); the
 * actions and the public link sit in their own column beside it.
 *
 * `sort` puts the ordering fact in the foreground (the /s rule): the date
 * under Recent/Oldest, the message count under Most messages — a list sorted
 * by a number must show that number.
 */
export function ChatListRow({ row, sort }: { row: ChatRow; sort: ChatSort }) {
  const publicLabel = "View the public story";
  return (
    <li className="group relative flex items-stretch transition-colors hover:bg-accent/40 focus-within:bg-accent/40">
      <Link
        href={chatUrl(row.characterRef, row.chatRef)}
        className="flex min-w-0 flex-1 items-start gap-3 py-3 pl-3.5 pr-1 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:gap-4 sm:pl-4"
      >
        <Avatar className="h-12 w-12 shrink-0">
          {row.characterAvatar ? (
            <AvatarImage src={avatarSized(row.characterAvatar, AVATAR_PEEK_WIDTH)} alt={row.characterName} />
          ) : null}
          <AvatarFallback>
            {row.characterName.slice(0, 2).toUpperCase()}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-3">
            {/* Two lines on a phone (M-8): a long name stays whole at 320. */}
            <span className="text-sm font-semibold break-words max-sm:line-clamp-2 sm:truncate">
              {row.characterName}
            </span>
            <time
              dateTime={new Date(row.activityAt).toISOString()}
              title={row.activityTitle}
              className={cn(
                "shrink-0 text-xs tabular-nums",
                sort === "recent" || sort === "oldest"
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground",
              )}
            >
              {row.activityLabel}
            </time>
          </div>
          {/* Wraps: the chips drop under the title rather than squeezing it
              to nothing (and past the action column) on a phone. */}
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span
              className={cn(
                "min-w-0 truncate text-xs",
                row.isActive
                  ? "text-foreground/80"
                  : "text-muted-foreground"
              )}
            >
              {row.title}
            </span>
            {/* The chat its character opens to — the ONE the bulk draft
                delete never touches. Named in the tooltip because "active"
                alone reads as "in progress". */}
            {row.isActive ? (
              <span
                title="The chat this character opens to"
                className="shrink-0 rounded-full bg-success/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-success"
              >
                active
              </span>
            ) : null}
            {row.archived ? (
              <span className="shrink-0 rounded-full bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-warning">
                archived
              </span>
            ) : null}
            {row.published ? (
              <>
                {/* §04: primary-tinted "Published" — blue is the token
                    for a published badge, and it is the only chip on
                    this row anyone but you can see the effect of. */}
                <span className="shrink-0 rounded border border-primary/35 bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-primary">
                  published
                </span>
                {row.published.anonymous ? (
                  <span
                    title="Published anonymously — your handle is not shown"
                    className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground"
                  >
                    anon
                  </span>
                ) : null}
              </>
            ) : null}
          </div>
          <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">
            {row.preview || "No messages yet."}
          </p>
          {/* The row's numbers, in the one vocabulary every story surface uses:
              the chat's own length always; the public reception (views, forks,
              reactions) only once it is published, zero-dropped as everywhere. */}
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <StoryStats
              messageCount={row.messageCount}
              emphasis={sort === "messages" ? "messages" : null}
              className="text-[11px]"
            />
            {row.published ? (
              <StoryStats
                viewCount={row.published.viewCount}
                forkCount={row.published.forkCount}
                reactionCount={row.published.reactionCount}
                className="text-[11px]"
              />
            ) : null}
          </div>
        </div>
      </Link>
      {/* Actions live in their own column so they never cover the
          preview, and are always present (tappable on touch, where there is
          no hover). Below `sm` they fold into one ⋯ menu. */}
      <div className="flex shrink-0 items-center pr-2 pl-1">
        {row.published ? (
          <Link
            href={row.published.url}
            aria-label={publicLabel}
            title={publicLabel}
            data-attr="chats:view-public"
            className="mr-1 flex h-9 items-center gap-1 rounded-md border border-border px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-10"
          >
            <ExternalLink className="size-3.5" aria-hidden />
            <span className="max-sm:sr-only">View public</span>
          </Link>
        ) : null}
        <ChatActions
          chatRef={row.chatRef}
          title={row.title}
          archived={row.archived}
        />
      </div>
    </li>
  );
}
