"use client";

import { usePathname } from "next/navigation";
import { MessagesSquare } from "lucide-react";
import {
  DiscordIcon,
  GithubIcon,
  RedditIcon,
  XIcon,
} from "@/components/brand-icons";
import {
  SocialIconLink,
  type SocialPlatform,
} from "@/components/social-links";

// Discord leads (it's the channel we're funneling into) and gets its brand
// blurple on hover; the rest just brighten.
const SOCIALS: {
  platform: SocialPlatform;
  label: string;
  Icon: typeof DiscordIcon;
  hoverClass: string;
}[] = [
  {
    platform: "discord",
    label: "Join the loob Discord",
    Icon: DiscordIcon,
    hoverClass: "hover:text-[#5865F2]",
  },
  { platform: "x", label: "loob on X", Icon: XIcon, hoverClass: "hover:text-foreground" },
  {
    platform: "reddit",
    label: "loob on Reddit",
    Icon: RedditIcon,
    hoverClass: "hover:text-foreground",
  },
  {
    platform: "github",
    label: "loob on GitHub",
    Icon: GithubIcon,
    hoverClass: "hover:text-foreground",
  },
];

/**
 * Site-wide footer, mounted once in the root layout so it covers public,
 * authenticated, and auth pages alike. Social links resolve from env and
 * vanish individually when unconfigured (see SocialIconLink).
 */
export function AppFooter() {
  const pathname = usePathname();

  // Chat is a full-height app surface: on mobile the page is h-dvh and must
  // not scroll (the composer stays pinned while the message panel scrolls), so
  // a footer there would be unreachable or force page scroll behind the chat.
  if (pathname?.startsWith("/chat")) return null;

  return (
    <footer className="border-t border-border/60">
      <div className="container mx-auto flex h-14 items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-gradient-to-br from-primary to-primary/70 text-primary-foreground">
            <MessagesSquare className="h-3 w-3" />
          </span>
          <span className="text-sm font-semibold tracking-tight">loob</span>
          <span className="truncate text-xs text-muted-foreground">© 2026 loob</span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {SOCIALS.map(({ platform, label, Icon, hoverClass }) => (
            <SocialIconLink
              key={platform}
              platform={platform}
              location="footer"
              label={label}
              className={`flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/60 ${hoverClass} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
            >
              <Icon className="h-4 w-4" />
            </SocialIconLink>
          ))}
        </div>
      </div>
    </footer>
  );
}
