"use client";

import { track } from "@/lib/analytics/analytics-client";
import { stampMoment } from "@/lib/moments/stamp";

export type SocialPlatform = "discord" | "x" | "reddit" | "github";

// NEXT_PUBLIC_ vars are inlined at build time, so each must be read as a
// static property access — no dynamic process.env[key] lookups.
const SOCIAL_URLS: Record<SocialPlatform, string | undefined> = {
  discord: process.env.NEXT_PUBLIC_DISCORD_INVITE_URL,
  x: process.env.NEXT_PUBLIC_SOCIAL_X_URL,
  reddit: process.env.NEXT_PUBLIC_SOCIAL_REDDIT_URL,
  github: process.env.NEXT_PUBLIC_SOCIAL_GITHUB_URL,
};

/**
 * External social link with the `social_link_clicked` analytics event baked
 * in. The href comes from env (resolved here, not by callers) and the
 * component renders NOTHING when the platform's URL is unconfigured — the
 * "no dead links" guarantee lives in this one place, so server components
 * like PublicHeader can mount it unconditionally.
 */
export function SocialIconLink({
  platform,
  location,
  label,
  className,
  children,
}: {
  platform: SocialPlatform;
  /** Which surface fired the click — per docs/features/discord-growth.md §7. */
  location: "nav" | "footer" | "settings";
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  const href = SOCIAL_URLS[platform];
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      className={className}
      onClick={() => {
        if (platform === "discord") stampMoment("discord_ask", "clicked");
        track("social_link_clicked", { platform, location });
      }}
    >
      {children}
    </a>
  );
}
