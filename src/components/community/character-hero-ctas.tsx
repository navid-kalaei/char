"use client";

// The character hero's CTA row + the sticky Start-chat bar (character hi-fi
// §01 "re-pins to a sticky bar on scroll", §02 "the Start chat bar floats over
// the scroll the whole way down").
//
// One component renders BOTH: the in-flow row (desktop hero; hidden below `sm`,
// where §02 puts no CTA in the hero at all) and the fixed bar. The bar shows
// whenever the in-flow row is out of the viewport — which on mobile is always,
// because the row is display:none there, so the IntersectionObserver never
// reports it visible. Pre-hydration, CSS alone (`hidden max-sm:flex`) keeps the
// mobile bar present so the primary action never depends on JS.

import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { RemixCta, type RemixButtonProps } from "@/components/community/remix-character";

const START_CHAT_CLASS =
  "inline-flex h-11 flex-1 items-center justify-center rounded-xl bg-primary px-5 text-[15px] font-semibold text-primary-foreground shadow-lg shadow-primary/30 transition-colors hover:bg-primary/90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";

export function CharacterHeroCtas({
  startHref,
  remix,
  overlay = false,
}: {
  startHref: string;
  remix: RemixButtonProps;
  /** Rendered inside the Discover RouteModal: the app's tab bar and footer are
   *  behind the overlay, so the bar docks to the true bottom and ignores them. */
  overlay?: boolean;
}) {
  const rowRef = React.useRef<HTMLDivElement | null>(null);
  const [pinned, setPinned] = React.useState(false);
  // The signed-in shell's sidebar is a flex sibling, so the content column's
  // center is NOT the viewport's center — a `left-1/2` pill sits ~112px off.
  // Measure the <main> column and center the pill on it (px from viewport
  // left; the bar's `--cta-center` var, falling back to 50% pre-hydration).
  const [center, setCenter] = React.useState<number | null>(null);
  // The bar must not cover the root-layout footer at the end of the scroll —
  // unpin while any part of it is on screen (Start chat is long gone by then;
  // the empty-state CTAs further up cover the funnel).
  const [footerVisible, setFooterVisible] = React.useState(false);

  React.useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(([entry]) => {
      setPinned(!(entry?.isIntersecting ?? true));
    });
    obs.observe(el);
    const footers = document.querySelectorAll("footer");
    const footer = footers[footers.length - 1];
    let footerObs: IntersectionObserver | null = null;
    if (footer && !overlay) {
      footerObs = new IntersectionObserver(([entry]) => {
        setFooterVisible(entry?.isIntersecting ?? false);
      });
      footerObs.observe(footer);
    }
    const main = el.closest("main");
    let ro: ResizeObserver | null = null;
    if (main) {
      const update = () => {
        const r = main.getBoundingClientRect();
        setCenter(r.left + r.width / 2);
      };
      update();
      // Observe main's PARENT too: collapsing the sidebar shifts main without
      // changing its width (max-w'd), so only the flex content area resizes.
      ro = new ResizeObserver(update);
      ro.observe(main);
      if (main.parentElement) ro.observe(main.parentElement);
    }
    return () => {
      obs.disconnect();
      footerObs?.disconnect();
      ro?.disconnect();
    };
  }, [overlay]);

  // The signed-in mobile shell has its own fixed tab bar (AppNav, max-lg); the
  // Start-chat bar docks ABOVE it, and the tab bar already owns the safe-area
  // inset there. Logged out it docks to the true bottom and owns the inset
  // itself (inline style, not an arbitrary class — the Turbopack env() trap).
  const docked = remix.signedIn && !overlay;

  return (
    <>
      <div ref={rowRef} className="hidden gap-2.5 pt-1 sm:flex sm:items-center">
        <Link href={startHref} className={cn(START_CHAT_CLASS, "max-w-xs")}>
          Start chat →
        </Link>
        <RemixCta {...remix} />
      </div>

      <div
        className={cn(
          "fixed inset-x-0 z-30 border-t border-border bg-background/90 backdrop-blur",
          // Floating pill from sm up; docked full-width bar below.
          "sm:inset-x-auto sm:left-[var(--cta-center,50%)] sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:rounded-2xl sm:border sm:shadow-xl",
          footerVisible ? "hidden" : pinned ? "flex" : "hidden max-sm:flex",
          docked ? "bottom-[68px] sm:bottom-[84px] lg:bottom-4" : "bottom-0 sm:bottom-4",
        )}
        style={{
          paddingBottom: docked ? "0.625rem" : "max(0.625rem, env(safe-area-inset-bottom))",
          ...(center !== null ? ({ "--cta-center": `${center}px` } as React.CSSProperties) : {}),
        }}
      >
        <div className="mx-auto flex w-full max-w-4xl items-center gap-2.5 px-4 pt-2.5 sm:px-3">
          <Link href={startHref} className={START_CHAT_CLASS}>
            Start chat →
          </Link>
          <RemixCta {...remix} square />
        </div>
      </div>
    </>
  );
}
