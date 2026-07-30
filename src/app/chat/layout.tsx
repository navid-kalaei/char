import { redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { genderThemeClass, isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { getDiscordOnlineCount } from "@/lib/discord/discord-widget";
import { countUnread } from "@/lib/community/notifications";
import { galleryNavVisible } from "@/lib/community/gallery";
import { AppThemeShell } from "@/components/app-theme-shell";
import { AppNav } from "@/components/app-nav";

// The chat route lives OUTSIDE the (app) route group, so it never passes through
// (app)/layout.tsx — this layout re-applies the same shell pieces itself:
// AppThemeShell for the gender accent theme (same mapping, localStorage override,
// admin preview switcher), and AppNav as the FORCED icon rail (variant="rail"):
// the sidebar shows as the 64px rail regardless of the user's collapse
// preference, with no expand toggle and no mobile chrome — on phones the chat's
// own art header owns the viewport (no tab bar on chat routes, by design).
//
// Auth is enforced downstream in ChatRoom (requireUserId) and at the edge by
// proxy.ts. The ONBOARDING/age gate is NOT enforced by those, and /chat is
// reachable by direct URL, so enforce it here at the layout level (clean 307),
// matching the (app) and (public) gates. A logged-out visitor has no session and
// is bounced to /login by proxy before reaching this layout — the `?? ""` name
// fallbacks below never paint for real users.
export default async function ChatLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  // 18+ lockout first (stored minor account), then the demographics gate.
  if (isMinor(session?.user)) redirect(AGE_RESTRICTED_PATH);
  if (needsOnboarding(session?.user)) redirect("/onboarding");
  const themeClass = genderThemeClass(session?.user?.gender);
  // isActiveAdmin, not a raw role check (auth.md §12 rule 4). Accepts
  // null/undefined, so the optional session needs no extra guard.
  const isAdmin = isActiveAdmin(session?.user);
  const discordOnline = await getDiscordOnlineCount();
  // The rail carries the bell too (slice 6b) — a shell change made in only one
  // of the three mounts is how they silently diverge.
  const userId = session?.user?.id;
  const unreadNotifications = userId ? await countUnread(userId) : 0;
  const showGallery = await galleryNavVisible();

  return (
    <AppThemeShell initialThemeClass={themeClass} isAdmin={isAdmin}>
      <AppNav
        variant="rail"
        isAdmin={isAdmin}
        userName={session?.user?.name ?? ""}
        userEmail={session?.user?.email ?? ""}
        discordOnline={discordOnline}
        unreadNotifications={unreadNotifications}
        showGallery={showGallery}
      >
        {children}
      </AppNav>
    </AppThemeShell>
  );
}
