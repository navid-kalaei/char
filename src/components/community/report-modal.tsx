"use client";

// The shared report affordance (community §6, library wireframe §04) — the ⋯
// overflow that sits on every piece of UGC, plus the closed-reason modal behind
// it. First mounts: the persona page and the profile bio (3b); re-mounted by
// chats, characters, images and comments (slices 4–5).
//
// The interaction is deliberately one-way and quiet (wireframe): single-select
// reason, free text ONLY behind "Other", one confirm, then an unobtrusive
// acknowledgement. No thread, no status, nothing about what moderation does
// next — a report is a signal, not a conversation.
//
// The reason list is not written here: it is rendered from REPORT_REASON_LABELS
// over the `ReportReason` union, so the modal, the API and the priority email
// can never disagree about what the reasons are.

import * as React from "react";
import Link from "next/link";
import { MoreHorizontal, Flag } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, apiSend } from "@/lib/api-client";
import { REPORT_NOTE_MAX } from "@/lib/community/validators";
import {
  REPORT_REASONS,
  REPORT_REASON_LABELS,
  type CommunityTargetKind,
  type ReportReason,
} from "@/lib/community/types";
import { cn } from "@/lib/utils";

export interface ReportMenuProps {
  targetKind: CommunityTargetKind;
  targetId: string;
  /** Names the thing in the menu item + modal title ("persona", "bio"). */
  targetLabel: string;
  signedIn: boolean;
  /** Where the sign-in prompt returns to. */
  returnTo?: string;
  className?: string;
}

/**
 * The quiet ⋯ button. Today it carries one item; slice 8's ShareSheet joins it
 * (the wireframe shows Share above Report), which is why this is a menu rather
 * than a bare flag button.
 */
export function ReportMenu({
  targetKind,
  targetId,
  targetLabel,
  signedIn,
  returnTo,
  className,
}: ReportMenuProps) {
  const [open, setOpen] = React.useState(false);
  const [reporting, setReporting] = React.useState(false);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={menuRef} className={cn("relative", className)}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`More options for this ${targetLabel}`}
        className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-secondary/40 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden />
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 z-20 mt-1.5 min-w-44 rounded-xl border border-border bg-popover p-1 shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              // Park focus on the ⋯ button BEFORE the dialog opens: the dialog
              // restores focus to whatever was focused when it opened, and this
              // menu item is about to unmount with the menu — restoring to a
              // detached node drops focus to <body>.
              triggerRef.current?.focus();
              setReporting(true);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-secondary focus-visible:outline-hidden focus-visible:bg-secondary"
          >
            <Flag className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
            Report {targetLabel}
          </button>
        </div>
      ) : null}

      <ReportModal
        open={reporting}
        onClose={() => setReporting(false)}
        targetKind={targetKind}
        targetId={targetId}
        targetLabel={targetLabel}
        signedIn={signedIn}
        returnTo={returnTo}
      />
    </div>
  );
}

export interface ReportModalProps {
  open: boolean;
  onClose: () => void;
  targetKind: CommunityTargetKind;
  targetId: string;
  targetLabel: string;
  signedIn: boolean;
  returnTo?: string;
}

/** The modal itself — exported so a surface with its own trigger (a lightbox
 *  toolbar, a comment row) can mount it without the ⋯. */
export function ReportModal(props: ReportModalProps) {
  // Mount-per-open (same posture as IrreversibilityModal): a fresh open is a
  // fresh report, so there is no stale reason or note to reset.
  return props.open ? <ReportModalOpen {...props} /> : null;
}

function ReportModalOpen({
  open,
  onClose,
  targetKind,
  targetId,
  targetLabel,
  signedIn,
  returnTo,
}: ReportModalProps) {
  const [reason, setReason] = React.useState<ReportReason | null>(null);
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [sent, setSent] = React.useState(false);

  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  async function submit() {
    if (!reason) return;
    setBusy(true);
    setError(null);
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    try {
      await apiSend(
        "POST",
        "/api/community/reports",
        // The note only ever travels with "Other" — the field is the only place
        // free text is offered, so it can't ride along with a preset reason.
        { targetKind, targetId, reason, ...(reason === "other" && note.trim() ? { note: note.trim() } : {}) },
        undefined,
        { signal: ctrl.signal },
      );
      setSent(true);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      if (err instanceof ApiError && err.code === "email_unverified") {
        setError("Verify your email address to report content.");
      } else {
        setError(err instanceof Error ? err.message : "Couldn't file your report. Try again.");
      }
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }

  // Signed-out: the API is withUser, so don't pretend the form works — the way
  // forward is signing in, in place (§8).
  if (!signedIn) {
    return (
      <Modal open={open} title={`Report this ${targetLabel}`} onClose={onClose} className="sm:max-w-md">
        <p className="text-sm text-muted-foreground">
          <Link
            href={`/login${returnTo ? `?next=${encodeURIComponent(returnTo)}` : ""}`}
            className="font-medium text-foreground underline underline-offset-4"
          >
            Sign in
          </Link>{" "}
          to report content. Reports are reviewed by a human — the two most serious
          categories within 24 hours.
        </p>
      </Modal>
    );
  }

  // The wireframe's quiet confirmation. Rendered in place of the form (rather
  // than as a toast) so it survives long enough to be read, and closes on Done.
  if (sent) {
    return (
      <Modal
        open={open}
        title="Report received"
        onClose={onClose}
        className="sm:max-w-md"
        footer={
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        }
      >
        <p className="text-sm text-muted-foreground">
          ✓ Thanks — our team will review this. You won&apos;t hear back on individual
          reports, but every one is read.
        </p>
      </Modal>
    );
  }

  return (
    <Modal
      open={open}
      title={`Report this ${targetLabel}`}
      onClose={onClose}
      className="sm:max-w-md"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={!reason || busy}>
            {busy ? "Sending…" : "Submit report"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <fieldset className="flex flex-col gap-1.5">
          <legend className="sr-only">Reason</legend>
          {REPORT_REASONS.map((r) => (
            <label
              key={r}
              className={cn(
                "flex cursor-pointer items-center gap-3 rounded-lg border px-3.5 py-2.5 text-sm transition-colors",
                reason === r ? "border-primary/60 bg-primary/10" : "border-border hover:bg-secondary/50",
              )}
            >
              <input
                type="radio"
                name="report-reason"
                value={r}
                checked={reason === r}
                onChange={() => setReason(r)}
                disabled={busy}
                className="h-4 w-4 shrink-0 accent-primary"
              />
              <span>{REPORT_REASON_LABELS[r]}</span>
            </label>
          ))}
        </fieldset>

        {/* Free text appears ONLY behind "Other" (wireframe). */}
        {reason === "other" ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="report-note" className="text-xs font-medium text-muted-foreground">
              What&apos;s wrong with it?
            </label>
            <Textarea
              id="report-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={REPORT_NOTE_MAX}
              rows={3}
              disabled={busy}
              placeholder="A sentence is plenty."
            />
          </div>
        ) : null}

        <p className="text-xs leading-relaxed text-muted-foreground/80">
          Underage and non-consensual reports go straight to a human — reviewed
          within 24 hours.
        </p>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
