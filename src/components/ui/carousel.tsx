"use client";

// shadcn Carousel (Embla Carousel), trimmed to what the app uses: the track
// that follows a finger and snaps. No prev/next buttons and no arrow-key
// handler here — the one consumer (ui/image-lightbox) owns its own controls
// and its ← → keys.

import * as React from "react";
import useEmblaCarousel, { type UseEmblaCarouselType } from "embla-carousel-react";
import { cn } from "@/lib/utils";

type CarouselApi = UseEmblaCarouselType[1];
type CarouselOptions = Parameters<typeof useEmblaCarousel>[0];

const CarouselContext = React.createContext<UseEmblaCarouselType[0] | null>(null);

function Carousel({
  opts,
  setApi,
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  /** Must be referentially stable (memoize it): a new object re-inits Embla. */
  opts?: CarouselOptions;
  setApi?: (api: CarouselApi) => void;
}) {
  const [carouselRef, api] = useEmblaCarousel(opts);

  React.useEffect(() => {
    if (api && setApi) setApi(api);
  }, [api, setApi]);

  return (
    <CarouselContext.Provider value={carouselRef}>
      <div
        role="region"
        aria-roledescription="carousel"
        data-slot="carousel"
        className={cn("relative", className)}
        {...props}
      >
        {children}
      </div>
    </CarouselContext.Provider>
  );
}

function CarouselContent({
  className,
  viewportClassName,
  ...props
}: React.ComponentProps<"div"> & { viewportClassName?: string }) {
  const carouselRef = React.useContext(CarouselContext);
  if (!carouselRef) throw new Error("CarouselContent must be used within a <Carousel />");
  return (
    <div ref={carouselRef} data-slot="carousel-content" className={cn("overflow-hidden", viewportClassName)}>
      <div className={cn("flex", className)} {...props} />
    </div>
  );
}

function CarouselItem({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      role="group"
      aria-roledescription="slide"
      data-slot="carousel-item"
      className={cn("min-w-0 shrink-0 grow-0 basis-full", className)}
      {...props}
    />
  );
}

export { type CarouselApi, Carousel, CarouselContent, CarouselItem };
