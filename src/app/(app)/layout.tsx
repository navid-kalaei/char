import { redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession } from "@/lib/auth/current-user";
import { genderThemeClass, isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { readArchivedIds } from "@/lib/characters/character-archive";
import { getDiscordOnlineCount } from "@/lib/discord/discord-widget";
import { AppNav } from "@/components/app-nav";
import { AppThemeShell } from "@/components/app-theme-shell";
import { DiscordInviteModal } from "@/components/discord-invite-modal";

// Shared shell for the authenticated app. Rendering AppNav here (instead of
// per-page) keeps the nav bar mounted across navigations: only the page body
// below swaps, so moving between Characters/Chats/Personas/etc. is an instant
// soft transition rather than a full teardown-and-rebuild of the chrome.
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

  const isAdmin = session.user.role === "admin";
  // The archived badge only needs the count — read the id set directly instead
  // of listing every character (one small file read vs. a full ST round-trip).
  // Discord count rides the fetch Data Cache (5 min) and is bounded by its
  // own timeout, so it never stalls the shell.
  const [archivedIds, discordOnline] = await Promise.all([
    readArchivedIds(session.user.id),
    getDiscordOnlineCount(),
  ]);
  const archivedCount = archivedIds.size;

  // Accent theme derived from the user's gender. AppThemeShell carries the
  // CSS-variable scope (display:contents — no layout box) and, for admins only,
  // adds a live switcher to preview each theme without touching stored gender.
  // An empty class (male/undisclosed) is a harmless no-op and keeps the house blue.
  const themeClass = genderThemeClass(session.user.gender);

  return (
    <AppThemeShell initialThemeClass={themeClass} isAdmin={isAdmin}>
      <AppNav
        isAdmin={isAdmin}
        archivedCount={archivedCount}
        userName={session.user.name ?? ""}
        userEmail={session.user.email ?? ""}
        discordOnline={discordOnline}
      />
      {children}
      <DiscordInviteModal />
    </AppThemeShell>
  );
}
