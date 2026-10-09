"use client";

// The studio pills' popover (character picker, sessions, settings): an
// anchored dropdown under the trigger from `lg`, the app's swipe-to-dismiss
// bottom sheet (`ui/drawer`) below it. The three pills each hand-rolled the
// phone shape — a fixed div with rounded top corners, no grab bar, no swipe,
// no focus trap — so they looked like the sheets M-4 fixed and behaved like
// nothing else (M-22).
//
// Escape / focus / scroll lock follow the two shapes, as the chat's About
// sheet does: the phone sheet is a real modal (`useDialogChrome`); the desktop
// dropdown is a menu and only takes Escape — menus never focus-trap.
// `className` carries the consumer's padding and its `lg:` anchoring.

import * as React from "react";
import { useMediaQuery } from "usehooks-ts";
import { BottomSheet, DrawerHandle } from "@/components/ui/drawer";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { useEscapeToClose } from "@/lib/hooks/use-escape-to-close";
import { cn } from "@/lib/utils";

const DESKTOP_QUERY = "(min-width: 1024px)";

export function PillMenu({
  open,
  onClose,
  label,
  className,
  escapeLocked = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** The phone sheet's accessible name. */
  label: string;
  className?: string;
  /** Escape is someone else's while true (an inline input, a confirm box). */
  escapeLocked?: boolean;
  children: React.ReactNode;
}) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const sheetRef = useDialogChrome<HTMLDivElement>(open && !desktop, onClose, {
    locked: escapeLocked,
  });
  useEscapeToClose(open && desktop && !escapeLocked, onClose);

  if (!open) return null;

  if (desktop) {
    return (
      <>
        <div className="fixed inset-0 z-40" onClick={onClose} aria-hidden />
        <div
          className={cn(
            "absolute top-full z-50 mt-1 rounded-xl border bg-card text-sm shadow-lg",
            className,
          )}
        >
          {children}
        </div>
      </>
    );
  }

  return (
    <BottomSheet
      open
      onClose={onClose}
      ref={sheetRef}
      tabIndex={-1}
      aria-label={label}
      // Focus in/out is useDialogChrome's.
      initialFocus={false}
      finalFocus={false}
      backdropClassName="bg-black/60"
      // The safe-area padding goes LAST so a consumer's `p-*` can't drop it.
      className={cn(
        "rounded-t-2xl border-t bg-card text-sm shadow-xl",
        className,
        "pb-[max(0.5rem,env(safe-area-inset-bottom))]",
      )}
    >
      <DrawerHandle className="mb-1 mt-1 bg-muted" />
      {children}
    </BottomSheet>
  );
}
