import { redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession } from "@/lib/auth/current-user";
import { isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { onboardingPath } from "@/lib/auth/gate-redirects";

// The gate layout for the WHOLE `/studio` tree. It lives outside the (app)
// route group, and — the `/chats` worked example — gates live here once while
// the SHELLS live in the two child layouts: `(index)/layout.tsx` = the full
// AppShell (the home is a tab-bar destination and needs the mobile chrome),
// `[characterRef]/layout.tsx` = the forced rail (the session canvas owns the
// viewport). docs/architecture/app-shell-and-navigation.md.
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
  if (needsOnboarding(session?.user)) redirect(await onboardingPath());

  return children;
}
