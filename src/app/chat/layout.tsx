import { getSession } from "@/lib/auth/current-user";
import { genderThemeClass } from "@/lib/auth/demographics";
import { AppThemeShell } from "@/components/app-theme-shell";

// The chat route lives OUTSIDE the (app) route group, so it never passes through
// (app)/layout.tsx and wouldn't otherwise inherit the gender accent theme — which
// is why /chat rendered with the default-blue --primary/--ring. Re-apply the same
// AppThemeShell here so chat matches the rest of the app: same gender→accent
// mapping, the same localStorage override, and the admin preview switcher.
//
// Auth is enforced downstream in ChatRoom; this layout only resolves the accent
// and is a harmless no-op (empty class) when there's no session.
export default async function ChatLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  const user = session?.user as { gender?: string | null; role?: string } | undefined;
  const themeClass = genderThemeClass(user?.gender);
  const isAdmin = user?.role === "admin";

  return (
    <AppThemeShell initialThemeClass={themeClass} isAdmin={isAdmin}>
      {children}
    </AppThemeShell>
  );
}
