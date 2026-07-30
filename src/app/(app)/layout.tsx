import { redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { genderThemeClass, isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { getDiscordOnlineCount } from "@/lib/discord/discord-widget";
import { countUnread } from "@/lib/community/notifications";
import { galleryNavVisible } from "@/lib/community/gallery";
import { AppNav } from "@/components/app-nav";
import { AppThemeShell } from "@/components/app-theme-shell";
import { DiscordInviteModal } from "@/components/discord-invite-modal";

// Shared shell for the authenticated app. AppNav is the shell itself (sidebar +
// mobile chrome wrapped around the page body), rendered here instead of
// per-page so it stays mounted across navigations: only the body inside swaps,
// so moving between Characters/Chats/Personas/etc. is an instant soft
// transition rather than a full teardown-and-rebuild of the chrome.
//
// Discover (`/`) lives in the (public) group, NOT here — it renders the same
// AppNav shell itself for signed-in viewers. Any change to the shell contract
// has to land in both places.
export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  if (!session?.user) redirect("/login");

  // 18+ gate FIRST: an account with a stored under-18 birthdate is locked out
  // of the whole platform (Char is adults-only). Checked before onboarding so a
  // minor missing gender hits the exit page, not a form whose API rejects them.
  // /eighteen-plus sits outside this route group, so the redirect can't loop.
  if (isMinor(session.user)) redirect(AGE_RESTRICTED_PATH);

  // Demographics gate: every authenticated user fills age + gender once before
  // reaching the app. This is the only place Discord users can be asked (they
  // never see the signup form), so the gate lives here in the shared shell.
  // /onboarding sits outside this route group, so the redirect can't loop.
  if (needsOnboarding(session.user)) redirect("/onboarding");

  // isActiveAdmin (admin AND 2FA-satisfied), never a raw role check — auth.md
  // §12 rule 4. A raw check would light up the admin nav for an admin who has
  // not enrolled, i.e. exactly the cohort the 2FA requirement exists to stop.
  const isAdmin = isActiveAdmin(session.user);
  // Discord count rides the fetch Data Cache (5 min) and is bounded by its own
  // timeout, so it never stalls the shell.
  // Both are per-request shell data; the unread badge is one index-only count
  // (slice 6b). Parallel so neither waits on the other.
  const [discordOnline, unreadNotifications, showGallery] = await Promise.all([
    getDiscordOnlineCount(),
    countUnread(session.user.id),
    galleryNavVisible(),
  ]);

  // Accent theme derived from the user's gender. AppThemeShell carries the
  // CSS-variable scope (display:contents — no layout box) and, for admins only,
  // adds a live switcher to preview each theme without touching stored gender.
  // An empty class (male/undisclosed) is a harmless no-op and keeps the house blue.
  const themeClass = genderThemeClass(session.user.gender);

  return (
    <AppThemeShell initialThemeClass={themeClass} isAdmin={isAdmin}>
      <AppNav
        isAdmin={isAdmin}
        userName={session.user.name ?? ""}
        userEmail={session.user.email ?? ""}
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
