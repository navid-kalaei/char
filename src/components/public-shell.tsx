import { getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { genderThemeClass } from "@/lib/auth/demographics";
import { getDiscordOnlineCount } from "@/lib/discord/discord-widget";
import { countUnread } from "@/lib/community/notifications";
import { galleryNavVisible } from "@/lib/community/gallery";
import { AppNav } from "@/components/app-nav";
import { AppThemeShell } from "@/components/app-theme-shell";
import { PublicHeader } from "@/components/public-header";

/**
 * THE public-page shell — the dual-state wrap every logged-out-reachable page
 * gets (set by community slice 1b; Discover and `/u/[handle]` mount it today,
 * `/c/` `/s/` `/p/` `/gallery` `/t/` reuse it as they ship).
 *
 * Signed in → the same AppThemeShell + AppNav chrome as every (app) page (the
 * sidebar stays persistent as the user moves between public and private
 * surfaces); logged out → the lightweight PublicHeader bar. ONE definition on
 * purpose: the app shell is already mounted in multiple places
 * (docs/architecture/app-shell-and-navigation.md) and each hand-copied wrap is
 * a divergence waiting to happen.
 *
 * Resolves its own session (cheap — Better Auth's cookie cache; getSession is
 * deliberately not memoized, see current-user.ts) and Discord count (5-min fetch
 * Data Cache), so pages just wrap their body:
 *
 *   return <PublicShell>{body}</PublicShell>;
 */
export async function PublicShell({ children }: { children: React.ReactNode }) {
  const [session, discordOnline] = await Promise.all([
    getSession(),
    getDiscordOnlineCount(),
  ]);
  const user = session?.user ?? null;

  if (!user) {
    return (
      <>
        <PublicHeader discordOnline={discordOnline} />
        {children}
      </>
    );
  }

  // One evaluation, both mounts: isActiveAdmin (admin AND 2FA-satisfied), not a
  // raw role check — auth.md §12 rule 4. This is the THIRD AppNav mount, so a
  // raw check here would have diverged from the two layouts that were fixed.
  const admin = isActiveAdmin(user);

  return (
    <AppThemeShell initialThemeClass={genderThemeClass(user.gender)} isAdmin={admin}>
      <AppNav
        isAdmin={admin}
        userName={user.name ?? ""}
        userEmail={user.email ?? ""}
        discordOnline={discordOnline}
        unreadNotifications={await countUnread(user.id)}
        showGallery={await galleryNavVisible()}
      >
        {children}
      </AppNav>
    </AppThemeShell>
  );
}
