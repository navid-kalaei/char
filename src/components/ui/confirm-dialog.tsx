"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useIsClient } from "usehooks-ts";
import { Button } from "@/components/ui/button";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { cn } from "@/lib/utils";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: React.ReactNode;
  /** Extra content between the description and the action row (e.g. a checkbox). */
  children?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  /** `lg` for dialogs that carry an itemised blast radius (admin moderation's
   *  cascade confirms) — the doc draws those wider than a plain question. */
  size?: "md" | "lg";
  busy?: boolean;
  /** Disables ONLY the confirm button (e.g. an unticked consent box). */
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Lightweight confirmation modal rendered in a portal. Closes on Escape or
 * backdrop click (unless busy). Mirrors the ImageLightbox interaction model so
 * dialogs feel consistent across the app.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  children,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = false,
  size = "md",
  busy = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const mounted = useIsClient();

  // `locked: busy` — a dialog mid-action must not vanish under Escape.
  const cardRef = useDialogChrome<HTMLDivElement>(open, onCancel, { locked: busy });
  const titleId = React.useId();

  // `busy` disables both buttons, and a disabled button drops focus to <body>.
  // When the action fails the dialog stays open with its reason, so put focus
  // back on the confirm button — it is the retry. (On success the caller closes
  // the dialog and useDialogChrome restores focus to the trigger.)
  const confirmRef = React.useRef<HTMLButtonElement>(null);
  const wasBusy = React.useRef(busy);
  React.useEffect(() => {
    if (wasBusy.current && !busy && open) {
      const btn = confirmRef.current;
      if (btn && !btn.closest("[role=dialog]")?.contains(document.activeElement)) btn.focus();
    }
    wasBusy.current = busy;
  }, [busy, open]);

  if (!mounted || !open) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      // Labelled BY the <h2>, never a copy of it (same rule as ui/modal): a
      // title can carry user content, and replay masks text but not attributes.
      aria-labelledby={titleId}
      // stopPropagation: a portal leaves the DOM tree but NOT the React tree, so
      // a backdrop click still bubbles to whatever rendered this. ChatActions
      // mounts it inside a row that is wrapped in a <Link>, where dismissing the
      // dialog would otherwise navigate into the chat.
      onClick={(e) => {
        e.stopPropagation();
        if (!busy) onCancel();
      }}
      className="fixed inset-0 z-dialog flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs animate-in fade-in duration-150"
    >
      <div
        ref={cardRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "w-full rounded-xl border bg-card p-6 shadow-2xl animate-in zoom-in-95 duration-150",
          size === "lg" ? "max-w-lg" : "max-w-md"
        )}
      >
        <h2 id={titleId} className="text-lg font-semibold">
          {title}
        </h2>
        {description ? (
          <div className="mt-2 text-sm text-muted-foreground">{description}</div>
        ) : null}
        {children ? <div className="mt-4">{children}</div> : null}
        {/* pointer-coarse:min-h-11: these are standalone buttons, so on a phone
            they get the full 44px target (they were 40px). Mouse is unchanged. */}
        <div className="mt-6 flex items-center justify-end gap-3">
          <Button type="button" variant="ghost" onClick={onCancel} disabled={busy} className="pointer-coarse:min-h-11">
            {cancelLabel}
          </Button>
          <Button
            ref={confirmRef}
            type="button"
            onClick={onConfirm}
            disabled={busy || confirmDisabled}
            className={cn(
              "pointer-coarse:min-h-11",
              destructive &&
                "bg-destructive text-destructive-foreground hover:bg-destructive/90"
            )}
          >
            {busy ? "Working…" : confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}
