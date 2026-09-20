"use client";

// The portal-modal SHELL: header row · scrollable body · footer, as a bottom sheet
// on mobile and a centered card from `sm` up. Use it for anything that wants that
// standard chrome.
//
// The mobile shape is a BOTTOM SHEET — rising from the bottom edge, capped at 92%
// of the viewport, rounded top corners, grab handle — because seven of the nine
// hi-fi design docs draw every mobile dialog that way (`border-radius:20px 20px 0
// 0` + "rises from bottom"). It used to be a forced full-height `h-dvh` sheet;
// that made a three-line confirm cover the entire phone screen and hid how much
// content there actually was.
//
// The BEHAVIOUR — Escape, scroll lock, focus in/trapped/restored — is not here;
// it lives in `useDialogChrome` and is shared with the dialogs whose markup
// genuinely differs (the lightbox, the confirm box, the character drawer). That
// split is the point: this file used to say the recipe was copy-pasted into six
// components and that migrating them was out of scope. It stayed out of scope
// because they differ in shape, not in behaviour — so the behaviour moved to a
// hook they could all adopt, and the copies are gone.

import * as React from "react";
import { createPortal } from "react-dom";
import { useIsClient } from "usehooks-ts";
import { X } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { cn } from "@/lib/utils";

/** The one style for a search box that leads a Modal body (auto-focused). */
export const MODAL_SEARCH =
  "min-h-10 w-full rounded-md border bg-background px-3 text-sm placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";

export function Modal({
  open,
  title,
  /** Right-aligned extras in the header row, before the close button. */
  headerExtra,
  onClose,
  children,
  footer,
  className,
}: {
  open: boolean;
  title: React.ReactNode;
  headerExtra?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** Width override for the content card. */
  className?: string;
}) {
  const mounted = useIsClient();
  // Escape · scroll lock · focus in/trapped/restored — see use-dialog-chrome.
  const cardRef = useDialogChrome<HTMLDivElement>(open, onClose);
  const titleId = React.useId();

  if (!mounted || !open) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      // Labelled BY the <h2>, never a copy of it: a title can carry user content
      // ("Remix <name>"), and replay masks text but not attributes.
      aria-labelledby={titleId}
      // stopPropagation: a portal escapes the DOM tree but not the React tree, so
      // a backdrop click still bubbles to the component that rendered this. Any
      // mount inside a <Link> or clickable card would navigate on dismiss.
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      className="fixed inset-0 z-dialog flex items-end justify-center bg-black/70 backdrop-blur-xs animate-in fade-in duration-150 sm:items-start sm:p-4 sm:pt-[8vh]"
    >
      <div
        ref={cardRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        // The safe-area insets are inline `style`, NOT Tailwind arbitrary values:
        // `pb-[max(0.5rem,env(safe-area-inset-bottom))]` made Tailwind emit a
        // corrupted rule (`env(safe-area-j\13-bottom)`), which fails to parse and
        // takes down the WHOLE stylesheet — every page 500s, not just this one.
        // env() resolves to 0 off-device, so applying it at all widths is a no-op
        // on desktop and needs no responsive variant.
        style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}
        className={cn(
          "flex w-full flex-col border bg-card shadow-2xl animate-in duration-150",
          // Mobile: a bottom sheet, content-height up to 92dvh, whose body scrolls.
          // From sm: a centered, height-capped card.
          "max-h-[92dvh] rounded-t-20 border-b-0 max-sm:slide-in-from-bottom",
          "sm:max-h-[82vh] sm:rounded-xl sm:border-b sm:zoom-in-95",
          className ?? "sm:max-w-xl",
        )}
      >
        {/* Grab handle — the affordance every mobile frame in the design pack
            shows. Decorative: the sheet is dismissed by the ✕, Escape or a
            backdrop tap, so it is hidden from assistive tech rather than being a
            control that does nothing. */}
        <div aria-hidden className="mx-auto mt-2.5 h-1 w-9 shrink-0 rounded-full bg-accent sm:hidden" />
        <div className="flex items-center gap-3 border-b px-5 py-4">
          <h2 id={titleId} className="min-w-0 flex-1 text-base font-semibold">{title}</h2>
          {headerExtra}
          <IconButton variant="muted" aria-label="Close" onClick={onClose}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer ? (
          <div data-modal-footer className="flex items-center justify-end gap-3 border-t px-5 py-3">{footer}</div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
