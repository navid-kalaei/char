"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * An <img> that shows a shimmer skeleton until it loads, then fades in — kills
 * the "avatar pops in from nothing" flash on Discover and the chat portrait.
 *
 * Why not next/image? Avatar routes (`/api/avatars/*`) are `withUser`-gated, so
 * they can't go through the Next image optimizer: `/_next/image` fetches the
 * source server-side WITHOUT the session cookie and would 401 every avatar.
 * This is the loading polish that actually applies to cookie-gated images.
 *
 * The skeleton is `absolute inset-0`, so the caller's box must be positioned
 * (`relative`) — every fill site here already is; wrap fixed-size thumbnails in
 * a `relative` box. On error the skeleton is cleared (no eternal pulse) and the
 * caller's own `onError` fallback, if any, takes over.
 */
export function FadeInImage({
  className,
  onLoad,
  onError,
  ...props
}: React.ComponentProps<"img">) {
  const [loaded, setLoaded] = React.useState(false);
  const ref = React.useRef<HTMLImageElement>(null);
  // The image is fetched while the SSR'd HTML parses, so it is frequently
  // ALREADY complete by the time React hydrates and attaches onLoad below — that
  // event then never fires and the skeleton pulses forever over an opacity-0
  // image. Re-check on mount. `complete` is also true for a failed load, which is
  // the same outcome we want: clear the skeleton and let onError's fallback show.
  React.useEffect(() => {
    if (ref.current?.complete) setLoaded(true);
  }, []);
  return (
    <>
      {loaded ? null : (
        <div
          aria-hidden
          className="absolute inset-0 animate-pulse rounded-[inherit] bg-muted"
        />
      )}
      {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
      <img
        {...props}
        ref={ref}
        decoding="async"
        onLoad={(e) => {
          setLoaded(true);
          onLoad?.(e);
        }}
        onError={(e) => {
          setLoaded(true);
          onError?.(e);
        }}
        className={cn(
          "transition-opacity duration-500 ease-out",
          loaded ? "opacity-100" : "opacity-0",
          className
        )}
      />
    </>
  );
}
