"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { navigationSettled, usePendingPath } from "@/lib/hooks/nav-progress";

// A fast navigation shows nothing: a bar that flashes on every tap makes the
// app feel slower. Only a wait a person would notice gets one.
const SHOW_AFTER_MS = 150;

/**
 * The thin bar across the top while a navigation is in flight — the feedback
 * for every page that has no `loading.tsx` of its own (and cannot safely have
 * one: a loading boundary above a page that 404s or redirects turns the 404
 * into a 200 and the redirect into a meta refresh, auth.md §13).
 */
export function NavProgress() {
  return (
    // useSearchParams needs a Suspense boundary above it.
    <Suspense fallback={null}>
      <Bar />
    </Suspense>
  );
}

function Bar() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const pending = usePendingPath();
  const [late, setLate] = useState(false);

  // The committed URL changed: whatever was in flight has landed. Only a
  // CHANGE settles — this effect's first run (a late hydration) must not
  // cancel a navigation the user started before it.
  const url = `${pathname}?${search}`;
  const lastUrl = useRef(url);
  useEffect(() => {
    if (lastUrl.current === url) return;
    lastUrl.current = url;
    navigationSettled();
  }, [url]);

  useEffect(() => {
    if (pending === null) return;
    const t = setTimeout(() => setLate(true), SHOW_AFTER_MS);
    return () => {
      clearTimeout(t);
      setLate(false);
    };
  }, [pending]);

  if (pending === null || !late) return null;
  return (
    <div
      role="progressbar"
      aria-label="Loading page"
      className="pointer-events-none fixed inset-x-0 top-0 z-dialog h-0.5"
    >
      {/* Grows fast, then crawls: it never claims to know how long is left.
          `starting:` is the from-state; a browser without @starting-style
          just shows the bar at its resting width. */}
      <div className="h-full origin-left scale-x-90 bg-primary transition-transform duration-[4000ms] ease-out starting:scale-x-0" />
    </div>
  );
}
