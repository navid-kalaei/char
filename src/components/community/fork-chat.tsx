"use client";

// Forking a published chat (community §3.2 B3, chat-publishing wireframe §03).
//
// ONE flow for both entry points — the primary "Fork & continue" (branch at the
// end) and a message's quiet "Branch from here" (branch at that seq). They differ
// only in the branch-point row, which is exactly why they share a component and a
// route: two near-identical confirms would drift, and the wireframe's own note
// says "same modal · the only addition is the branch-point preview".
//
// Deliberately NOT an IrreversibilityModal: a fork is PRIVATE and reversible
// (you can delete the chat), so it gets a brief confirm, not an agree-checkbox
// ritual. The ritual is reserved for what can't be undone.

import { goUnlockIfLocked } from "@/lib/community/locked-redirect";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { GitBranch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { ApiError, apiSend } from "@/lib/api-client";
import { ChatForkedSchema } from "@/lib/community/validators";
import { cn } from "@/lib/utils";
import { avatarSized, communityChatForkApi } from "@/lib/api-urls";
import { AVATAR_PEEK_WIDTH } from "@/lib/images/avatar-sizes";

export interface ForkButtonProps {
  /** The source publication's public id. */
  publicId: string;
  /** Frozen 1-based branch point; omit for "fork from the end". */
  seq?: number;
  /** The source's frozen length — names what gets left behind. */
  messageCount: number;
  /** Frozen character name (the fork pins the story's card version, decision 4). */
  characterName: string;
  /** Card art for the confirm's character card (§03); null falls back to initials. */
  characterAvatarUrl?: string | null;
  /** The branch-point message itself — §03's blue-tinted preview card. Only the
   *  mid-chat entry has one; "fork from the end" shows the chip row instead. */
  branchPreview?: string;
  /** The VIEWER's active persona, or null — they'll speak as this, not the author. */
  personaName: string | null;
  signedIn: boolean;
  /** Where the sign-in prompt returns to (the current public URL). */
  returnTo?: string;
  className?: string;
}

/** The primary CTA under the transcript (wireframe §02's "Fork & continue"). */
export function ForkCta(props: ForkButtonProps) {
  return (
    <ForkTrigger
      {...props}
      render={(onClick) => (
        <Button
          type="button"
          onClick={onClick}
          // §02: the ONE primary-blue action on the story page, carrying the
          // doc's glow so it reads as the destination.
          className={cn(
            "h-11 rounded-xl px-5.5 text-[13.5px] font-semibold shadow-lg shadow-primary/30",
            props.className,
          )}
        >
          <GitBranch className="mr-1.5 h-4 w-4" aria-hidden />
          Fork & continue
        </Button>
      )}
    />
  );
}

/**
 * The list-row form (the `/s` index card): a quiet outline button beside
 * "Chat", never the glow CTA — a row's destination is the story itself, and
 * the fork is a shortcut past it. Same trigger, same modal, same sign-in
 * prompt when signed out.
 */
export function ForkRowButton(props: ForkButtonProps) {
  return (
    <ForkTrigger
      {...props}
      render={(onClick) => (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onClick}
          aria-label={`Continue this story with ${props.characterName}`}
          title="Fork this story and continue it yourself"
          className={cn("gap-1.5 px-3 text-xs font-semibold", props.className)}
        >
          <GitBranch className="size-3.5" aria-hidden />
          Continue
        </Button>
      )}
    />
  );
}

/** The per-message affordance (wireframe §02: "stays quiet, reveals on hover"). */
export function BranchFromHere(props: ForkButtonProps) {
  return (
    <ForkTrigger
      {...props}
      render={(onClick) => (
        <button
          type="button"
          onClick={onClick}
          aria-label={`Branch from message ${props.seq}`}
          className={cn(
            // §02: it stays QUIET — borderless muted text at rest, taking a
            // primary-tinted chip only under the pointer, so it never competes
            // with the reaction pills beside it or the one blue CTA below.
            "flex items-center gap-1 rounded-full border border-transparent px-2 py-1 text-[10.5px] text-muted-foreground/70 transition-all hover:border-primary/50 hover:bg-primary/10 hover:text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
            // Hover-reveal only where hover exists: a touch screen ≥ lg has none (S6).
            // To always show it, override with the SAME variant (`lg:pointer-fine:opacity-100`).
            "lg:pointer-fine:opacity-0 lg:pointer-fine:group-hover:opacity-100 lg:pointer-fine:focus-visible:opacity-100",
            props.className,
          )}
        >
          <GitBranch className="h-3 w-3" aria-hidden />
          Branch from here
        </button>
      )}
    />
  );
}

function ForkTrigger({
  render,
  ...props
}: ForkButtonProps & { render: (onClick: () => void) => React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      {render(() => setOpen(true))}
      {/* Mount-per-open, so a retry after a failure starts clean. */}
      {open ? <ForkModal {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ForkModal({
  publicId,
  seq,
  messageCount,
  characterName,
  characterAvatarUrl,
  branchPreview,
  personaName,
  signedIn,
  returnTo,
  onClose,
}: ForkButtonProps & { onClose: () => void }) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  const carried = seq ?? messageCount;
  const dropped = messageCount - carried;
  const titleText = seq === undefined ? "Continue this story" : "Branch from here";
  // §03: a BLUE ⑂ mark, not the amber "!" of the publish family — a fork is
  // private and reversible, so it must not wear the permanence badge.
  const title = (
    <span className="flex items-center gap-2.5">
      <span
        aria-hidden
        className="flex size-6 shrink-0 items-center justify-center rounded-7 border border-primary/40 bg-primary/15 text-primary"
      >
        <GitBranch className="h-3.5 w-3.5" />
      </span>
      {titleText}
    </span>
  );

  // Signed-out: the fork route is withUser, so the way forward is signing in, in
  // place (§8) — never a form that 401s after the user commits to it.
  if (!signedIn) {
    return (
      <Modal open title={titleText} onClose={onClose} className="sm:max-w-md">
        <p className="text-sm text-muted-foreground">
          <Link
            href={`/login${returnTo ? `?next=${encodeURIComponent(returnTo)}` : ""}`}
            className="font-medium text-foreground underline underline-offset-4"
          >
            Sign in
          </Link>{" "}
          to continue this story. You’ll get a private copy of the transcript up to
          this point and write the rest yourself — the original stays exactly as it is.
        </p>
      </Modal>
    );
  }

  async function start() {
    setBusy(true);
    setError(null);
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    try {
      const res = await apiSend(
        "POST",
        communityChatForkApi(publicId),
        seq === undefined ? {} : { seq },
        ChatForkedSchema,
        { signal: ctrl.signal },
      );
      // Straight into the live room (wireframe §03 "Start writing drops you into
      // the live room"). No setBusy(false) on the success path — the navigation
      // unmounts this, and re-enabling the button first would invite a double fork.
      router.push(res.url);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      // The story's character is paid and not unlocked: off to its unlock dialog.
      if (goUnlockIfLocked(err)) return;
      setBusy(false);
      if (err instanceof ApiError && err.status === 401) {
        setError("Your session expired — sign in again to continue this story.");
      } else if (err instanceof ApiError && err.code === "email_unverified") {
        setError("Verify your email address to continue someone's story.");
      } else {
        setError(err instanceof Error ? err.message : "Couldn't start your copy. Try again.");
      }
    }
  }

  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      // A portal escapes the profile's mask; this shows the branch message text.
      className="ph-no-capture sm:max-w-md"
      footer={
        // Mobile stacks with the CTA thumb-side, as everywhere else in the pack.
        <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-3">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={busy}
            className="w-full sm:w-auto"
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => void start()}
            disabled={busy}
            className="w-full sm:w-auto"
          >
            {busy ? "Starting…" : "Start writing →"}
          </Button>
        </div>
      }
    >
      <div className="space-y-3.5">
        <p className="text-sm text-muted-foreground">
          {seq === undefined ? (
            <>
              You’ll continue this story{" "}
              <span className="font-medium text-foreground">privately, as yourself</span>. A copy of
              the transcript opens in a new chat — the{" "}
              <span className="font-medium text-foreground">persona and model are yours</span>, not
              the original author’s.
            </>
          ) : (
            <>
              Continue privately from this point, as yourself. Everything{" "}
              <span className="font-medium text-foreground">after</span> the branch point is left
              behind — you write the rest.
            </>
          )}
        </p>

        {/* What you're taking with you (§03): the character card the story was
            written with, and the persona YOU will speak as. */}
        <div className="rounded-md border bg-background p-3">
          <div className="flex items-center gap-2.5">
            <span className="relative flex h-9 w-7 shrink-0 items-center justify-center overflow-hidden rounded-7 border border-border bg-secondary text-[10px] font-semibold text-muted-foreground">
              {characterName.slice(0, 2).toUpperCase()}
              {characterAvatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={avatarSized(characterAvatarUrl, AVATAR_PEEK_WIDTH)}
                  alt=""
                  className="absolute inset-0 h-full w-full object-cover object-top"
                />
              ) : null}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-xs font-semibold">{characterName}</span>
              <span className="text-[10px] text-muted-foreground">
                the version this story was written with
              </span>
            </span>
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t pt-2.5">
            <span className="text-[10.5px] text-muted-foreground">you’ll speak as</span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-[3px] text-[10.5px] font-medium">
              {personaName ?? "yourself"}
            </span>
            {/* DESIGN-DEVIATION (§03 draws a "Change" pill): there is no persona
                switcher outside the chat header, and a link away from this modal
                would drop the fork. The header is one tap after landing. */}
            <span className="text-[10px] text-muted-foreground/70">
              · change it any time in the chat header
            </span>
          </div>
        </div>

        {seq === undefined ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10.5px] text-muted-foreground">branch point:</span>
            <span className="rounded-md border border-border bg-secondary/60 px-2 py-1 text-[10.5px]">
              {`the end · all ${messageCount} ${messageCount === 1 ? "message" : "messages"}`}
            </span>
          </div>
        ) : (
          // §03's one addition for the mid-chat entry: the exact message you
          // branch at, and what gets left behind.
          <div className="space-y-2 rounded-md border border-primary/40 bg-primary/6 p-3">
            <p className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-primary">
              {`branch point · message ${seq}`}
            </p>
            {branchPreview ? (
              <p className="line-clamp-3 text-[11.5px] leading-relaxed text-foreground/85">
                {branchPreview}
              </p>
            ) : null}
            <p className="text-[10px] text-muted-foreground">
              {`↓ ${carried} ${carried === 1 ? "message" : "messages"} carried over${
                dropped > 0
                  ? ` · messages ${carried + 1}–${messageCount} won't be`
                  : ""
              }`}
            </p>
          </div>
        )}

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
