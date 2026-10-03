"use client";

// One Build-sheet section card (design §03) — the generic prose costume used by
// Description / Personality / Story & scenario, and the shared chrome (label
// row, hover ✎/↻/⋯, queued/writing/failed states) the lore and voice cards
// compose. "Read, don't fill": prose until the ✎ tap, editor until blur.

import { useEffect, useRef, useState } from "react";
import { Pencil, RefreshCw, Undo2, MoreHorizontal } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { applyTemplating } from "@/lib/prompts/templating";
import { usdFromMicro } from "@/components/images/price";
import {
  CREATOR_BUILD_HOLD_MICRO,
  CREATOR_STAGE_LABEL,
  type CreatorBuildSection,
  type CreatorChargeState,
} from "@/lib/characters/creator-schema";
import type { SaveOutcome } from "./use-build-sheet";

/** Chars past which landed prose clamps behind "read all · N chars". */
const CLAMP_CHARS = 700;

/** The hi-fi `.ico` treatment — 26px bordered square, 40px on coarse pointers
 *  (≥44px targets rule; the row's gap makes up the difference). */
export const ICO_CLASS =
  "size-[26px] rounded-[7px] border bg-card text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-10";
/** Violet = AI generation, everywhere (colour law). */
export const ICO_VIOLET_CLASS =
  "size-[26px] rounded-[7px] border border-remix/40 bg-remix/10 text-[12px] text-remix hover:bg-remix/20 hover:text-remix pointer-coarse:size-10";

export type SectionPhase = "queued" | "writing" | "done" | "failed";

export function phaseOf(state: string | undefined): SectionPhase {
  if (state === "done") return "done";
  if (state === "failed") return "failed";
  if (state === "running") return "writing";
  return "queued";
}

/** The amber writing shimmer — the repo's `animate-pulse` idiom (recorded
 *  slice-4 deviation from the hi-fi's gradient keyframe). */
export function ShimmerLines() {
  return (
    <div aria-hidden className="flex flex-col gap-2 pt-1">
      <span className="h-2.5 w-[88%] animate-pulse rounded motion-reduce:animate-none bg-muted-foreground/20" />
      <span className="h-2.5 w-2/5 animate-pulse rounded motion-reduce:animate-none bg-muted-foreground/20 [animation-delay:150ms]" />
    </div>
  );
}

/** Label row: uppercase title + state suffix + the hover-revealed controls. */
export function SectionChrome({
  title,
  phase,
  busy,
  canEdit,
  editing = false,
  hasRestore,
  restoreLabel = "restore previous",
  onEdit,
  onReroll,
  onRestore,
}: {
  title: string;
  phase: SectionPhase;
  busy: boolean;
  canEdit: boolean;
  /** The inline editor is open: the controls step aside, and when it closes
   *  focus comes back to ✎ instead of falling to <body>. */
  editing?: boolean;
  hasRestore: boolean;
  restoreLabel?: string;
  onEdit?: () => void;
  onReroll: () => void;
  onRestore: () => void;
}) {
  // Mounted for the whole `done` phase and made INERT (aria-disabled) while a
  // save/reroll runs — never unmounted: "restore" flips `saving` in the same
  // tick Radix hands focus back to ⋯, and an unmounted (or `disabled`) trigger
  // drops that focus on <body> (audit S6/S8 leftover).
  const inert = !canEdit || busy;
  // …but only once they have been usable: during the FIRST build the pipeline
  // holds exclusive write and the honest affordance is no ✎/↻ at all.
  const [armed, setArmed] = useState(false);
  if (!inert && !armed) setArmed(true);
  const showControls = phase === "done" && !editing && armed;
  const act = (fn?: () => void) => (inert ? undefined : fn);
  const controls = useRef<HTMLSpanElement>(null);
  const wasEditing = useRef(editing);
  useEffect(() => {
    const closed = wasEditing.current && !editing;
    wasEditing.current = editing;
    // Only when focus was LOST (Esc, or the editor unmounting under it) — a
    // blur-commit caused by clicking elsewhere keeps the click's focus.
    if (closed && document.activeElement === document.body) {
      controls.current?.querySelector("button")?.focus();
    }
  }, [editing]);
  return (
    <div className="flex min-h-[26px] items-center gap-2">
      <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
        {title}
        {phase === "writing" || busy ? (
          <span className="ml-1.5 normal-case tracking-normal text-warning">· writing…</span>
        ) : null}
      </span>
      {showControls ? (
        <span
          ref={controls}
          className={cn(
            "ml-auto flex items-center gap-1.5 opacity-0 transition-opacity focus-within:opacity-100 has-data-[state=open]:opacity-100",
            inert ? "focus-within:opacity-50" : "group-hover:opacity-100 pointer-coarse:opacity-100",
          )}
        >
          {onEdit ? (
            <IconButton
              aria-label={`Edit ${title}`}
              aria-disabled={inert}
              title="Edit in place"
              className={ICO_CLASS}
              onClick={act(onEdit)}
            >
              <Pencil className="h-3 w-3" />
            </IconButton>
          ) : null}
          <IconButton
            aria-label={`Reroll ${title}`}
            aria-disabled={inert}
            title="Reroll this section only"
            className={ICO_VIOLET_CLASS}
            onClick={act(onReroll)}
          >
            <RefreshCw className="h-3 w-3" />
          </IconButton>
          {hasRestore ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton aria-label={`More for ${title}`} className={ICO_CLASS}>
                  <MoreHorizontal className="h-3 w-3" />
                </IconButton>
              </DropdownMenuTrigger>
              {/* Portalled to <body>, so it re-declares ph-no-capture. */}
              <DropdownMenuContent align="end" className="ph-no-capture min-w-0">
                <DropdownMenuItem className="text-[11.5px]" disabled={inert} onSelect={act(onRestore)}>
                  <Undo2 className="h-3 w-3" /> {restoreLabel}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

/**
 * What a section retry costs, DERIVED from the charge (audit B6) — the ONE
 * sentence every failure surface says. Mirrors `retryBuildSection`: a held or
 * settled build retries free; a null/refunded one re-holds the cap and is
 * charged cost-plus for what lands (never more than the hold).
 */
export function retryCostSentence(charge: CreatorChargeState | null): string {
  return charge === "held" || charge === "settled"
    ? "Retry is free — the build price covers it."
    : `Retry holds up to ${usdFromMicro(CREATOR_BUILD_HOLD_MICRO)} again and charges what the build costs.`;
}

function failureHeadline(section: CreatorBuildSection, error: string | null | undefined): string {
  if (section !== "portrait") return `${CREATOR_STAGE_LABEL[section]} couldn’t be written.`;
  // Platform-failure framing, never a violation (studio-thread.tsx's line).
  if (error === "screen_refused") return "The portrait didn’t come out usable.";
  // A build portrait is platform-paid and skips the tap bucket, so the ONLY
  // `rate_limited` it can get is the refusal-strike pause (generate.ts §2.7).
  // "Didn’t render" + a retry that re-fails in 10 ms hid that for a whole cast.
  if (error === "rate_limited") return "Portraits are paused until tomorrow — too many came out unusable today.";
  return "The portrait didn’t render.";
}

/** The ONE failure block (audit B4): names the section, carries the one-tap
 *  retry, states its cost. Red is the headline only; the way forward is violet
 *  (colour law — red only at destructive moments). */
export function SectionFailed({
  section,
  error,
  charge,
  onRetry,
  busy,
}: {
  section: CreatorBuildSection;
  error?: string | null;
  charge: CreatorChargeState | null;
  onRetry: () => void;
  busy: boolean;
}) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12.5px]">
      <span className="font-medium text-destructive">{failureHeadline(section, error)}</span>
      <button
        type="button"
        disabled={busy}
        onClick={onRetry}
        className="inline-flex items-center gap-1 rounded-md border border-remix/40 bg-remix/10 px-2 py-1 font-medium text-remix hover:bg-remix/20 disabled:opacity-50 pointer-coarse:min-h-11"
      >
        <RefreshCw aria-hidden className={cn("h-3 w-3", busy && "animate-spin")} /> Retry
      </button>
      <span className="basis-full text-[11.5px] text-muted-foreground">{retryCostSentence(charge)}</span>
    </div>
  );
}

/** The card shell: solid when landed, dashed + faded while queued.
 *  `dataSection` tags the element for the panel's newest-landed autoscroll
 *  (queried by attribute — no ref plumbing through three layers). */
export function SectionShell({
  phase,
  children,
  dataSection,
}: {
  phase: SectionPhase;
  children: React.ReactNode;
  dataSection?: string;
}) {
  return (
    <div
      data-build-section={dataSection}
      className={cn(
        "group flex flex-col gap-2 rounded-[11px] border p-3.5",
        phase === "queued" ? "border-dashed opacity-60" : "bg-card",
      )}
    >
      {children}
    </div>
  );
}

/**
 * A prose section (Description / Personality / Story & scenario).
 * ✎ swaps the prose for a textarea; blur commits through the card PUT.
 */
export function BuildSectionCard({
  title,
  promise,
  state,
  text,
  template,
  canEdit,
  charge,
  section,
  busy,
  hasStash,
  notice,
  onCommit,
  onReroll,
  onRetry,
  onRestore,
  dataSection,
}: {
  title: string;
  /** The queued card's one-line plain-language promise (mock copy). */
  promise: string;
  state: string | undefined;
  text: string;
  /** Audit B8: the READ view substitutes {{char}}/{{user}} the way chat does —
   *  display only; ✎ edits (and commits) the stored text untouched. `user` is
   *  the server-resolved name (`resolveUserName`), REQUIRED so no mount can
   *  default one (hygiene rule 3). */
  template: { char: string; user: string };
  canEdit: boolean;
  /** Decides the retry's cost sentence (free vs re-reserves). */
  charge: CreatorChargeState | null;
  section: CreatorBuildSection;
  busy: boolean;
  hasStash: boolean;
  /** Section-scoped refusal (402/429), rendered inside the card. */
  notice?: React.ReactNode;
  onCommit: (text: string) => Promise<SaveOutcome>;
  onReroll: () => void;
  onRetry: () => void;
  onRestore: () => void;
  dataSection?: string;
}) {
  const phase = phaseOf(state);
  const [draft, setDraft] = useState<string | null>(null);
  const [issue, setIssue] = useState<{ reason: string; message: string } | null>(null);
  const committing = useRef(false);

  async function commit() {
    if (draft == null || committing.current) return;
    if (draft === text) {
      setDraft(null);
      setIssue(null);
      return;
    }
    committing.current = true;
    let out: Awaited<ReturnType<typeof onCommit>>;
    try {
      out = await onCommit(draft);
    } finally {
      // A throwing save must not lock every later commit out.
      committing.current = false;
    }
    if (out.ok) {
      setDraft(null);
      setIssue(null);
    } else {
      setIssue(out);
    }
  }

  return (
    <SectionShell phase={phase} dataSection={dataSection}>
      <SectionChrome
        title={title}
        phase={phase}
        busy={busy}
        canEdit={canEdit}
        editing={draft != null}
        hasRestore={hasStash}
        onEdit={() => {
          setDraft(text);
          setIssue(null);
        }}
        onReroll={onReroll}
        onRestore={onRestore}
      />

      {phase === "queued" ? (
        <p className="text-[12px] leading-relaxed text-muted-foreground">{promise}</p>
      ) : phase === "failed" ? (
        <SectionFailed section={section} charge={charge} onRetry={onRetry} busy={busy} />
      ) : draft != null ? (
        <div className="flex flex-col gap-1.5">
          <Textarea
            autoFocus
            value={draft}
            rows={Math.min(16, Math.max(5, Math.ceil(draft.length / 90)))}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => void commit()}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setDraft(null);
                setIssue(null);
              }
            }}
            className="text-[12.5px] leading-relaxed"
            aria-label={`Edit ${title}`}
          />
          {issue ? (
            <p role="alert" className="flex flex-wrap items-center gap-2 text-[11px] text-warning">
              {issue.message}
              {issue.reason === "conflict" ? (
                <button
                  type="button"
                  className="rounded-md border px-2 py-0.5 font-medium hover:bg-accent pointer-coarse:min-h-11"
                  onClick={() => void commit()}
                >
                  save
                </button>
              ) : null}
            </p>
          ) : (
            <p className="font-mono text-[10px] text-muted-foreground">commits when you click away · Esc cancels</p>
          )}
        </div>
      ) : (
        <>
          <ClampedProse
            text={applyTemplating(text, template.char, template.user)}
            length={text.length}
            dimmed={(phase === "writing" || busy) && !!text}
            canExpand={phase === "done"}
          />
          {phase === "writing" || busy ? <ShimmerLines /> : null}
        </>
      )}
      {notice}
    </SectionShell>
  );
}

/** Landed prose, clamped to 6 lines past `CLAMP_CHARS` behind "read all · N
 *  chars" — the ONE clamp every Build-sheet prose card uses (the Voice card
 *  rendered a 1,600-char greeting whole, VT-103). `length` is the STORED
 *  text's, so the count matches what ✎ opens. */
export function ClampedProse({
  text,
  length,
  dimmed = false,
  canExpand,
}: {
  text: string;
  length: number;
  dimmed?: boolean;
  canExpand: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const long = length > CLAMP_CHARS;
  return (
    <>
      <p
        className={cn(
          "whitespace-pre-wrap text-[12.5px] leading-[1.65] text-foreground/85",
          long && !expanded && "line-clamp-6",
          dimmed && "opacity-70",
        )}
      >
        {text}
      </p>
      {long && canExpand ? (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="self-start text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground pointer-coarse:min-h-11"
        >
          {expanded ? "collapse" : `read all · ${length.toLocaleString("en-US")} chars`}
        </button>
      ) : null}
    </>
  );
}
