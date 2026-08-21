"use client";

// The interactive halves of the shared `Comments` component (community §6,
// library wireframe §05). The LIST itself is server-rendered (comments are
// long-tail indexable text — architecture §8.1 — and a client-fetched thread
// would be invisible to crawlers), so only the three affordances that need state
// live here: the composer, the per-thread reply, and the author's Delete.
//
// Failure posture (fragility rule 13): a failed post keeps the typed text and
// says why. Signed-out (401) and unverified (403) are their OWN states with the
// real way forward — a sign-in link, a pointer to verification — never a generic
// "couldn't post".

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, apiSend } from "@/lib/api-client";
import { COMMENT_BODY_MAX, CommentCreatedSchema } from "@/lib/community/validators";
import type { CommentTargetKind } from "@/lib/community/types";
import { cn } from "@/lib/utils";
import { COMMUNITY_COMMENTS_API, communityCommentApi } from "@/lib/api-urls";

export interface ComposerProps {
  targetKind: CommentTargetKind;
  targetId: string;
  /** Set for a reply — the ROOT comment's id (one level max, server-enforced). */
  parentId?: string;
  signedIn: boolean;
  /** Where the sign-in prompt returns to (the current public URL). */
  returnTo?: string;
  placeholder?: string;
  /** A reply composer collapses itself after posting. */
  onPosted?: () => void;
  autoFocus?: boolean;
  /** The lightbox rail's pinned one-row form (lightbox hi-fi 1b): field +
   *  Post beside it, no card, no counter (`maxLength` still caps input). The
   *  default card stays the page-section form. */
  compact?: boolean;
  className?: string;
}

export function CommentComposer({
  targetKind,
  targetId,
  parentId,
  signedIn,
  returnTo,
  placeholder = "Add a comment…",
  onPosted,
  autoFocus,
  compact = false,
  className,
}: ComposerProps) {
  const router = useRouter();
  const [body, setBody] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<React.ReactNode>(null);

  // Rule 12: an in-flight post must not outlive the component.
  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  const signInLink = (
    <Link
      href={`/login${returnTo ? `?next=${encodeURIComponent(returnTo)}` : ""}`}
      className="font-medium underline underline-offset-4 hover:text-foreground"
    >
      Sign in
    </Link>
  );

  // Signed-out: the API is withUser, so don't pretend the field works — the way
  // forward is signing in, in place (§8). The field stays visible and disabled so
  // the page still reads as "comments happen here".
  if (!signedIn) {
    return (
      // The doc's signed-out composer: the field still reads as "comments happen
      // here", with the way forward beside it as the one blue action.
      <div className={cn("flex items-center gap-2.5", className)}>
        <Textarea
          value=""
          readOnly
          rows={1}
          placeholder={placeholder}
          aria-label={placeholder}
          className="min-h-11 flex-1 cursor-not-allowed resize-none bg-card py-3 opacity-70"
        />
        <Link
          href={`/login${returnTo ? `?next=${encodeURIComponent(returnTo)}` : ""}`}
          className="shrink-0"
        >
          <Button type="button" size="sm" className="min-h-11">
            Sign in
          </Button>
        </Link>
      </div>
    );
  }

  async function post() {
    const text = body.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    try {
      await apiSend(
        "POST",
        COMMUNITY_COMMENTS_API,
        { targetKind, targetId, body: text, ...(parentId ? { parentId } : {}) },
        CommentCreatedSchema,
        { signal: ctrl.signal },
      );
      setBody("");
      onPosted?.();
      // The list is server-rendered — a refresh is what shows the new row.
      router.refresh();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      // The text stays in the box in every failure case.
      if (err instanceof ApiError && err.status === 401) {
        setError(<>{signInLink} to comment.</>);
      } else if (err instanceof ApiError && err.code === "email_unverified") {
        setError("Verify your email address to comment.");
      } else {
        setError(err instanceof Error ? err.message : "Couldn't post your comment. Try again.");
      }
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }

  if (compact) {
    return (
      <div className={cn("flex flex-col gap-1.5", className)}>
        <div className="flex items-center gap-2">
          <Textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            maxLength={COMMENT_BODY_MAX}
            rows={1}
            disabled={busy}
            autoFocus={autoFocus}
            placeholder={placeholder}
            aria-label={placeholder}
            className="min-h-11 flex-1 resize-none bg-card py-3 text-[13px]"
          />
          <Button
            type="button"
            size="sm"
            disabled={busy || !body.trim()}
            onClick={() => void post()}
            className="min-h-11 shrink-0 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
          >
            {busy ? "Posting…" : "Post"}
          </Button>
        </div>
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    // One bordered card holding field + actions (doc §05): the Post button lives
    // INSIDE the box, so the composer reads as a single object.
    <div
      className={cn(
        "flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3 focus-within:border-primary/40",
        className,
      )}
    >
      <Textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        maxLength={COMMENT_BODY_MAX}
        rows={2}
        disabled={busy}
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-label={placeholder}
        // Borderless inside the card; the card carries the frame and the focus
        // ring, so there is no box-in-a-box.
        className="min-h-14 resize-none border-0 bg-transparent p-0 text-[13px] shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
      />
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <span className="font-mono text-[11px] text-muted-foreground/60 tabular-nums">
          {body.length}/{COMMENT_BODY_MAX}
        </span>
        {onPosted ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={onPosted}
            className="ml-auto"
          >
            Cancel
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          disabled={busy || !body.trim()}
          onClick={() => void post()}
          className={cn(
            "disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100",
            onPosted ? "" : "ml-auto",
          )}
        >
          {busy ? "Posting…" : parentId ? "Reply" : "Post"}
        </Button>
      </div>
    </div>
  );
}

/** The wireframe's quiet "Reply" affordance: a link that reveals a composer
 *  under the thread, and collapses again once the reply lands. */
export function CommentReply(props: Omit<ComposerProps, "parentId" | "onPosted"> & { parentId: string }) {
  const [open, setOpen] = React.useState(false);
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="self-start text-xs font-medium text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        Reply
      </button>
    );
  }
  return (
    <CommentComposer
      {...props}
      autoFocus
      placeholder="Write a reply…"
      onPosted={() => setOpen(false)}
      className="mt-1"
    />
  );
}

/** The author's own Delete — a tombstone (the placeholder replaces the row, so
 *  replies keep their anchor). Confirms inline rather than in a modal: it is
 *  small, and the consequence is stated where the tap happens. */
export function CommentDelete({ commentId }: { commentId: string }) {
  const router = useRouter();
  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  async function remove() {
    setBusy(true);
    setError(null);
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    try {
      await apiSend("DELETE", communityCommentApi(commentId), undefined, undefined, {
        signal: ctrl.signal,
      });
      router.refresh();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setError(err instanceof Error ? err.message : "Couldn't delete it. Try again.");
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="text-xs text-muted-foreground underline-offset-4 transition-colors hover:text-destructive hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        Delete
      </button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>Delete this? A placeholder stays in its place.</span>
      <button
        type="button"
        disabled={busy}
        onClick={() => void remove()}
        className="font-semibold text-destructive underline underline-offset-4 disabled:opacity-60"
      >
        {busy ? "Deleting…" : "Delete"}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => setConfirming(false)}
        className="underline underline-offset-4"
      >
        Keep
      </button>
      {error ? (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      ) : null}
    </span>
  );
}
