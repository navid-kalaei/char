"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * An inbox thumbnail that degrades to `fallback` when its bytes don't load (a
 * deleted avatar, a purged image) — a server-rendered <img> can only show a
 * broken-image glyph or an empty ring there. Content-addressed bytes, so no
 * cache-buster and no loading skeleton: the rows are small and below-the-fold
 * ones load lazily.
 *
 * The bytes are fetched while the SSR'd HTML parses, so an image can fail
 * BEFORE hydration attaches `onError` — the mount check catches that case
 * (`complete` with no pixels = a failed load), as in `FadeInImage`.
 */
export function NotificationArt({
  src,
  className,
  fallback = null,
  children = null,
}: {
  src: string;
  className: string;
  fallback?: ReactNode;
  /** Rendered beside the image only while it shows (a corner badge). */
  children?: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const img = ref.current;
    if (img?.complete && img.naturalWidth === 0) setFailed(true);
  }, []);
  if (failed) return fallback;
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
      ref={ref}
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={className}
      />
      {children}
    </>
  );
}
