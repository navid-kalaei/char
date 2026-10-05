"use client";

// shadcn Tabs (Base UI), trimmed to what the app uses and drawn as the platform's
// underline strip — the same look `/favorites` and the profile page already
// have, so a state switch reads identically everywhere.
//
// This is the CLIENT-STATE tab: the active value lives in a parent's state, and
// Base UI supplies the ARIA tabs contract (roving tabindex, arrow/Home/End keys,
// tab ↔ panel ids). It is deliberately NOT what `/favorites` or the profile use:
// those tabs are LINKS to URL-backed server state (shareable, crawlable, one
// navigation per tab), which a controlled-value component cannot model. Reach
// for this one when the data is already in the browser (`/chats`, `/import`).

import * as React from "react";
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cn } from "@/lib/utils";

function Tabs(props: TabsPrimitive.Root.Props) {
  return <TabsPrimitive.Root data-slot="tabs" {...props} />;
}

function TabsList({ className, ...props }: TabsPrimitive.List.Props) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      // Arrow keys switch the tab, not just move focus (the behaviour this
      // strip has always had).
      activateOnFocus
      className={cn("flex gap-5 border-b border-border", className)}
      {...props}
    />
  );
}

function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent pb-3 text-[13px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ring-offset-background data-active:border-primary data-active:font-semibold data-active:text-foreground pointer-coarse:min-h-11",
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn("focus-visible:outline-hidden", className)}
      {...props}
    />
  );
}

/** The small mono count beside a tab label — omit it when there is nothing to
 *  count (`/favorites` drops a zero rather than printing "0"). */
function TabCount({ children }: { children: React.ReactNode }) {
  return (
    <span className="font-mono text-[10px] tabular-nums text-muted-foreground/70">{children}</span>
  );
}

export { Tabs, TabsList, TabsTrigger, TabsContent, TabCount };
