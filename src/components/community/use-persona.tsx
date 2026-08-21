"use client";

// "Use this persona" — the persona page's primary CTA (community §3.4, persona
// hi-fi §03). Three states, ONE slot:
//
//   A · never copied      → "Use this persona"  (copies + makes it active)
//   B · already copied    → green "In your personas · Open →" (points at the copy)
//   C · it's yours        → "Edit persona" + the blue THIS IS YOURS chip
//
// The state is SERVER-derived from provenance (`based_on_public_id`), so it is
// correct on first paint and after a refresh — the component only flips it
// forward when a copy actually lands. A second tap can never duplicate: the
// server is idempotent (advisory-locked existence check) AND replies
// `alreadyHad`, so even a double-click race resolves to "open what you have".
//
// The slot renders TWICE: in flow (from `sm` up) and as the mobile sticky bar
// §02/§03 draw pinned to the bottom edge — one component instance, so the two
// can never disagree about which state they're in. Same shape as the character
// page's hero CTAs, and the same docking math (the signed-in mobile shell has
// its own fixed tab bar to sit above).

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ApiError, apiSend } from "@/lib/api-client";
import { PersonaCopiedSchema } from "@/lib/community/validators";
import { cn } from "@/lib/utils";
import { communityPersonaUseApi } from "@/lib/api-urls";

/** §03's one primary button: 14px, roomy, with the blue glow the frames draw. */
const CTA_CLASS =
  "inline-flex min-h-11 w-full items-center justify-center rounded-md bg-primary px-6 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/25 transition-colors hover:bg-primary/90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:bg-muted disabled:text-muted-foreground disabled:shadow-none sm:w-auto";

/** State B's green confirmation box — the whole thing is the link to the copy. */
const IN_ROSTER_CLASS =
  "flex min-h-11 w-full items-center gap-2.5 rounded-md border border-success/40 bg-success/[0.07] px-3 py-2.5 transition-colors hover:bg-success/12 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring sm:w-auto";

export function UsePersonaButton({
  publicId,
  existingPersonaRef,
  signedIn,
  returnTo,
}: {
  publicId: string;
  /** The caller's existing copy of THIS persona, if any (state B). */
  existingPersonaRef: string | null;
  signedIn: boolean;
  returnTo?: string;
}) {
  const router = useRouter();
  const [copiedId, setCopiedId] = React.useState<string | null>(existingPersonaRef);
  const [justCopied, setJustCopied] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = React.useState(false);

  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  async function use() {
    if (!signedIn) {
      setNeedsSignIn(true);
      return;
    }
    setBusy(true);
    setError(null);
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    try {
      const res = await apiSend(
        "POST",
        communityPersonaUseApi(publicId),
        undefined,
        PersonaCopiedSchema,
        { signal: ctrl.signal },
      );
      setCopiedId(res.personaRef);
      setJustCopied(!res.alreadyHad);
      // The roster (and the active-persona chip in chat) render server-side.
      router.refresh();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      if (err instanceof ApiError && err.status === 401) setNeedsSignIn(true);
      else if (err instanceof ApiError && err.code === "email_unverified") {
        setError("Verify your email address to add personas.");
      } else {
        setError(err instanceof Error ? err.message : "Couldn't add that persona.");
      }
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }

  // ── State B: they already have it. The CTA becomes a pointer, never a second
  // copy (§03: "no second copy · Open jumps to it in your roster"). ──
  const slot = copiedId ? (
    <Link href="/personas" className={IN_ROSTER_CLASS}>
      <span
        aria-hidden
        className="flex size-5 shrink-0 items-center justify-center rounded-md bg-success/20 text-[11px] text-success"
      >
        ✓
      </span>
      <span className="text-[13px] font-semibold">In your personas</span>
      <span className="ml-auto pl-2 text-[11.5px] font-semibold text-primary">Open →</span>
    </Link>
  ) : (
    <button type="button" onClick={() => void use()} disabled={busy} className={CTA_CLASS}>
      {busy ? "Adding…" : "Use this persona"}
    </button>
  );

  // §03's toast, rendered in place rather than floating: this app has no toast
  // layer, and an acknowledgement that survives long enough to be read is the
  // choice the report modal already made (step 1 deviation 4). Same content —
  // green ✓, the copy, an Open link.
  const notice = justCopied ? (
    <p
      role="status"
      className="flex items-center gap-2 rounded-md border border-border bg-secondary px-3 py-2 text-xs shadow-lg"
    >
      <span aria-hidden className="text-success">
        ✓
      </span>
      Added to your personas · now active
      <Link
        href="/personas"
        className="ml-auto pl-2 font-medium text-primary underline underline-offset-2"
      >
        Open
      </Link>
    </p>
  ) : null;

  const messages =
    notice || needsSignIn || error ? (
      <>
        {notice}
        {needsSignIn ? (
          <p role="status" className="text-xs text-muted-foreground">
            <Link
              href={`/login${returnTo ? `?next=${encodeURIComponent(returnTo)}` : ""}`}
              className="font-medium underline underline-offset-4 hover:text-foreground"
            >
              Sign in
            </Link>{" "}
            to add this persona to yours.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </>
    ) : null;

  return (
    <>
      {/* In flow from sm up. Below sm §02 puts no CTA in the body at all — it
          lives in the pinned bar, so only the messages render there. */}
      <div className="flex flex-col gap-1.5">
        <div className="hidden sm:block">{slot}</div>
        {messages}
      </div>
      <StickyBar signedIn={signedIn}>{slot}</StickyBar>
    </>
  );
}

/** §03 state C, mounted by the page when the viewer owns the source. Not a copy
 *  action at all — the owner manages the original, and editing re-publishes. */
export function OwnPersonaCta({ editHref, signedIn }: { editHref: string; signedIn: boolean }) {
  const slot = (
    <Link
      href={editHref}
      className="flex min-h-11 w-full items-center gap-2.5 rounded-md border border-border bg-secondary/50 px-3 py-2.5 transition-colors hover:bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring sm:w-auto"
    >
      <span className="text-[13px] font-semibold">Edit persona</span>
      <span className="ml-auto pl-2 rounded-md border border-primary/35 bg-primary/12 px-2 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.04em] text-primary">
        This is yours
      </span>
    </Link>
  );
  return (
    <>
      <div className="hidden sm:block">{slot}</div>
      <StickyBar signedIn={signedIn}>{slot}</StickyBar>
    </>
  );
}

/**
 * §02/§03 mobile: "Use this persona pinned to the bottom so it's always
 * reachable", and §03: "same sticky slot, contents swap". Mobile only — from
 * `sm` up the in-flow slot is the CTA.
 */
function StickyBar({ signedIn, children }: { signedIn: boolean; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "fixed inset-x-0 z-30 flex border-t border-border bg-sidebar/95 px-4 pt-2.5 backdrop-blur sm:hidden",
        // The signed-in mobile shell has its own fixed tab bar (AppNav, max-lg)
        // and that bar already owns the safe-area inset; docked to the true
        // bottom we own it ourselves (inline style — the Turbopack env() trap).
        signedIn ? "bottom-[68px]" : "bottom-0",
      )}
      style={{ paddingBottom: signedIn ? "0.625rem" : "max(0.625rem, env(safe-area-inset-bottom))" }}
    >
      {children}
    </div>
  );
}
