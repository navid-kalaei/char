import Link from "next/link";
import { Button } from "@/components/ui/button";
import { BrandMark, DiscordIcon } from "@/components/brand-icons";
import { SocialIconLink } from "@/components/social-links";

// Minimal chrome for logged-out visitors — the full AppNav is authenticated
// (sign-out, per-user sections), so public pages get their own light bar.
// NOT sticky: Discover's toolbar below sticks at top-0 now that the signed-in
// shell has no top bar, so a sticky header here would sit under it and collide.
// (Lived inside (public)/page.tsx until /u/[handle] needed the same bar —
// mounted via PublicShell, never copied per page.)
export function PublicHeader({ discordOnline }: { discordOnline: number | null }) {
  return (
    <header className="border-b border-border/60 bg-background">
      {/* Same 110rem ceiling as the Discover body so the edges align. */}
      <div className="mx-auto flex h-14 w-full max-w-[110rem] items-center gap-3 px-4 lg:px-8">
        <Link
          href="/"
          className="flex shrink-0 items-center gap-2 text-foreground transition-opacity hover:opacity-80"
        >
          <BrandMark className="h-[26px] w-[26px] text-[14px]" />
          <span className="text-[15.5px] font-semibold -tracking-[0.01em]">Char</span>
        </Link>
        <div className="flex flex-1 items-center justify-end gap-2">
          {/* Branded to match the AppNav Discord button — community zone
              first, set apart from the auth actions by the divider. */}
          <SocialIconLink
            platform="discord"
            location="nav"
            label="Join the Char Discord"
            className="flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-md border border-discord/50 bg-discord/15 px-2.5 text-sm font-medium text-discord transition-colors hover:bg-discord/30 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <DiscordIcon className="h-4 w-4" />
            <span className="hidden sm:inline">
              Discord
              {discordOnline != null && (
                <span className="text-discord/70">
                  {" "}
                  · {discordOnline.toLocaleString()} online
                </span>
              )}
            </span>
          </SocialIconLink>
          {process.env.NEXT_PUBLIC_DISCORD_INVITE_URL && (
            <div className="mx-1 h-6 w-px bg-border" aria-hidden />
          )}
          {/* h-11 across the row: these are the logged-out shell's only
              controls and they have to clear the 44px touch target. */}
          <Link href="/login">
            <Button variant="ghost" size="sm" className="h-11">
              Sign in
            </Button>
          </Link>
          <Link href="/signup">
            <Button size="sm" className="h-11">
              Create account
            </Button>
          </Link>
        </div>
      </div>
    </header>
  );
}
