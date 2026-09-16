"use client";

// Remixing a public character (community §3.1 H1, character wireframe §01).
//
// The shape is the fork confirm's (4b), for the same reason: what you get is
// PRIVATE and deletable, so it gets a brief confirm — not the IrreversibilityModal
// ritual, which is reserved for what can't be undone. What the copy must say up
// front is the one thing a remixer can't opt out of later: the credit is
// permanent, and it names the version.

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CornerUpRight } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { ApiError, apiSend } from "@/lib/api-client";
import { OwnCharacterRefusalSchema, RemixedSchema } from "@/lib/community/validators";
import { communityCharacterRemixApi } from "@/lib/api-urls";

export interface RemixButtonProps {
  /** The ORIGINAL's catalog public id. */
  publicId: string;
  characterName: string;
  /** The version a remix started now would pin (the current one). */
  currentSeq: number;
  signedIn: boolean;
  /** Where the sign-in prompt returns to (this page). */
  returnTo: string;
}

/** The hero's secondary CTA — quiet by design: it must never compete with
 *  Start chat (wireframe annotation, §01). Violet outline: one hue owns the
 *  remix concept (hi-fi README §Color semantics).
 *  `square` is the sticky bar's form (hi-fi §02): a 44px ↗-only square below
 *  `sm`, where the bar is full-width — and the labelled button from `sm` up,
 *  where the floating pill has room for the word (overlay audit F10). */
export function RemixCta({ square = false, ...props }: RemixButtonProps & { square?: boolean }) {
  const [open, setOpen] = React.useState(false);
  // The icon-only square has no visible word, so it carries a tooltip too.
  const squareName = square ? `Remix ${props.characterName}` : undefined;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => setOpen(true)}
        aria-label={squareName}
        title={squareName}
        className={
          square
            ? "h-11 w-11 shrink-0 border-remix/45 bg-remix/10 px-0 text-remix hover:bg-remix/15 hover:text-remix sm:w-auto sm:px-4"
            : "h-11 border-remix/45 bg-remix/10 text-remix hover:bg-remix/15 hover:text-remix"
        }
      >
        <CornerUpRight className={square ? "h-4 w-4 sm:mr-1.5" : "mr-1.5 h-4 w-4"} aria-hidden />
        {square ? <span className="max-sm:hidden">Remix</span> : "Remix"}
      </Button>
      {/* Mount-per-open: a retry after a failure starts clean. */}
      {open ? <RemixModal {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function RemixModal({
  publicId,
  characterName,
  currentSeq,
  signedIn,
  returnTo,
  onClose,
}: RemixButtonProps & { onClose: () => void }) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // A calm hand-off instead of a copy: "you already have one" (the untouched
  // copy is reused, never minted twice) or "this one is yours" (own_character).
  // Either way the modal says so and offers the one door forward — nothing is
  // auto-navigated out from under the user.
  const [handoff, setHandoff] = React.useState<{
    message: string;
    href: string | null;
    label: string;
  } | null>(null);

  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  // Signed-out: the route is withUser, so the way forward is signing in IN PLACE
  // (§8) — never a form that 401s after the user commits to it.
  if (!signedIn) {
    return (
      <Modal open title={`Remix ${characterName}`} onClose={onClose} className="sm:max-w-md">
        <p className="text-sm text-muted-foreground">
          <Link
            href={`/login?next=${encodeURIComponent(returnTo)}`}
            className="font-medium text-foreground underline underline-offset-4"
          >
            Sign in
          </Link>{" "}
          to make your own version. You’ll get a private, editable copy — the original
          stays exactly as it is.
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
      const res = await apiSend("POST", communityCharacterRemixApi(publicId), undefined, RemixedSchema, {
        signal: ctrl.signal,
      });
      if (res.reused) {
        setBusy(false);
        setHandoff({
          message: `You already have a copy of ${characterName} that you haven’t changed yet — here it is. Make it your own, then publish it whenever you like.`,
          href: res.editUrl,
          label: "Open my copy →",
        });
        return;
      }
      // Straight into the editor — a remix is only worth anything once it
      // diverges. No setBusy(false) on success: the navigation unmounts this,
      // and re-enabling the button first would invite a double remix.
      router.push(res.editUrl);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setBusy(false);
      if (err instanceof ApiError && err.code === "own_character") {
        const body = OwnCharacterRefusalSchema.safeParse(err.body);
        setHandoff({
          message: err.message,
          href: body.success ? body.data.editUrl : null,
          label: "Edit character →",
        });
      } else if (err instanceof ApiError && err.status === 401) {
        setError("Your session expired — sign in again to remix this character.");
      } else if (err instanceof ApiError && err.code === "email_unverified") {
        setError("Verify your email address to remix a character.");
      } else {
        setError(err instanceof Error ? err.message : "Couldn't create your copy. Try again.");
      }
    }
  }

  return (
    <Modal
      open
      title={`Remix ${characterName}`}
      onClose={onClose}
      className="sm:max-w-md"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {handoff?.href ? (
            <Link href={handoff.href} className={buttonVariants()}>
              {handoff.label}
            </Link>
          ) : handoff ? null : (
            <Button type="button" onClick={() => void start()} disabled={busy}>
              {busy ? "Copying…" : "Remix & edit →"}
            </Button>
          )}
        </>
      }
    >
      {handoff ? (
        <p role="status" className="text-sm text-muted-foreground">
          {handoff.message}
        </p>
      ) : (
      <div className="space-y-3.5">
        <p className="text-sm text-muted-foreground">
          You get your own <span className="font-medium text-foreground">private, editable copy</span>{" "}
          of {characterName} — change anything you like. The original is untouched, and later
          updates to it never reach your version.
        </p>
        <ul className="space-y-1.5 rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
          <li>
            <span aria-hidden className="mr-1.5">
              ↗
            </span>
            Copied from <span className="font-medium text-foreground">v{currentSeq}</span> — the
            version showing now.
          </li>
          <li>
            <span aria-hidden className="mr-1.5">
              ✓
            </span>
            If you publish it, it keeps a permanent{" "}
            <span className="font-medium text-foreground">
              “remix of {characterName}”
            </span>{" "}
            credit — and has to be your own version by then: something about the
            character or its portrait changed, not just the name.
          </li>
        </ul>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      )}
    </Modal>
  );
}
