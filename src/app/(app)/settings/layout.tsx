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
  "flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:border-discord-brand/50 hover:text-foreground";

// Shared shell for the settings hub: one header + tab bar, with each tab's
// page (Prompt at /settings, Connection at /settings/connection, Account at
// /settings/account, …) rendered below.
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    // max-w-3xl (was max-w-form): the billing dashboard's chart + record
    // tables need the width; the form pages are stacked cards and tolerate it.
    <main className="container mx-auto max-w-3xl py-10">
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
              label="Join the Char Discord"
              className={SOCIAL_LINK_CLASS}
            >
              <DiscordIcon className="h-4 w-4 text-discord-brand" />
              Discord
            </SocialIconLink>
            <SocialIconLink
              platform="x"
              location="settings"
              label="Char on X"
              className={SOCIAL_LINK_CLASS}
            >
              <XIcon className="h-4 w-4" />X
            </SocialIconLink>
            <SocialIconLink
              platform="reddit"
              location="settings"
              label="Char on Reddit"
              className={SOCIAL_LINK_CLASS}
            >
              <RedditIcon className="h-4 w-4" />
              Reddit
            </SocialIconLink>
            <SocialIconLink
              platform="github"
              location="settings"
              label="Char on GitHub"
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
