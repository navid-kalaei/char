import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import "./globals.css";
import { PostHogProvider } from "@/components/posthog-provider";
import { AnalyticsTracker } from "@/components/analytics-tracker";
import { AppFooter } from "@/components/app-footer";
import { ConsentGate } from "@/components/consent-gate";
import { HydrationMarker } from "@/components/hydration-marker";
import { NavProgress } from "@/components/nav-progress";
import { CONSENT_COOKIE } from "@/lib/auth/consent";
import { getDiscordOnlineCount } from "@/lib/discord/discord-widget";
import { readAdminSettings } from "@/lib/settings/settings";
import { getUserId } from "@/lib/auth/current-user";
import { resolveAppUrl } from "@/lib/billing/app-url";

const DESCRIPTION =
  "AI character chat for adults (18+). Pick a character and start chatting. All characters are AI-generated fiction.";

export const metadata: Metadata = {
  // Same source as og.ts's absoluteUrl(): canonicals (metadataBase-resolved)
  // and og:image URLs (absoluteUrl-built) must share ONE origin, or the two
  // drift the moment only one env var is set. Prod always has BETTER_AUTH_URL
  // (check:env requires it), so the localhost fallback is dev/CI-only.
  metadataBase: new URL(resolveAppUrl()),
  title: "Char — AI Character Chat (18+)",
  description: DESCRIPTION,
  applicationName: "Char",
  appleWebApp: { title: "Char" },
  openGraph: {
    title: "Char — AI Character Chat (18+)",
    description: DESCRIPTION,
    siteName: "Char",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Char — AI Character Chat (18+)",
    description: DESCRIPTION,
  },
  // Sitewide adult self-labels (community architecture §8.1 — honest labels,
  // never classifier evasion): the generic `rating: adult` meta for SafeSearch/
  // crawler classification, plus the RTA (Restricted To Adults) label so
  // parental-control software and filtering DNS can block the whole site.
  // Array value → one <meta name="rating"> tag per entry.
  other: { rating: ["adult", "RTA-5042-1996-1400-1577-RTA"] },
};

// Explicit mobile viewport: device-width + scale 1 so phones don't render the
// desktop layout zoomed out. viewport-fit=cover prepares for safe-area insets.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Resize the layout (not just scroll it) when the soft keyboard opens, so the
  // h-dvh chat layout keeps the composer pinned above it. Inert on desktop.
  interactiveWidget: "resizes-content",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Discord count rides the fetch Data Cache (5 min) and is bounded by its own
  // timeout — never stalls a page render. The consent cookie decides whether
  // the 18+ consent modal is in the SSR HTML (per browser session — see
  // ConsentGate); reading cookies() here makes every route dynamic, which is
  // ~free: the app's pages are force-dynamic already. Helpline/exit copy is
  // instance-configurable (jurisdiction-dependent), read from admin settings.
  const [discordOnline, cookieStore, adminSettings, userId] = await Promise.all([
    getDiscordOnlineCount(),
    cookies(),
    readAdminSettings(),
    getUserId(),
  ]);
  const consented = cookieStore.get(CONSENT_COOKIE)?.value === "1";

  return (
    <html lang="en" className="dark">
      <body className="flex min-h-dvh flex-col bg-background text-foreground antialiased">
        <PostHogProvider>
          <AnalyticsTracker />
          <NavProgress />
          {/* flex-1 keeps the footer at the viewport bottom on short pages
              instead of floating mid-screen. */}
          <div className="flex flex-1 flex-col">{children}</div>
          <AppFooter
            signedIn={Boolean(userId)}
            discordOnline={discordOnline}
            helplineText={adminSettings.helplineText}
            helplineUrl={adminSettings.helplineUrl}
          />
          <ConsentGate
            open={!consented}
            helplineText={adminSettings.helplineText}
            helplineUrl={adminSettings.helplineUrl}
            safeExitUrl={adminSettings.safeExitUrl}
          />
        </PostHogProvider>
        {/* Last, so its effect runs after the rest of the tree has hydrated. */}
        <HydrationMarker />
      </body>
    </html>
  );
}
