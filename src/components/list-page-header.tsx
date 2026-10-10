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
  /** A `<TabsList>` — must sit inside its `<Tabs>` root. */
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
