import Link from "next/link";
import { listComments, COMMENT_ROOT_LIMIT, type CommentThread, type CommentView } from "@/lib/community/comments";
import { profileUrl } from "@/lib/community/urls";
import { withParam } from "@/lib/url-params";
import { COMMENT_SORTS, type CommentSort, type CommentTargetKind, type RemovalKind } from "@/lib/community/types";
import { formatRelativeTime } from "@/lib/relative-time";
import { assertNever, cn, initialsFrom } from "@/lib/utils";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { CommentComposer, CommentDelete, CommentReply } from "@/components/community/comment-forms";
import { ReportMenu } from "@/components/community/report-modal";
import { Tombstone } from "@/components/community/tombstone";

/**
 * The shared comments surface (community §6, library wireframe §05). ONE
 * component, N mounts: first mount is the published-chat page (slice 4b); slice
 * 5 re-mounts it on the character page and the image lightbox by passing a
 * different `targetKind` — no new table, route or component.
 *
 * A **server** component on purpose. Comment text is exactly the long-tail
 * indexable content §8.1 says to publish, and a client-fetched thread would be
 * invisible to crawlers; the three interactive affordances are client islands
 * (`comment-forms.tsx`). That also makes the sort a plain link — server state,
 * one `?c=` param, no client store to go stale.
 *
 * Wireframe rules encoded here:
 *   • one level of threading — replies to a reply flatten under the same parent
 *     (the server refuses to nest deeper, `comments.ts`);
 *   • removed comments keep their slot as a placeholder, so replies keep an
 *     anchor and a moderation removal is visible rather than silent;
 *   • no reactions on comments (v1, §4);
 *   • a report affordance on every row.
 */

export interface CommentsProps {
  targetKind: CommentTargetKind;
  targetId: string;
  sort: CommentSort;
  /** Null = logged-out: counts and text render, the composer prompts sign-in. */
  viewerId: string | null;
  /**
   * The page's canonical path — the sign-in return URL AND the base for the sort
   * links. Must be the canonical form, or the sort link bounces through the
   * page's slug 308.
   */
  basePath: string;
  /** Root spacing override — the default is the page-section rhythm; the image
   *  lightbox mounts this inside its rail (hi-fi §04) where that would double
   *  the chrome. */
  className?: string;
  /** `page` (default) = the in-flow page section, composer under the header.
   *  `fill` = the lightbox-rail mount (lightbox hi-fi 1b): the section flexes
   *  into ALL remaining height, the list scrolls inside it, and the composer is
   *  pinned to the bottom. The parent must be a flex column. */
  layout?: "page" | "fill";
}

const SORT_LABELS: Record<CommentSort, string> = { top: "Top", new: "New" };

export async function Comments({
  targetKind,
  targetId,
  sort,
  viewerId,
  basePath,
  className,
  layout = "page",
}: CommentsProps) {
  const { threads, total, truncated } = await listComments(targetKind, targetId, sort, viewerId);
  const fill = layout === "fill";

  const composer = (
    <CommentComposer
      targetKind={targetKind}
      targetId={targetId}
      signedIn={!!viewerId}
      returnTo={basePath}
      compact={fill}
      className={fill ? undefined : "mt-4"}
    />
  );

  return (
    <section
      id="comments"
      aria-label="Comments"
      className={
        fill ? cn("flex min-h-0 flex-1 flex-col", className) : (className ?? "mt-10 border-t pt-6")
      }
    >
      <div
        className={cn(
          "flex flex-wrap items-center gap-3",
          fill ? "flex-none px-3.5 pb-2 pt-2.5" : "border-b pb-3",
        )}
      >
        <h2 className="text-sm font-semibold">
          Comments{" "}
          <span className="ml-0.5 font-mono text-xs font-normal tabular-nums text-muted-foreground">
            {total}
          </span>
        </h2>
        {/* Segmented control, not two blue pills: the sort is a view switch, and
            the one blue primary action per surface belongs to Post. */}
        <div
          className="ml-auto flex items-center gap-0.5 rounded-lg border border-border/70 bg-card p-0.5"
          role="group"
          aria-label="Sort comments"
        >
          {COMMENT_SORTS.map((s) => (
            <Link
              key={s}
              // `scroll={false}` + the #comments anchor: switching sort must not
              // throw the reader back to the top of a long transcript.
              // `withParam` (§8.10's one serializer) handles a `basePath` that
              // already carries a query — this used to be a hand-rolled
              // "?"-vs-"&" ternary. `replace`: a view state, not a destination —
              // see SortSwitch (overlay audit F8).
              href={`${withParam(basePath, "comments", s === "top" ? null : s)}#comments`}
              replace
              scroll={false}
              aria-current={s === sort ? "true" : undefined}
              className={cn(
                "flex items-center rounded-md px-3 py-1 text-[11.5px] transition-colors pointer-coarse:min-h-11",
                s === sort
                  ? "bg-accent font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {SORT_LABELS[s]}
            </Link>
          ))}
        </div>
      </div>

      {fill ? null : composer}

      <div className={fill ? "min-h-0 flex-1 overflow-y-auto px-3.5" : undefined}>
      {threads.length === 0 ? (
        // One teaching card with the glyph, never a skeleton run: the composer
        // above IS the single action, so this only has to say the list is empty.
        <div className="mt-6 flex flex-col items-center gap-2.5 px-4 py-8 text-center">
          <span
            aria-hidden
            className="flex size-10 items-center justify-center rounded-lg border-[1.5px] border-dashed border-muted-foreground/25 text-lg text-muted-foreground/70"
          >
            ✎
          </span>
          <p className="text-xs leading-relaxed text-muted-foreground">
            No comments yet.
            <br />
            Be the first to say something.
          </p>
        </div>
      ) : (
        <ol className="mt-2 flex flex-col">
          {threads.map((thread) => (
            <li key={thread.id} className="flex flex-col">
              <Row
                comment={thread}
                targetKind={targetKind}
                targetId={targetId}
                viewerId={viewerId}
                basePath={basePath}
                canReply
              />
              {thread.replies.length > 0 ? (
                // One level, and the indent alone carries it (no rail): the doc's
                // list is a flat stack of hairline-separated rows, replies simply
                // sitting further in.
                <ol className="flex flex-col pl-7 sm:pl-10">
                  {thread.replies.map((reply) => (
                    <li key={reply.id}>
                      <Row
                        comment={reply}
                        targetKind={targetKind}
                        targetId={targetId}
                        viewerId={viewerId}
                        basePath={basePath}
                        reply
                      />
                    </li>
                  ))}
                </ol>
              ) : null}
            </li>
          ))}
        </ol>
      )}

      {truncated ? (
        // No silent caps: say what was clipped rather than let the page read as
        // "that's all of them".
        <p className="mt-5 text-xs text-muted-foreground/70">
          Showing the first {COMMENT_ROOT_LIMIT} comment threads.
        </p>
      ) : null}
      </div>

      {/* Fill mount: the composer is pinned under the scrolling list, in its
          own hairline strip (lightbox 1b "composer pinned"). */}
      {fill ? <div className="flex-none border-t border-border/60 p-3 pt-2.5">{composer}</div> : null}
    </section>
  );
}

function Row({
  comment,
  targetKind,
  targetId,
  viewerId,
  basePath,
  canReply = false,
  reply = false,
}: {
  comment: CommentView;
  targetKind: CommentTargetKind;
  targetId: string;
  viewerId: string | null;
  basePath: string;
  canReply?: boolean;
  /** A reply sits one step in and one step smaller (doc §05). */
  reply?: boolean;
}) {
  // A tombstone renders the placeholder and nothing else — no body, no author,
  // no actions (there is nothing left to report or reply to). It keeps the slot:
  // replies keep their anchor, and a moderation removal stays visible.
  if (comment.removedKind !== null) {
    return (
      <Tombstone
        variant="line"
        title={placeholderText(comment.removedKind)}
        className="border-b border-border/50 py-3"
      />
    );
  }

  const name = comment.author?.name ?? "deleted user";

  return (
    <div
      id={`comment-${comment.id}`}
      className="flex gap-2.5 border-b border-border/50 py-3"
    >
      <Avatar
        className={cn(
          "mt-0.5 shrink-0 border border-border",
          reply ? "size-6.5 text-[9px]" : "size-7.5 text-[10px]",
        )}
      >
        {/* Fallback stays mounted under the image — see attribution-chip.tsx. */}
        <AvatarFallback
          className={
            comment.author
              ? "bg-primary/15 font-semibold text-primary"
              : "bg-muted font-semibold text-muted-foreground"
          }
        >
          {comment.author ? initialsFrom(name) : "—"}
        </AvatarFallback>
        {comment.author?.avatarUrl ? (
          <AvatarImage
            src={comment.author.avatarUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className="absolute inset-0"
          />
        ) : null}
      </Avatar>

      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {comment.author ? (
            comment.author.handle ? (
              <Link
                href={profileUrl(comment.author.handle)}
                className="text-[12.5px] font-semibold underline-offset-2 hover:underline"
              >
                {comment.author.name}{" "}
                {/* ONE expression, not `@{handle}`: React SSR inserts a `<!-- -->`
                    separator between a static text node and an adjacent dynamic
                    one, which splits the handle in the served HTML (the slice-1b
                    trap — visually identical, but unsearchable and unselectable). */}
                <span className="font-mono text-[10.5px] font-normal text-muted-foreground">
                  {`@${comment.author.handle}`}
                </span>
              </Link>
            ) : (
              // No-handle legacy fallback (§3.1) — display name only, no link.
              <span className="text-[12.5px] font-semibold">{comment.author.name}</span>
            )
          ) : (
            <span className="text-[12.5px] font-semibold text-muted-foreground">deleted user</span>
          )}
          <span className="font-mono text-[10.5px] text-muted-foreground/70">
            · {formatRelativeTime(comment.createdAt)}
          </span>
          <div className="ml-auto flex items-center gap-2">
            {comment.isMine ? <CommentDelete commentId={comment.id} /> : null}
            {!comment.isMine ? (
              <ReportMenu
                targetKind="comment"
                targetId={comment.id}
                targetLabel="comment"
                signedIn={!!viewerId}
                returnTo={basePath}
              />
            ) : null}
          </div>
        </div>
        <p
          className={cn(
            "whitespace-pre-wrap leading-relaxed text-foreground/85",
            reply ? "text-xs" : "text-[12.5px]",
          )}
        >
          {comment.body}
        </p>
        {canReply ? (
          <CommentReply
            targetKind={targetKind}
            targetId={targetId}
            parentId={comment.id}
            signedIn={!!viewerId}
            returnTo={basePath}
          />
        ) : null}
      </div>
    </div>
  );
}

/** The wireframe's two labels, plus the account-deletion case (§5). One switch
 *  over `RemovalKind` ending in assertNever — a new removal kind is a compile
 *  error here, never an unlabelled placeholder. */
function placeholderText(kind: RemovalKind): string {
  switch (kind) {
    case "author":
      return "Comment deleted by author";
    case "moderation":
      return "Comment removed by moderation";
    case "account":
      return "Comment removed — account deleted";
    default:
      return assertNever(kind);
  }
}

export type { CommentThread };
