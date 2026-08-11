import { redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { genderThemeClass, isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { AppThemeShell } from "@/components/app-theme-shell";
import { AppNav } from "@/components/app-nav";

// The studio lives OUTSIDE the (app) route group (like /chat), so this layout
// re-applies the shell itself: AppThemeShell + the forced 52px icon rail — the
// canvas wants the viewport, and the nav stays one click away. This is the
// FOURTH shell mount (docs/architecture/app-shell-and-navigation.md documents
// all four); keep its prop list identical to chat/layout.tsx.
//
// Gate order matches every other layout (auth.md §13): the 18+ lockout first,
// then onboarding — a clean 307 from the layout, never a page meta-refresh.
// proxy.ts already bounces cookie-less visitors to /login before this runs;
// pages additionally call requireUserId().
export default async function StudioLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  if (isMinor(session?.user)) redirect(AGE_RESTRICTED_PATH);
  if (needsOnboarding(session?.user)) redirect("/onboarding");
  const themeClass = genderThemeClass(session?.user?.gender);
  const isAdmin = isActiveAdmin(session?.user);

  return (
    <AppThemeShell initialThemeClass={themeClass} isAdmin={isAdmin}>
      <AppNav
        variant="rail"
        isAdmin={isAdmin}
        userName={session?.user?.name ?? ""}
        userEmail={session?.user?.email ?? ""}
      >
        {children}
      </AppNav>
    </AppThemeShell>
  );
}
