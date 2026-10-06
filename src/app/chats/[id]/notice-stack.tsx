"use client";

import { Fragment, useState } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The strips above the transcript (audit B1/B2): version, upstream, "Forked
 * from", "Story so far". One chat could stack three of them before its first
 * message, so at most ONE shows: the caller lists them in priority order, the
 * first renders, and the rest fold behind a small "N more" chip in that strip's
 * actions. Expanding shows them below it, so nothing here is ever unreachable —
 * the fork link in particular is the only way back to the story.
 *
 * `render` takes the chip (null when there is nothing folded, or for the folded
 * strips themselves) so each strip decides where it sits.
 */
export interface Notice {
  key: string;
  render: (more: React.ReactNode) => React.ReactNode;
}

export function NoticeStack({ notices }: { notices: Notice[] }) {
  // Expanded FOR a lead strip: dismissing it (a new lead) folds the rest again.
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  const [first, ...rest] = notices;
  if (!first) return null;
  const expanded = expandedFor === first.key;
  const setExpanded = (fn: (v: boolean) => boolean) => setExpandedFor(fn(expanded) ? first.key : null);
  const label = `${rest.length} more ${rest.length === 1 ? "notice" : "notices"}`;
  const more =
    rest.length > 0 ? (
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        aria-label={expanded ? `Hide ${label}` : label}
        title={expanded ? `Hide ${label}` : label}
        className="rounded-full border bg-card px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground transition-colors hover:text-foreground"
      >
        {expanded ? "Hide" : `+${rest.length}`}
        <span className="hidden sm:inline">{expanded ? "" : " more"}</span>
      </button>
    ) : null;
  return (
    <>
      {first.render(more)}
      {expanded ? rest.map((n) => <Fragment key={n.key}>{n.render(null)}</Fragment>) : null}
    </>
  );
}

/**
 * One compact strip: icon · ONE sentence · actions. A single line from sm up
 * (the sentence truncates, its full text in `title`), at most three lines on a
 * phone — where `title` never shows, so the clamp is the only cut the reader
 * gets (two cut a 320px phone's version notice mid-promise).
 */
/**
 * Zen (audit Z3): a strip stays a one-liner but recedes — half opacity, no
 * tint, no border — and returns on hover / focus. Dimmed, never hidden, so a
 * touch screen still reads it. NOT for the error and credit notices: a failed
 * turn or an empty wallet must surface (fragility rule 7).
 */
export const ZEN_DIM_NOTICE =
  "zen:border-transparent zen:bg-transparent zen:opacity-50 zen:transition-opacity zen:hover:opacity-100 zen:focus-within:opacity-100 motion-reduce:transition-none";

export function NoticeStrip({
  icon,
  children,
  title,
  actions,
  className,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  /** The full wording, for the tooltip when the sentence truncates. */
  title?: string;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-2 border-b px-4 py-1.5 text-xs", className, ZEN_DIM_NOTICE)}>
      <span className="shrink-0" aria-hidden>
        {icon}
      </span>
      <p title={title} className="min-w-0 flex-1 text-muted-foreground line-clamp-3 sm:line-clamp-1">
        {children}
      </p>
      {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
    </div>
  );
}

/** The strip's one text action ("Use latest", "Chat with v7 →"). */
export const NOTICE_ACTION =
  "-my-1 flex h-7 items-center rounded-md px-2 font-medium text-primary transition-colors hover:bg-primary/10 disabled:opacity-50 pointer-coarse:h-9";

export function NoticeDismiss({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Dismiss"
      title="Dismiss"
      className="-my-1 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:h-9 pointer-coarse:w-9"
    >
      <X className="h-3.5 w-3.5" aria-hidden />
    </button>
  );
}
