"use client";

import * as React from "react";
import { ChevronRight } from "lucide-react";
import { DiscordIcon } from "@/components/brand-icons";
import { track } from "@/lib/analytics/analytics-client";
import { stampMoment } from "@/lib/moments/stamp";

// NEXT_PUBLIC_ vars are inlined at build time — static property access only.
const INVITE_URL = process.env.NEXT_PUBLIC_DISCORD_INVITE_URL;

/**
 * Fires `discord_showcase_shown` once per mount, only when the surface is
 * actually visible (docs/features/discord-growth.md §2.3/§7).
 */
function useShowcaseShown(
  visible: boolean,
  placement: "discover" | "start",
  onlineCount?: number
) {
  const shownRef = React.useRef(false);
  React.useEffect(() => {
    if (!visible || shownRef.current) return;
    shownRef.current = true;
    track("discord_showcase_shown", {
      placement,
      ...(onlineCount === undefined ? {} : { online_count: onlineCount }),
    });
  }, [visible, placement, onlineCount]);
}

/**
 * Quiet community-proof card for Discover: whole card is the Discord invite.
 * Content, not a popup — vanishes entirely when the invite URL is unconfigured,
 * and must never compete with the signup CTA. The online sub-line hides when the
 * count is null (fetch failed / below floor); the card itself still shows.
 */
export function DiscordShowcase({ onlineCount }: { onlineCount: number | null }) {
  const visible = Boolean(INVITE_URL);
  useShowcaseShown(visible, "discover", onlineCount ?? undefined);
  if (!INVITE_URL) return null;

  return (
    <a
      href={INVITE_URL}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => {
        stampMoment("discord_ask", "clicked");
        track("discord_showcase_joined", { placement: "discover" });
      }}
      className="group flex items-center gap-4 rounded-xl border border-border/60 bg-card px-4 py-3.5 transition-colors hover:bg-accent/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-discord/15 text-discord">
        <DiscordIcon className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">
          Join the Char community
        </span>
        {onlineCount != null && (
          <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-online" />
            {onlineCount.toLocaleString()} online on Discord
          </span>
        )}
      </span>
      <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground/70 transition-transform group-hover:translate-x-0.5" />
    </a>
  );
}

/**
 * One-line community attribution for /start/[id] share-link traffic. That
 * route is redirect-only, so logged-out visitors actually land on the auth
 * pages with ?next=/start/... — this renders under the auth card there.
 */
export function DiscordStartAttribution() {
  const visible = Boolean(INVITE_URL);
  useShowcaseShown(visible, "start");
  if (!INVITE_URL) return null;

  return (
    <p className="mt-6 text-center text-sm text-muted-foreground">
      Shared from the Char community ·{" "}
      <a
        href={INVITE_URL}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => {
          stampMoment("discord_ask", "clicked");
          track("discord_showcase_joined", { placement: "start" });
        }}
        className="font-medium text-discord underline-offset-2 hover:underline"
      >
        Join the Discord
      </a>
    </p>
  );
}
