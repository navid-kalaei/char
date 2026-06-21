"use client";

import { useState } from "react";
import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface Props {
  /** Top action row content (back link + persona picker), server-rendered. */
  topRow: React.ReactNode;
  /** The chat history rail (character card + chat list), server-rendered. */
  rail: React.ReactNode;
  /** The chat panel (client component), passed through untouched. */
  panel: React.ReactNode;
}

/**
 * Layout shell for the chat page. At `lg` and up it reproduces the original
 * two-column grid exactly. Below `lg` the rail leaves the page flow and
 * becomes a left slide-over drawer, so the conversation owns the viewport
 * and the composer stays visible — instead of stacking the whole history
 * list above the chat.
 *
 * The rail/panel stay server-rendered; this wrapper only owns the one piece
 * of client state (drawer open) that the server component can't.
 */
export function ChatMobileShell({ topRow, rail, panel }: Props) {
  const [open, setOpen] = useState(false);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 lg:gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {topRow}
        {/* Mobile-only: opens the history drawer. Hidden at lg where the
            rail is a static column. */}
        <Button
          variant="outline"
          size="sm"
          className="lg:hidden"
          onClick={() => setOpen(true)}
          aria-expanded={open}
          data-testid="open-history-drawer"
        >
          <History className="mr-1.5 h-4 w-4" /> Chats
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[260px_1fr] lg:gap-6">
        {open ? (
          <div
            className="fixed inset-0 z-40 bg-black/70 lg:hidden"
            onClick={() => setOpen(false)}
            aria-hidden
          />
        ) : null}
        {/* One render of the rail, CSS-switched: off-canvas sheet on mobile,
            plain grid column at lg. Tapping any link inside (open a chat,
            view profile) dismisses the drawer. */}
        <div
          onClickCapture={(e) => {
            if ((e.target as HTMLElement).closest("a")) setOpen(false);
          }}
          className={cn(
            "fixed inset-y-0 left-0 z-50 flex w-[300px] max-w-[85vw] flex-col overflow-y-auto bg-background p-4 shadow-xl transition-transform duration-200",
            // Keep the drawer's content clear of the notch / home indicator on
            // mobile. max-lg: so the lg:p-0 static-column reset stays untouched.
            "max-lg:[padding-left:max(1rem,env(safe-area-inset-left))] max-lg:[padding-top:max(1rem,env(safe-area-inset-top))] max-lg:[padding-bottom:max(1rem,env(safe-area-inset-bottom))]",
            "lg:static lg:z-auto lg:w-auto lg:max-w-none lg:translate-x-0 lg:overflow-visible lg:bg-transparent lg:p-0 lg:shadow-none lg:transition-none",
            open ? "translate-x-0" : "-translate-x-full"
          )}
        >
          {rail}
        </div>

        <div className="flex min-h-0 flex-1 flex-col">{panel}</div>
      </div>
    </div>
  );
}
