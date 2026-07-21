import { redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession } from "@/lib/auth/current-user";
import { genderThemeClass, isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { AppThemeShell } from "@/components/app-theme-shell";

// The chat route lives OUTSIDE the (app) route group, so it never passes through
// (app)/layout.tsx and wouldn't otherwise inherit the gender accent theme — which
// is why /chat rendered with the default-blue --primary/--ring. Re-apply the same
// AppThemeShell here so chat matches the rest of the app: same gender→accent
// mapping, the same localStorage override, and the admin preview switcher.
//
// Auth is enforced downstream in ChatRoom (requireUserId) and at the edge by
// proxy.ts. The ONBOARDING/age gate is NOT enforced by those, and /chat is
// reachable by direct URL, so enforce it here at the layout level (clean 307),
// matching the (app) and (public) gates. A logged-out visitor has no session and
// is bounced to /login by proxy before reaching this layout.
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
  const isAdmin = session?.user?.role === "admin";

  return (
    <AppThemeShell initialThemeClass={themeClass} isAdmin={isAdmin}>
      {children}
    </AppThemeShell>
  );
}
