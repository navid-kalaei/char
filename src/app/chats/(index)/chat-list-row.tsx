import Link from "next/link";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { ChatActions } from "@/components/chat-actions";
import { cn } from "@/lib/utils";
import { chatUrl } from "@/lib/app-urls";

/**
 * One row of the chats list. Owned here (the renderer) and imported by
 * chats/page.tsx, which builds the array — one declaration for the pair.
 */
export interface ChatRow {
  /** The humane short refs (§10 A2) — the ONE id currency that reaches a
   *  client. They address the API as well as `chatUrl()`, and `chatRef` is
   *  unique, so it doubles as the React key: no uuid crosses the wire. */
  characterRef: string;
  chatRef: string;
  characterName: string;
  characterAvatar: string;
  title: string;
  preview: string;
  messageCount: number;
  updatedAt: number;
  /** Real activity time — last message timestamp, falls back to updatedAt. */
  activityAt: number;
  /**
   * Relative-time label ("5m ago") preformatted on the server. The list lives in
   * a client component, so computing this in render there would call Date.now()
   * during hydration and drift from the SSR'd HTML — a hydration mismatch. Freeze
   * it server-side instead; it's a timestamp, staleness until refresh is fine.
   */
  activityLabel: string;
  isActive: boolean;
  isEmpty: boolean;
  archived: boolean;
  /** Live publication of this chat (slice 4a) — drives the Published badge +
   *  the public link. `anonymous` is owner-only information (§04), and the
   *  frozen stats ride along on the same row. */
  published: { url: string; anonymous: boolean; viewCount: number; forkCount: number } | null;
}

/**
 * One row of the chat list — presentation only. `ChatsView` owns which rows
 * show and in what order; this owns what a row looks like, so the orchestrator
 * stays about state.
 */
export function ChatListRow({ row }: { row: ChatRow }) {
  return (
    <li className="group relative flex items-stretch transition-colors hover:bg-accent/40 focus-within:bg-accent/40">
      <Link
        href={chatUrl(row.characterRef, row.chatRef)}
        className="flex min-w-0 flex-1 items-start gap-4 py-3 pl-4 pr-1 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <Avatar className="h-12 w-12 shrink-0">
          {row.characterAvatar ? (
            <AvatarImage src={row.characterAvatar} alt={row.characterName} />
          ) : null}
          <AvatarFallback>
            {row.characterName.slice(0, 2).toUpperCase()}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-3">
            <span className="truncate text-sm font-semibold">
              {row.characterName}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {row.activityLabel}
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-2">
            <span
              className={cn(
                "truncate text-xs",
                row.isActive
                  ? "text-foreground/80"
                  : "text-muted-foreground"
              )}
            >
              {row.title}
            </span>
            {row.isActive ? (
              <span className="rounded-full bg-success/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-success">
                active
              </span>
            ) : null}
            {row.isEmpty ? (
              <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                empty
              </span>
            ) : null}
            {row.archived ? (
              <span className="rounded-full bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-warning">
                archived
              </span>
            ) : null}
            {row.published ? (
              <>
                {/* §04: primary-tinted "Published" — blue is the token
                    for a published badge, and it is the only chip on
                    this row anyone but you can see the effect of. */}
                <span className="rounded border border-primary/35 bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-primary">
                  published
                </span>
                {row.published.anonymous ? (
                  <span className="rounded border border-border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                    anon
                  </span>
                ) : null}
              </>
            ) : null}
          </div>
          {/* Frozen stats ride along (§04) — zero-dropped, as everywhere. */}
          {row.published && (row.published.viewCount > 0 || row.published.forkCount > 0) ? (
            <p className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">
              {[
                row.published.viewCount > 0
                  ? `${row.published.viewCount} ${row.published.viewCount === 1 ? "view" : "views"}`
                  : null,
                row.published.forkCount > 0
                  ? `${row.published.forkCount} ${row.published.forkCount === 1 ? "fork" : "forks"}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : null}
          <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">
            {row.preview || "No messages yet."}
          </p>
        </div>
      </Link>
      {/* Actions live in their own column so they never cover the
          preview, and the ⋯ trigger is always present (tappable on
          touch, where there is no hover). */}
      <div className="flex shrink-0 items-center pr-2 pl-1">
        {row.published ? (
          <Link
            href={row.published.url}
            className="mr-1 hidden rounded-md border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground sm:block"
          >
            View public ↗
          </Link>
        ) : null}
        <ChatActions
          chatRef={row.chatRef}
          title={row.title}
          archived={row.archived}
          layout="icons"
        />
      </div>
    </li>
  );
}
