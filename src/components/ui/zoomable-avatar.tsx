"use client";

import * as React from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { cn } from "@/lib/utils";

interface ZoomableAvatarProps {
  src: string;
  name: string;
  /** Initials shown when no image is available. */
  fallback: string;
  /** Size/shape classes for the Avatar (e.g. "size-9"). */
  className?: string;
}

/**
 * A circular avatar that opens the full, uncropped image in a lightbox when
 * clicked — so the small chat-header crop is never the only way to see the art.
 */
export function ZoomableAvatar({ src, name, fallback, className }: ZoomableAvatarProps) {
  const [open, setOpen] = React.useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`View ${name}'s image`}
        className="shrink-0 rounded-full transition-transform hover:scale-105 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <Avatar className={cn("ring-1 ring-border", className)}>
          <AvatarImage src={src} alt={name} />
          <AvatarFallback>{fallback}</AvatarFallback>
        </Avatar>
      </button>
      <ImageLightbox
        src={src}
        alt={name}
        caption={name}
        open={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
