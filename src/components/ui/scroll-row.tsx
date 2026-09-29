"use client";

// The ONE sideways-scrolling row for tab strips and pill rows that can be wider
// than a phone. A hand-rolled `overflow-x-auto` row with its scrollbar hidden
// reads as "these are all the tabs": at 360 px the settings strip hid Usage and
// cut the active Billing tab, the admin nav pushed the whole page body sideways,
// and nothing said the row scrolled (visual triage S4). This row:
// - fades whichever edge still hides items (the `edge-fade-*` utilities), and
//   goes solid once it fits or you reach an end;
// - scrolls the active item (`aria-current` or `aria-selected="true"`)
//   into view, horizontally only: `scrollIntoView` would also move the PAGE to
//   a strip that sits below the fold (the profile tabs do);
// - never lets an item shrink, so a two-word tab can't wrap inside itself;
// - `underline` draws a tab strip's bottom rule. Not `border-b`: overflow clips
//   at the padding box, so a tab's `-mb-px` underline that overlaps the border
//   was cut to 1 px. The rule is an inset shadow in a 1 px bottom padding —
//   the same geometry, inside the clip.

import * as React from "react";
import { cn } from "@/lib/utils";

type Fade = "none" | "start" | "end" | "both";

const FADE_CLASS: Record<Fade, string> = {
  none: "",
  start: "edge-fade-start",
  end: "edge-fade-end",
  both: "edge-fade-both",
};

/** Matches the 3rem the `edge-fade-*` utilities fade over (globals.css). */
const FADE_PX = 48;

function fadeOf(el: HTMLElement): Fade {
  const start = el.scrollLeft > 1;
  const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
  return start && end ? "both" : start ? "start" : end ? "end" : "none";
}

export function ScrollRow({
  as: Tag = "div",
  underline = false,
  className,
  onScroll,
  children,
  ...rest
}: React.HTMLAttributes<HTMLElement> & { as?: "div" | "nav"; underline?: boolean }) {
  const ref = React.useRef<HTMLElement | null>(null);
  const activeRef = React.useRef<Element | null>(null);
  const [fade, setFade] = React.useState<Fade>("none");

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setFade(fadeOf(el)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Every render, but it only scrolls when the active ITEM changed (a tab
  // navigation), so a re-render mid-swipe never yanks the row back.
  React.useEffect(() => {
    const row = ref.current;
    const active = row?.querySelector(
      '[aria-current="page"], [aria-current="true"], [aria-selected="true"]',
    ) ?? null;
    if (!row || !active || active === activeRef.current) return;
    activeRef.current = active;
    const r = row.getBoundingClientRect();
    const a = active.getBoundingClientRect();
    if (a.left < r.left + FADE_PX || a.right > r.right - FADE_PX) {
      row.scrollLeft += (a.left + a.right) / 2 - (r.left + r.right) / 2;
    }
  });

  return (
    <Tag
      ref={(el: HTMLElement | null) => {
        ref.current = el;
      }}
      className={cn(
        "flex overflow-x-auto [scrollbar-width:none] *:shrink-0 [&::-webkit-scrollbar]:hidden",
        underline && "pb-px shadow-[inset_0_-1px_0_var(--color-border)]",
        FADE_CLASS[fade],
        className,
      )}
      onScroll={(e) => {
        setFade(fadeOf(e.currentTarget));
        onScroll?.(e);
      }}
      {...rest}
    >
      {children}
    </Tag>
  );
}
