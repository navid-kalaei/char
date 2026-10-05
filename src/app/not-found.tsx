import Link from "next/link";
import { PublicShell } from "@/components/public-shell";

/**
 * THE app-wide 404 — every `notFound()` (a dead character, story, image or
 * profile link, a mistyped path) and every unmatched route lands here. Before
 * this file existed the user got Next's bare unstyled default with no way back.
 *
 * Mounts `PublicShell` because a 404 is logged-out-reachable by definition:
 * signed in that is the full sidebar, logged out the guest one. It carries NO
 * gate on purpose — a stored-minor or not-yet-onboarded account only sees
 * chrome here, and every destination in that chrome gates itself.
 *
 * Renders inside the ROOT layout only (not the `(public)` group), so the
 * character overlay's `@modal` slot is not part of this tree: a bad `/c/…` id
 * opened from Discover paints the skeleton, then this page, never a stuck sheet.
 */
export default function NotFound() {
  return (
    <PublicShell>
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-4 pt-6 sm:pt-10 lg:px-8">
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-14 text-center">
          <span
            aria-hidden
            className="flex h-11 w-11 items-center justify-center rounded-xl border-[1.5px] border-dashed border-border text-lg text-muted-foreground/50"
          >
            ◱
          </span>
          <div className="flex flex-col items-center gap-1">
            <h1 className="text-sm font-semibold text-muted-foreground">Page not found</h1>
            <p className="max-w-xs text-xs leading-relaxed text-muted-foreground/70">
              This page doesn’t exist, or it was removed.
            </p>
          </div>
          <Link
            href="/"
            className="rounded-lg border border-border px-3.5 py-2 text-xs font-medium transition-colors hover:bg-secondary"
          >
            Browse characters →
          </Link>
        </div>
      </main>
    </PublicShell>
  );
}
