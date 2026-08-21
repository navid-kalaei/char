"use client";

// The Discover card's right-click / long-press menu (3a + 5a).
//
// The card itself carries three facts and two actions; everything else — the
// character page, the gallery, generation, the creator, the private save —
// lives exactly one level deep, HERE, and identically everywhere the card
// appears. Order is the frames' order and "View character" sits directly under
// "Start chat" (5a).
//
// It is a menu, not a dialog: esc and any outside pointer close it, arrow keys
// walk it, and it flips away from the viewport edges instead of opening
// off-screen.

import * as React from "react";
import Link from "next/link";
import { apiSend } from "@/lib/api-client";
import { FavoriteStateSchema } from "@/lib/community/validators";
import { cn } from "@/lib/utils";
import { COMMUNITY_FAVORITES_API } from "@/lib/api-urls";

/** Long-press duration before the menu opens on touch. */
const LONG_PRESS_MS = 500;
/** A finger that travels this far was scrolling, not pressing. */
const LONG_PRESS_SLOP_PX = 10;

export interface MenuState {
  x: number;
  y: number;
}

/** Wires a card up to open the menu on right-click or long-press. */
export function useCardContextMenu(): {
  state: MenuState | null;
  close: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onTouchStart: (e: React.TouchEvent) => void;
  onTouchMove: (e: React.TouchEvent) => void;
  onTouchEnd: () => void;
} {
  const [state, setState] = React.useState<MenuState | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = React.useRef<{ x: number; y: number } | null>(null);

  const cancel = React.useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  // Rule 12: a pending long-press timer must not outlive the card.
  React.useEffect(() => cancel, [cancel]);

  return {
    state,
    close: () => setState(null),
    onContextMenu: (e) => {
      e.preventDefault();
      setState({ x: e.clientX, y: e.clientY });
    },
    onTouchStart: (e) => {
      const t = e.touches[0];
      if (!t) return;
      origin.current = { x: t.clientX, y: t.clientY };
      cancel();
      timer.current = setTimeout(() => setState({ x: t.clientX, y: t.clientY }), LONG_PRESS_MS);
    },
    onTouchMove: (e) => {
      const t = e.touches[0];
      const from = origin.current;
      if (!t || !from) return;
      if (
        Math.abs(t.clientX - from.x) > LONG_PRESS_SLOP_PX ||
        Math.abs(t.clientY - from.y) > LONG_PRESS_SLOP_PX
      ) {
        cancel();
      }
    },
    onTouchEnd: cancel,
  };
}

const ROW =
  "flex w-full items-center gap-2 rounded-sm px-[11px] py-2 text-left text-xs transition-colors hover:bg-secondary focus-visible:bg-secondary focus-visible:outline-hidden pointer-coarse:min-h-11";

export function CardContextMenu({
  state,
  onClose,
  name,
  targetId,
  chatHref,
  characterHref,
  generateHref,
  galleryCount,
  onViewGallery,
  creatorHref,
  favorited: initialFavorited,
}: {
  state: MenuState | null;
  onClose: () => void;
  name: string;
  /** The catalog public id — the favorite target. */
  targetId: string;
  chatHref: string;
  characterHref: string;
  generateHref: string;
  galleryCount: number;
  onViewGallery: () => void;
  /** Null when the creator has no profile to land on (legacy/deleted/anon). */
  creatorHref: string | null;
  favorited: boolean;
}) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const [favorited, setFavorited] = React.useState(initialFavorited);
  const [saveError, setSaveError] = React.useState(false);

  // Esc closes; any outside pointer closes; a scroll closes (the anchor moved).
  React.useEffect(() => {
    if (!state) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("scroll", onClose, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("scroll", onClose, true);
    };
  }, [state, onClose]);

  // Focus the first item so the whole menu is keyboard-reachable from the
  // moment it opens (Shift+F10 / the context-menu key both land here).
  React.useEffect(() => {
    if (state) ref.current?.querySelector<HTMLElement>("[data-menu-item]")?.focus();
  }, [state]);

  const toggleSave = async () => {
    const next = !favorited;
    setFavorited(next); // optimistic
    setSaveError(false);
    try {
      const r = await apiSend(
        "POST",
        COMMUNITY_FAVORITES_API,
        { targetKind: "character", targetId },
        FavoriteStateSchema,
      );
      setFavorited(r.favorited);
    } catch {
      // Rule 13: a failed toggle rolls back and SAYS so — never a wrong state
      // left sitting on screen.
      setFavorited(!next);
      setSaveError(true);
    }
  };

  if (!state) return null;

  // Arrow keys walk the items; flipping happens in CSS-free math so the menu
  // never opens past the viewport edge.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("[data-menu-item]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowDown" ? at + 1 : at - 1;
    items[(next + items.length) % items.length]?.focus();
  };

  const MENU_W = 200;
  const MENU_H = 260;
  const left =
    typeof window !== "undefined" ? Math.min(state.x, window.innerWidth - MENU_W - 8) : state.x;
  const top =
    typeof window !== "undefined" ? Math.min(state.y, window.innerHeight - MENU_H - 8) : state.y;

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={`${name} — actions`}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: Math.max(8, left), top: Math.max(8, top), width: MENU_W }}
      className="fixed z-50 flex flex-col rounded-11 border bg-card p-[5px] text-foreground shadow-2xl shadow-black/50"
    >
      <Link href={chatHref} role="menuitem" data-menu-item className={cn(ROW, "font-semibold")} onClick={onClose}>
        Start chat
      </Link>
      <Link href={characterHref} role="menuitem" data-menu-item className={ROW} onClick={onClose}>
        View character
      </Link>
      <button
        type="button"
        role="menuitem"
        data-menu-item
        disabled={galleryCount === 0}
        onClick={() => {
          onClose();
          onViewGallery();
        }}
        className={cn(ROW, "disabled:opacity-40")}
      >
        View gallery
        {galleryCount > 0 ? (
          <span className="font-mono text-[10px] text-muted-foreground">{`· ${galleryCount}`}</span>
        ) : null}
      </button>
      {/* Violet — generation's identity, everywhere it appears. */}
      <Link
        href={generateHref}
        role="menuitem"
        data-menu-item
        className={cn(ROW, "text-remix")}
        onClick={onClose}
      >
        ✨ Generate images
      </Link>

      <span aria-hidden className="mx-[7px] my-1 h-px bg-border" />

      {creatorHref ? (
        <Link
          href={creatorHref}
          role="menuitem"
          data-menu-item
          className={cn(ROW, "text-muted-foreground")}
          onClick={onClose}
        >
          View creator
        </Link>
      ) : null}
      <button
        type="button"
        role="menuitemcheckbox"
        data-menu-item
        aria-checked={favorited}
        onClick={() => void toggleSave()}
        className={cn(ROW, "text-muted-foreground")}
      >
        {favorited ? "Saved for later ✓" : "Save for later"}
        {saveError ? <span className="ml-auto text-[10px] text-destructive">failed</span> : null}
      </button>
    </div>
  );
}
