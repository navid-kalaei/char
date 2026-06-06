"use client";

import * as React from "react";
import { Maximize2 } from "lucide-react";
import { ImageLightbox, ZoomButton } from "@/components/ui/image-lightbox";
import { cn } from "@/lib/utils";

interface CharacterPortraitProps {
  src: string;
  name: string;
  /** Initials shown if the artwork is missing or fails to load. */
  fallback: string;
  className?: string;
  /**
   * Shift the expand control left to leave the top-right corner free for an
   * overlaid actions menu (the library grid's ⋯ button). Without this the two
   * controls stack on hover.
   */
  reserveActionSlot?: boolean;
}

/**
 * Poster-style character artwork for the grid: shows the upper portion of the
 * card art (object-top so faces stay in frame) with a rounded frame, and a
 * hover/focus "expand" control that opens the full, uncropped image full-size.
 */
export function CharacterPortrait({
  src,
  name,
  fallback,
  className,
  reserveActionSlot = false,
}: CharacterPortraitProps) {
  const [open, setOpen] = React.useState(false);
  const [errored, setErrored] = React.useState(false);

  return (
    <div className={cn("group/portrait relative overflow-hidden bg-muted", className)}>
      {errored ? (
        <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-muted to-accent text-3xl font-semibold text-muted-foreground">
          {fallback}
        </div>
      ) : (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt={name}
            loading="lazy"
            onError={() => setErrored(true)}
            className="h-full w-full object-cover object-top transition-transform duration-300 group-hover/portrait:scale-[1.03]"
          />
          {/* Subtle bottom scrim so overlaid text/controls stay legible. */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-black/35 to-transparent opacity-0 transition-opacity group-hover/portrait:opacity-100" />
          <ZoomButton
            onClick={() => setOpen(true)}
            className={cn(
              // Touch screens can't hover-reveal — keep the control visible.
              "absolute top-2 h-8 w-8 opacity-0 transition-opacity group-hover/portrait:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:opacity-100",
              // Sit left of the always-visible ⋯ menu when one is overlaid.
              reserveActionSlot ? "right-12" : "right-2"
            )}
          >
            <Maximize2 className="h-4 w-4" />
          </ZoomButton>
        </>
      )}
      <ImageLightbox
        src={src}
        alt={name}
        caption={name}
        open={open}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}
