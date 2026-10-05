"use client";

// The bottom-sheet primitive: Base UI's Drawer (what shadcn's Drawer is built
// on), which supplies the swipe-down-to-dismiss gesture — the sheet follows the
// finger, a flick or a long pull closes it, a body scrolled to its top hands the
// drag over to the sheet — plus the enter/exit transition and the Android back
// button (`close-watcher`).
//
// It is mounted NON-modal on purpose. Escape, the focus trap and the scroll lock
// stay with `lib/hooks/dialog-stack` (CLAUDE.md rule 17: one owner each), so a
// sheet stacks correctly with the dialogs that are not drawers (confirm box,
// lightbox, character overlay). A modal Base UI drawer would run a second trap
// and make everything portalled above it inert. Therefore:
//   - Escape is CANCELLED here; the caller closes through `useDialogChrome` /
//     `useEscapeToClose` (or its own handler) exactly as before;
//   - a backdrop tap is the backdrop's own `onClick`, not Base UI's
//     outside-press (which a non-modal drawer would also fire on focus-out).

import * as React from "react";
import { Drawer as DrawerPrimitive } from "@base-ui/react/drawer";
import { cn } from "@/lib/utils";

function Drawer({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <DrawerPrimitive.Root
      open={open}
      modal={false}
      disablePointerDismissal
      onOpenChange={(next, details) => {
        if (next) return;
        if (details.reason === "escape-key") {
          // Not ours to handle — and let the keydown travel on to dialog-stack's
          // document listener (Base UI otherwise stops it at the popup).
          details.cancel();
          details.allowPropagation();
          return;
        }
        onClose();
      }}
    >
      {children}
    </DrawerPrimitive.Root>
  );
}

const DrawerPortal = DrawerPrimitive.Portal;

/** The dimmed layer. It fades with the drag, and a tap on it closes. */
function DrawerBackdrop({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Backdrop>) {
  return (
    <DrawerPrimitive.Backdrop
      data-slot="drawer-backdrop"
      // A non-modal drawer renders no backdrop unless forced.
      forceRender
      className={cn(
        "fixed inset-0 bg-black/50 opacity-[calc(1-var(--drawer-swipe-progress))] transition-opacity duration-300 data-swiping:duration-0 data-starting-style:opacity-0 data-ending-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

function DrawerViewport({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Viewport>) {
  return (
    <DrawerPrimitive.Viewport
      data-slot="drawer-viewport"
      className={cn("pointer-events-none fixed inset-0 flex items-end justify-center", className)}
      {...props}
    />
  );
}

/** The sheet itself: rises from the bottom edge and follows a downward drag. */
function DrawerPopup({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Popup>) {
  return (
    <DrawerPrimitive.Popup
      data-slot="drawer-popup"
      className={cn(
        "pointer-events-auto w-full touch-auto overscroll-contain outline-hidden [transform:translateY(var(--drawer-swipe-movement-y))] transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] data-swiping:select-none data-swiping:duration-0 data-starting-style:[transform:translateY(100%)] data-ending-style:[transform:translateY(100%)]",
        className,
      )}
      {...props}
    />
  );
}

/** Wrap a sheet's content: a MOUSE drag inside selects text instead of
 *  swiping (touch still swipes). */
const DrawerContent = DrawerPrimitive.Content;

/** The grab bar. Decorative — the whole sheet is the drag target. */
function DrawerHandle({ className }: { className?: string }) {
  return <div aria-hidden className={cn("mx-auto h-1 w-9 shrink-0 rounded-full bg-accent", className)} />;
}

/**
 * The plain action sheet: backdrop + bottom sheet + grab bar. `layerClassName`
 * carries the stacking token (and any breakpoint gate) for both layers.
 */
function BottomSheet({
  open,
  onClose,
  layerClassName = "z-dialog",
  backdropClassName,
  className,
  children,
  ...popupProps
}: {
  open: boolean;
  onClose: () => void;
  layerClassName?: string;
  backdropClassName?: string;
} & React.ComponentProps<typeof DrawerPrimitive.Popup>) {
  return (
    <Drawer open={open} onClose={onClose}>
      <DrawerPortal>
        {/* stopPropagation, here and on the popup: a portal escapes the DOM tree
            but not the React tree, so a click would still bubble to whatever
            rendered the sheet (a message row, a card inside a <Link>). */}
        <DrawerBackdrop
          className={cn(layerClassName, backdropClassName)}
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
        />
        <DrawerViewport className={layerClassName}>
          <DrawerPopup
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            // Never taller than the screen: on a short phone or in landscape
            // the sheet scrolls instead of pushing its top rows off the top.
            className={cn("max-h-[92dvh] overflow-y-auto", className)}
            {...popupProps}
          >
            {children}
          </DrawerPopup>
        </DrawerViewport>
      </DrawerPortal>
    </Drawer>
  );
}

export {
  Drawer,
  DrawerPortal,
  DrawerBackdrop,
  DrawerViewport,
  DrawerPopup,
  DrawerContent,
  DrawerHandle,
  BottomSheet,
};
