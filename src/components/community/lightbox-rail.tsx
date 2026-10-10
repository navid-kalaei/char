"use client";

// The lightbox rail's shell — ONE mount wearing two layouts (lightbox hi-fi
// 1b + 2a/2b). From `lg` it is the static 300px desktop rail; below `lg` it is
// the bottom sheet: peek (funnel + reactions, comments hidden) ⇄ dragged up
// (the rail verbatim, comments filling with the composer pinned). The rail
// CONTENT stays server-rendered — this wrapper only owns the sheet position.
//
// Two deliberate simplifications, both inside the mock's two drawn states:
// the sheet snaps between peek/up (drag is a threshold gesture, not a
// finger-following animation), and "up" survives a SWIPE to the neighbour —
// paging is a server navigation, so the rail remounts — and nothing else. It
// used to persist for the whole session (sessionStorage), so a sheet dragged up
// once reopened up on the next image opened from anywhere: a sliver of picture
// over an empty sheet (M-27). Every fresh open is peek, like Photos.
//
// An image with no comments to show (an unpublished one in the private viewer)
// is not expandable: up would only reveal empty space.

import * as React from "react";
import { usePathname } from "next/navigation";
import { LIGHTBOX_ART_TAP, LIGHTBOX_PAGE } from "@/components/community/lightbox-touch";
import { cn } from "@/lib/utils";

type SheetPos = "peek" | "up";
const DRAG_MIN_PX = 40;

/** The position a swipe carries to the page it lands on (module state: it
 *  survives the soft navigation, a reload drops it). Consumed only by the page
 *  the swipe targeted.
 *  ponytail: a swipe whose page never arrives leaves it set, so opening THAT
 *  image fresh later opens up — clear it on other navigations if that bites. */
let carried: { path: string; pos: SheetPos } | null = null;

// Read/write `carried` only through these plain functions, never inline in the
// component: the React Compiler treats a module variable as immutable and
// folded `const c = carried; carried = null; c.pos` into `carried.pos` — null.
function carry(href: string, pos: SheetPos) {
  carried = { path: new URL(href, window.location.href).pathname, pos };
}
function takeCarried(path: string): SheetPos | null {
  if (carried?.path !== path) return null;
  const { pos } = carried;
  carried = null;
  return pos;
}

export function LightboxRail({
  pinned,
  comments,
  expandable = true,
}: {
  /** The funnel header + byline/reactions zones — always visible. */
  pinned: React.ReactNode;
  /** The fill-layout Comments section — hidden in the mobile peek state. */
  comments: React.ReactNode;
  /** False → the phone sheet stays at peek: no handle, no drag, no tap-up. */
  expandable?: boolean;
}) {
  const [pos, setPos] = React.useState<SheetPos>("peek");
  // The RENDERED page's path — `window.location` can still be the old page's
  // when the new one mounts.
  const pathname = usePathname();
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot post-mount read of the swipe's carried position; SSR always renders peek
    if (takeCarried(pathname) === "up" && expandable) setPos("up");
  }, [expandable, pathname]);

  React.useEffect(() => {
    const onPage = (e: Event) => {
      if (!(e instanceof CustomEvent) || typeof e.detail !== "string") return;
      carry(e.detail, pos);
    };
    window.addEventListener(LIGHTBOX_PAGE, onPage);
    return () => window.removeEventListener(LIGHTBOX_PAGE, onPage);
  }, [pos]);

  const move = React.useCallback(
    (p: SheetPos) => {
      if (expandable) setPos(p);
    },
    [expandable],
  );

  // 2b: tapping the art drops the sheet back to peek.
  React.useEffect(() => {
    const onTap = () => move("peek");
    window.addEventListener(LIGHTBOX_ART_TAP, onTap);
    return () => window.removeEventListener(LIGHTBOX_ART_TAP, onTap);
  }, [move]);

  // Threshold drag on the handle + pinned zones only — never on the comments
  // list, whose own scrolling would fight it.
  // Own-DOM only: the reaction picker is a portaled sheet rendered inside the
  // pinned zone, and React bubbles its touches here — a swipe on the sheet
  // used to collapse or expand the rail behind it.
  const dragStartY = React.useRef<number | null>(null);
  function onTouchStart(e: React.TouchEvent) {
    const t = e.touches[0];
    if (t && e.currentTarget.contains(e.target as Node)) dragStartY.current = t.clientY;
  }
  function onTouchEnd(e: React.TouchEvent) {
    const startY = dragStartY.current;
    dragStartY.current = null;
    const t = e.changedTouches[0];
    if (startY === null || !t) return;
    const dy = t.clientY - startY;
    if (dy < -DRAG_MIN_PX) move("up");
    else if (dy > DRAG_MIN_PX) move("peek");
  }

  // Peek: a tap anywhere non-interactive on the sheet expands it (the whole
  // peek is the affordance; ≥44px by construction).
  function onClick(e: React.MouseEvent) {
    if (pos !== "peek") return;
    const t = e.target;
    // Same own-DOM rule as the drag zones: a tap on the portaled picker's
    // text is not a tap on the sheet.
    if (!(t instanceof Node && e.currentTarget.contains(t))) return;
    if (t instanceof Element && t.closest("a,button,input,textarea,[role='menu']")) return;
    move("up");
  }

  return (
    <aside
      onClick={onClick}
      className={cn(
        "flex min-h-0 flex-col",
        // Desktop: the static 300px rail (1b).
        "lg:w-[300px] lg:shrink-0 lg:border-l lg:border-border lg:bg-background",
        // Mobile: the bottom sheet (2a/2b) — card plane, never white (rule 6).
        "max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-30 max-lg:rounded-t-2xl max-lg:border-t max-lg:border-border max-lg:bg-card max-lg:pb-[env(safe-area-inset-bottom)]",
        pos === "up" && "max-lg:h-[72dvh]",
      )}
    >
      {expandable ? (
        <div
          className="flex-none cursor-grab touch-none py-2.5 lg:hidden"
          onClick={() => move(pos === "up" ? "peek" : "up")}
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
          role="button"
          aria-label={pos === "up" ? "Collapse details" : "Expand comments"}
        >
          <span className="mx-auto block h-1 w-9 rounded-full bg-border" />
        </div>
      ) : (
        // No handle on a sheet that doesn't move (a handle promises a drag);
        // the spacer keeps the content where the handle row put it.
        <div aria-hidden className="h-6 flex-none lg:hidden" />
      )}
      <div className="flex flex-none flex-col" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        {pinned}
      </div>
      <div className={cn("flex min-h-0 flex-1 flex-col", pos === "peek" && "max-lg:hidden")}>
        {comments}
      </div>
    </aside>
  );
}
