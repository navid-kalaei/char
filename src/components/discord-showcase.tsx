"use client";

import * as React from "react";
import { track } from "@/lib/analytics/analytics-client";
import { recordDiscordClick } from "@/lib/discord/discord-funnel";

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
 * Quiet community-proof strip for Discover: live online count + community
 * framing. Content, not a popup — renders nothing when the count is null
 * (fetch failed / below floor) or the invite URL is unconfigured, and must
 * never compete with the signup CTA.
 */
export function DiscordShowcase({ onlineCount }: { onlineCount: number | null }) {
  const visible = Boolean(INVITE_URL) && onlineCount !== null;
  useShowcaseShown(visible, "discover", onlineCount ?? undefined);
  if (!visible || !INVITE_URL) return null;

  return (
    <section className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border bg-card/40 px-4 py-3 text-sm text-muted-foreground">
      <span className="flex items-center gap-2">
        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-emerald-500" />
        <span>
          <span className="font-medium text-foreground">{onlineCount} people online</span>{" "}
          in the Char Discord
        </span>
      </span>
      <span>
        Characters shared by the char community — new drops land in Discord first.
      </span>
      <a
        href={INVITE_URL}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => {
          recordDiscordClick();
          track("discord_showcase_joined", { placement: "discover" });
        }}
        className="font-medium text-[#5865F2] underline-offset-2 hover:underline"
      >
        Join →
      </a>
    </section>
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
          recordDiscordClick();
          track("discord_showcase_joined", { placement: "start" });
        }}
        className="font-medium text-[#5865F2] underline-offset-2 hover:underline"
      >
        Join the Discord
      </a>
    </p>
  );
}
