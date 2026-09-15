"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { X } from "lucide-react";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { isCharacterPage, isPublicGroupPage } from "@/lib/community/urls";
import { cn } from "@/lib/utils";

/**
 * The shell for a ROUTE rendered as an overlay (Next intercepting route): a
 * public page's body shown over the grid it was opened from. Closing is
 * `router.back()` — the overlay only ever exists on a soft navigation, so there
 * is always a grid behind it to return to; Esc, the backdrop and the ✕ all go
 * the same way. Below `sm` it is the full viewport (a detail page, the native
 * mobile shape); from `sm` up a centered sheet over a dimmed backdrop.
 *
 * LEAVING through a link (discover-character-overlay-audit RC1). On a SOFT
 * navigation Next keeps an unmatched parallel slot's previous content
 * (`@modal/default.tsx` only applies on a hard load), so a tag chip used to
 * swap the page underneath and leave the sheet up. Two halves, one per job:
 *  - render: the sheet is shown only while the URL is a character page, so a
 *    stale slot (after a link, or Forward into that entry) renders nothing and
 *    its dialog layer — scroll lock, Escape, Tab — is released;
 *  - history: a plain click on a link to another (public) page REPLACES the
 *    sheet's entry, so Back from the tag page returns to the grid, not to a
 *    sheet. Delegated here, at the one overlay mount, so every link in the body
 *    (chips, tiles, story rows, comment handles, anything added later) is
 *    covered while the same components stay plain links on the page. `/c/…`
 *    (sheet-to-sheet) and links that leave the group are left alone.
 *
 * The BACKDROP is the scroll container; the profile's Start-chat dock is
 * `position: sticky` inside the panel against it (audit F11). The ✕ gets its
 * own row from the profile's overlay padding (F6); below `sm` it is hidden and
 * the profile's "‹" is both the close and the focus landing (F13).
 *
 * `data-route-modal` scopes the hash scroll below (and the browse checks).
 */
export function RouteModal({ label, children }: { label: string; children: React.ReactNode }) {
  const router = useRouter();
  const open = isCharacterPage(usePathname());
  const close = React.useCallback(() => router.back(), [router]);
  // Backdrop close needs the press to START on the backdrop itself (audit N1):
  // Firefox dispatches `click` on the scroller for a scrollbar-track press, and a
  // text selection dragged out of the panel ends in a click on the scroller too.
  const downOnBackdrop = React.useRef(false);
  // Escape · body scroll lock · focus in/trapped/restored — see use-dialog-chrome.
  const panelRef = useDialogChrome<HTMLDivElement>(open, close);

  // The overlay is its OWN scroll container, so the browser's hash jump (which
  // scrolls the window) never reaches a `#gallery` deep link — do it by hand,
  // scoped to the overlay so a same-id element on the page behind can't win.
  // Deferred a frame: useDialogChrome focuses the ✕ / "‹" (top of the panel) in a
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

  // Capture phase: runs before next/link's own onClick, which bails on
  // `defaultPrevented`. React events bubble through portals, so links in a
  // dialog opened from the sheet are judged the same way.
  const onClickCapture = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element).closest?.("a[href]");
    if (!(a instanceof HTMLAnchorElement) || a.hasAttribute("download")) return;
    if (a.target && a.target !== "_self") return;
    const url = new URL(a.href, window.location.href);
    if (url.origin !== window.location.origin) return;
    if (isCharacterPage(url.pathname) || !isPublicGroupPage(url.pathname)) return;
    e.preventDefault();
    router.replace(`${url.pathname}${url.search}${url.hash}`);
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      data-route-modal
      onPointerDown={(e) => {
        const el = e.currentTarget;
        // clientWidth excludes the scrollbar gutter.
        downOnBackdrop.current =
          e.target === el && e.clientX - el.getBoundingClientRect().left < el.clientWidth;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && downOnBackdrop.current) close();
        downOnBackdrop.current = false;
      }}
      onClickCapture={onClickCapture}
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
