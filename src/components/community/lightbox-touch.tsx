"use client";

// The image PAGE's art (`/i/<id>`, `/images/<ref>`): the current picture with
// its neighbours on a carousel track, so on a phone a swipe drags the next
// picture in under the finger and snaps (the shared `ui/carousel`, as in the
// pop-up viewer). The lightbox is still a server-rendered page per image —
// when a swipe lands on a neighbour this REPLACES the URL with that image's
// page, the same URLs the desktop ‹ › links and the arrow keys carry. The
// neighbour's picture is already on screen, so the page data arriving behind
// it changes nothing you can see: the track is re-centred on the new current
// image before paint.
//
// Also here, as before: swipe down dismisses to the shelf, and a plain tap
// tells the bottom sheet to drop back to peek (2b). The tap crosses to
// `LightboxRail` as a window event rather than lifted state: the two are
// siblings in a SERVER page, so there is no client parent to own the state
// without wrapping the whole lightbox in a client boundary.
//
// From `lg` the art is the contained picture it always was and dragging is
// off; the track only exists so there is ONE markup for both.

import * as React from "react";
import { useRouter } from "next/navigation";
import { closeLightbox } from "@/components/community/lightbox-close";
import { Carousel, CarouselContent, CarouselItem, type CarouselApi } from "@/components/ui/carousel";

export const LIGHTBOX_ART_TAP = "char:lightbox-art-tap";
/** Fired (detail: the target href) just before a swipe pages to a neighbour,
 *  so the sheet can carry its position across the page's remount. */
export const LIGHTBOX_PAGE = "char:lightbox-page";

const SWIPE_MIN_PX = 60;
/** Dominant-axis ratio: a diagonal flick shouldn't both page and dismiss. */
const SWIPE_AXIS_RATIO = 1.5;
const TAP_MAX_PX = 10;
/** Matches the `lg` breakpoint the page's layout switches on. */
const PHONE = "(max-width: 1023.98px)";

type Neighbour = { href: string; url: string } | null;

export function LightboxArt({
  src,
  alt,
  prev,
  next,
  closeHref,
}: {
  src: string;
  alt: string;
  prev: Neighbour;
  next: Neighbour;
  closeHref: string;
}) {
  const router = useRouter();
  const slides = [
    ...(prev ? [{ url: prev.url, href: prev.href }] : []),
    { url: src, href: null },
    ...(next ? [{ url: next.url, href: next.href }] : []),
  ];
  const mid = prev ? 1 : 0;

  // Latest values for the Embla listener, which is registered once per api.
  const latest = React.useRef({ slides, mid });
  React.useEffect(() => {
    latest.current = { slides, mid };
  });

  const [api, setApi] = React.useState<CarouselApi>();
  const [startIndex] = React.useState(mid);
  const opts = React.useMemo(
    () => ({
      startIndex,
      // Dragging is the phone's; on desktop the art is static (‹ › and keys).
      watchDrag: () => window.matchMedia(PHONE).matches,
    }),
    [startIndex],
  );

  // A swipe landed on a neighbour → go to that image's page. REPLACE, so the
  // whole lightbox visit stays one history entry.
  React.useEffect(() => {
    if (!api) return;
    const landed = () => {
      const { slides: now, mid: centre } = latest.current;
      const i = api.selectedScrollSnap();
      const href = i === centre ? null : now[i]?.href;
      if (!href) return;
      window.dispatchEvent(new CustomEvent(LIGHTBOX_PAGE, { detail: href }));
      router.replace(href);
    };
    api.on("select", landed);
    return () => {
      api.off("select", landed);
    };
  }, [api, router]);

  // The new page arrived: its current image is the slide already showing, but
  // at a different index (the neighbours shifted). Re-measure and jump there
  // with no animation, before paint.
  React.useLayoutEffect(() => {
    if (!api) return;
    api.reInit();
    api.scrollTo(mid, true);
  }, [api, src, mid]);

  // Vertical swipe / tap. (Sideways is the carousel's.)
  const start = React.useRef<{ x: number; y: number } | null>(null);
  function onTouchStart(e: React.TouchEvent) {
    const t = e.touches[0];
    if (t) start.current = { x: t.clientX, y: t.clientY };
  }
  function onTouchEnd(e: React.TouchEvent) {
    const s = start.current;
    start.current = null;
    const t = e.changedTouches[0];
    if (!s || !t) return;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (dy > SWIPE_MIN_PX && dy > Math.abs(dx) * SWIPE_AXIS_RATIO) {
      closeLightbox(router, closeHref);
    } else if (Math.abs(dx) < TAP_MAX_PX && Math.abs(dy) < TAP_MAX_PX) {
      window.dispatchEvent(new CustomEvent(LIGHTBOX_ART_TAP));
    }
  }

  return (
    <Carousel
      opts={opts}
      setApi={setApi}
      aria-label="Images"
      className="h-full w-full"
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      {/* The inline transform is the track's position BEFORE the carousel
          initialises (server HTML, slow hydration): without it the first slide
          — the PREVIOUS image — would show until the script ran. Embla then
          owns the transform; React only rewrites it when `mid` changes, which
          is the same moment the layout effect above re-centres. */}
      <CarouselContent
        viewportClassName="h-full"
        className="h-full"
        style={{ transform: `translate3d(${-100 * mid}%, 0, 0)` }}
      >
        {slides.map((slide) => (
          // Keyed by the picture, so the one on screen keeps its element when
          // the page behind it changes and it moves from the edge to the middle.
          <CarouselItem key={slide.url} className="flex h-full items-center justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash>
                is an authorizing route, not an optimizable static asset. */}
            <img
              src={slide.url}
              alt={slide.href === null ? alt : ""}
              width={768}
              height={768}
              draggable={false}
              className="h-full w-full select-none object-cover object-top lg:h-auto lg:max-h-full lg:w-auto lg:max-w-full lg:rounded-md lg:object-contain lg:shadow-2xl lg:shadow-black/60"
            />
          </CarouselItem>
        ))}
      </CarouselContent>
    </Carousel>
  );
}
