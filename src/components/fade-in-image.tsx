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
 * a `relative` box. On error the skeleton is cleared (no eternal pulse) and
 * `fallback`, if given, replaces the image — also when `src` is null (a
 * character with no avatar, VT-120), so no request is made for bytes that don't
 * exist. Without a fallback a failed load leaves the browser's broken glyph.
 */
export function FadeInImage({
  className,
  onLoad,
  onError,
  src,
  fallback,
  ...props
}: Omit<React.ComponentProps<"img">, "src"> & {
  src: string | null | undefined;
  fallback?: React.ReactNode;
}) {
  const [loaded, setLoaded] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const ref = React.useRef<HTMLImageElement>(null);
  // The image is fetched while the SSR'd HTML parses, so it is frequently
  // ALREADY complete by the time React hydrates and attaches onLoad below — that
  // event then never fires and the skeleton pulses forever over an opacity-0
  // image. Re-check on mount. `complete` is also true for a failed load (with no
  // pixels), and onError never fires for that one either: mark it failed here.
  React.useEffect(() => {
    const img = ref.current;
    if (!img?.complete) return;
    setLoaded(true);
    if (img.naturalWidth === 0) setFailed(true);
  }, []);
  if ((!src || failed) && fallback !== undefined) return fallback;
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
        src={src ?? undefined}
        ref={ref}
        decoding="async"
        onLoad={(e) => {
          setLoaded(true);
          onLoad?.(e);
        }}
        onError={(e) => {
          setLoaded(true);
          setFailed(true);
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

/**
 * The no-art placeholder: the name's first two letters over the muted wash —
 * the look the Discover card's failed-art state already had, now shared with
 * the chat room's portrait surfaces. Fills its (positioned) box.
 */
export function InitialsArt({ name, className }: { name: string; className?: string }) {
  return (
    <div
      aria-hidden
      className={cn(
        "absolute inset-0 flex items-center justify-center bg-linear-to-br from-muted to-accent font-semibold text-muted-foreground",
        className,
      )}
    >
      {name.slice(0, 2).toUpperCase()}
    </div>
  );
}
