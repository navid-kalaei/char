"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useIsClient } from "usehooks-ts";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { cn } from "@/lib/utils";

/** Gallery navigation for the viewer (Nav Hi-Fi 10b/10c): ‹ › arrows + a
 * "n / m" counter, ← → keys, and horizontal swipe between images on touch. */
export interface LightboxNav {
  /** 0-based index of the current image. */
  index: number;
  count: number;
  onPrev: () => void;
  onNext: () => void;
}

interface ImageLightboxProps {
  src: string;
  alt: string;
  open: boolean;
  onClose: () => void;
  /** Optional caption shown beneath the image (e.g. the character name). */
  caption?: string;
  /** Optional gallery navigation — renders the counter/arrows and enables
   *  horizontal swipe (unzoomed) plus ← → keys. */
  nav?: LightboxNav;
  /** Chip overlaid on the image's top-left corner (e.g. provenance). */
  badge?: React.ReactNode;
  /** Single pill action centered in the bottom bar (10c/11b). */
  action?: React.ReactNode;
  /** Extra top-right controls beside ✕ (e.g. the ⋯ menu for own images). */
  topExtra?: React.ReactNode;
}

const MAX_SCALE = 4;
/** Downward one-finger drag (px, unzoomed) that dismisses the viewer. */
const SWIPE_CLOSE_PX = 90;
/** Horizontal one-finger drag (px, unzoomed) that commits prev/next. */
const SWIPE_NAV_PX = 60;

/** Touch gestures for the viewer: pinch-zoom + pan when zoomed, swipe-down
 * dismiss and (with nav) horizontal swipe between images when not. Pointer-
 * event based so it also covers trackpad touch; mouse users keep the
 * click/Escape/arrow paths. */
function useLightboxGestures(onClose: () => void, nav?: LightboxNav) {
  const pointers = React.useRef(new Map<number, { x: number; y: number }>());
  const pinchStart = React.useRef<{ dist: number; scale: number } | null>(null);
  const panStart = React.useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  // The handlers are the source of truth and write here SYNCHRONOUSLY; state
  // only mirrors it for rendering. Reading a state-mirrored ref instead would
  // race a fast flick: pointerup can fire before React commits the last
  // pointermove's (batched, continuous-priority) update, so the close check
  // would see a stale drag distance and miss.
  const live = React.useRef({ scale: 1, tx: 0, ty: 0 });
  const [t, setT] = React.useState({ scale: 1, tx: 0, ty: 0 });
  const apply = (next: { scale: number; tx: number; ty: number }) => {
    live.current = next;
    setT(next);
  };

  const reset = React.useCallback(() => {
    pointers.current.clear();
    pinchStart.current = null;
    panStart.current = null;
    live.current = { scale: 1, tx: 0, ty: 0 };
    setT(live.current);
  }, []);

  const dist = () => {
    const [a, b] = [...pointers.current.values()];
    if (!a || !b) return 0;
    return Math.hypot(a.x - b.x, a.y - b.y);
  };

  const handlers = {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse") return;
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.current.size === 2) {
        pinchStart.current = { dist: dist(), scale: live.current.scale };
        panStart.current = null;
      } else if (pointers.current.size === 1) {
        panStart.current = {
          x: e.clientX,
          y: e.clientY,
          tx: live.current.tx,
          ty: live.current.ty,
        };
      }
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (!pointers.current.has(e.pointerId)) return;
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const pinch = pinchStart.current;
      if (pointers.current.size === 2 && pinch && pinch.dist > 0) {
        const scale = Math.min(MAX_SCALE, Math.max(1, (dist() / pinch.dist) * pinch.scale));
        apply({
          scale,
          tx: scale === 1 ? 0 : live.current.tx,
          ty: scale === 1 ? 0 : live.current.ty,
        });
        return;
      }
      const pan = panStart.current;
      if (pointers.current.size === 1 && pan) {
        const dx = e.clientX - pan.x;
        const dy = e.clientY - pan.y;
        if (live.current.scale > 1) {
          apply({ ...live.current, tx: pan.tx + dx, ty: pan.ty + dy });
        } else if (nav && Math.abs(dx) > Math.abs(dy)) {
          // Unzoomed with a gallery behind: a mostly-horizontal drag follows
          // the finger so the prev/next swipe reads.
          apply({ ...live.current, tx: dx, ty: 0 });
        } else if (dy > 0) {
          // Unzoomed: let the image follow a downward drag so the dismiss reads.
          apply({ ...live.current, tx: 0, ty: dy });
        }
      }
    },
    onPointerUp: (e: React.PointerEvent) => {
      if (!pointers.current.has(e.pointerId)) return;
      pointers.current.delete(e.pointerId);
      pinchStart.current = null;
      panStart.current = null;
      if (pointers.current.size === 0 && live.current.scale === 1) {
        if (live.current.ty > SWIPE_CLOSE_PX) {
          reset();
          onClose();
        } else if (nav && Math.abs(live.current.tx) > SWIPE_NAV_PX) {
          const goNext = live.current.tx < 0;
          apply({ ...live.current, tx: 0, ty: 0 });
          if (goNext) nav.onNext();
          else nav.onPrev();
        } else {
          apply({ ...live.current, tx: 0, ty: 0 });
        }
      }
    },
  };

  return { transform: t, handlers: { ...handlers, onPointerCancel: handlers.onPointerUp }, reset };
}

/**
 * Full-size image viewer rendered in a portal on top of everything. The image
 * is shown with `object-contain` so the entire, uncropped artwork is visible.
 * Closes on Escape, backdrop tap/click, swipe-down (touch, unzoomed), or the
 * close button. Touch screens can pinch-zoom and pan the art.
 */
export function ImageLightbox({
  src,
  alt,
  open,
  onClose,
  caption,
  nav,
  badge,
  action,
  topExtra,
}: ImageLightboxProps) {
  const mounted = useIsClient();
  const { transform, handlers, reset } = useLightboxGestures(onClose, nav);

  // Escape · scroll lock · focus in/trapped/restored. The pan/zoom reset stays
  // its own effect — it is view state, not dialog chrome.
  const dialogRef = useDialogChrome<HTMLDivElement>(open, onClose);
  React.useEffect(() => {
    if (open) reset();
  }, [open, src, reset]);

  // ← → cycle the gallery (10b: "← → arrows and Esc work").
  const onPrev = nav?.onPrev;
  const onNext = nav?.onNext;
  React.useEffect(() => {
    if (!open || !onPrev || !onNext) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") onPrev();
      else if (e.key === "ArrowRight") onNext();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onPrev, onNext]);

  if (!mounted || !open) return null;

  const zoomed = transform.scale > 1;

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={caption ? `${caption} — full image` : "Full image"}
      // stopPropagation is load-bearing, not defensive: a portal escapes the DOM
      // tree but NOT the React tree, so every click in here still bubbles to
      // whatever React ancestor rendered the lightbox. CharacterPortrait is
      // rendered inside the card's <Link> on /library and /characters/archived,
      // so closing the lightbox was navigating to the chat instead of just
      // closing. Runs on bubble, after the inner handlers below, so Close and
      // backdrop-to-dismiss still work.
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      className="ph-no-capture fixed inset-0 z-dialog flex flex-col items-center justify-center bg-black/80 p-4 backdrop-blur-xs animate-in fade-in duration-150 sm:p-8"
    >
      {nav ? (
        <span className="absolute left-4 top-[18px] z-10 text-[11.5px] tabular-nums text-white/70">
          {nav.index + 1} / {nav.count}
        </span>
      ) : null}
      <div
        className="absolute right-4 top-4 z-10 flex items-center gap-2"
        onClick={(e) => e.stopPropagation()}
      >
        {topExtra}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="flex size-10 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white/70"
        >
          <X className="size-5" />
        </button>
      </div>
      {nav ? (
        // Arrows are a fine-pointer affordance (10b); touch swipes (10c).
        <>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              nav.onPrev();
            }}
            aria-label="Previous image"
            className="absolute left-3 top-1/2 z-10 flex size-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/50 text-white transition-colors hover:bg-black/70 pointer-coarse:hidden"
          >
            <ChevronLeft className="size-5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              nav.onNext();
            }}
            aria-label="Next image"
            className="absolute right-3 top-1/2 z-10 flex size-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/50 text-white transition-colors hover:bg-black/70 pointer-coarse:hidden"
          >
            <ChevronRight className="size-5" />
          </button>
        </>
      ) : null}
      <figure
        onClick={(e) => e.stopPropagation()}
        {...handlers}
        className="flex max-h-full max-w-full touch-none flex-col items-center gap-3"
      >
        <span className="relative">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt={alt}
            draggable={false}
            style={{
              transform: `translate(${transform.tx}px, ${transform.ty}px) scale(${transform.scale})`,
            }}
            className={cn(
              "max-h-[82vh] w-auto max-w-full select-none rounded-lg object-contain shadow-2xl ring-1 ring-white/10 animate-in zoom-in-95 duration-150",
              !zoomed && "transition-transform duration-150"
            )}
          />
          {badge && !zoomed ? (
            <span className="absolute left-2 top-2">{badge}</span>
          ) : null}
        </span>
        {caption && !zoomed ? (
          <figcaption className="text-sm font-medium text-white/90">
            {caption}
          </figcaption>
        ) : null}
      </figure>
      {action && !zoomed ? (
        <div
          className="absolute inset-x-4 bottom-[18px] z-10 flex justify-center"
          onClick={(e) => e.stopPropagation()}
        >
          {action}
        </div>
      ) : null}
    </div>,
    document.body
  );
}

interface ZoomButtonProps extends React.ComponentProps<"button"> {
  className?: string;
}

/**
 * Small "expand" affordance for overlaying on a thumbnail. Stops propagation so
 * it never triggers an enclosing link/card click.
 */
export function ZoomButton({ className, onClick, ...props }: ZoomButtonProps) {
  return (
    <button
      type="button"
      aria-label="View full image"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick?.(e);
      }}
      className={cn(
        "flex items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-xs transition-colors hover:bg-black/75 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white/70",
        className
      )}
      {...props}
    />
  );
}
