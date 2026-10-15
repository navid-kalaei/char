"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { CONSENT_COOKIE } from "@/lib/auth/consent";
import { holdForConsent } from "@/components/moments/moments-store";

// Pages a visitor must be able to read BEFORE consenting: the terms they're
// agreeing to, and the 18+ exit page (which is itself a "you can't be here").
const EXEMPT_PATHS = ["/terms", AGE_RESTRICTED_PATH];

interface ConsentGateProps {
  /** Server-derived: the consent cookie was absent on this request. */
  open: boolean;
  /** Configurable helpline copy (instance settings — jurisdiction-dependent). */
  helplineText: string;
  helplineUrl: string;
  /** Where "Leave" goes. */
  safeExitUrl: string;
}

/**
 * The per-visit 18+ consent modal. Mounted once in the root layout so it covers
 * EVERY route — Discover, /chat (where the footer hides), /start, auth pages —
 * with no route-group gap to fall through.
 *
 * Rendered INLINE (no portal, no mounted-state gate), so when the server says
 * `open` the blocking overlay is part of the first-paint HTML. This is honest
 * consent UX, not a security boundary — the enforced boundary is the 18+
 * account invariant (validateBirthdate + isMinor gates).
 */
export function ConsentGate({ open, helplineText, helplineUrl, safeExitUrl }: ConsentGateProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [accepted, setAccepted] = React.useState(false);

  const show = open && !accepted && !EXEMPT_PATHS.includes(pathname ?? "");

  // Scroll-lock the page behind the overlay (post-hydration; pre-hydration the
  // opaque overlay already covers the content).
  React.useEffect(() => {
    if (!show) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [show]);

  // Nothing in the attention slot shows under the gate; the destructor releases
  // the hold on accept (docs/features/celebrations.md §The attention slot).
  React.useEffect(() => {
    if (!show) return;
    return holdForConsent();
  }, [show]);

  if (!show) return null;

  function accept() {
    const secure = window.location.protocol === "https:" ? "; secure" : "";
    document.cookie = `${CONSENT_COOKIE}=1; path=/; samesite=lax${secure}`;
    setAccepted(true);
    // Re-render server components so the root layout sees the cookie.
    router.refresh();
  }

  function leave() {
    window.location.replace(safeExitUrl);
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="consent-gate-title"
      className="fixed inset-0 z-consent flex items-center justify-center overflow-y-auto bg-background/95 p-4 backdrop-blur-sm"
    >
      <div className="my-auto w-full max-w-lg rounded-xl border bg-card p-6 shadow-2xl">
        <h2 id="consent-gate-title" className="text-xl font-semibold">
          Char is for adults only — 18+
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Before you continue, please confirm the following:
        </p>
        {/* Each item is <strong> + a single <span> so there are no ambient
            sibling text nodes — mixed bare text after an element hydration-
            mismatched in dev (leading-space text node differed server/client). */}
        <ul className="mt-4 space-y-3 text-sm text-muted-foreground">
          <li>
            <strong className="text-foreground">I am 18 or older.</strong>
            <span> This platform is for adults only.</span>
          </li>
          <li>
            <strong className="text-foreground">I am in a good state of mind.</strong>
            <span>
              {" I understand that everything here is AI-generated fiction made for adults, and I'm choosing to engage with it freely."}
            </span>
          </li>
          <li>
            <strong className="text-foreground">I’ll step away if I need to.</strong>
            <span>
              {" If I'm in emotional distress, at risk of harming myself, or not in the right headspace, I will leave the platform."}
            </span>
          </li>
          <li>
            <strong className="text-foreground">If I need help, I’ll reach out.</strong>
            <span> Support is available at </span>
            <a
              href={helplineUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-foreground underline underline-offset-4"
            >
              {helplineText}
            </a>
            <span>. Talking to a real person helps.</span>
          </li>
          <li>
            <strong className="text-foreground">Nothing here is real.</strong>
            <span>
              {" All characters and conversations are AI-generated fiction. They are not real people, can be wrong, and are no substitute for professional advice, therapy, or human relationships."}
            </span>
          </li>
          <li>
            <strong className="text-foreground">I’ll follow the law.</strong>
            <span>
              {" I will comply with the laws of my jurisdiction. Char operates in respect of applicable law — illegal content and conduct are prohibited here."}
            </span>
          </li>
        </ul>
        <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Button type="button" variant="outline" onClick={leave}>
            Leave
          </Button>
          <Button type="button" onClick={accept} autoFocus>
            I’m 18+ — Enter
          </Button>
        </div>
        <p className="mt-4 text-center text-xs text-muted-foreground">
          By entering you agree to the above and to our{" "}
          <Link href="/terms" className="underline underline-offset-4 hover:text-foreground">
            Terms
          </Link>
          .
        </p>
      </div>
    </div>
  );
}
