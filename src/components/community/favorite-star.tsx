"use client";

// The private favorite star (community §6, retention wireframe §2a) — mounted on
// the character page, the published-chat page, the image lightbox and the
// /favorites cards. ONE component, N mounts.
//
// The wireframe's whole point is that this must never be confused with the
// public reaction heart, so the two differ on every axis it names:
//
//            heart (ReactionBar)              star (here)
//   shape    round pill                       SQUARE (rounded-md) button
//   fill     filled + ringed when yours       outline; fills only when saved
//   number   always shows a count             NEVER shows a number
//   effect   public, creator is notified      silent — nobody is told
//
// and they are never rendered adjacent in the same cluster (the page puts the
// heart lead-side and the star trailing), so a mis-tap can't turn a private save
// into a public act.
//
// Failure posture (fragility rule 13): a failed toggle rolls the optimistic
// state back and says so, never leaving a wrong state on screen. Logged-out
// (401) is its own state with the way forward. There is deliberately no
// unverified-email branch — favorites are exempt from that gate (§9).

import * as React from "react";
import Link from "next/link";
import { Star } from "lucide-react";
import { ApiError, apiSend } from "@/lib/api-client";
import { FavoriteStateSchema } from "@/lib/community/validators";
import { type FavoriteTargetKind } from "@/lib/community/types";
import { cn, TOUCH_ICON } from "@/lib/utils";
import { COMMUNITY_FAVORITES_API } from "@/lib/api-urls";

export interface FavoriteStarProps {
  targetKind: FavoriteTargetKind;
  targetId: string;
  /** Server-rendered initial state (the viewer's own row, or false logged-out). */
  favorited: boolean;
  signedIn: boolean;
  /** Where the sign-in prompt returns to — the current public URL. */
  returnTo?: string;
  /** `overlay` = the translucent chip that sits on top of an image tile. */
  variant?: "default" | "overlay";
  /** Float the sign-in/error prompt out of flow — for mounts inside a
   *  fixed-height bar where an in-flow prompt would be clipped. `above` for the
   *  desktop stage footer (viewport bottom edge), `below` for the mobile top
   *  scrim. Omit for the normal in-flow prompt. */
  floatPrompt?: "above" | "below";
  /** Told about every committed state change (including a rollback), so a card
   *  can render §2b's "un-starred, undo in place" dimming. Purely visual — the
   *  toggle itself is unchanged. */
  onChange?: (favorited: boolean) => void;
  className?: string;
}

export function FavoriteStar({
  targetKind,
  targetId,
  favorited: initial,
  signedIn,
  returnTo,
  variant = "default",
  floatPrompt,
  onChange,
  className,
}: FavoriteStarProps) {
  const [favorited, setFavoritedState] = React.useState(initial);
  const setFavorited = (next: boolean) => {
    setFavoritedState(next);
    onChange?.(next);
  };
  const [busy, setBusy] = React.useState(false);
  const [prompt, setPrompt] = React.useState<null | { signin: boolean; text: string }>(null);

  // Rule 12: an in-flight toggle must not outlive the component.
  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  async function toggle() {
    if (!signedIn) {
      setPrompt({ signin: true, text: "to save this privately." });
      return;
    }
    if (busy) return;

    const prev = favorited;
    setFavorited(!prev);
    setBusy(true);
    setPrompt(null);

    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    try {
      const state = await apiSend(
        "POST",
        COMMUNITY_FAVORITES_API,
        { targetKind, targetId },
        FavoriteStateSchema,
        { signal: ctrl.signal },
      );
      setFavorited(state.favorited);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setFavorited(prev);
      if (err instanceof ApiError && err.status === 401) {
        setPrompt({ signin: true, text: "to save this privately." });
      } else {
        setPrompt({
          signin: false,
          text: err instanceof Error ? err.message : "Couldn't save that.",
        });
      }
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }

  return (
    <div className={cn("flex flex-col items-end gap-1", floatPrompt && "relative", className)}>
      <button
        type="button"
        onClick={() => void toggle()}
        aria-pressed={favorited}
        // No count in the label either — there is no number to speak (§4).
        aria-label={favorited ? "Saved to your favorites — tap to remove" : "Save to your favorites"}
        title={favorited ? "Saved (private)" : "Save (private)"}
        className={cn(
          // SQUARE, and ≥44px of tap target on coarse pointers (wireframe §2d).
          `inline-flex h-9 w-9 shrink-0 pointer-coarse:h-11 pointer-coarse:w-11 ${TOUCH_ICON} items-center justify-center rounded-lg border transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring`,
          // GOLD (--favorite), the private-favorite semantic — deliberately not
          // the amber that means "irreversible" nor the blue of a public ♥.
          // Saved lights the WHOLE control (hi-fi §2a `star.on`: gold border +
          // 10% gold plane), so a glance across a grid separates saved from not
          // without reading the glyph's fill.
          favorited
            ? "border-favorite/70 bg-favorite/10 text-favorite hover:bg-favorite/15"
            : cn(
                "text-muted-foreground",
                variant === "overlay"
                  ? "border-transparent bg-background/80 backdrop-blur-sm hover:bg-background"
                  : "border-border bg-card hover:bg-secondary",
              ),
          variant === "overlay" && favorited && "backdrop-blur-sm",
          busy && "opacity-60",
        )}
      >
        <Star className="h-4 w-4" strokeWidth={2} fill={favorited ? "currentColor" : "none"} />
      </button>

      {prompt ? (
        <p
          role="status"
          className={cn(
            "text-xs text-muted-foreground",
            floatPrompt &&
              "absolute right-0 z-30 w-max max-w-60 rounded-lg border border-border bg-card px-2.5 py-1.5 shadow-lg",
            floatPrompt === "above" && "bottom-full mb-1.5",
            floatPrompt === "below" && "top-full mt-1.5",
          )}
        >
          {prompt.signin && !signedIn ? (
            <>
              <Link
                href={`/login${returnTo ? `?next=${encodeURIComponent(returnTo)}` : ""}`}
                className="font-medium underline underline-offset-4 hover:text-foreground"
              >
                Sign in
              </Link>{" "}
              {prompt.text}
            </>
          ) : (
            prompt.text
          )}
        </p>
      ) : null}
    </div>
  );
}
