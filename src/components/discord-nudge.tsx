"use client";

import * as React from "react";
import { DiscordIcon } from "@/components/brand-icons";
import { track } from "@/lib/analytics/analytics-client";
import { stampMoment } from "@/lib/moments/stamp";
import { cn, TOUCH_ZONE } from "@/lib/utils";

// NEXT_PUBLIC_ vars are inlined at build time — static property access only.
const INVITE_URL = process.env.NEXT_PUBLIC_DISCORD_INVITE_URL;

export type NudgeContext = "import" | "publish" | "error" | "empty_state";

const COPY: Record<NudgeContext, string> = {
  import: "Find more cards and share yours in our Discord.",
  publish: "Announce it in Discord.",
  error: "Get help in Discord",
  empty_state: "Stuck for ideas? Grab character drops in our Discord.",
};

/**
 * Contextual post-value Discord nudge (docs/features/discord-growth.md §2.5).
 * Self-gating: renders nothing when the invite URL is unconfigured, so call
 * sites can mount it unconditionally. Fires `discord_nudge_shown` once per
 * mount — "shown" means "this appearance", so a banner that remounts on a
 * second import legitimately counts again.
 */
export function DiscordNudge({
  context,
  variant = "card",
  title,
  className,
}: {
  context: NudgeContext;
  /** "card" = bordered inline card; "link" = bare anchor for tight slots (chat error bar). */
  variant?: "card" | "link";
  /** Optional bold lead-in line for the card variant (e.g. "Published ✓"). */
  title?: string;
  className?: string;
}) {
  const shownRef = React.useRef(false);
  React.useEffect(() => {
    if (!INVITE_URL || shownRef.current) return;
    shownRef.current = true;
    track("discord_nudge_shown", { context });
  }, [context]);

  if (!INVITE_URL) return null;

  const joined = () => {
    stampMoment("discord_ask", "clicked");
    track("discord_nudge_joined", { context });
  };

  if (variant === "link") {
    return (
      <a
        href={INVITE_URL}
        target="_blank"
        rel="noopener noreferrer"
        onClick={joined}
        className={cn(
          "font-medium underline underline-offset-2 hover:opacity-80",
          TOUCH_ZONE,
          className
        )}
      >
        {COPY[context]}
      </a>
    );
  }

  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-xl border bg-card px-4 py-3 text-sm",
        className
      )}
    >
      <DiscordIcon className="h-5 w-5 shrink-0 text-discord-brand" />
      <div className="min-w-0 flex-1 text-left">
        {title ? <div className="font-medium text-foreground">{title}</div> : null}
        <div className="text-muted-foreground">{COPY[context]}</div>
      </div>
      <a
        href={INVITE_URL}
        target="_blank"
        rel="noopener noreferrer"
        onClick={joined}
        className={cn("shrink-0 font-medium text-discord-brand underline-offset-2 hover:underline", TOUCH_ZONE)}
      >
        Join →
      </a>
    </div>
  );
}
