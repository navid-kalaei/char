"use client";

// The lightbox rail's shell — ONE mount wearing two layouts (lightbox hi-fi
// 1b + 2a/2b). From `lg` it is the static 300px desktop rail; below `lg` it is
// the bottom sheet: peek (funnel + reactions, comments hidden) ⇄ dragged up
// (the rail verbatim, comments filling with the composer pinned). The rail
// CONTENT stays server-rendered — this wrapper only owns the sheet position.
//
// Two deliberate simplifications, both inside the mock's two drawn states:
// the sheet snaps between peek/up (drag is a threshold gesture, not a
// finger-following animation), and the position persists across paging via
// sessionStorage — paging is a server navigation, so a remount is the normal
// path, not an edge case.

import * as React from "react";
import { LIGHTBOX_ART_TAP } from "@/components/community/lightbox-touch";
import { cn } from "@/lib/utils";

type SheetPos = "peek" | "up";
const STORAGE_KEY = "char:lightbox-sheet";
const DRAG_MIN_PX = 40;

export function LightboxRail({
  pinned,
  comments,
}: {
  /** The funnel header + byline/reactions zones — always visible. */
  pinned: React.ReactNode;
  /** The fill-layout Comments section — hidden in the mobile peek state. */
  comments: React.ReactNode;
}) {
  // SSR renders peek; the stored position is applied after hydration (a
  // sessionStorage read during render would mismatch the server HTML).
  const [pos, setPos] = React.useState<SheetPos>("peek");
  React.useEffect(() => {
    // Closed-set read (rule 4): anything but the literal "up" means peek.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot post-hydration read; sessionStorage in the initializer would mismatch the server HTML
    if (sessionStorage.getItem(STORAGE_KEY) === "up") setPos("up");
  }, []);

  const move = React.useCallback((p: SheetPos) => {
    setPos(p);
    try {
      sessionStorage.setItem(STORAGE_KEY, p);
    } catch {
      // Storage full/blocked: the sheet still moves, it just won't persist.
    }
  }, []);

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
      <div className="flex flex-none flex-col" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        {pinned}
      </div>
      <div className={cn("flex min-h-0 flex-1 flex-col", pos === "peek" && "max-lg:hidden")}>
        {comments}
      </div>
    </aside>
  );
}
