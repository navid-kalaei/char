import { getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { genderThemeClass } from "@/lib/auth/demographics";
import { getDiscordOnlineCount } from "@/lib/discord/discord-widget";
import { countUnread } from "@/lib/community/notifications";
import { galleryNavVisible } from "@/lib/community/gallery";
import { storiesNavVisible } from "@/lib/community/published-chats";
import { AppNav } from "@/components/app-nav";
import { AppThemeShell } from "@/components/app-theme-shell";
import { Moments } from "@/components/moments/moments";
import { isCachedMember } from "@/lib/moments/store";
import { DISCORD_ASK_KEY } from "@/lib/moments/keys";
import { BindKeyOwner } from "@/lib/private-chat/bind-key-owner";

/**
 * THE app shell — `AppThemeShell` + `AppNav` (sidebar + mobile chrome) with the
 * per-request shell data (Discord count, unread badge, gallery nav flag) read
 * here. ONE definition for BOTH chrome variants:
 *
 * - `AppShell` (default, `variant="full"`): the standard sidebar + mobile
 *   chrome. Mounted by `(app)/layout.tsx`,
 *   `chats/(index)/layout.tsx`, `images/(index)/layout.tsx` and `PublicShell`'s
 *   signed-in branch.
 * - `RailShell` (`variant="rail"`): the forced icon rail for full-height
 *   viewers that own the viewport (the chat room, the image viewers, the
 *   studio, the signed-in lightbox) — the ONE sidebar system forced collapsed,
 *   reduced to the primary destinations, expandable as an overlay. No mobile
 *   chrome. The shell data is fetched here too: the overlay renders the full
 *   sidebar (bell badge, Discord count, Gallery entry), and all three reads
 *   are designed-cheap (5-min fetch Data Cache / one index count / an
 *   `OFFSET 23 LIMIT 1` probe).
 *
 * Before this file each mount was a hand-copy of the same 15 lines — the drift
 * the app-shell doc warns about (docs/architecture/app-shell-and-navigation.md),
 * and the rail copies HAD drifted (missing the invite ask, sequential awaits).
 *
 * Carries NO gates: the calling layout owns those. `getSession()` is re-read
 * rather than threaded in — it is not React-cached on purpose (current-user.ts
 * explains why), and Better Auth's cookie cache makes the second read cheap.
 *
 * NO session → the GUEST shell: the same sidebar/mobile chrome with the public
 * destinations, flagship teasers (the proxy bounces them to /login?next=…) and
 * Sign in / Create account in the account slot — see the `guest` prop on
 * AppNav. That's how logged-out visitors get the sidebar on the public pages
 * (PublicShell mounts this), instead of the retired PublicHeader bar. The
 * signed-in-only reads (unread count) are skipped and the slot fires nothing.
 */
export async function AppShell({
  variant = "full",
  children,
}: {
  variant?: "full" | "rail";
  children: React.ReactNode;
}) {
  const session = await getSession();
  const guest = !session?.user;
  // isActiveAdmin (admin AND 2FA-satisfied), never a raw role check — auth.md
  // §12 rule 4. Accepts null/undefined, so the optional session needs no guard.
  const isAdmin = isActiveAdmin(session?.user);
  const [discordOnline, unreadNotifications, showGallery, showStories, discordMember] = await Promise.all([
    getDiscordOnlineCount(),
    session?.user?.id ? countUnread(session.user.id) : Promise.resolve(0),
    galleryNavVisible(),
    storiesNavVisible(),
    // The cached "already in the Discord" answer (Session 3) — a row read, never
    // a live Discord call on the shell path; the poll keeps the cache fresh.
    session?.user?.id ? isCachedMember(session.user.id, DISCORD_ASK_KEY) : Promise.resolve(false),
  ]);

  // Accent theme: genderThemeClass is PARKED (lib/auth/demographics.ts), so this
  // is "" for everyone and the whole app keeps the house blue. The call stays —
  // it is the one seam that revives per-gender theming when the flag flips.
  return (
    <AppThemeShell initialThemeClass={genderThemeClass(session?.user?.gender)} isAdmin={isAdmin}>
      <AppNav
        variant={variant}
        guest={guest}
        isAdmin={isAdmin}
        userName={session?.user?.name ?? ""}
        userEmail={session?.user?.email ?? ""}
        discordOnline={discordOnline}
        discordMember={discordMember}
        unreadNotifications={unreadNotifications}
        showGallery={showGallery}
        showStories={showStories}
      >
        {children}
      </AppNav>
      {/* THE attention slot — welcome, achievements, the Discord ask — once per
          shell (docs/features/celebrations.md §The attention slot). `variant`
          gates the Discord ask to the full chrome; the holds live in the store. */}
      <Moments handle={session?.user?.handle ?? null} variant={variant} />
      {/* The private-chat key session's ONE owner bind — server-derived id,
          null for a guest (key-session.ts "OWNER BINDING"). */}
      <BindKeyOwner userId={session?.user?.id ?? null} />
    </AppThemeShell>
  );
}

/** The forced icon rail — see `AppShell` above. A named door, not a variant
 *  prop at call sites, so a layout reads as `<RailShell>` at a glance. */
export function RailShell({ children }: { children: React.ReactNode }) {
  return <AppShell variant="rail">{children}</AppShell>;
}
