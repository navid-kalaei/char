"use client";

// The portal-modal shell, extracted.
//
// This exact recipe — `useIsClient` mount gate, `createPortal` to body, a
// click-to-close backdrop, an Escape handler, and body scroll lock — is currently
// copy-pasted in six components (`confirm-dialog`, `image-lightbox`,
// `model-picker-dialog`, `discord-invite-modal`, `discover/character-peek`,
// `chat/character-details`). Three of them say so in a comment. None of them
// restores focus to the trigger on close.
//
// New overlays build on this instead of making a seventh copy. Migrating the
// existing six is deliberately out of scope, but this is the one place a focus
// trap would be added — today it does the cheap half (focus restore) that the
// copies all miss.
//
// Responsive shape follows `model-picker-dialog`: a full-height sheet on mobile,
// a centered card from `sm` up.

import * as React from "react";
import { createPortal } from "react-dom";
import { useIsClient } from "usehooks-ts";
import { X } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";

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
  // Restore focus to whatever opened the dialog — otherwise closing drops focus to
  // <body> and a keyboard user restarts from the top of the page.
  const restoreRef = React.useRef<HTMLElement | null>(null);

  React.useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      restoreRef.current?.focus?.();
    };
  }, [open, onClose]);

  if (!mounted || !open) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={typeof title === "string" ? title : undefined}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/70 backdrop-blur-xs animate-in fade-in duration-150 sm:items-start sm:p-4 sm:pt-[8vh]"
    >
      <div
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
          // Mobile: a full-height sheet whose body scrolls. From sm: a centered,
          // height-capped card.
          "h-dvh zoom-in-95",
          "sm:h-auto sm:max-h-[82vh] sm:rounded-xl",
          className ?? "sm:max-w-xl",
        )}
      >
        <div
          style={{ paddingTop: "max(1rem, env(safe-area-inset-top))" }}
          className="flex items-center gap-3 border-b px-5 py-4"
        >
          <h2 className="min-w-0 flex-1 text-base font-semibold">{title}</h2>
          {headerExtra}
          <IconButton variant="muted" aria-label="Close" onClick={onClose}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer ? (
          <div className="flex items-center justify-end gap-3 border-t px-5 py-3">{footer}</div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
