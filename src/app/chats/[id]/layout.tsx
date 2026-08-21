import { getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { genderThemeClass } from "@/lib/auth/demographics";
import { AppThemeShell } from "@/components/app-theme-shell";
import { AppNav } from "@/components/app-nav";

// The chat ROOM's shell. AppNav as the FORCED icon rail (variant="rail"):
// frame 4a's reduced 52px rail (brand · Discover · Chats · Characters ·
// account) regardless of the user's collapse preference, with no expand toggle
// and no mobile chrome — on phones the chat's own art header owns the viewport
// (no tab bar on chat routes, by design). The rail carries no bell / Discord /
// Gallery entries, so this layout doesn't pay for those lookups.
//
// GATES LIVE IN `../layout.tsx`, which covers this tree and its `(index)`
// sibling in one place (UI URL scheme §14). This file is only the shell — it is
// the difference between a room and the index, and nothing else. Auth is
// additionally enforced downstream in ChatRoom (requireUserId) and at the edge
// by proxy.ts; the `?? ""` name fallbacks below never paint for real users.
export default async function ChatRoomLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  // isActiveAdmin, not a raw role check (auth.md §12 rule 4). Accepts
  // null/undefined, so the optional session needs no extra guard.
  const isAdmin = isActiveAdmin(session?.user);

  return (
    <AppThemeShell initialThemeClass={genderThemeClass(session?.user?.gender)} isAdmin={isAdmin}>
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
