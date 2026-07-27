"use client";

// The shared reaction bar (community §6, library wireframe §02) — first mount:
// the persona page (3b); re-mounted by the published chat, character page and
// image lightbox (slices 4–5). ONE component, N mounts.
//
// Wireframe rules encoded here:
//   • only emoji WITH a count get a pill; the rest live behind the "+" picker,
//     so a fresh page shows one small "+" instead of six empty buttons;
//   • your pill is filled + ringed, and tapping it again removes the reaction;
//   • counts only, never who — this component is never handed an identity to
//     render, because the server never sends one (decision 17).
//
// Failure posture (fragility rule 13): a failed toggle rolls the optimistic
// state back and says so; it never leaves a wrong count on screen and never
// disables the bar. Logged-out (401) and unverified (403) are their OWN states
// with the actual way forward — a sign-in link / a pointer to verification —
// not a generic error.

import * as React from "react";
import Link from "next/link";
import { ApiError, apiSend } from "@/lib/api-client";
import { ReactionStateSchema } from "@/lib/community/validators";
import { REACTION_EMOJI, type ReactionEmoji, type ReactionTargetKind } from "@/lib/community/types";
import { cn } from "@/lib/utils";

export interface ReactionBarProps {
  targetKind: ReactionTargetKind;
  targetId: string;
  counts: Partial<Record<ReactionEmoji, number>>;
  mine: ReactionEmoji[];
  /** Signed-out visitors see live counts and get the sign-in prompt on tap (§8). */
  signedIn: boolean;
  /** Where the sign-in prompt returns to — the current public URL. */
  returnTo?: string;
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

  const pickerRef = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => {
    if (!picking) return;
    const close = (e: MouseEvent) => {
      if (!pickerRef.current?.contains(e.target as Node)) setPicking(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPicking(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [picking]);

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
    setCounts({ ...counts, [emoji]: Math.max(0, (counts[emoji] ?? 0) + (had ? -1 : 1)) });
    setMine(had ? mine.filter((e) => e !== emoji) : [...mine, emoji]);
    setBusy(emoji);
    setPrompt(null);

    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    try {
      const state = await apiSend(
        "POST",
        "/api/community/reactions",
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
      if (err instanceof ApiError && err.status === 401) setPrompt({ kind: "signin" });
      else if (err instanceof ApiError && err.code === "email_unverified") {
        setPrompt({ kind: "message", text: "Verify your email address to react." });
      } else {
        setPrompt({
          kind: "message",
          text: err instanceof Error ? err.message : "Couldn't save your reaction.",
        });
      }
    } finally {
      if (!ctrl.signal.aborted) setBusy(null);
    }
  }

  // Resting state shows only reacted emoji (wireframe: "zero-count ones live
  // behind +"), in the palette's pinned order so the bar never reshuffles.
  const shown = REACTION_EMOJI.filter((e) => (counts[e] ?? 0) > 0);

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="flex flex-wrap items-center gap-1.5">
        {shown.map((emoji) => {
          const isMine = mine.includes(emoji);
          return (
            <button
              key={emoji}
              type="button"
              onClick={() => void toggle(emoji)}
              aria-pressed={isMine}
              aria-label={`${emoji} — ${counts[emoji] ?? 0} reactions${isMine ? ", you reacted" : ""}`}
              className={cn(
                "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-sm transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                isMine
                  ? "border-primary/60 bg-primary/15 font-semibold text-foreground ring-1 ring-primary/40"
                  : "border-border bg-secondary/50 text-muted-foreground hover:bg-secondary",
                busy === emoji && "opacity-60",
              )}
            >
              <span aria-hidden>{emoji}</span>
              <span className="text-xs tabular-nums">{counts[emoji] ?? 0}</span>
            </button>
          );
        })}

        <div ref={pickerRef} className="relative">
          <button
            type="button"
            onClick={() => setPicking((p) => !p)}
            aria-expanded={picking}
            aria-haspopup="menu"
            aria-label="Add a reaction"
            className="flex h-[30px] w-8 items-center justify-center rounded-full border border-border bg-secondary/50 text-sm text-muted-foreground transition-colors hover:bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            +
          </button>
          {picking ? (
            <div
              role="menu"
              className="absolute bottom-full left-0 z-20 mb-2 flex gap-1 rounded-xl border border-border bg-popover p-1.5 shadow-lg"
            >
              {REACTION_EMOJI.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  role="menuitem"
                  onClick={() => void toggle(emoji)}
                  aria-label={`React with ${emoji}`}
                  className={cn(
                    "flex h-8 w-8 items-center justify-center rounded-lg text-lg transition-colors hover:bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                    mine.includes(emoji) && "bg-primary/15 ring-1 ring-primary/40",
                  )}
                >
                  <span aria-hidden>{emoji}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>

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
