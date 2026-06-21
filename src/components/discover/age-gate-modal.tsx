"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";

interface AgeGateModalProps {
  open: boolean;
  /** Visitor confirmed they're an adult — mature content may be shown. */
  onAdult: () => void;
  /** Visitor said they're under 18 — keep everything safe-for-work. */
  onMinor: () => void;
  /** Closed without answering (Escape / backdrop) — defaults to safe-for-work. */
  onDismiss: () => void;
}

/**
 * First-visit age check for logged-out visitors. The answer is recorded in a
 * cookie the server reads to decide whether mature (18+) characters are sent to
 * the browser at all (see page.tsx hideNsfw) — so a "no" actually withholds the
 * content, it isn't just hidden in the UI.
 *
 * Deliberately neutral: the two answers carry equal visual weight and the copy
 * neither rewards nor pressures the "18+" choice. This is a consent check, not a
 * sales pitch — we don't want to nudge a minor into misreporting their age.
 */
export function AgeGateModal({ open, onAdult, onMinor, onDismiss }: AgeGateModalProps) {
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismiss();
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onDismiss]);

  if (!mounted || !open) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Age check"
      onClick={onDismiss}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm animate-in fade-in duration-150"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl border bg-card p-6 shadow-2xl animate-in zoom-in-95 duration-150"
      >
        <h2 className="text-lg font-semibold">A quick age check</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Some characters on Loob are made for adults and include mature (18+) themes.
          Let us know whether you&apos;re 18 or older so we only show what&apos;s
          appropriate for you.
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          These are fictional characters — whatever you explore, please keep it
          mindful, and look after your wellbeing.
        </p>
        <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Button type="button" variant="outline" onClick={onMinor}>
            I&apos;m under 18
          </Button>
          <Button type="button" variant="outline" onClick={onAdult}>
            I&apos;m 18 or older
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}
