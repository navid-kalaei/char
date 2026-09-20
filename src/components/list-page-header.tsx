import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * The header every list page opens with: title and one-line summary on the
 * left, the page's ONE primary action on the right (where `/characters` and
 * `/lorebooks` already keep theirs), and — when the page has states to switch
 * between — the tab strip beneath. `/chats` and `/s` share it so they cannot
 * drift apart.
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
    <header className={cn("mb-6", !tabs && "border-b pb-6")}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
          {summary ? (
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {summary}
            </p>
          ) : null}
        </div>
        {action}
      </div>
      {tabs ? <div className="mt-6">{tabs}</div> : null}
    </header>
  );
}
