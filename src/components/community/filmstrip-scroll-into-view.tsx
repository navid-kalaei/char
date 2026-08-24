"use client";

// The filmstrip's list element, owning the "keep the current thumb in view"
// scroll. The strip is server-rendered and can hold up to 200 thumbs (My
// images' cap), far more than a stage is wide, so without this the current
// image can sit off-screen to the right. Re-runs on every paging step: ‹ ›
// `replace`s the URL, which changes the pathname and re-renders the children
// with a new `aria-current`. The thumbs themselves are server-rendered
// children — this leaf adds only the ref and the effect (a value export from a
// "use client" module would reach the server page as a client REFERENCE, so
// there is deliberately no shared attribute constant here).
// No listeners, no timers — nothing to tear down.

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

export function FilmstripList({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLUListElement | null>(null);
  const pathname = usePathname();
  useEffect(() => {
    ref.current
      ?.querySelector('[aria-current="true"]')
      ?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [pathname]);
  return (
    <ul ref={ref} className={className}>
      {children}
    </ul>
  );
}
