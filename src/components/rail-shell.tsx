import { getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { genderThemeClass } from "@/lib/auth/demographics";
import { AppThemeShell } from "@/components/app-theme-shell";
import { AppNav } from "@/components/app-nav";

/**
 * THE rail shell — AppNav as the FORCED icon rail (variant="rail"): frame 4a's
 * reduced 52px rail (brand · Discover · Chats · Characters · account) regardless
 * of the user's collapse preference, no expand toggle, no mobile chrome. Used
 * by every full-height viewer that owns the viewport (the chat room, the image
 * lightbox), so the platform's chrome stays put as the user moves between the
 * gallery and an image. ONE definition — the app shell already has several
 * mounts (docs/architecture/app-shell-and-navigation.md), each hand-copy drifts.
 *
 * Carries NO gates: the calling layout/page owns those.
 */
export async function RailShell({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  // isActiveAdmin, not a raw role check (auth.md §12 rule 4). Accepts
  // null/undefined, so the optional session needs no extra guard.
  const isAdmin = isActiveAdmin(session?.user);

  return (
    <AppThemeShell
      initialThemeClass={genderThemeClass(session?.user?.gender)}
      isAdmin={isAdmin}
    >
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
