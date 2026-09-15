"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { cn } from "@/lib/utils";

/**
 * The shell for a ROUTE rendered as an overlay (Next intercepting route): a
 * public page's body shown over the grid it was opened from. Closing is
 * `router.back()` — the overlay only ever exists on a soft navigation, so there
 * is always a grid behind it to return to; Esc, the backdrop and the ✕ all go
 * the same way. Below `sm` it is the full viewport (a detail page, the native
 * mobile shape); from `sm` up a centered sheet over a dimmed backdrop.
 *
 * The BACKDROP is the scroll container, and the panel carries no transform /
 * filter — the profile's sticky Start-chat bar is `position: fixed` and either
 * would silently re-root it inside the panel.
 *
 * `data-route-modal` is the hook the profile's CTA bar reads to dock to the
 * true bottom (the mobile tab bar behind the overlay no longer matters).
 */
export function RouteModal({ label, children }: { label: string; children: React.ReactNode }) {
  const router = useRouter();
  const close = React.useCallback(() => router.back(), [router]);
  // Escape · body scroll lock · focus in/trapped/restored — see use-dialog-chrome.
  const panelRef = useDialogChrome<HTMLDivElement>(true, close);

  // The overlay is its OWN scroll container, so the browser's hash jump (which
  // scrolls the window) never reaches a `#gallery` deep link — do it by hand,
  // scoped to the overlay so a same-id element on the page behind can't win.
  // Deferred a frame: useDialogChrome focuses the ✕ (top of the panel) in a
  // follow-up render, and that focus scrolls — a same-tick scroll here loses.
  React.useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!id) return;
    const raf = requestAnimationFrame(() => {
      document
        .querySelector(`[data-route-modal] #${CSS.escape(id)}`)
        ?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      data-route-modal
      onClick={close}
      className="fixed inset-0 z-overlay overflow-y-auto bg-black/70 animate-in fade-in duration-150 sm:px-4 sm:py-8"
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="relative min-h-full bg-background sm:mx-auto sm:min-h-0 sm:max-w-4xl sm:rounded-2xl sm:border sm:shadow-2xl sm:shadow-black/60"
      >
        {/* Desktop ✕ — on mobile the profile's own "‹" art control is the close. */}
        <RouteModalClose
          aria-label="Close"
          data-autofocus
          className="absolute right-3 top-3 z-20 hidden h-9 w-9 items-center justify-center rounded-lg border border-border bg-background/80 text-muted-foreground backdrop-blur-sm transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring sm:flex"
        >
          <X className="h-4 w-4" aria-hidden />
        </RouteModalClose>
        {children}
      </div>
    </div>
  );
}

/** A button that closes the enclosing RouteModal (history back). Rendered by
 *  the profile itself where the page variant renders a link home. */
export function RouteModalClose({
  className,
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const router = useRouter();
  return (
    <button type="button" onClick={() => router.back()} className={cn(className)} {...rest}>
      {children}
    </button>
  );
}
