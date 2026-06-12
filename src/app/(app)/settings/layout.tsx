import Link from "next/link";
import { Button } from "@/components/ui/button";
import { DiscordIcon, GithubIcon, RedditIcon, XIcon } from "@/components/brand-icons";
import { SocialIconLink } from "@/components/social-links";
import { SettingsTabs } from "./settings-tabs";

// Server-side gate for the Community section: never render the header with
// zero links inside (each SocialIconLink also self-hides per-platform).
const HAS_SOCIALS = Boolean(
  process.env.NEXT_PUBLIC_DISCORD_INVITE_URL ||
    process.env.NEXT_PUBLIC_SOCIAL_X_URL ||
    process.env.NEXT_PUBLIC_SOCIAL_REDDIT_URL ||
    process.env.NEXT_PUBLIC_SOCIAL_GITHUB_URL
);

const SOCIAL_LINK_CLASS =
  "flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:border-[#5865F2]/50 hover:text-foreground";

// Shared shell for the settings hub: one header + tab bar, with each tab's
// page (Prompt at /settings, Account at /settings/account) rendered below.
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="container mx-auto max-w-3xl py-10">
      <div className="mb-6 flex items-center justify-between">
        <Link href="/library">
          <Button variant="ghost" size="sm">
            ← My characters
          </Button>
        </Link>
        <Link href="/connection">
          <Button variant="outline" size="sm">
            Connection & model →
          </Button>
        </Link>
      </div>
      <header className="mb-4">
        <h1 className="text-3xl font-semibold tracking-tight">Settings</h1>
      </header>
      <SettingsTabs />
      {children}
      {HAS_SOCIALS ? (
        <section className="mt-6 space-y-3 rounded-xl border bg-card p-6">
          <header className="space-y-1">
            <h2 className="text-lg font-semibold">Community</h2>
            <p className="text-sm text-muted-foreground">
              Get help, share characters, and catch new drops first.
            </p>
          </header>
          <div className="flex flex-wrap items-center gap-2">
            <SocialIconLink
              platform="discord"
              location="settings"
              label="Join the loob Discord"
              className={SOCIAL_LINK_CLASS}
            >
              <DiscordIcon className="h-4 w-4 text-[#5865F2]" />
              Discord
            </SocialIconLink>
            <SocialIconLink
              platform="x"
              location="settings"
              label="loob on X"
              className={SOCIAL_LINK_CLASS}
            >
              <XIcon className="h-4 w-4" />X
            </SocialIconLink>
            <SocialIconLink
              platform="reddit"
              location="settings"
              label="loob on Reddit"
              className={SOCIAL_LINK_CLASS}
            >
              <RedditIcon className="h-4 w-4" />
              Reddit
            </SocialIconLink>
            <SocialIconLink
              platform="github"
              location="settings"
              label="loob on GitHub"
              className={SOCIAL_LINK_CLASS}
            >
              <GithubIcon className="h-4 w-4" />
              GitHub
            </SocialIconLink>
          </div>
        </section>
      ) : null}
    </main>
  );
}
