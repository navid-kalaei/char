import { getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { genderThemeClass } from "@/lib/auth/demographics";
import { getDiscordOnlineCount } from "@/lib/discord/discord-widget";
import { countUnread } from "@/lib/community/notifications";
import { galleryNavVisible } from "@/lib/community/gallery";
import { AppNav } from "@/components/app-nav";
import { AppThemeShell } from "@/components/app-theme-shell";
import { DiscordInviteModal } from "@/components/discord-invite-modal";

/**
 * THE standard app shell — `AppThemeShell` + `AppNav` (sidebar + mobile chrome)
 * + the Discord invite modal, with the per-request shell data (Discord count,
 * unread badge, gallery nav flag) read here. ONE definition, the twin of
 * `RailShell`: it is mounted by `(app)/layout.tsx`, `chats/(index)/layout.tsx`
 * and `images/(index)/layout.tsx`, and before this file each of those was a
 * hand-copy of the same 15 lines — the drift the app-shell doc warns about
 * (docs/architecture/app-shell-and-navigation.md).
 *
 * Carries NO gates: the calling layout owns those. `getSession()` is re-read
 * rather than threaded in — it is not React-cached on purpose (current-user.ts
 * explains why), and Better Auth's cookie cache makes the second read cheap.
 */
export async function AppShell({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  // isActiveAdmin (admin AND 2FA-satisfied), never a raw role check — auth.md
  // §12 rule 4. Accepts null/undefined, so the optional session needs no guard.
  const isAdmin = isActiveAdmin(session?.user);
  // Discord count rides the fetch Data Cache (5 min) and is bounded by its own
  // timeout; the unread badge is one index-only count. Parallel so neither
  // waits on the other.
  const [discordOnline, unreadNotifications, showGallery] = await Promise.all([
    getDiscordOnlineCount(),
    session?.user?.id ? countUnread(session.user.id) : Promise.resolve(0),
    galleryNavVisible(),
  ]);

  // Accent theme derived from the user's gender; an empty class (male /
  // undisclosed) is a harmless no-op and keeps the house blue.
  return (
    <AppThemeShell initialThemeClass={genderThemeClass(session?.user?.gender)} isAdmin={isAdmin}>
      <AppNav
        isAdmin={isAdmin}
        userName={session?.user?.name ?? ""}
        userEmail={session?.user?.email ?? ""}
        discordOnline={discordOnline}
        unreadNotifications={unreadNotifications}
        showGallery={showGallery}
      >
        {children}
      </AppNav>
      <DiscordInviteModal />
    </AppThemeShell>
  );
}
