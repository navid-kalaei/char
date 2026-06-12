import type { Metadata, Viewport } from "next";
import "./globals.css";
import { PostHogProvider } from "@/components/posthog-provider";
import { AppFooter } from "@/components/app-footer";

export const metadata: Metadata = {
  title: "Loob — Character Chat",
  description: "Pick a character and start chatting.",
};

// Explicit mobile viewport: device-width + scale 1 so phones don't render the
// desktop layout zoomed out. viewport-fit=cover prepares for safe-area insets.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="flex min-h-dvh flex-col bg-background text-foreground antialiased">
        <PostHogProvider>
          {/* flex-1 keeps the footer at the viewport bottom on short pages
              instead of floating mid-screen. */}
          <div className="flex flex-1 flex-col">{children}</div>
          <AppFooter />
        </PostHogProvider>
      </body>
    </html>
  );
}
