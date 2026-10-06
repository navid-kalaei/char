"use client";

// The portal-modal SHELL: header row · scrollable body · footer, as a bottom sheet
// on mobile and a centered card from `sm` up. Use it for anything that wants that
// standard chrome.
//
// The mobile shape is a BOTTOM SHEET — rising from the bottom edge, capped at 92%
// of the viewport, rounded top corners, grab handle, swipe down to dismiss
// (`ui/drawer`, Base UI's Drawer) — because seven of the nine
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
import { useIsClient, useMediaQuery } from "usehooks-ts";
import { X } from "lucide-react";
import {
  Drawer,
  DrawerBackdrop,
  DrawerHandle,
  DrawerPopup,
  DrawerPortal,
  DrawerViewport,
} from "@/components/ui/drawer";
import { IconButton } from "@/components/ui/icon-button";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { cn } from "@/lib/utils";

/** The one style for a search box that leads a Modal body (auto-focused). */
export const MODAL_SEARCH =
  "min-h-10 w-full rounded-md border bg-background px-3 text-base sm:text-sm placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";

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
  // The swipe-to-dismiss gesture belongs to the phone's bottom sheet only; from
  // `sm` up this is a centered card, which must not slide away under a drag.
  const isCard = useMediaQuery("(min-width: 640px)");

  return (
    <Drawer open={mounted && open} onClose={onClose}>
      <DrawerPortal>
        {/* stopPropagation, here and on the card: a portal escapes the DOM tree
            but not the React tree, so a backdrop click still bubbles to the
            component that rendered this. Any mount inside a <Link> or clickable
            card would navigate on dismiss. */}
        <DrawerBackdrop
          className="z-dialog bg-black/70 backdrop-blur-xs"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
        />
        <DrawerViewport className="z-dialog sm:items-start sm:p-4 sm:pt-[8vh]">
          <DrawerPopup
            ref={cardRef}
            role="dialog"
            aria-modal="true"
            // Labelled BY the <h2>, never a copy of it: a title can carry user
            // content ("Remix <name>"), and replay masks text but not attributes.
            aria-labelledby={titleId}
            tabIndex={-1}
            // Focus in/out is useDialogChrome's (it honours [data-autofocus]).
            initialFocus={false}
            finalFocus={false}
            onClick={(e) => e.stopPropagation()}
            // The safe-area insets are inline `style`, NOT Tailwind arbitrary values:
            // `pb-[max(0.5rem,env(safe-area-inset-bottom))]` made Tailwind emit a
            // corrupted rule (`env(safe-area-j\13-bottom)`), which fails to parse and
            // takes down the WHOLE stylesheet — every page 500s, not just this one.
            // env() resolves to 0 off-device, so applying it at all widths is a no-op
            // on desktop and needs no responsive variant.
            style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}
            className={cn(
              "flex flex-col border bg-card shadow-2xl",
              // Mobile: a bottom sheet, content-height up to 92dvh, whose body scrolls.
              // From sm: a centered, height-capped card that fades instead of sliding.
              "max-h-[92dvh] rounded-t-20 border-b-0",
              "sm:max-h-[82vh] sm:rounded-xl sm:border-b sm:transition-opacity sm:duration-150 sm:[transform:none] sm:data-starting-style:[transform:none] sm:data-starting-style:opacity-0 sm:data-ending-style:[transform:none] sm:data-ending-style:opacity-0",
              className ?? "sm:max-w-xl",
            )}
          >
            {/* `contents`: no box of its own — it only carries the swipe opt-out. */}
            <div className="contents" data-base-ui-swipe-ignore={isCard ? "" : undefined}>
              {/* Grab handle — the affordance every mobile frame in the design pack
                  shows; the sheet follows a downward drag and closes on release. */}
              <DrawerHandle className="mt-2.5 sm:hidden" />
              <div className="flex items-center gap-3 border-b px-5 py-4">
                <h2 id={titleId} className="min-w-0 flex-1 text-base font-semibold">{title}</h2>
                {headerExtra}
                <IconButton variant="muted" aria-label="Close" onClick={onClose}>
                  <X className="h-4 w-4" />
                </IconButton>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>
              {footer ? (
                <div data-modal-footer className="flex items-center justify-end gap-3 border-t px-5 py-3">{footer}</div>
              ) : null}
            </div>
          </DrawerPopup>
        </DrawerViewport>
      </DrawerPortal>
    </Drawer>
  );
}
