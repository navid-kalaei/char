import Link from "next/link";
import { listComments, COMMENT_ROOT_LIMIT, type CommentThread, type CommentView } from "@/lib/community/comments";
import { profileUrl } from "@/lib/community/urls";
import { COMMENT_SORTS, type CommentSort, type CommentTargetKind, type RemovalKind } from "@/lib/community/types";
import { formatRelativeTime } from "@/lib/relative-time";
import { assertNever } from "@/lib/utils";
import { CommentComposer, CommentDelete, CommentReply } from "@/components/community/comment-forms";
import { ReportMenu } from "@/components/community/report-modal";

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
}

const SORT_LABELS: Record<CommentSort, string> = { top: "Top", new: "New" };

export async function Comments({ targetKind, targetId, sort, viewerId, basePath }: CommentsProps) {
  const { threads, total, truncated } = await listComments(targetKind, targetId, sort, viewerId);

  return (
    <section id="comments" aria-label="Comments" className="mt-10 border-t pt-6">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-semibold">
          Comments{" "}
          <span className="ml-0.5 font-normal tabular-nums text-muted-foreground">{total}</span>
        </h2>
        <div className="ml-auto flex items-center gap-1" role="group" aria-label="Sort comments">
          {COMMENT_SORTS.map((s) => (
            <Link
              key={s}
              // `scroll={false}` + the #comments anchor: switching sort must not
              // throw the reader back to the top of a long transcript.
              // `basePath` may already carry a query — the slice-5c image
              // lightbox is a VIEW of the character page (`?img=…`), not a route
              // of its own — so the separator is derived, never a hardcoded "?".
              href={`${basePath}${s === "top" ? "" : `${basePath.includes("?") ? "&" : "?"}c=${s}`}#comments`}
              scroll={false}
              aria-current={s === sort ? "true" : undefined}
              className={
                s === sort
                  ? "rounded-full border border-primary/50 bg-primary/10 px-2.5 py-1 text-[11px] font-semibold"
                  : "rounded-full border border-border px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-secondary"
              }
            >
              {SORT_LABELS[s]}
            </Link>
          ))}
        </div>
      </div>

      <CommentComposer
        targetKind={targetKind}
        targetId={targetId}
        signedIn={!!viewerId}
        returnTo={basePath}
        className="mt-4"
      />

      {threads.length === 0 ? (
        <div className="mt-6 rounded-xl border border-dashed border-border px-4 py-6 text-center">
          <p className="text-sm font-medium text-muted-foreground">No comments yet.</p>
          <p className="mt-0.5 text-xs text-muted-foreground/70">
            Be the first to say something.
          </p>
        </div>
      ) : (
        <ol className="mt-6 flex flex-col gap-5">
          {threads.map((thread) => (
            <li key={thread.id} className="flex flex-col gap-3">
              <Row
                comment={thread}
                targetKind={targetKind}
                targetId={targetId}
                viewerId={viewerId}
                basePath={basePath}
                canReply
              />
              {thread.replies.length > 0 ? (
                <ol className="ml-4 flex flex-col gap-3 border-l pl-4 sm:ml-6">
                  {thread.replies.map((reply) => (
                    <li key={reply.id}>
                      <Row
                        comment={reply}
                        targetKind={targetKind}
                        targetId={targetId}
                        viewerId={viewerId}
                        basePath={basePath}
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
}: {
  comment: CommentView;
  targetKind: CommentTargetKind;
  targetId: string;
  viewerId: string | null;
  basePath: string;
  canReply?: boolean;
}) {
  // A tombstone renders the placeholder and nothing else — no body, no author,
  // no actions (there is nothing left to report or reply to).
  if (comment.removedKind !== null) {
    return (
      <p
        id={`comment-${comment.id}`}
        className="flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground/80"
      >
        <span aria-hidden>⌀</span>
        {placeholderText(comment.removedKind)}
      </p>
    );
  }

  return (
    <div id={`comment-${comment.id}`} className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {comment.author ? (
          comment.author.handle ? (
            <Link
              href={profileUrl(comment.author.handle)}
              className="text-xs font-semibold underline-offset-2 hover:underline"
            >
              {comment.author.name}{" "}
              {/* ONE expression, not `@{handle}`: React SSR inserts a `<!-- -->`
                  separator between a static text node and an adjacent dynamic
                  one, which splits the handle in the served HTML (the slice-1b
                  trap — visually identical, but unsearchable and unselectable). */}
              <span className="font-normal text-muted-foreground">
                {`@${comment.author.handle}`}
              </span>
            </Link>
          ) : (
            // No-handle legacy fallback (§3.1) — display name only, no link.
            <span className="text-xs font-semibold">{comment.author.name}</span>
          )
        ) : (
          <span className="text-xs font-semibold text-muted-foreground">deleted user</span>
        )}
        <span className="text-[11px] text-muted-foreground/70">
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
      <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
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
