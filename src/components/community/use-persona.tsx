"use client";

// "Use this persona" — the persona page's primary CTA (community §3.4, persona
// wireframe §03). Three states, one slot:
//
//   A · never copied      → "Use this persona"  (copies + makes it active)
//   B · already copied    → "In your personas · Open"  (points at the copy)
//   C · it's yours        → rendered by the page instead (Edit persona)
//
// The state is SERVER-derived from provenance (`based_on_public_id`), so it is
// correct on first paint and after a refresh — the component only flips it
// forward when a copy actually lands. A second tap can never duplicate: the
// server is idempotent (advisory-locked existence check) AND replies
// `alreadyHad`, so even a double-click race resolves to "open what you have".

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ApiError, apiSend } from "@/lib/api-client";
import { PersonaCopiedSchema } from "@/lib/community/validators";

export function UsePersonaButton({
  publicId,
  existingPersonaId,
  signedIn,
  returnTo,
}: {
  publicId: string;
  /** The caller's existing copy of THIS persona, if any (state B). */
  existingPersonaId: string | null;
  signedIn: boolean;
  returnTo?: string;
}) {
  const router = useRouter();
  const [copiedId, setCopiedId] = React.useState<string | null>(existingPersonaId);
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
        "/api/community/personas/use",
        { publicId },
        PersonaCopiedSchema,
        { signal: ctrl.signal },
      );
      setCopiedId(res.personaId);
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
  // copy (wireframe: "no second copy · Open jumps to it in your roster"). ──
  if (copiedId) {
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="flex items-center gap-2 rounded-lg border border-border bg-secondary/50 px-3.5 py-2 text-sm text-muted-foreground">
            <span aria-hidden className="text-emerald-500">
              ✓
            </span>
            In your personas
          </span>
          <Link href="/personas">
            <Button variant="outline" size="sm">
              Open →
            </Button>
          </Link>
        </div>
        {justCopied ? (
          <p role="status" className="text-xs text-muted-foreground">
            Added to your personas · now active.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Button type="button" onClick={() => void use()} disabled={busy}>
        {busy ? "Adding…" : "Use this persona"}
      </Button>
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
    </div>
  );
}
