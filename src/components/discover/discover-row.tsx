"use client";

import * as React from "react";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { DiscoverCard, type DiscoverCardData } from "./discover-card";
import { useDiscoverFilter } from "./discover-filter-context";

interface DiscoverRowProps {
  title: string;
  /** Optional glyph shown before the title — an emoji string or an icon node. */
  icon?: React.ReactNode;
  items: DiscoverCardData[];
  /** When set, the row gets a "See all →" that filters the catalog to this
   *  tag — the doorway from a capped shelf into the full rabbit hole. */
  exploreTag?: string;
}

// Past this many pixels of pointer travel a press counts as a drag, not a
// click — so grabbing the row to slide it never accidentally opens a card.
const DRAG_THRESHOLD = 6;

// Slack for "is this edge reached?" — absorbs sub-pixel rounding and the
// track's own padding (a shelf rests a few px in from a true 0 scrollLeft).
const EDGE_TOL = 12;

/**
 * A titled, horizontally-scrolling shelf of character cards (Netflix/Spotify
 * style). Horizontal scroll caps page height and signals "there's more
 * sideways," which invites exploration.
 *
 * Sliding is made effortless three ways: large arrow buttons overlaid on the
 * shelf edges (not tucked in a corner), click-and-drag with a mouse, and the
 * native touch/trackpad swipe. The arrows only appear on the side that has more
 * to reveal, so they double as an "is there more?" affordance.
 */
export function DiscoverRow({ title, icon, items, exploreTag }: DiscoverRowProps) {
  const trackRef = React.useRef<HTMLUListElement>(null);
  // Present when this row hydrates inside the DiscoverBrowser — lets "See all"
  // flip the catalog filter instantly instead of a full navigation.
  const filter = useDiscoverFilter();
  // Which edges have hidden content (drives arrow visibility + the fade mask).
  const [atStart, setAtStart] = React.useState(true);
  const [atEnd, setAtEnd] = React.useState(false);

  const updateEdges = React.useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setAtStart(el.scrollLeft <= EDGE_TOL);
    // A row that doesn't overflow (max <= tolerance) counts as "at the end" too,
    // so both arrows hide.
    setAtEnd(el.scrollLeft >= max - EDGE_TOL);
  }, []);

  // Recompute reachable edges on mount and whenever the row can resize (a wrap
  // or a font load changes scrollWidth). ResizeObserver covers layout shifts
  // that a one-shot effect would miss.
  React.useEffect(() => {
    updateEdges();
    const el = trackRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(updateEdges);
    ro.observe(el);
    return () => ro.disconnect();
  }, [updateEdges]);

  const scroll = (dir: 1 | -1) => {
    const el = trackRef.current;
    if (!el) return;
    // Slide by most of the visible width, leaving one card as an anchor so the
    // eye keeps its place across a page.
    el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: "smooth" });
  };

  // --- Click-and-drag to scroll (mouse only; touch/trackpad scroll natively).
  // We track travel so a real drag suppresses the click that would otherwise
  // navigate the card underneath the cursor.
  const drag = React.useRef({ active: false, startX: 0, startScroll: 0, moved: false });

  const onPointerDown = (e: React.PointerEvent<HTMLUListElement>) => {
    if (e.pointerType !== "mouse") return;
    const el = trackRef.current;
    if (!el) return;
    drag.current = {
      active: true,
      startX: e.clientX,
      startScroll: el.scrollLeft,
      moved: false,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLUListElement>) => {
    const d = drag.current;
    const el = trackRef.current;
    if (!d.active || !el) return;
    const dx = e.clientX - d.startX;
    if (!d.moved && Math.abs(dx) < DRAG_THRESHOLD) return;
    if (!d.moved) {
      d.moved = true;
      // Keep receiving move/up even if the cursor outruns the shelf. Guarded:
      // some browsers throw if the pointer is already gone.
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* no-op */
      }
    }
    el.scrollLeft = d.startScroll - dx;
  };

  const endDrag = () => {
    drag.current.active = false;
  };

  // If the press turned into a drag, swallow the click in capture phase so the
  // card link beneath never fires.
  const onClickCapture = (e: React.MouseEvent) => {
    if (drag.current.moved) {
      e.preventDefault();
      e.stopPropagation();
      drag.current.moved = false;
    }
  };

  if (!items.length) return null;

  return (
    <section className="group/row relative space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
          {icon ? (
            <span aria-hidden className="text-base">
              {icon}
            </span>
          ) : null}
          {title}
        </h2>
        {exploreTag && filter ? (
          <button
            type="button"
            onClick={() => filter.toggleTag(exploreTag)}
            className="group/all inline-flex items-center gap-1 text-xs font-medium text-primary transition-colors hover:text-primary/80"
          >
            See all
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover/all:translate-x-0.5" />
          </button>
        ) : null}
      </div>

      {/* The shelf. Arrows sit OUTSIDE the masked/scrolling track so they stay
          crisp and clickable over the faded edge. */}
      <div className="relative">
        <ul
          ref={trackRef}
          onScroll={updateEdges}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onClickCapture={onClickCapture}
          className={cn(
            "-mx-1 flex snap-x gap-4 overflow-x-auto px-1 pb-2",
            "cursor-grab active:cursor-grabbing select-none",
            "[-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
            // Fade only the edge(s) that still have hidden content.
            !atStart && !atEnd && "edge-fade-both",
            atStart && !atEnd && "edge-fade-end",
            !atStart && atEnd && "edge-fade-start"
          )}
        >
          {items.map((item, i) => (
            <li
              key={item.id}
              style={{ animationDelay: `${Math.min(i * 45, 360)}ms` }}
              className="w-44 shrink-0 snap-start sm:w-52 animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500 motion-reduce:animate-none"
            >
              <DiscoverCard {...item} />
            </li>
          ))}
        </ul>

        <EdgeArrow side="left" title={title} hidden={atStart} onClick={() => scroll(-1)} />
        <EdgeArrow side="right" title={title} hidden={atEnd} onClick={() => scroll(1)} />
      </div>
    </section>
  );
}

/** A big, easy-to-hit scroll control overlaid on a shelf edge. Fades in with
 *  the row on hover/focus and disappears entirely once that edge is reached. */
function EdgeArrow({
  side,
  title,
  hidden,
  onClick,
}: {
  side: "left" | "right";
  title: string;
  hidden: boolean;
  onClick: () => void;
}) {
  const Icon = side === "left" ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      aria-label={`Scroll ${title} ${side === "left" ? "left" : "right"}`}
      onClick={onClick}
      tabIndex={hidden ? -1 : 0}
      className={cn(
        "absolute top-1/2 z-10 hidden -translate-y-1/2 items-center justify-center sm:flex",
        "h-11 w-11 rounded-full border border-border bg-background/80 text-foreground shadow-lg backdrop-blur",
        "transition-all duration-200 hover:scale-105 hover:bg-background hover:text-primary",
        "focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        // Sit just inside the shelf edge.
        side === "left" ? "left-1" : "right-1",
        // Visible when this edge has more to show; the row's hover brings it to
        // full strength. Vanishes (and leaves the tab order) at the edge.
        hidden
          ? "pointer-events-none opacity-0"
          : "opacity-80 group-hover/row:opacity-100"
      )}
    >
      <Icon className="h-5 w-5" />
    </button>
  );
}
