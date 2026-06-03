"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DiscoverCard, type DiscoverCardData } from "./discover-card";

interface DiscoverRowProps {
  title: string;
  /** Optional emoji/glyph shown before the title. */
  icon?: string;
  items: DiscoverCardData[];
}

/**
 * A titled, horizontally-scrolling shelf of character cards (Netflix/Spotify
 * style). Horizontal scroll caps page height and signals "there's more
 * sideways," which invites exploration. The arrow controls scroll by roughly a
 * viewport-width; the track is also natively swipeable/scrollable.
 */
export function DiscoverRow({ title, icon, items }: DiscoverRowProps) {
  const trackRef = React.useRef<HTMLUListElement>(null);

  const scroll = (dir: 1 | -1) => {
    const el = trackRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: "smooth" });
  };

  if (!items.length) return null;

  return (
    <section className="space-y-3">
      <div className="flex items-end justify-between gap-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
          {icon ? (
            <span aria-hidden className="text-base">
              {icon}
            </span>
          ) : null}
          {title}
        </h2>
        <div className="hidden gap-1 sm:flex">
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-8 w-8"
            aria-label={`Scroll ${title} left`}
            onClick={() => scroll(-1)}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-8 w-8"
            aria-label={`Scroll ${title} right`}
            onClick={() => scroll(1)}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
      <ul
        ref={trackRef}
        className="-mx-1 flex snap-x snap-mandatory gap-4 overflow-x-auto px-1 pb-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {items.map((item) => (
          <li key={item.id} className="w-40 shrink-0 snap-start sm:w-44">
            <DiscoverCard {...item} />
          </li>
        ))}
      </ul>
    </section>
  );
}
