import { getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { genderThemeClass } from "@/lib/auth/demographics";
import { getDiscordOnlineCount } from "@/lib/discord/discord-widget";
import { countUnread } from "@/lib/community/notifications";
import { galleryNavVisible } from "@/lib/community/gallery";
import { AppNav } from "@/components/app-nav";
import { AppThemeShell } from "@/components/app-theme-shell";
import { DiscordInviteModal } from "@/components/discord-invite-modal";

/**
 * The STANDARD app shell for `/chats` and `/chats/import` — the same sidebar +
 * mobile chrome `(app)/layout.tsx` mounts, because these two are ordinary app
 * pages that happen to live in the chats tree (UI URL scheme §14).
 *
 * The gates are NOT here: `../layout.tsx` carries them for the whole tree, so
 * this file is purely the shell (and its sibling `[id]/layout.tsx` is the same
 * shell in `variant="rail"`). This is AppNav's FOURTH mount — a shell change
 * has to land in all of them (see docs/architecture/app-shell-and-navigation.md).
 *
 * `getSession()` is deliberately re-read rather than threaded down from the gate
 * layout: it is not React-cached (that would risk bleeding one user's session
 * into another's request — `current-user.ts` explains why), and Better Auth's
 * cookie cache makes the second read cheap.
 */
export default async function ChatsIndexLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  // isActiveAdmin (admin AND 2FA-satisfied), never a raw role check — auth.md
  // §12 rule 4. Accepts null/undefined, so the optional session needs no guard.
  const isAdmin = isActiveAdmin(session?.user);
  const [discordOnline, unreadNotifications, showGallery] = await Promise.all([
    getDiscordOnlineCount(),
    session?.user?.id ? countUnread(session.user.id) : Promise.resolve(0),
    galleryNavVisible(),
  ]);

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
