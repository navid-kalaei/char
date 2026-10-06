"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BrandMark,
  DiscordIcon,
  GithubIcon,
  RedditIcon,
  XIcon,
} from "@/components/brand-icons";
import { SocialIconLink, type SocialPlatform } from "@/components/social-links";
import { cn, TOUCH_ZONE } from "@/lib/utils";
import {
  CHARACTERS_PATH,
  IDEA_NEW_PATH,
  CHATS_PATH,
  CHAT_IMPORT_PATH,
  isChatRoom,
  isMyImagePage,
  studioUrl,
} from "@/lib/app-urls";
import { isPublishedImagePage } from "@/lib/community/urls";

// Build-time inlined (static property access only) — gates the Community
// column and the contact strip, which are all Discord-backed. Without it
// they'd render headings over nothing (SocialIconLink returns null).
const HAS_DISCORD = Boolean(process.env.NEXT_PUBLIC_DISCORD_INVITE_URL);

// Discord is deliberately absent here: it gets labeled, first-class entries
// in the Community column and the contact strip, so an unlabeled icon copy
// would be noise. This row is for networks with no other footer home, and
// it vanishes as a block when none are configured.
const SOCIALS: {
  platform: SocialPlatform;
  label: string;
  Icon: typeof DiscordIcon;
}[] = [
  { platform: "x", label: "Char on X", Icon: XIcon },
  { platform: "reddit", label: "Char on Reddit", Icon: RedditIcon },
  { platform: "github", label: "Char on GitHub", Icon: GithubIcon },
];

const HAS_OTHER_SOCIALS = Boolean(
  process.env.NEXT_PUBLIC_SOCIAL_X_URL ||
  process.env.NEXT_PUBLIC_SOCIAL_REDDIT_URL ||
  process.env.NEXT_PUBLIC_SOCIAL_GITHUB_URL,
);

const EXPLORE_LINKS = [
  { href: "/", label: "Discover characters" },
  { href: CHARACTERS_PATH, label: "My characters" },
  { href: CHATS_PATH, label: "Chats" },
];

const CREATE_LINKS = [
  { href: IDEA_NEW_PATH, label: "Create a character" },
  { href: CHAT_IMPORT_PATH, label: "Import a card" },
  { href: "/personas", label: "Personas" },
  { href: "/lorebooks", label: "Lorebooks" },
];

// A column of text links: on touch each gets a finger-sized zone (zones of
// neighbours overlap a little; none of these is a paid action).
const FOOTER_LINK = cn(
  "text-sm text-muted-foreground transition-colors hover:text-foreground",
  TOUCH_ZONE,
);

function FooterColumn({
  title,
  links,
}: {
  title: string;
  links: { href: string; label: string }[];
}) {
  return (
    <div>
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <ul className="mt-3 space-y-2.5">
        {links.map(({ href, label }) => (
          <li key={href}>
            <Link
              href={href}
              className={FOOTER_LINK}
            >
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The signed-in legal micro-row — ONE source for the line "18+ · Terms ·
 * helpline · ©". The root AppFooter renders it on ordinary pages; a full-height
 * surface that suppresses the root footer can mount it inside its own stack
 * instead, so the copy can't fork.
 */
export function FooterLegalLine({
  helplineText,
  helplineUrl,
  className,
}: {
  helplineText: string;
  helplineUrl: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "container mx-auto flex flex-wrap items-center justify-center gap-x-3 gap-y-1 py-6 text-center text-xs text-muted-foreground",
        // Wrapped lines of 16px links are adjacent touch targets: 24px rows on touch (S6).
        "pointer-coarse:gap-y-0 pointer-coarse:*:py-1",
        className,
      )}
    >
      <span className="whitespace-nowrap">
        <span className="font-semibold text-foreground/80">18+</span> ·
        AI-generated fiction
      </span>
      <Link href="/terms" className="transition-colors hover:text-foreground">
        Terms
      </Link>
      <a
        href={helplineUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="transition-colors hover:text-foreground"
      >
        {helplineText}
      </a>
      <span className="whitespace-nowrap">© 2026 Char</span>
    </div>
  );
}

/**
 * Site-wide footer, mounted once in the root layout so it covers public,
 * authenticated, and auth pages alike. Social links resolve from env and
 * vanish individually when unconfigured (see SocialIconLink); the Community
 * column and contact strip are Discord-backed, so they vanish as a block.
 */
export function AppFooter({
  signedIn = false,
  discordOnline = null,
  helplineText,
  helplineUrl,
}: {
  /** Signed-in viewers get the one-line micro-footer; the full sitemap is
      logged-out only (the sidebar + Discord card cover it in-app). */
  signedIn?: boolean;
  /** Live member count from getDiscordOnlineCount — null hides the count. */
  discordOnline?: number | null;
  /** Configurable helpline copy (instance settings — jurisdiction-dependent). */
  helplineText: string;
  helplineUrl: string;
}) {
  const pathname = usePathname();

  // Chat is a full-height app surface: on mobile the page is h-dvh and must
  // not scroll (the composer stays pinned while the message panel scrolls), so
  // a footer there would be unreachable or force page scroll behind the chat.
  if (isChatRoom(pathname)) return null;
  // A studio session is a full-height surface like chat. The home (`/studio`)
  // is an ordinary full-shell page and keeps its footer, as `/chats` does.
  if (pathname?.startsWith(`${studioUrl()}/`)) return null;
  // Signed-in image lightbox (`/i/<id>`) sits in flow inside the rail shell.
  if (signedIn && isPublishedImagePage(pathname)) return null;
  // Same for the private viewer (`/images/<ref>`) — the same rail, in flow.
  if (signedIn && isMyImagePage(pathname)) return null;

  // Signed-in: a single legal micro-row. The mobile tab-bar clearance stays on
  // this footer element (root-layout sibling of the shell — see full variant).
  // 72px is the measured height of AppNav's bar (design 2b: ~64px of content +
  // its 14px bottom pad) rounded UP: over-reserving costs invisible blank space,
  // under-reserving puts the legal line behind a fixed bar. Re-measure if that
  // bar's padding or label size changes.
  if (signedIn) {
    return (
      <footer className="max-lg:pb-[calc(72px+env(safe-area-inset-bottom))]">
        <FooterLegalLine
          helplineText={helplineText}
          helplineUrl={helplineUrl}
        />
      </footer>
    );
  }

  return (
    // The mobile tab bar is `fixed` and this footer is the last thing in the
    // document, so the clearance for it belongs HERE, not inside the app shell:
    // AppFooter renders in the ROOT layout, a sibling of (and outside) AppNav,
    // so padding applied within the shell can never reach it. Signed-out pages
    // have no tab bar and just get a little extra space under the footer.
    <footer className="border-t border-border/60 bg-card/30 max-lg:pb-[calc(72px+env(safe-area-inset-bottom))]">
      <div className="container mx-auto py-10">
        <div className="grid gap-10 md:grid-cols-[minmax(0,1fr)_auto] md:gap-16">
          {/* Brand block: who we are, plus the social row at a size you can
              actually see (h-5 glyphs in finger-sized targets). */}
          <div className="max-w-sm">
            <Link
              href="/"
              className="inline-flex items-center gap-2 text-foreground transition-opacity hover:opacity-80"
            >
              <BrandMark className="h-5 w-5 text-[11px]" />
              <span className="text-sm font-semibold tracking-tight">Char</span>
            </Link>
            <p className="mt-3 text-sm text-muted-foreground">
              Chat with characters you love — or create your own and share them
              with the community.
            </p>
            {HAS_OTHER_SOCIALS && (
              <div className="mt-5 flex items-center gap-1">
                {SOCIALS.map(({ platform, label, Icon }) => (
                  <SocialIconLink
                    key={platform}
                    platform={platform}
                    location="footer"
                    label={label}
                    className="flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Icon className="h-5 w-5" />
                  </SocialIconLink>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-8 sm:grid-cols-3 sm:gap-12">
            <FooterColumn title="Explore" links={EXPLORE_LINKS} />
            <FooterColumn title="Create" links={CREATE_LINKS} />

            {/* Every Community entry opens Discord — it's where the team and
                the community actually answer, including support. */}
            {HAS_DISCORD && (
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  Community
                </h3>
                <ul className="mt-3 space-y-2.5">
                  <li>
                    <SocialIconLink
                      platform="discord"
                      location="footer"
                      label="Join the Char Discord"
                      className={cn(FOOTER_LINK, "inline-flex items-center gap-1.5")}
                    >
                      <DiscordIcon className="h-4 w-4 shrink-0 " />
                      Join our Discord
                      {discordOnline != null && (
                        <span className="text-xs text-muted-foreground/70">
                          · {discordOnline.toLocaleString()} online
                        </span>
                      )}
                    </SocialIconLink>
                  </li>
                  <li>
                    <SocialIconLink
                      platform="discord"
                      location="footer"
                      label="Contact us on Discord"
                      className={FOOTER_LINK}
                    >
                      Contact us
                    </SocialIconLink>
                  </li>
                  <li>
                    <SocialIconLink
                      platform="discord"
                      location="footer"
                      label="Get help on Discord"
                      className={FOOTER_LINK}
                    >
                      Get help
                    </SocialIconLink>
                  </li>
                </ul>
              </div>
            )}
          </div>
        </div>

        {/* 18+ platform strip: always present (all pages except /chat, which
            hides the whole footer for layout reasons — the consent modal covers
            the disclaimer there). */}
        <div className="mt-10 border-t border-border/60 pt-6 text-xs text-muted-foreground">
          <p>
            <span className="font-semibold text-foreground">18+ only.</span> All
            characters and conversations on Char are AI-generated fiction — not
            real people, and not a substitute for professional advice or human
            relationships. Need support?{" "}
            <a
              href={helplineUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium underline underline-offset-4 hover:text-foreground"
            >
              {helplineText}
            </a>
            .
          </p>
        </div>

        <div className="mt-6 flex flex-col gap-2 border-t border-border/60 pt-6 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
          <span>
            © 2026 Char ·{" "}
            <Link
              href="/terms"
              className="underline underline-offset-4 hover:text-foreground"
            >
              Terms
            </Link>
          </span>
          {HAS_DISCORD && (
            <span>
              Questions or feedback?{" "}
              <SocialIconLink
                platform="discord"
                location="footer"
                label="Contact us on Discord"
                className="font-medium text-discord transition-colors hover:text-foreground"
              >
                Contact us on Discord
              </SocialIconLink>
            </span>
          )}
        </div>
      </div>
    </footer>
  );
}
