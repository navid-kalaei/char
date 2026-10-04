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
//   • the palette is PER TARGET KIND (`reactionsFor`): story messages also offer
//     the negatives (😡 🤬), set apart by a divider in the picker; every other
//     target offers only the general five.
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
  isNegativeReaction,
  reactionsFor,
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
 * tooltip) says. An exhaustive `Record` over the union — adding an emoji to
 * types.ts without naming it here is a compile error, not an unlabelled button.
 * Colour emoji carry their own colour, so there is no per-glyph hue.
 */
const REACTION_META: Record<ReactionEmoji, { label: string }> = {
  "❤️": { label: "love" },
  "😂": { label: "funny" },
  "😮": { label: "wow" },
  "😢": { label: "sad" },
  "😶": { label: "speechless" },
  "😡": { label: "angry" },
  "🤬": { label: "furious" },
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

/** The room the desktop palette keeps from the viewport's edge. */
const MENU_EDGE_GUTTER_PX = 8;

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
  // The popover hangs off "+", which can sit anywhere in a mount's row (after
  // two pills in the 300px image rail, in a grid tile's corner). Anchored
  // left-0 it ran past the viewport's right edge (VT-133), so once it opens it
  // is nudged back inside — every mount, without each one picking a side.
  const menuRef = React.useRef<HTMLDivElement>(null);
  const [menuShift, setMenuShift] = React.useState(0);
  React.useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!picking || !menu) return setMenuShift(0);
    const { left, right } = menu.getBoundingClientRect();
    const over = right - (document.documentElement.clientWidth - MENU_EDGE_GUTTER_PX);
    // Never push the left edge off-screen to save the right one.
    setMenuShift(over > 0 ? -Math.min(over, Math.max(0, left - MENU_EDGE_GUTTER_PX)) : 0);
  }, [picking, coarse]);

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
  const palette = reactionsFor(targetKind);
  const shown = pinned ?? palette.filter((e) => (counts[e] ?? 0) > 0);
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
                title={meta.label}
                className={cn(
                  "flex shrink-0 items-center gap-1 rounded-full border text-sm",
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
                <span aria-hidden>{emoji}</span>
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
        {shown.length < palette.length ? (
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
                ref={menuRef}
                role="menu"
                style={menuShift ? { transform: `translateX(${menuShift}px)` } : undefined}
                className="absolute bottom-full left-0 z-30 mb-2 flex gap-1.5 rounded-xl border border-accent bg-card p-2 text-card-foreground shadow-lg"
              >
                {palette.map((emoji) => (
                  <React.Fragment key={emoji}>
                    {startsNegativeGroup(palette, emoji) ? <GroupDivider /> : null}
                    <PickerGlyph
                      emoji={emoji}
                      mine={mine.includes(emoji)}
                      onPick={() => void toggle(emoji)}
                      role="menuitem"
                      className="h-9 w-9"
                    />
                  </React.Fragment>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {emptyHint && shown.length === 0 ? (
          <span className="min-w-0 truncate text-[10px] text-muted-foreground">
            {emptyHint}
          </span>
        ) : null}
      </div>

      {picking && coarse ? (
        <PickerSheet
          palette={palette}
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

/** True for the first negative in a palette — where the picker draws its
 *  divider, so 😡 🤬 read as their own group rather than more of the same. */
function startsNegativeGroup(palette: readonly ReactionEmoji[], emoji: ReactionEmoji): boolean {
  return isNegativeReaction(emoji) && palette.find(isNegativeReaction) === emoji;
}

function GroupDivider() {
  return <span aria-hidden className="mx-0.5 w-px self-stretch bg-border" />;
}

/** One emoji in the picker. */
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
        "flex items-center justify-center rounded-lg text-xl transition-colors hover:bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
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
  palette,
  mine,
  onClose,
  onPick,
}: {
  palette: readonly ReactionEmoji[];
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
        <div className="flex flex-wrap justify-evenly gap-y-1 px-3.5">
          {palette.map((emoji) => (
            <React.Fragment key={emoji}>
              {startsNegativeGroup(palette, emoji) ? <GroupDivider /> : null}
              <PickerGlyph
                emoji={emoji}
                mine={mine.includes(emoji)}
                onPick={() => onPick(emoji)}
                // ≥44px touch target (the design's own note on this sheet).
                className="size-11"
              />
            </React.Fragment>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
