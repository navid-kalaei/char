"use client";

// The character hero's CTA row + the sticky Start-chat bar (character hi-fi
// §01 "re-pins to a sticky bar on scroll", §02 "the Start chat bar floats over
// the scroll the whole way down").
//
// One component renders BOTH on the page: the in-flow row (desktop hero; hidden
// below `sm`, where §02 puts no CTA in the hero at all) and the fixed bar. The
// bar shows whenever the in-flow row is out of the viewport — which on mobile is
// always, because the row is display:none there, so the IntersectionObserver
// never reports it visible. Pre-hydration, CSS alone (`hidden max-sm:flex`)
// keeps the mobile bar present so the primary action never depends on JS.
//
// In the Discover OVERLAY the bar is `CharacterCtaDock` instead, mounted by the
// profile at the end of <main>: a `fixed` bar is viewport-relative and hung over
// the sheet's rounded bottom edge and the backdrop (overlay audit F11). A sticky
// bar can't be rendered here — sticky never leaves its parent, and this parent
// is the hero column — so the dock sits where its parent is the whole sheet and
// finds the row through the DOM.

import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { RemixCta, type RemixButtonProps } from "@/components/community/remix-character";

const START_CHAT_CLASS =
  "inline-flex h-11 flex-1 items-center justify-center rounded-xl bg-primary px-5 text-[15px] font-semibold text-primary-foreground shadow-lg shadow-primary/30 transition-colors hover:bg-primary/90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";

/** Marks the in-flow row, which the overlay dock observes. */
const ROW_ATTR = "data-hero-cta-row";

/** `remix` is null for the OWNER: every edit they publish is a new version,
 *  so a remix of their own character would only be a duplicate (the API
 *  refuses it too — `own_character`). */
type CtaProps = {
  startHref: string;
  remix: RemixButtonProps | null;
  /** The primary action's words. Omitted = "Start chat →"; a locked PAID
   *  character says "Unlock for $X" and `startHref` is its unlock URL. */
  startLabel?: string;
};

const START_LABEL = "Start chat →";

/** True once the in-flow row has scrolled out of view (or is display:none). */
function usePinned(row: HTMLElement | null): boolean {
  const [pinned, setPinned] = React.useState(false);
  React.useEffect(() => {
    if (!row) return;
    const obs = new IntersectionObserver(([entry]) => {
      setPinned(!(entry?.isIntersecting ?? true));
    });
    obs.observe(row);
    return () => obs.disconnect();
  }, [row]);
  return pinned;
}

export function CharacterHeroCtas({
  startHref,
  remix,
  startLabel = START_LABEL,
  overlay = false,
}: CtaProps & {
  /** Rendered inside the Discover RouteModal: only the row — the profile
   *  mounts `CharacterCtaDock` at the end of the sheet. */
  overlay?: boolean;
}) {
  const [row, setRow] = React.useState<HTMLDivElement | null>(null);
  const pinned = usePinned(row);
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
    if (overlay || !row) return;
    const footers = document.querySelectorAll("footer");
    const footer = footers[footers.length - 1];
    let footerObs: IntersectionObserver | null = null;
    if (footer) {
      footerObs = new IntersectionObserver(([entry]) => {
        setFooterVisible(entry?.isIntersecting ?? false);
      });
      footerObs.observe(footer);
    }
    const main = row.closest("main");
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
      footerObs?.disconnect();
      ro?.disconnect();
    };
  }, [overlay, row]);

  const inFlow = (
    <div
      ref={setRow}
      {...{ [ROW_ATTR]: "" }}
      className="hidden gap-2.5 pt-1 sm:flex sm:items-center"
    >
      {/* Capped only when Remix rides beside it. Alone (the owner, who gets
          Edit in the action cluster instead) the cap left a hole the width of
          the missing button, so the row read as broken rather than as
          one-action. */}
      <Link href={startHref} className={cn(START_CHAT_CLASS, remix && "max-w-xs")}>
        {startLabel}
      </Link>
      {remix ? <RemixCta {...remix} /> : null}
    </div>
  );
  if (overlay) return inFlow;

  // Every AppShell — guests included — mounts AppNav's fixed tab bar below
  // `lg`; the Start-chat bar docks ABOVE it (the ONE `--tab-bar-clearance`),
  // and the tab bar already owns the safe-area inset.
  return (
    <>
      {inFlow}
      <div
        className={cn(
          "fixed inset-x-0 z-30 border-t border-border bg-background/90 backdrop-blur",
          // Floating pill from sm up; docked full-width bar below.
          "sm:inset-x-auto sm:left-[var(--cta-center,50%)] sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:rounded-2xl sm:border sm:shadow-xl",
          footerVisible ? "hidden" : pinned ? "flex" : "hidden max-sm:flex",
          "bottom-(--tab-bar-clearance) sm:bottom-[calc(var(--tab-bar-clearance)+1rem)] lg:bottom-4",
        )}
        style={{
          paddingBottom: "0.625rem",
          ...(center !== null ? ({ "--cta-center": `${center}px` } as React.CSSProperties) : {}),
        }}
      >
        <BarActions startHref={startHref} remix={remix} startLabel={startLabel} />
      </div>
    </>
  );
}

/**
 * The overlay's bar: `position: sticky` at the bottom of the sheet, so it scrolls
 * with the panel and can never leave it. Same visibility rule as the page bar —
 * pinned once the hero row is out of view, always below `sm`. Mount it as the
 * LAST child of the profile's <main> (its sticky range is its parent).
 */
export function CharacterCtaDock({ startHref, remix, startLabel = START_LABEL }: CtaProps) {
  const [row, setRow] = React.useState<HTMLElement | null>(null);
  const pinned = usePinned(row);
  const find = React.useCallback((el: HTMLDivElement | null) => {
    setRow(el?.closest("main")?.querySelector<HTMLElement>(`[${ROW_ATTR}]`) ?? null);
  }, []);
  return (
    <div
      ref={find}
      className={cn(
        "sticky bottom-0 z-30 -mx-4 mt-6 border-t border-border bg-background/90 backdrop-blur",
        "sm:bottom-4 sm:mx-auto sm:max-w-md sm:rounded-2xl sm:border sm:shadow-xl",
        pinned ? "flex" : "hidden max-sm:flex",
      )}
      style={{ paddingBottom: "max(0.625rem, env(safe-area-inset-bottom))" }}
    >
      <BarActions startHref={startHref} remix={remix} startLabel={startLabel} />
    </div>
  );
}

function BarActions({ startHref, remix, startLabel = START_LABEL }: CtaProps) {
  return (
    <div className="mx-auto flex w-full max-w-4xl items-center gap-2.5 px-4 pt-2.5 sm:px-3">
      <Link href={startHref} className={START_CHAT_CLASS}>
        {startLabel}
      </Link>
      {remix ? <RemixCta {...remix} square /> : null}
    </div>
  );
}
