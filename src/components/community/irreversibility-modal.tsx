"use client";

// The shared irreversibility-confirm template (community §6, wireframe
// "Community library" §03 / persona wireframe §01): ONE shell, per-type copy —
// preview of what becomes visible, explicit consequences, an agree checkbox
// that gates the CTA, and an options slot (slice 4's anonymous toggle rides
// there). First mount: persona publish (3a); republished by chat (4) and
// character (5) publishing. Never re-implemented per surface.

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { cn } from "@/lib/utils";

export interface Consequence {
  /** A small glyph, e.g. "✕" for a permanence line, "⎘" for versioning. */
  icon: string;
  text: React.ReactNode;
  /**
   * `danger` paints the glyph red — this line is something the user LOSES and
   * can't get back. Everything else is informational and stays neutral, which is
   * what keeps red meaning "severe" rather than "list bullet" (design README
   * §Color semantics: red only at the destructive moment). Default: neutral.
   */
  tone?: "danger";
}

export interface IrreversibilityModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** The exact content going public — avatar + name + description card etc. */
  preview: React.ReactNode;
  previewLabel?: string;
  consequences: Consequence[];
  /** e.g. "I understand publishing is permanent." */
  agreeLabel: string;
  /** Footer-left slot (anonymous toggle in slice 4); optional. */
  options?: React.ReactNode;
  confirmLabel: string;
  busyLabel?: string;
  /** Perform the irreversible action. Throwing keeps the modal open and shows
   *  the message inline (inputs are never lost); resolving is the caller's cue
   *  to move on (it usually closes this modal for a success step). */
  onConfirm: () => void | Promise<void>;
}

export function IrreversibilityModal(props: IrreversibilityModalProps) {
  // Mount-per-open: a fresh open is a fresh decision, so the agree/busy/error
  // state lives in a component that only exists while the dialog is up — no
  // reset effect, nothing stale to carry over.
  return props.open ? <IrreversibilityModalOpen {...props} /> : null;
}

function IrreversibilityModalOpen({
  open,
  onClose,
  title,
  preview,
  previewLabel = "What becomes visible",
  consequences,
  agreeLabel,
  options,
  confirmLabel,
  busyLabel = "Publishing…",
  onConfirm,
}: IrreversibilityModalProps) {
  const [agreed, setAgreed] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        <span className="flex items-center gap-2.5">
          {/* The amber "!" is the family mark: every modal in this template wears
              it, so "this one is permanent" is recognisable before a word is
              read. Amber = irreversibility (--warning), never red — nothing is
              being destroyed yet. */}
          <span
            aria-hidden
            className="flex size-5.5 shrink-0 items-center justify-center rounded-md border border-warning/40 bg-warning/15 text-xs font-semibold text-warning"
          >
            !
          </span>
          {title}
        </span>
      }
      className="sm:max-w-md"
      footer={
        // Mobile stacks full-width with the CTA on top (thumb-side); from sm it
        // is the desktop row. One child of the Modal's footer flex, so the shell
        // needs no variant.
        <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:items-center sm:gap-3">
          {options ? <div className="sm:mr-auto">{options}</div> : null}
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={busy}
            className="w-full sm:w-auto"
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => void confirm()}
            disabled={!agreed || busy}
            // Muted, not just translucent, while the agree box is unchecked:
            // a disabled blue button still reads as "the thing to press".
            className="w-full disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 sm:w-auto"
          >
            {busy ? busyLabel : confirmLabel}
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <section>
          <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/70">
            {previewLabel}
          </p>
          {preview}
        </section>

        <section>
          <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/70">
            Consequences
          </p>
          <ul className="flex flex-col gap-2">
            {consequences.map((c, i) => (
              <li
                key={i}
                className="flex items-start gap-2.5 text-[13px] leading-snug text-foreground/80"
              >
                <span
                  aria-hidden
                  className={cn(
                    "mt-px shrink-0",
                    c.tone === "danger" ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {c.icon}
                </span>
                <span>{c.text}</span>
              </li>
            ))}
          </ul>
        </section>

        {/* Label wraps the control: one hit target, no dead zone. */}
        <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border bg-secondary/60 px-3.5 py-3">
          <input
            type="checkbox"
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
            className="size-4.5 shrink-0 rounded-sm border-input bg-background accent-primary"
          />
          <span className="text-[13px]">{agreeLabel}</span>
        </label>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
