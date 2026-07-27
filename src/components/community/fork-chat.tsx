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

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { GitBranch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { ApiError, apiSend } from "@/lib/api-client";
import { ChatForkedSchema } from "@/lib/community/validators";
import { cn } from "@/lib/utils";

export interface ForkButtonProps {
  /** The source publication's public id. */
  publicId: string;
  /** Frozen 1-based branch point; omit for "fork from the end". */
  seq?: number;
  /** The source's frozen length — names what gets left behind. */
  messageCount: number;
  /** Frozen character name (the fork pins the story's card version, decision 4). */
  characterName: string;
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
        <Button type="button" onClick={onClick} className={props.className}>
          <GitBranch className="mr-1.5 h-4 w-4" aria-hidden />
          Fork &amp; continue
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
            // Quiet by default; revealed on hover of the message group, on focus,
            // and always on a touch device (where there is no hover to reveal it).
            "flex items-center gap-1 rounded-full border border-border bg-secondary/40 px-2 py-1 text-[11px] text-muted-foreground transition-all hover:bg-secondary hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
            "opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:focus-visible:opacity-100",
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
  const title = seq === undefined ? "Continue this story" : "Branch from here";

  // Signed-out: the fork route is withUser, so the way forward is signing in, in
  // place (§8) — never a form that 401s after the user commits to it.
  if (!signedIn) {
    return (
      <Modal open title={title} onClose={onClose} className="sm:max-w-md">
        <p className="text-sm text-muted-foreground">
          <Link
            href={`/login${returnTo ? `?next=${encodeURIComponent(returnTo)}` : ""}`}
            className="font-medium text-foreground underline underline-offset-4"
          >
            Sign in
          </Link>{" "}
          to continue this story. You&rsquo;ll get a private copy of the transcript up to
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
        `/api/community/chats/${encodeURIComponent(publicId)}/fork`,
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
      className="sm:max-w-md"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void start()} disabled={busy}>
            {busy ? "Starting…" : "Start writing →"}
          </Button>
        </>
      }
    >
      <div className="space-y-3.5">
        <p className="text-sm text-muted-foreground">
          {seq === undefined ? (
            <>
              You&rsquo;ll continue this story{" "}
              <span className="font-medium text-foreground">privately, as yourself</span>. A copy of
              the transcript opens in a new chat — the{" "}
              <span className="font-medium text-foreground">persona and model are yours</span>, not
              the original author&rsquo;s.
            </>
          ) : (
            <>
              Continue privately from this point, as yourself. Everything{" "}
              <span className="font-medium text-foreground">after</span> the branch point is left
              behind — you write the rest.
            </>
          )}
        </p>

        <dl className="space-y-2 rounded-lg border bg-muted/30 p-3 text-xs">
          <div className="flex items-baseline gap-2">
            <dt className="w-24 shrink-0 uppercase tracking-wide text-muted-foreground/70">
              character
            </dt>
            <dd className="min-w-0 font-medium">
              {characterName}{" "}
              <span className="font-normal text-muted-foreground/70">
                · the version this story was written with
              </span>
            </dd>
          </div>
          <div className="flex items-baseline gap-2">
            <dt className="w-24 shrink-0 uppercase tracking-wide text-muted-foreground/70">
              you speak as
            </dt>
            <dd className="min-w-0 font-medium">
              {personaName ?? "yourself"}{" "}
              <span className="font-normal text-muted-foreground/70">
                · change it any time in the chat header
              </span>
            </dd>
          </div>
          <div className="flex items-baseline gap-2">
            <dt className="w-24 shrink-0 uppercase tracking-wide text-muted-foreground/70">
              branch point
            </dt>
            <dd className="min-w-0 font-medium">
              {seq === undefined ? (
                <>
                  the end{" "}
                  <span className="font-normal text-muted-foreground/70">
                    · all {messageCount} {messageCount === 1 ? "message" : "messages"} carried over
                  </span>
                </>
              ) : (
                <>
                  message {seq}
                  <span className="block font-normal text-muted-foreground/70">
                    ↓ {carried} {carried === 1 ? "message" : "messages"} carried over
                    {dropped > 0 ? ` · ${dropped} after it won't be` : ""}
                  </span>
                </>
              )}
            </dd>
          </div>
        </dl>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
