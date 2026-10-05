"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useIsClient } from "usehooks-ts";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { Carousel, CarouselContent, CarouselItem, type CarouselApi } from "@/components/ui/carousel";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { cn } from "@/lib/utils";

/** Gallery navigation for the viewer: the images slide under the finger (the
 *  shared carousel), with a centred "n / m" counter, dots for a short set,
 *  ‹ › arrows on a mouse and ← → keys. */
export interface LightboxNav {
  /** 0-based index of the current image. */
  index: number;
  /** Every image, in order — the viewer renders the neighbours so the next one
   *  is already there when a swipe brings it in. */
  urls: string[];
  /** Go to an image (a swipe landing, an arrow, a key, a dot). */
  onSelect: (index: number) => void;
}

interface ImageLightboxProps {
  src: string;
  alt: string;
  open: boolean;
  onClose: () => void;
  /** Optional caption shown beneath the image (e.g. the character name). */
  caption?: string;
  /** Optional gallery navigation — see `LightboxNav`. Without it the viewer
   *  shows the one `src`. */
  nav?: LightboxNav;
  /** Chip overlaid on the image's top-left corner (e.g. provenance). */
  badge?: React.ReactNode;
  /** Single pill action centered in the bottom bar (10c/11b). */
  action?: React.ReactNode;
  /** Extra top-right controls beside ✕ (e.g. the ⋯ menu for own images). */
  topExtra?: React.ReactNode;
}

const MAX_SCALE = 4;
/** Where a double-tap zooms to. */
const TAP_SCALE = 2.5;
/** Downward one-finger drag (px, unzoomed) that dismisses the viewer. */
const SWIPE_CLOSE_PX = 90;
/** Two taps within this window, this close together, are a double-tap. */
const DOUBLE_TAP_MS = 300;
const TAP_SLOP_PX = 12;
/** Past this many images the dots are noise; the counter carries it alone. */
const MAX_DOTS = 10;

type View = { scale: number; tx: number; ty: number };
const REST: View = { scale: 1, tx: 0, ty: 0 };

/** Touch gestures for the CURRENT image: pinch-zoom, pan when zoomed,
 * double-tap to zoom, and swipe-down to dismiss when not. Sideways paging is
 * NOT here — the carousel owns it, and is told to stand down while zoomed.
 * Pointer-event based so it also covers trackpad touch; mouse users keep the
 * click/Escape/arrow paths. */
function useLightboxGestures(onClose: () => void) {
  const pointers = React.useRef(new Map<number, { x: number; y: number }>());
  const pinchStart = React.useRef<{ dist: number; scale: number } | null>(null);
  const panStart = React.useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  const lastTap = React.useRef<{ at: number; x: number; y: number } | null>(null);
  // The handlers are the source of truth and write here SYNCHRONOUSLY; state
  // only mirrors it for rendering. Reading a state-mirrored ref instead would
  // race a fast flick: pointerup can fire before React commits the last
  // pointermove's (batched, continuous-priority) update, so the close check
  // would see a stale drag distance and miss.
  const live = React.useRef<View>(REST);
  const [t, setT] = React.useState<View>(REST);
  const apply = (next: View) => {
    live.current = next;
    setT(next);
  };

  const reset = React.useCallback(() => {
    pointers.current.clear();
    pinchStart.current = null;
    panStart.current = null;
    live.current = REST;
    setT(REST);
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
        } else if (dy > 0 && dy > Math.abs(dx)) {
          // Unzoomed, mostly downward: the image follows the drag so the
          // dismiss reads. (A mostly-sideways drag is the carousel's.)
          apply({ ...live.current, tx: 0, ty: dy });
        }
      }
    },
    onPointerUp: (e: React.PointerEvent) => {
      if (!pointers.current.has(e.pointerId)) return;
      const start = panStart.current;
      pointers.current.delete(e.pointerId);
      pinchStart.current = null;
      panStart.current = null;
      if (pointers.current.size > 0) return;

      // A tap (no travel)? Two of them close together toggle the zoom.
      const moved = start ? Math.hypot(e.clientX - start.x, e.clientY - start.y) : Infinity;
      if (e.type === "pointerup" && moved < TAP_SLOP_PX) {
        const now = performance.now();
        const prev = lastTap.current;
        if (prev && now - prev.at < DOUBLE_TAP_MS && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < TAP_SLOP_PX * 2) {
          lastTap.current = null;
          apply(live.current.scale > 1 ? REST : { scale: TAP_SCALE, tx: 0, ty: 0 });
          return;
        }
        lastTap.current = { at: now, x: e.clientX, y: e.clientY };
      }

      if (live.current.scale === 1) {
        if (live.current.ty > SWIPE_CLOSE_PX) {
          reset();
          onClose();
        } else {
          apply(REST);
        }
      }
    },
  };

  return { transform: t, live, handlers: { ...handlers, onPointerCancel: handlers.onPointerUp }, reset };
}

/**
 * Full-size image viewer rendered in a portal on top of everything. The image
 * is shown with `object-contain` so the entire, uncropped artwork is visible.
 * With `nav` the images are a carousel: they follow the finger and snap.
 * Closes on Escape, backdrop tap/click, swipe-down (touch, unzoomed), or the
 * close button. Touch screens can pinch or double-tap to zoom, and pan.
 */
export function ImageLightbox(props: ImageLightboxProps) {
  const mounted = useIsClient();
  // The view mounts WITH the open, so everything in it is per-viewing: the
  // carousel starts on the image the viewer was opened at (a stale start made
  // it scroll through the set from image 1 on every open), and the zoom/pan
  // state never outlives a close.
  if (!mounted || !props.open) return null;
  return <LightboxView {...props} />;
}

function LightboxView({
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
  const { transform, live, handlers, reset } = useLightboxGestures(onClose);

  // Escape · scroll lock · focus in/trapped/restored. The pan/zoom reset stays
  // its own effect — it is view state, not dialog chrome.
  const dialogRef = useDialogChrome<HTMLDivElement>(open, onClose);

  const urls = nav?.urls ?? [src];
  const count = urls.length;
  const index = nav ? Math.min(Math.max(nav.index, 0), count - 1) : 0;
  React.useEffect(() => {
    if (open) reset();
  }, [open, index, src, reset]);

  // The parent owns the index; the carousel follows it, and reports a swipe
  // that lands somewhere else. Latest-value refs keep the Embla listeners from
  // being re-registered on every render.
  const onSelect = nav?.onSelect;
  const latest = React.useRef({ index, onSelect });
  React.useEffect(() => {
    latest.current = { index, onSelect };
  });
  const [api, setApi] = React.useState<CarouselApi>();
  React.useEffect(() => {
    if (!api) return;
    const landed = () => {
      const i = api.selectedScrollSnap();
      if (i !== latest.current.index) latest.current.onSelect?.(i);
    };
    api.on("select", landed);
    return () => {
      api.off("select", landed);
    };
  }, [api]);
  React.useEffect(() => {
    if (api && api.selectedScrollSnap() !== index) api.scrollTo(index);
  }, [api, index]);

  // Stable for the view's life (a new object re-inits Embla). `startIndex`
  // is read once, at open: this component mounts with the open.
  const [startIndex] = React.useState(index);
  const opts = React.useMemo(
    () => ({
      startIndex,
      // The carousel stands down while the image is zoomed (the drag pans it)
      // and for a second finger (that is a pinch).
      watchDrag: (_: unknown, evt: MouseEvent | TouchEvent) =>
        live.current.scale === 1 && !("touches" in evt && evt.touches.length > 1),
    }),
    [startIndex, live],
  );

  const go = React.useCallback(
    (delta: number) => {
      const { index: at, onSelect: select } = latest.current;
      select?.((at + delta + count) % count);
    },
    [count],
  );

  // ← → cycle the gallery (10b: "← → arrows and Esc work").
  const paged = Boolean(nav) && count > 1;
  React.useEffect(() => {
    if (!open || !paged) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, paged, go]);

  const zoomed = transform.scale > 1;
  // The backdrop thins as the image is dragged down, like the bottom sheets.
  const dim = 0.85 * (1 - Math.min(transform.ty, 320) / 420);
  const ARROW =
    "absolute top-1/2 z-10 flex size-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/50 text-white transition-colors hover:bg-black/70 pointer-coarse:hidden";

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
      style={{ backgroundColor: `rgb(0 0 0 / ${dim})` }}
      className="ph-no-capture fixed inset-0 z-dialog backdrop-blur-xs animate-in fade-in duration-150"
    >
      {/* Top bar: the counter is centred and the same 40px height as ✕, so the
          two sit on one line. (It was 11.5px text in the top-left corner.) */}
      {paged ? (
        <span className="pointer-events-none absolute left-1/2 top-4 z-10 flex h-10 -translate-x-1/2 items-center rounded-full bg-white/10 px-3.5 text-sm font-medium tabular-nums text-white">
          {index + 1} / {count}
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
      {paged ? (
        // Arrows are a fine-pointer affordance (10b); touch swipes (10c).
        <>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              go(-1);
            }}
            aria-label="Previous image"
            className={cn(ARROW, "left-3")}
          >
            <ChevronLeft className="size-5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              go(1);
            }}
            aria-label="Next image"
            className={cn(ARROW, "right-3")}
          >
            <ChevronRight className="size-5" />
          </button>
        </>
      ) : null}

      <Carousel opts={opts} setApi={setApi} className="h-full w-full" aria-label="Images">
        <CarouselContent viewportClassName="h-full" className="h-full touch-none">
          {urls.map((url, i) => {
            const current = i === index;
            return (
              // Top/bottom padding keeps the image clear of the counter and of
              // the dots/action below it. A tap on the empty part of a slide
              // bubbles to the backdrop and closes.
              <CarouselItem
                key={i}
                aria-current={current ? "true" : undefined}
                className="flex h-full items-center justify-center px-4 pb-24 pt-[72px] sm:px-8"
              >
                {/* Only the neighbours are mounted: the next image is loaded
                    before a swipe needs it, a 44-image set is not 44 fetches. */}
                {Math.abs(i - index) <= 1 ? (
                  <figure
                    onClick={(e) => e.stopPropagation()}
                    {...(current ? handlers : {})}
                    className="relative max-w-full"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={url}
                      alt={current ? alt : ""}
                      draggable={false}
                      style={
                        current
                          ? { transform: `translate(${transform.tx}px, ${transform.ty}px) scale(${transform.scale})` }
                          : undefined
                      }
                      className={cn(
                        // A viewport-based cap, not `max-h-full`: the image keeps
                        // its own box (and its ring hugs the picture) instead of
                        // stretching to the slide. 10.5rem = the slide's padding.
                        "max-h-[calc(100dvh-10.5rem)] w-auto max-w-full select-none rounded-lg object-contain shadow-2xl ring-1 ring-white/10",
                        current && transform.ty === 0 && !zoomed && "transition-transform duration-150",
                      )}
                    />
                    {current && badge && !zoomed ? <span className="absolute left-2 top-2">{badge}</span> : null}
                  </figure>
                ) : null}
              </CarouselItem>
            );
          })}
        </CarouselContent>
      </Carousel>

      {/* Bottom stack: dots (a short set says "there are more" at a glance),
          then the caption or the action. Hidden while zoomed. */}
      {!zoomed && ((paged && count <= MAX_DOTS) || caption || action) ? (
        <div
          className="absolute inset-x-4 bottom-[18px] z-10 flex flex-col items-center gap-3"
          onClick={(e) => e.stopPropagation()}
        >
          {paged && count <= MAX_DOTS ? (
            <div className="flex items-center gap-1.5">
              {urls.map((_, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onSelect?.(i)}
                  aria-label={`Go to image ${i + 1}`}
                  aria-current={i === index ? "true" : undefined}
                  className="group flex size-6 items-center justify-center"
                >
                  <span
                    className={cn(
                      "block rounded-full transition-all",
                      i === index ? "size-2 bg-white" : "size-1.5 bg-white/40 group-hover:bg-white/70",
                    )}
                  />
                </button>
              ))}
            </div>
          ) : null}
          {caption ? <p className="text-sm font-medium text-white/90">{caption}</p> : null}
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
