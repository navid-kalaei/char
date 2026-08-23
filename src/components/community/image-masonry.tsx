"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { ImageTile } from "@/components/community/image-tile";
import type { ReactionBarProps } from "@/components/community/reaction-bar";
import type { GalleryTile } from "@/lib/community/gallery";
import type { ImageOrigin } from "@/lib/community/types";

/**
 * The masonry image grid — `/i` (retention wireframe §1a/§1c) and the
 * image half of `/t/[tag]` (§4a).
 *
 * Masonry via CSS `columns`, which is the whole reason this is a grid and not a
 * `grid`: generated art is portrait, square and landscape at once, and cropping
 * every tile to a square (the 5c character-page gallery's choice, correct there
 * because it is a small shelf) throws away the composition on a page where the
 * art IS the content.
 *
 * "Infinite scroll" is Discover's pattern, not a fetch loop: the whole capped
 * page is server-rendered (crawlable — §8.1) and this component reveals it as
 * the visitor scrolls, then hands over to an explicit button so the footer stays
 * reachable. No cursor endpoint, no new public route, and with JS off the first
 * page still renders.
 *
 * With `quickReact`, tiles mount the live ReactionBar (gallery, 2026-08-20).
 * §2a's concern — a react tap confusable with the navigate tap — is answered
 * structurally in the tile: the art is the link, the bar is a sibling footer.
 * The private ☆ still never appears on a grid; it stays in the lightbox.
 */

const INITIAL = 24;
const STEP = 24;
/** Auto-reveals before the explicit button takes over — Discover's ratio. */
const AUTO_STEPS = 2;

export function ImageMasonry({
  tiles,
  /** Character name per publication id, for the alt text; missing = generic. */
  names,
  origin,
  emptyState,
  quickReact,
}: {
  tiles: GalleryTile[];
  names?: Record<string, string>;
  /** The shelf these tiles ARE (`/i`'s sort, a tag) — threaded to the image
   *  page so its arrows and filmstrip page THIS grid. */
  origin?: ImageOrigin;
  emptyState?: React.ReactNode;
  /** Opt-in per-tile ReactionBar (gallery only) — plain objects, serializable
   *  across the server→client boundary (no Map). */
  quickReact?: {
    /** publicId → reaction state; a missing id means no reactions yet. */
    reactions: Record<
      string,
      { counts: ReactionBarProps["counts"]; mine: ReactionBarProps["mine"] }
    >;
    signedIn: boolean;
    /** The CURRENT gallery URL incl. sort — ReactionBar's sign-in return target. */
    returnTo: string;
  };
}) {
  const sentinelRef = React.useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = React.useState(INITIAL);

  const shown = tiles.slice(0, visible);
  const remaining = tiles.length - shown.length;
  const autoMode = remaining > 0 && visible < INITIAL + AUTO_STEPS * STEP;
  // Read by the observer callback, which can fire after a state update already
  // left auto mode — the ref keeps a stale firing from over-revealing.
  const autoModeRef = React.useRef(autoMode);
  React.useEffect(() => {
    autoModeRef.current = autoMode;
  });

  React.useEffect(() => {
    if (!autoMode) return;
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (autoModeRef.current && entries.some((e) => e.isIntersecting)) {
          setVisible((n) => n + STEP);
        }
      },
      { rootMargin: "600px 0px" },
    );
    io.observe(el);
    // Rule 12: the observer outlives the render that made it unless this runs.
    return () => io.disconnect();
  }, [autoMode]);

  if (tiles.length === 0) return <>{emptyState}</>;

  return (
    <div className="space-y-6">
      <div className="columns-2 gap-3 sm:columns-3 lg:columns-4">
        {shown.map((tile) => (
          <ImageTile
            key={tile.publicId}
            tile={tile}
            name={names?.[tile.characterPublicId]}
            origin={origin}
            quickReact={
              quickReact && {
                // Inline empty state rather than EMPTY_REACTIONS, which lives in
                // the server-only reactions module.
                ...(quickReact.reactions[tile.publicId] ?? { counts: {}, mine: [] }),
                signedIn: quickReact.signedIn,
                returnTo: quickReact.returnTo,
              }
            }
          />
        ))}
      </div>

      {autoMode ? (
        // §1a draws the auto-reveal as a spinner + caption rather than a bare
        // gap, so the page reads "more is coming", not "this is the end".
        <div ref={sentinelRef} className="flex items-center justify-center gap-2 pb-2">
          <span
            aria-hidden
            className="inline-block size-3.5 animate-spin rounded-full border-2 border-border border-t-primary"
          />
          <span className="font-mono text-[10px] text-muted-foreground/70">loading more…</span>
        </div>
      ) : remaining > 0 ? (
        <div className="flex justify-center">
          <Button variant="outline" onClick={() => setVisible((n) => n + STEP)}>
            Show {Math.min(remaining, STEP)} more
            <span className="ml-1.5 text-muted-foreground">({remaining} left)</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
