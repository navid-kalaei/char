"use client";

import * as React from "react";
import Link from "next/link";
import { ExternalLink, Lock } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { CharacterPeekDialog } from "@/components/discover/character-peek";
import { ChatActions } from "@/components/chat-actions";
import { StoryStats } from "@/components/community/story-rows";
import type { ChatSort } from "@/lib/chat/chat-list-arrange";
import type { ChatRow } from "@/lib/chat/chat-list-row";
import { cn } from "@/lib/utils";
import { chatUrl } from "@/lib/app-urls";
import { avatarSized, characterPeekApi } from "@/lib/api-urls";
import { CharacterPeekDataSchema } from "@/lib/characters/library-card";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { AVATAR_PEEK_WIDTH } from "@/lib/images/avatar-sizes";
import { usePrivateRowTitle } from "./private-row-title";

/**
 * One row of the chat list — presentation only. `ChatsView` owns which rows
 * show and in what order; this owns what a row looks like, so the orchestrator
 * stays about state. The row opens the chat — a stretched link (its `after:`
 * box covers the row) — EXCEPT the avatar and the character's name, which sit
 * above it and open the character's peek: "who is this?" from where you pick a
 * conversation. The actions and the public link sit in their own column.
 *
 * `sort` puts the ordering fact in the foreground (the /s rule): the date
 * under Recent/Oldest, the message count under Most messages — a list sorted
 * by a number must show that number.
 */
export function ChatListRow({ row, sort }: { row: ChatRow; sort: ChatSort }) {
  const publicLabel = "View the public story";
  const [peekOpen, setPeekOpen] = React.useState(false);
  const closePeek = React.useCallback(() => setPeekOpen(false), []);
  const openPeek = () => setPeekOpen(true);
  const aboutLabel = `About ${row.characterName}`;
  // A private row's title: decrypted in this browser once unlocked, else the
  // server's fixed "Private chat" (the character's name sits above it).
  const title = usePrivateRowTitle(row) ?? row.title;
  return (
    <li className="group relative flex items-stretch transition-colors hover:bg-accent/40 focus-within:bg-accent/40">
      <div className="relative flex min-w-0 flex-1 items-start gap-3 py-3 pl-3.5 pr-1 sm:gap-4 sm:pl-4">
        <button
          type="button"
          onClick={openPeek}
          aria-label={aboutLabel}
          title={aboutLabel}
          data-attr="chats:character-peek"
          className="relative z-10 shrink-0 rounded-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Avatar className="h-12 w-12">
            {row.characterAvatar ? (
              <AvatarImage src={avatarSized(row.characterAvatar, AVATAR_PEEK_WIDTH)} alt="" />
            ) : null}
            <AvatarFallback>
              {row.characterName.slice(0, 2).toUpperCase()}
            </AvatarFallback>
          </Avatar>
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-3">
            {/* Two lines on a phone (M-8): a long name stays whole at 320. */}
            <button
              type="button"
              onClick={openPeek}
              title={aboutLabel}
              data-attr="chats:character-peek"
              className="relative z-10 min-w-0 text-left text-sm font-semibold break-words hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-sm:line-clamp-2 sm:truncate"
            >
              {row.characterName}
            </button>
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
            {/* The row's link: the chat's title names it, and its `after:` box
                stretches over the whole content cell (the nearest `relative`),
                so every bit of the row that isn't the avatar or name opens it. */}
            <Link
              href={chatUrl(row.characterRef, row.chatRef)}
              className={cn(
                "min-w-0 truncate text-xs after:absolute after:inset-0 focus-visible:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring",
                row.isActive
                  ? "text-foreground/80"
                  : "text-muted-foreground"
              )}
            >
              {title}
            </Link>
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
            {row.private ? (
              // The published chip's seat: a private chat is never published
              // (the server sends `published: null`), so the two never meet.
              <span
                title="Private chat — no long-term memory"
                className="inline-flex shrink-0 items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground"
              >
                <Lock className="size-3" aria-hidden />
                private
              </span>
            ) : row.published ? (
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
          {/* A private chat has no preview line at all — not even the "no
              messages" placeholder, which would claim something about its content. */}
          {row.private ? null : (
            <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">
              {row.preview || "No messages yet."}
            </p>
          )}
          {/* The row's numbers, in the one vocabulary every story surface uses:
              the chat's own length always; the public reception (views, forks,
              reactions) only once it is published, zero-dropped as everywhere. */}
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <StoryStats
              messageCount={row.messageCount}
              emphasis={sort === "messages" ? "messages" : null}
              className="text-[11px]"
            />
            {row.published && !row.private ? (
              <StoryStats
                viewCount={row.published.viewCount}
                forkCount={row.published.forkCount}
                reactionCount={row.published.reactionCount}
                className="text-[11px]"
              />
            ) : null}
          </div>
        </div>
      </div>
      {/* Actions live in their own column so they never cover the
          preview, and are always present (tappable on touch, where there is
          no hover). Below `sm` they fold into one ⋯ menu. */}
      <div className="flex shrink-0 items-center pr-2 pl-1">
        {row.published && !row.private ? (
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
      <RowCharacterPeek row={row} open={peekOpen} onClose={closePeek} />
    </li>
  );
}

/** The peek, fetched on open (a chat row doesn't carry the character's prose).
 *  The dialog opens at once on the row's name + avatar and fills in; a failed
 *  load says so in place with a retry (rule 13), never an empty profile. */
function RowCharacterPeek({ row, open, onClose }: { row: ChatRow; open: boolean; onClose: () => void }) {
  const { data, error, mutate, isValidating } = useApiQuery(
    open ? characterPeekApi(row.characterRef) : null,
    CharacterPeekDataSchema,
  );
  return (
    <CharacterPeekDialog
      open={open}
      onClose={onClose}
      name={row.characterName}
      avatarPath={row.characterAvatar}
      peek={data ?? null}
      pending={
        error ? (
          <div role="alert" className="flex flex-col items-start gap-3 text-sm">
            <p className="text-muted-foreground">Couldn’t load this character’s profile.</p>
            <Button variant="outline" size="sm" disabled={isValidating} onClick={() => void mutate()}>
              {isValidating ? "Retrying…" : "Try again"}
            </Button>
          </div>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">Loading…</p>
        )
      }
    />
  );
}
