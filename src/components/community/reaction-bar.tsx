"use client";

// The shared reaction bar (community §6, library wireframe §02, hi-fi Community
// Hi-Fi §02) — mounted by the persona page, the published chat, the character
// page and the image lightbox. ONE component, N mounts.
//
// Wireframe rules encoded here:
//   • only emoji WITH a count get a pill; the rest live behind the "+" picker,
//     so a fresh page shows one small "+" instead of six empty buttons;
//   • your pill is filled + ringed, and tapping it again removes the reaction;
//   • counts only, never who — this component is never handed an identity to
//     render, because the server never sends one (decision 17);
//   • the hue lives on the GLYPH in the picker only ("each glyph keeps one hue");
//     inside a pill the glyph takes the pill's colour, so a "yours" pill reads as
//     one blue object rather than a blue box with a stray coloured mark.
//
// Failure posture (fragility rule 13): a failed toggle rolls the optimistic
// state back and says so; it never leaves a wrong count on screen and never
// disables the bar. Logged-out (401) and unverified (403) are their OWN states
// with the actual way forward — a sign-in link / a pointer to verification —
// not a generic error.

import * as React from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useIsClient } from "usehooks-ts";
import { ApiError, apiSend } from "@/lib/api-client";
import { ReactionStateSchema } from "@/lib/community/validators";
import {
  REACTION_EMOJI,
  type ReactionEmoji,
  type ReactionTargetKind,
} from "@/lib/community/types";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { usePopoverDismiss } from "@/lib/hooks/use-popover-dismiss";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { cn } from "@/lib/utils";
import { COMMUNITY_REACTIONS_API } from "@/lib/api-urls";

/**
 * The closed set's presentation, in ONE place: the word a screen reader (and a
 * tooltip) says, and the glyph's fixed hue as a token class. An exhaustive
 * `Record` over the union — adding a glyph to REACTION_EMOJI without giving it a
 * name and a colour is a compile error, not an unlabelled button.
 *
 * Glyphs + hues are placeholder art per the design ("final art TBD"); the hues
 * are the `--rx-*` tokens in globals.css.
 */
const REACTION_META: Record<ReactionEmoji, { label: string; color: string }> = {
  "♥": { label: "like", color: "text-rx-like" },
  "✧": { label: "kira", color: "text-rx-kira" },
  "★": { label: "fav", color: "text-rx-fav" },
  "✿": { label: "uwu", color: "text-rx-uwu" },
  "♪": { label: "vibe", color: "text-rx-vibe" },
  "☾": { label: "comfy", color: "text-rx-comfy" },
  "✦": { label: "glow", color: "text-rx-glow" },
};

export interface ReactionBarProps {
  targetKind: ReactionTargetKind;
  targetId: string;
  counts: Partial<Record<ReactionEmoji, number>>;
  mine: ReactionEmoji[];
  /** Signed-out visitors see live counts and get the sign-in prompt on tap (§8). */
  signedIn: boolean;
  /** Where the sign-in prompt returns to — the current public URL. */
  returnTo?: string;
  /** Muted micro-copy shown beside the "+" while NO reaction has a count —
   *  for mounts where the bare dashed circle would float in space (the
   *  lightbox rail). Disappears live once any pill exists. */
  emptyHint?: string;
  /** Compact tile mode: exactly these glyphs are ready-to-tap pills; a pill
   *  shows its count only once it has one; the rest stay behind "+". */
  pinned?: readonly ReactionEmoji[];
  className?: string;
}

type Prompt = null | { kind: "signin" } | { kind: "message"; text: string };

export function ReactionBar({
  targetKind,
  targetId,
  counts: initialCounts,
  mine: initialMine,
  signedIn,
  returnTo,
  emptyHint,
  pinned,
  className,
}: ReactionBarProps) {
  const [counts, setCounts] = React.useState(initialCounts);
  const [mine, setMine] = React.useState<ReactionEmoji[]>(initialMine);
  const [picking, setPicking] = React.useState(false);
  const [busy, setBusy] = React.useState<ReactionEmoji | null>(null);
  const [prompt, setPrompt] = React.useState<Prompt>(null);

  // Rule 12: an in-flight toggle must not outlive the component.
  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  const closePicker = React.useCallback(() => setPicking(false), []);
  const pickerRef = usePopoverDismiss<HTMLDivElement>(picking, closePicker);
  // Touch gets the design's bottom sheet, hover-capable pointers the popover —
  // a behavioural difference (a portal vs. an anchored div), so it needs the
  // pointer query, not a CSS variant.
  const coarse = useCoarsePointer();

  async function toggle(emoji: ReactionEmoji) {
    setPicking(false);
    if (!signedIn) {
      setPrompt({ kind: "signin" });
      return;
    }
    if (busy) return;

    // Optimistic: the bar must feel instant. Both halves are restored on failure.
    const had = mine.includes(emoji);
    const prevCounts = counts;
    const prevMine = mine;
    setCounts({
      ...counts,
      [emoji]: Math.max(0, (counts[emoji] ?? 0) + (had ? -1 : 1)),
    });
    setMine(had ? mine.filter((e) => e !== emoji) : [...mine, emoji]);
    setBusy(emoji);
    setPrompt(null);

    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    try {
      const state = await apiSend(
        "POST",
        COMMUNITY_REACTIONS_API,
        { targetKind, targetId, emoji },
        ReactionStateSchema,
        { signal: ctrl.signal },
      );
      // The server's counts are the truth (someone else may have reacted too).
      setCounts(state.counts);
      setMine(state.mine);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setCounts(prevCounts);
      setMine(prevMine);
      if (err instanceof ApiError && err.status === 401)
        setPrompt({ kind: "signin" });
      else if (err instanceof ApiError && err.code === "email_unverified") {
        setPrompt({
          kind: "message",
          text: "Verify your email address to react.",
        });
      } else {
        setPrompt({
          kind: "message",
          text:
            err instanceof Error ? err.message : "Couldn't save your reaction.",
        });
      }
    } finally {
      if (!ctrl.signal.aborted) setBusy(null);
    }
  }

  // Resting state shows only reacted emoji (wireframe: "zero-count ones live
  // behind +"), in the palette's pinned order so the bar never reshuffles.
  // Compact (tile) mode shows ONLY the pinned glyphs so the row has a known
  // width and never crowds the name; a non-pinned reaction is still toggled
  // (and shown as yours) through "+", and counted on the image page.
  const shown = pinned ?? REACTION_EMOJI.filter((e) => (counts[e] ?? 0) > 0);
  const compact = pinned !== undefined;

  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <div className="flex items-center gap-1.5">
        {/* The pills scroll horizontally where width is tight (mobile) and the
            "+" stays pinned outside the scroller, so the way to react never
            scrolls out of reach. `min-w-0` is what lets the row shrink instead
            of pushing "+" off the surface. */}
        <div
          className={cn(
            "flex min-w-0 items-center",
            compact ? "gap-1" : "gap-1.5",
            "overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
            !compact && "pb-0.5",
          )}
        >
          {shown.map((emoji) => {
            const isMine = mine.includes(emoji);
            const meta = REACTION_META[emoji];
            return (
              <button
                key={emoji}
                type="button"
                onClick={() => void toggle(emoji)}
                aria-pressed={isMine}
                aria-label={`${meta.label} — ${counts[emoji] ?? 0} reactions${isMine ? ", you reacted" : ""}`}
                className={cn(
                  "flex shrink-0 items-center gap-1 rounded-full border text-[13px]",
                  compact
                    ? "h-7 min-w-7 justify-center px-1.5 transition-transform hover:scale-110 active:scale-95"
                    : "gap-1.5 px-2.5 py-1",
                  " transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                  isMine
                    ? "border-primary/55 bg-primary/15 font-semibold text-primary"
                    : "border-border bg-card text-foreground/85 hover:bg-secondary",
                  // Signed-out: counts read, pills dim — the tap still lands and
                  // becomes the sign-in prompt (never a disabled dead end).
                  !signedIn && "opacity-60",
                  busy === emoji && "opacity-60",
                )}
              >
                <span
                  aria-hidden
                  className={cn(compact && !isMine && meta.color)}
                >
                  {emoji}
                </span>
                {compact && !(counts[emoji] ?? 0) ? null : (
                  <span className="font-mono text-xs tabular-nums">
                    {counts[emoji] ?? 0}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Nothing left behind "+" once every glyph is already a pill. */}
        {shown.length < REACTION_EMOJI.length ? (
          <div ref={pickerRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setPicking((p) => !p)}
              aria-expanded={picking}
              aria-haspopup="menu"
              aria-label="Add a reaction"
              className={cn(
                // Dashed, quiet: it is an affordance, not one of the counts.
                "flex items-center justify-center rounded-full border border-dashed text-base",
                compact ? "h-7 w-7" : "h-8 w-[34px]",
                " transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                picking
                  ? "border-solid border-primary/55 text-primary"
                  : "border-muted-foreground/30 bg-card text-muted-foreground hover:bg-secondary",
                !signedIn && !picking && "opacity-50",
              )}
            >
              +
            </button>
            {picking && !coarse ? (
              <div
                role="menu"
                className="absolute bottom-full left-0 z-30 mb-2 flex gap-1.5 rounded-xl border border-accent bg-card p-2 text-card-foreground shadow-lg"
              >
                {REACTION_EMOJI.map((emoji) => (
                  <PickerGlyph
                    key={emoji}
                    emoji={emoji}
                    mine={mine.includes(emoji)}
                    onPick={() => void toggle(emoji)}
                    role="menuitem"
                    className="h-8 w-8"
                  />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {emptyHint && shown.length === 0 ? (
          <span className="min-w-0 truncate text-[10px] text-muted-foreground/60">
            {emptyHint}
          </span>
        ) : null}
      </div>

      {picking && coarse ? (
        <PickerSheet
          mine={mine}
          onClose={closePicker}
          onPick={(e) => void toggle(e)}
        />
      ) : null}

      {prompt ? (
        <p role="status" className="text-xs text-muted-foreground">
          {prompt.kind === "signin" ? (
            <>
              <Link
                href={`/login${returnTo ? `?next=${encodeURIComponent(returnTo)}` : ""}`}
                className="font-medium underline underline-offset-4 hover:text-foreground"
              >
                Sign in
              </Link>{" "}
              to react.
            </>
          ) : (
            prompt.text
          )}
        </p>
      ) : null}
    </div>
  );
}

/** One glyph in the picker — the only place the per-glyph hue shows. */
function PickerGlyph({
  emoji,
  mine,
  onPick,
  role,
  className,
}: {
  emoji: ReactionEmoji;
  mine: boolean;
  onPick: () => void;
  /** "menuitem" inside the desktop popover's `role="menu"`; omitted in the
   *  sheet, where the glyphs are plain buttons in a dialog. */
  role?: "menuitem";
  className?: string;
}) {
  const meta = REACTION_META[emoji];
  return (
    <button
      type="button"
      role={role}
      onClick={onPick}
      title={meta.label}
      aria-label={`React with ${meta.label}`}
      className={cn(
        "flex items-center justify-center rounded-lg text-lg transition-colors hover:bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
        meta.color,
        mine && "bg-primary/15 ring-1 ring-primary/40",
        className,
      )}
    >
      <span aria-hidden>{emoji}</span>
    </button>
  );
}

/**
 * The touch picker: the design's bottom sheet with the whole closed set at 44px
 * targets. A portal, because the bar is often inside a scrolled/transformed
 * container where `fixed` would be positioned against the wrong box; Escape,
 * scroll lock and focus come from the shared dialog chrome.
 */
function PickerSheet({
  mine,
  onClose,
  onPick,
}: {
  mine: ReactionEmoji[];
  onClose: () => void;
  onPick: (emoji: ReactionEmoji) => void;
}) {
  const mounted = useIsClient();
  const sheetRef = useDialogChrome<HTMLDivElement>(true, onClose);
  if (!mounted) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="React"
      onClick={onClose}
      className="fixed inset-0 z-dialog flex items-end justify-center bg-black/70 backdrop-blur-xs animate-in fade-in duration-150"
    >
      <div
        ref={sheetRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        // Inline safe-area padding, never a Tailwind arbitrary value: an
        // `env(safe-area-inset-*)` inside an arbitrary class has already once
        // corrupted the whole stylesheet (see ui/modal.tsx).
        style={{ paddingBottom: "max(1.125rem, env(safe-area-inset-bottom))" }}
        className="w-full rounded-t-2xl border border-b-0 border-border bg-card animate-in slide-in-from-bottom duration-150 sm:max-w-sm"
      >
        <div
          aria-hidden
          className="mx-auto mt-2.5 h-1 w-9 rounded-full bg-accent"
        />
        <p className="pb-2.5 pt-1 text-center font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
          React
        </p>
        <div className="flex justify-between gap-1 px-3.5">
          {REACTION_EMOJI.map((emoji) => (
            <PickerGlyph
              key={emoji}
              emoji={emoji}
              mine={mine.includes(emoji)}
              onPick={() => onPick(emoji)}
              // ≥44px touch target (the design's own note on this sheet).
              className="size-11"
            />
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
