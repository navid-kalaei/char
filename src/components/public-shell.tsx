import { getSession } from "@/lib/auth/current-user";
import { getDiscordOnlineCount } from "@/lib/discord/discord-widget";
import { AppShell } from "@/components/app-shell";
import { PublicHeader } from "@/components/public-header";

/**
 * THE public-page shell — the dual-state wrap every logged-out-reachable page
 * gets (set by community slice 1b; Discover, `/u/[handle]`, `/c/`, `/s/`,
 * `/p/`, `/i`, `/t/` mount it).
 *
 * Signed in → the ONE `AppShell` (the sidebar stays persistent as the user
 * moves between public and private surfaces); logged out → the lightweight
 * PublicHeader bar. This file used to hand-copy AppShell's body and had
 * drifted twice (no DiscordInviteModal, sequential awaits) — it now only picks
 * WHICH chrome, never re-implements it.
 *
 * The session read here is only the branch decision; AppShell re-reads it
 * (cheap — Better Auth's cookie cache; getSession is deliberately not
 * memoized, see current-user.ts). Pages just wrap their body:
 *
 *   return <PublicShell>{body}</PublicShell>;
 */
export async function PublicShell({ children }: { children: React.ReactNode }) {
  const session = await getSession();

  if (!session?.user) {
    return (
      <>
        <PublicHeader discordOnline={await getDiscordOnlineCount()} />
        {children}
      </>
    );
  }

  return <AppShell>{children}</AppShell>;
}
