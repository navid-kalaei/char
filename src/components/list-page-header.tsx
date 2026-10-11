import * as React from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { PageTitle } from "@/components/page";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The header every list page opens with: title and one-line summary on the
 * left, the page's ONE primary action on the right (where `/characters` and
 * `/lorebooks` already keep theirs), and — when the page has states to switch
 * between — the tab strip beneath. `/chats` and `/s` share it so they cannot
 * drift apart.
 *
 * On a phone the action shares the TITLE's row and the summary runs full
 * width beneath (stacked, a long summary pushed the button onto a row of its
 * own and ~60px of content off the first screen); from `sm` it is the original
 * shape — title + summary left, action bottom-right. Spacing has a phone step
 * too: a 56px app header does not need desktop air under it (M-7).
 *
 * The divider belongs to whichever element is LAST in the block: the header's
 * own rule when there are no tabs, the tab strip's underline when there are
 * (two stacked rules read as a mistake). Presentation only — the summary is a
 * live region because a search/filter changes it without a navigation.
 */
export function ListPageHeader({
  title,
  summary,
  action,
  tabs,
}: {
  title: string;
  summary?: React.ReactNode;
  action?: React.ReactNode;
  /** The strip beneath: a `<TabsList>` (inside its `<Tabs>` root) when the
   *  views are client state, or `<LinkTabs>` when they are URLs. */
  tabs?: React.ReactNode;
}) {
  return (
    <header className={cn("mb-4 sm:mb-6", !tabs && "border-b pb-4 sm:pb-6")}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1">
        <PageTitle className={cn(!action && "col-span-2")}>{title}</PageTitle>
        {action ? (
          <div className="col-start-2 row-start-1 sm:row-span-2 sm:self-end">{action}</div>
        ) : null}
        {summary ? (
          <p
            className={cn("col-span-2 text-sm text-muted-foreground", action && "sm:col-span-1")}
            aria-live="polite"
          >
            {summary}
          </p>
        ) : null}
      </div>
      {tabs ? <div className="mt-4 sm:mt-6">{tabs}</div> : null}
    </header>
  );
}

/**
 * The tab strip whose tabs are LINKS — URL-backed views (`/favorites?tab=`) or
 * sibling pages (`/characters` ↔ `/ideas`) — drawn exactly like `ui/tabs`'
 * `TabsTrigger`, so a state switch and a page switch read the same. A link is
 * not an ARIA tab (no panel, no roving focus): it is a `<nav>` of anchors with
 * `aria-current`, which is what a shareable, middle-clickable tab is. ONE
 * declaration: `/favorites` and the profile page each used to spell the class
 * string themselves.
 */
export type LinkTab = {
  key: string;
  href: string;
  label: string;
  active: boolean;
  /** Shown beside the label; omitted at zero (a "0" is noise, not information). */
  count?: number;
  /** PostHog `data-attr`. */
  attr?: string;
};

export function LinkTabs({
  label,
  tabs,
  className,
}: {
  /** The `<nav>`'s accessible name ("Favorite types"). */
  label: string;
  tabs: readonly LinkTab[];
  className?: string;
}) {
  return (
    <nav aria-label={label} className={cn("flex gap-5 border-b border-border", className)}>
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          aria-current={tab.active ? "page" : undefined}
          data-attr={tab.attr}
          className={cn(
            "-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 pb-3 text-[13px] transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ring-offset-background pointer-coarse:min-h-11",
            tab.active
              ? "border-primary font-semibold text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {tab.label}
          {tab.count !== undefined && tab.count > 0 ? (
            <span className="font-mono text-[10px] tabular-nums text-muted-foreground/70">{tab.count}</span>
          ) : null}
        </Link>
      ))}
    </nav>
  );
}

/**
 * A list page's "create" action (M-30). On a phone it is the top bar's "+"
 * icon button — Apple's nav-bar Add, Material's top-app-bar action — named by
 * its aria-label; a full labelled primary button beside the title outweighed
 * the page. From `sm` it is the labelled button.
 */
export function ListPageCreateAction({ href, label }: { href: string; label: string }) {
  return (
    <>
      <Link
        href={href}
        aria-label={label}
        className={cn(buttonVariants({ variant: "outline", size: "icon-lg" }), "sm:hidden")}
      >
        <Plus className="size-4" aria-hidden />
      </Link>
      <Link href={href} className={cn(buttonVariants(), "gap-2 max-sm:hidden")}>
        <Plus className="size-4" aria-hidden />
        {label}
      </Link>
    </>
  );
}
