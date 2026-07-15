import type { Metadata, Viewport } from "next";
import "./globals.css";
import { PostHogProvider } from "@/components/posthog-provider";
import { AnalyticsTracker } from "@/components/analytics-tracker";
import { AppFooter } from "@/components/app-footer";
import { getDiscordOnlineCount } from "@/lib/discord/discord-widget";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.BETTER_AUTH_URL || "https://char.chat"),
  title: "Char — Character Chat",
  description: "Pick a character and start chatting.",
  applicationName: "Char",
  appleWebApp: { title: "Char" },
  openGraph: {
    title: "Char — Character Chat",
    description: "Pick a character and start chatting.",
    siteName: "Char",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Char — Character Chat",
    description: "Pick a character and start chatting.",
  },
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
  // Cached 5 min in the fetch Data Cache and bounded by its own timeout —
  // never stalls a page render (see getDiscordOnlineCount).
  const discordOnline = await getDiscordOnlineCount();

  return (
    <html lang="en" className="dark">
      <body className="flex min-h-dvh flex-col bg-background text-foreground antialiased">
        <PostHogProvider>
          <AnalyticsTracker />
          {/* flex-1 keeps the footer at the viewport bottom on short pages
              instead of floating mid-screen. */}
          <div className="flex flex-1 flex-col">{children}</div>
          <AppFooter discordOnline={discordOnline} />
        </PostHogProvider>
      </body>
    </html>
  );
}
