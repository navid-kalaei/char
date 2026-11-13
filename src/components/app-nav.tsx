"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell,
  BookOpen,
  ChevronsUpDown,
  Compass,
  Download,
  Images,
  LayoutGrid,
  LogIn,
  LogOut,
  MessagesSquare,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  ScrollText,
  Settings,
  Shield,
  Trophy,
  Sparkles,
  Star,
  UserCog,
  VenetianMask,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { signOut } from "@/lib/auth/client";
import { clearOnSignOut } from "@/lib/private-chat/key-session";
import { usePendingPath } from "@/lib/hooks/nav-progress";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { PageTransition } from "@/components/page-transition";
import { withParam } from "@/lib/url-params";
import { FAVORITES_PATH, GALLERY_PATH, INBOX_PATH, STORIES_PATH } from "@/lib/community/urls";
import { buttonVariants } from "@/components/ui/button";
import { BottomSheet, DrawerHandle } from "@/components/ui/drawer";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { BrandMark, DiscordIcon } from "@/components/brand-icons";
import { SocialIconLink } from "@/components/social-links";
import { MyImagesRow, useNavImages, YourLatestCard } from "@/components/nav-images";
import { useWalletBalance, WalletRow } from "@/components/nav-wallet";
import { cn, initialsFrom, TOUCH_ZONE } from "@/lib/utils";
import {
  ACHIEVEMENTS_PATH,
  BILLING_PATH,
  CHARACTERS_PATH,
  CHAT_IMPORT_PATH,
  CHATS_PATH,
  IDEA_NEW_PATH,
  MY_IMAGES_PATH,
  creatorIdeasUrl,
} from "@/lib/app-urls";

type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Extra path prefixes that belong to this section (see `isActive`). */
  also?: string[];
};

/** Daily-use destinations — the top of the sidebar, no section header. */
// The chat-driven image studio (docs/architecture/studio.md).
// ✨ is the app-wide "AI generates something" mark (composer wand, Generate
// more) — it lives on the generation DOOR, not on the library of results.
const STUDIO_ITEM: NavItem = { href: "/studio", label: "Studio", icon: Sparkles };

const PRIMARY: NavItem[] = [
  { href: "/", label: "Discover", icon: Compass },
  // Chats, the import tool and every room now share ONE namespace, so this
  // section needs no `also` prefix — `/chats/<id>` is under `/chats` (§13).
  { href: CHATS_PATH, label: "Chats", icon: MessagesSquare },
  // The creator lives at /ideas since the URL redesign (an idea is not a
  // character), but it is still the "my characters" section of the nav.
  // url-guard-ok: IDEAS_PATH is the constant; `also` takes a path PREFIX, and
  // the builder exports the index as a function (creatorIdeasUrl) because every
  // other idea URL hangs off it.
  // The mask, not a person icon: a character is the OTHER party you talk to,
  // and a second person-glyph here was one UserCog away from Personas.
  { href: CHARACTERS_PATH, label: "My characters", icon: VenetianMask, also: [creatorIdeasUrl()] },
  STUDIO_ITEM,
];

/**
 * The global image gallery (slice 6c). NOT in PRIMARY: it is the one nav entry
 * that is conditional — `galleryNavVisible()` requires both the CHAR_GALLERY
 * launch flag and 24 live published images, so an empty surface never takes a
 * permanent slot. The shell (`AppShell`) resolves that server-side and passes
 * it, the same way the bell's unread count arrives.
 */
// "Gallery" — owner ruling on open question 26 (2026-07-30): Nav Hi-Fi's name
// wins over the retention doc's "Stills". Since the URL redesign the LABEL is
// the only place the word survives; the path is `/i`, the image namespace's
// index (§15.14). `underPath` is segment-safe, so `/i` never lights on
// `/images`. The grid, not `Images`: that icon belongs to My images (the
// viewer's own library) — this is the community browse grid.
const GALLERY_ITEM: NavItem = { href: GALLERY_PATH, label: "Gallery", icon: LayoutGrid };

/**
 * The global stories index (`/s`). Conditional like Gallery — but only on
 * VOLUME (`storiesNavVisible()`, no launch flag: the page is always live).
 * `underPath` is segment-safe, so `/s` lights on `/s/<id>` and never on
 * `/settings` or `/studio`.
 */
const STORIES_ITEM: NavItem = { href: STORIES_PATH, label: "Stories", icon: ScrollText };

/**
 * Saved content (community slice 6a, nav entry slice 8). Unconditional, unlike
 * Gallery: the page teaches the ☆ in its own empty state, so an entry leading to
 * "nothing saved yet" is the feature's introduction rather than a dead end.
 */
const FAVORITES_ITEM: NavItem = { href: FAVORITES_PATH, label: "Favorites", icon: Star };

/** Authoring tools, grouped under the WORKSHOP header. */
const WORKSHOP: NavItem[] = [
  { href: "/personas", label: "Personas", icon: UserCog },
  { href: "/lorebooks", label: "Lorebooks", icon: BookOpen },
  { href: CHAT_IMPORT_PATH, label: "Import", icon: Download },
];

/** The three destination tabs of the mobile bar; "+" and "More" are sheets, not
 *  routes. Derived from PRIMARY (only the Characters label is shorter) so a
 *  section's href and `also` prefixes exist once — a copy here would drift.
 *  Studio is not a tab: its slot went to the centre "+" (New character / New
 *  image), and the studio home is a More-sheet row. */
const TABS: NavItem[] = PRIMARY.filter((item) => item !== STUDIO_ITEM).map((item) =>
  item.href === CHARACTERS_PATH ? { ...item, label: "Characters" } : item
);

/** The centre "+" sheet: the two things you can make. */
const CREATE_ITEMS: NavItem[] = [
  { href: IDEA_NEW_PATH, label: "New character", icon: VenetianMask },
  { href: STUDIO_ITEM.href, label: "New image", icon: Sparkles },
];

/** The two bar sheets ("+" and More). The 20px top radius + grab handle is the
 *  bottom-sheet shape ui/modal.tsx has, so every sheet reads as one thing. The
 *  bottom pad is an inline style, not `pb-[calc(26px+env(…))]` — see the tab bar. */
const SHEET_LAYER = "z-shell lg:hidden";
const SHEET_POPUP = "rounded-t-20 border border-b-0 border-sidebar-border bg-card px-3.5 pt-2.5";
const SHEET_PAD = { paddingBottom: "calc(26px + env(safe-area-inset-bottom))" };

const TAB_CLASS =
  "flex min-h-11 flex-1 flex-col items-center justify-center gap-[3px] pb-1 pt-2 text-[10.5px] font-medium transition-colors";

/** The mobile sheet's form of the My images row (the sidebar renders the row
 *  with its unseen dot; the sheet is a plain destination). Same icon as
 *  `MyImagesRow` — it IS the image library, ✨ belongs to Studio. */
const MY_IMAGES_ITEM: NavItem = { href: MY_IMAGES_PATH, label: "My images", icon: Images };

/** Achievements — account plumbing like Wallet and Settings, so it sits in
 *  the account cluster (and the mobile More sheet) through `tailItems`. */
const ACHIEVEMENTS_ITEM: NavItem = { href: ACHIEVEMENTS_PATH, label: "Achievements", icon: Trophy };
const SETTINGS_ITEM: NavItem = { href: "/settings", label: "Settings", icon: Settings };
const ADMIN_ITEM: NavItem = { href: "/admin", label: "Admin", icon: Shield };
/** Rendered by `WalletRow` (it carries the balance); listed here so the
 *  most-specific-wins match lights Wallet, not Settings, on `/settings/billing`. */
const WALLET_ITEM: NavItem = { href: BILLING_PATH, label: "Wallet", icon: Wallet };

/** The signed-in FEATURE pages a guest is shown, under their own header
 *  (`GUEST_SECTION`) so the public loop above it never reads as gated and these
 *  never read as public. Unlabelled teasers mixed into the primary loop were
 *  dropped 2026-10-01 for exactly that ambiguity. Plain links: the proxy sends
 *  a guest to `/login?next=<page>`, so the click IS the sign-up funnel. Account
 *  plumbing (Wallet, Settings, Admin, Inbox) stays hidden — not features. */
const GUEST_SECTION = "WITH A FREE ACCOUNT";
export const GUEST_TEASERS: NavItem[] = [
  ...PRIMARY.filter((item) => item.href !== "/"),
  MY_IMAGES_ITEM,
  FAVORITES_ITEM,
  ...WORKSHOP,
];

/** Every destination the nav can light, for the most-specific-wins match below.
 *  Built from the same tables the nav renders, so a new entry can't be forgotten
 *  here and re-open the double-highlight. */
const ALL_NAV_ITEMS: NavItem[] = [
  ...PRIMARY,
  GALLERY_ITEM,
  STORIES_ITEM,
  FAVORITES_ITEM,
  MY_IMAGES_ITEM,
  ...WORKSHOP,
  WALLET_ITEM,
  ACHIEVEMENTS_ITEM,
  SETTINGS_ITEM,
  ADMIN_ITEM,
];

const COLLAPSE_KEY = "char:sidebar-collapsed";

// Sidebar collapse is a browser preference, so it's read through
// useSyncExternalStore rather than an effect: SSR renders the expanded default,
// the stored value is applied on the first client render after hydration, and
// other tabs stay in sync for free. Reading localStorage during render (or
// setState-ing it in from an effect) would desync the server HTML instead.
const collapseListeners = new Set<() => void>();

function subscribeCollapsed(onChange: () => void) {
  collapseListeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    collapseListeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

const readCollapsed = () => window.localStorage.getItem(COLLAPSE_KEY) === "1";
/** SSR has no preference — the sidebar renders expanded. */
const readCollapsedOnServer = () => false;

function writeCollapsed(next: boolean) {
  window.localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0");
  for (const notify of collapseListeners) notify();
}

// `rounded-sm` is 8px on this --radius scale (globals.css) — the design's item
// radius. Spelled as the token so a scale change carries instead of drifting.
const ROW =
  "flex items-center gap-2.5 rounded-sm px-3 py-2 text-[13.5px] font-medium transition-colors";
/** Collapsed-rail row: square, content-width, icon centered. */
const RAIL_ROW = "flex items-center justify-center rounded-sm p-2 transition-colors";
const ROW_IDLE = "text-muted-foreground hover:bg-secondary hover:text-foreground";
const ROW_ACTIVE = "bg-accent text-foreground";
/** A row of the mobile "More" sheet — the design's 11px/10px row, floored at
 *  the 44px touch target (the mock's own row lands just under it). */
const SHEET_ROW =
  "flex min-h-11 w-full items-center gap-2.5 rounded-sm px-2.5 py-[11px] text-sm font-medium transition-colors";

/**
 * Was `path` reached by an in-app navigation? Then the previous history entry
 * is ours and `router.back()` is safe; a document LOADED at `path` (an email
 * link, a refresh) has nothing of ours behind it and back() could leave the
 * site. Read off the navigation timing entry, as `lightbox-close` does.
 * ponytail: a tab loaded at `path`, navigated away and back, still reads as
 * "loaded here" and takes the fallback link — right place, no scroll restore.
 * Track our own navigations in history.state if that ever matters.
 */
function arrivedInApp(path: string): boolean {
  const nav = performance.getEntriesByType("navigation")[0];
  if (!(nav instanceof PerformanceNavigationTiming)) return false;
  return new URL(nav.name).pathname !== path;
}

function SheetLink({
  item,
  active,
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  onNavigate: () => void;
}) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      data-attr={`nav:${item.label.toLowerCase()}`}
      className={cn(SHEET_ROW, active ? ROW_ACTIVE : ROW_IDLE)}
    >
      <Icon className="h-4 w-4" strokeWidth={2} />
      {item.label}
    </Link>
  );
}

function SidebarLink({
  item,
  active,
  collapsed,
}: {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
}) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      data-attr={`nav:${item.label.toLowerCase()}`}
      title={collapsed ? item.label : undefined}
      // Collapsed = icon only: `title` is not a name touch or every screen reader gets.
      aria-label={collapsed ? item.label : undefined}
      className={cn(collapsed ? RAIL_ROW : ROW, active ? ROW_ACTIVE : ROW_IDLE)}
    >
      <Icon className={collapsed ? "h-[17px] w-[17px]" : "h-4 w-4"} strokeWidth={2} />
      {collapsed ? null : <span className="truncate">{item.label}</span>}
    </Link>
  );
}

/**
 * The inbox bell (community slice 6b, retention wireframe §3a) — a labelled row
 * in the sidebar's bottom cluster on desktop, an icon in the mobile header.
 * Because AppNav is the ONE shell (mounted only through `AppShell`/`RailShell`/
 * `PublicShell` — see docs/architecture/app-shell-and-navigation.md), defining
 * it here covers every surface at once.
 *
 * The badge shows the unread COUNT, caps at 9+, and disappears at zero. It is
 * server-derived (a prop, not a poll), so it refreshes with the page.
 *
 * `prefetch={false}` is load-bearing: opening `/inbox` marks everything read, so
 * a hover-prefetch that rendered the page would silently clear the badge.
 */
const BADGE_CAP = 9;

function unreadLabel(unread: number): string {
  return unread > BADGE_CAP ? `${BADGE_CAP}+` : String(unread);
}

function BellRow({
  active,
  collapsed,
  unread,
}: {
  active: boolean;
  collapsed: boolean;
  unread: number;
}) {
  const label = unread > 0 ? `Notifications, ${unread} unread` : "Notifications";
  return (
    <Link
      href={INBOX_PATH}
      prefetch={false}
      aria-current={active ? "page" : undefined}
      data-attr="nav:inbox"
      aria-label={label}
      title={collapsed ? label : undefined}
      className={cn(
        collapsed ? `${RAIL_ROW} relative` : ROW,
        active ? ROW_ACTIVE : ROW_IDLE
      )}
    >
      <Bell className={collapsed ? "h-[17px] w-[17px]" : "h-4 w-4"} strokeWidth={2} />
      {collapsed ? (
        unread > 0 ? (
          // The rail has no room for the row's right-aligned count — the dot
          // still says "there is something in there".
          <span
            aria-hidden
            // Depends on crawl order (/inbox marks read): masked in visual captures (§5).
            data-visual="volatile"
            className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary ring-[1.5px] ring-sidebar"
          />
        ) : null
      ) : (
        <>
          <span className="truncate">Notifications</span>
          {unread > 0 ? (
            <span
              aria-hidden
              // Depends on crawl order (/inbox marks read): masked in visual captures (§5).
              data-visual="volatile"
              className="ml-auto rounded-full bg-primary px-1.5 py-px text-[10.5px] font-semibold tabular-nums text-primary-foreground"
            >
              {unreadLabel(unread)}
            </span>
          ) : null}
        </>
      )}
    </Link>
  );
}

/** The account dropdown body — identical on desktop and mobile, only anchored
 *  differently, so Sign out has exactly one implementation. */
function AccountMenu({
  userName,
  userEmail,
  signingOut,
  onSignOut,
  className,
}: {
  userName: string;
  userEmail: string;
  signingOut: boolean;
  onSignOut: () => void;
  className?: string;
}) {
  return (
    <div
      role="menu"
      className={cn(
        "absolute z-50 overflow-hidden rounded-xl border bg-card text-card-foreground shadow-lg shadow-black/20",
        className
      )}
    >
      <div className="flex items-center gap-3 border-b px-3 py-3">
        <Avatar className="h-9 w-9 border border-border">
          <AvatarFallback className="bg-primary/15 text-xs font-semibold text-primary">
            {initialsFrom(userName || userEmail)}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{userName || "Account"}</p>
          <p className="truncate text-xs text-muted-foreground">{userEmail}</p>
        </div>
      </div>
      <div className="p-1">
        <button
          type="button"
          role="menuitem"
          onClick={onSignOut}
          disabled={signingOut}
          data-attr="nav:sign-out"
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-sm text-foreground transition-colors hover:bg-accent disabled:opacity-60"
        >
          <LogOut className="h-4 w-4" />
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
      </div>
    </div>
  );
}

/**
 * The authenticated app shell: a fixed 224px sidebar on desktop (collapsible to
 * a 64px icon rail), and on mobile a minimal top header plus a bottom tab bar
 * with a "More" sheet. It takes `children` because the sidebar and the content
 * are one flex row — rendering it in the layout keeps the chrome mounted across
 * navigations, so only the body below swaps.
 *
 * There is ONE sidebar system. `variant="rail"` (viewport-owning surfaces: the
 * chat room, the image viewers, the studio, the lightbox) is that same sidebar
 * FORCED collapsed and reduced to the PRIMARY loop — plus an overlay expand:
 * the brand mark opens the full sidebar floating over the content, so Wallet /
 * My images / Gallery stay one click away without leaving the page (the
 * Claude/Midjourney/Notion pattern; 2026-08-24, docs/archive/design/design-implementation-log.md).
 *
 * DESIGN-DEVIATION (Nav Hi-Fi 2a/2b): the mock's sidebar holds seven entries.
 * Four more ship here — Gallery, Favorites, Notifications and Admin — because
 * they are live surfaces (community slices 6a-6c, 8) drawn in the OTHER hi-fi
 * docs, and the nav frame predates them. Chrome (bell, Admin) joins the bottom
 * cluster; the browse extras (Gallery, Favorites) CLOSE the primary run rather
 * than interleaving into it — the top slots belong to the daily loop
 * (2026-08-24 reorder, logged in docs/archive/design/design-implementation-log.md).
 */
export function AppNav({
  isAdmin,
  guest = false,
  userName,
  userEmail,
  discordOnline = null,
  discordMember = false,
  unreadNotifications = 0,
  showGallery = false,
  showStories = false,
  variant = "full",
  children,
}: {
  isAdmin: boolean;
  /** Logged-out visitor (AppShell resolves it from the session). The SAME
   *  sidebar renders with the public destinations ONLY — Discover, Stories,
   *  Gallery (owner call 2026-10-01: no Chats/My characters/Studio teasers) —
   *  and the account cluster becomes the Sign in / Create account CTAs. Per-user chrome (bell, wallet, My images,
   *  workshop, settings) is absent, and the per-user data hooks never fire. */
  guest?: boolean;
  userName: string;
  userEmail: string;
  /** Live member count from getDiscordOnlineCount — null hides the count. */
  discordOnline?: number | null;
  /** Already in the guild (the cached `user_moment` answer, Session 3): the
   *  icon reads "Open Discord" instead of "Join…". The click is unchanged. */
  discordMember?: boolean;
  /** Unread inbox rows (slice 6b), server-derived per mount — 0 hides the badge. */
  unreadNotifications?: number;
  /** Whether the Gallery entry is offered (slice 6c) — `galleryNavVisible()`,
   *  resolved server-side. False hides it from the sidebar AND the More sheet. */
  showGallery?: boolean;
  /** Whether the Stories entry is offered — `storiesNavVisible()` (volume-only
   *  gate), resolved server-side exactly like `showGallery`. */
  showStories?: boolean;
  /** "rail" = the ONE sidebar forced collapsed and reduced to the PRIMARY
   *  destinations, with an overlay expand — the stored collapse preference is
   *  not consulted, and there is no mobile chrome (the page owns the mobile
   *  viewport). Default "full". */
  variant?: "full" | "rail";
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const pendingPath = usePendingPath();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  // The rail's overlay expand — the FULL sidebar floated over the content.
  // Transient client state: it never touches the stored collapse preference,
  // so using it on a chat page doesn't re-expand the sidebar elsewhere.
  const [overlayOpen, setOverlayOpen] = useState(false);
  const storedCollapsed = useSyncExternalStore(
    subscribeCollapsed,
    readCollapsed,
    readCollapsedOnServer
  );
  const isRail = variant === "rail";
  // Rail mode is a server-known constant, so SSR and hydration agree on the
  // collapsed rendering — no expanded flash, no width animation on load.
  const collapsed = isRail || storedCollapsed;
  const toggleCollapsed = () => writeCollapsed(!collapsed);
  const openOverlay = () => {
    setMenuOpen(false);
    setOverlayOpen(true);
  };
  const closeOverlay = () => {
    setMenuOpen(false);
    setOverlayOpen(false);
  };
  // Entry point 1a. The static rail renders none of these rows, so a rail page
  // pays for the reads only once the overlay (the full sidebar) first opens.
  // Guests never: both endpoints are authed, so an enabled fetch would only
  // 401 into the error tracker on every public page view.
  const navImages = useNavImages(!guest && (!isRail || overlayOpen));
  const walletBalance = useWalletBalance(!guest && (!isRail || overlayOpen));

  // Navigating anywhere closes the transient surfaces. Adjusted during render
  // (the alternative to a sync effect) so it never sets state inside one.
  const [prevPath, setPrevPath] = useState(pathname);
  if (prevPath !== pathname) {
    setPrevPath(pathname);
    setMoreOpen(false);
    setCreateOpen(false);
    setMenuOpen(false);
    setOverlayOpen(false);
  }

  // Close the account menu on outside click or Escape. Matched by attribute
  // rather than a ref because the menu has two anchors (sidebar card, mobile
  // avatar) and both are in the DOM at once — a single ref would only ever
  // point at whichever mounted last.
  useEffect(() => {
    if (!menuOpen) return;
    function onClick(e: MouseEvent) {
      const target = e.target;
      if (target instanceof Element && target.closest("[data-account-menu]")) return;
      setMenuOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("pointerdown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  // The two sheets are MODAL layers in `dialog-stack` (rule 17: one Escape
  // owner; the attention slot holds under them), not a keydown listener of
  // their own: Escape, the Tab trap, the scroll lock and focus in/restore.
  const createSheetRef = useDialogChrome<HTMLDivElement>(variant === "full" && createOpen, () => setCreateOpen(false));
  const moreSheetRef = useDialogChrome<HTMLDivElement>(variant === "full" && moreOpen, () => setMoreOpen(false));

  // Close the rail's overlay on outside click or Escape — the account-menu
  // pattern above. The overlay covers the static rail, so its own toggle can't
  // be re-hit while open.
  useEffect(() => {
    if (!overlayOpen) return;
    function onClick(e: MouseEvent) {
      const target = e.target;
      if (target instanceof Element && target.closest("[data-nav-overlay]")) return;
      setOverlayOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOverlayOpen(false);
    }
    document.addEventListener("pointerdown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [overlayOpen]);

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      // Drop the private-chat keys here, in IndexedDB and in other tabs, first.
      await clearOnSignOut().catch(() => {});
      await signOut();
      // A full load, not a client push: it drops the router cache and every
      // in-memory SWR cache, so no signed-in data can flash in the guest shell.
      window.location.assign("/");
    } catch {
      setSigningOut(false);
    }
  }

  // Prefix matching, but on SEGMENT boundaries: "/i" must not light up for
  // "/images", and a section stays lit on its own sub-routes. Discover is "/",
  // which prefixes everything, so it matches exactly.
  // Matched against where you are GOING while a navigation is in flight, so
  // the tapped tab lights at once instead of when the page arrives (M-6).
  const navPath = pendingPath ?? pathname;
  const underPath = (prefix: string) =>
    prefix === "/"
      ? navPath === "/"
      : navPath === prefix || navPath.startsWith(`${prefix}/`);
  // MOST SPECIFIC WINS. Since the URL redesign one section can nest inside
  // another — Import is `/chats/import`, under Chats — and a plain prefix test
  // lights BOTH rows, which reads as "you are in two places". The longest
  // matching href is the one you are actually on; every shorter match is its
  // ancestor and stays dark. `also` prefixes count at their own length, so
  // Characters still lights on `/ideas`.
  const matchLength = (item: NavItem | string): number => {
    const hrefs = typeof item === "string" ? [item] : [item.href, ...(item.also ?? [])];
    return Math.max(0, ...hrefs.filter(underPath).map((h) => h.length));
  };
  const bestMatch = Math.max(
    0,
    ...ALL_NAV_ITEMS.map(matchLength),
  );
  const isActive = (item: NavItem | string) => {
    const len = matchLength(item);
    return len > 0 && len >= bestMatch;
  };

  const initials = initialsFrom(userName || userEmail);
  const discordVerb = discordMember ? "Open Discord" : "Join the Char Discord";
  const discordTitle = discordOnline == null ? discordVerb : `${discordVerb} — ${discordOnline.toLocaleString()} online`;

  const tailItems = guest ? [] : isAdmin ? [ACHIEVEMENTS_ITEM, ADMIN_ITEM, SETTINGS_ITEM] : [ACHIEVEMENTS_ITEM, SETTINGS_ITEM];
  // Guests get Discover only from the primary loop — the signed-in sections
  // are not shown as teasers.
  const primaryItems = guest ? PRIMARY.slice(0, 1) : PRIMARY;

  // The browse extras close the primary run (after My images), ordered below
  // the daily loop rather than interleaved into it: the top slots go to the
  // habit surfaces (Chats, Studio), and Discover already IS the browse front
  // door at `/`. One array feeds the sidebar, the More sheet and `moreActive`.
  // Guests keep the PUBLIC browse surfaces (Gallery `/i`, Stories `/s`) but not
  // Favorites — that page is per-user.
  const browseItems: NavItem[] = [
    ...(showGallery ? [GALLERY_ITEM] : []),
    ...(showStories ? [STORIES_ITEM] : []),
    ...(guest ? [] : [FAVORITES_ITEM]),
  ];

  // Where the auth CTAs land. `?next=` (consumed via safeNextPath by the auth
  // pages) brings the visitor back to the public page they were reading; "/" is
  // already the pages' default landing, so it stays a bare href.
  const authHref = (base: "/login" | "/signup") =>
    pathname === "/" ? base : withParam(base, "next", pathname);

  // Everything reachable only through the "More" sheet. The tab reads active
  // while you're on one of those routes, so the bar never shows a state where
  // no tab is current (which reads as "you are nowhere"). /inbox is the one
  // route outside both: its door is the header bell, which lights instead. `browseItems` is in
  // here for that reason: 6c put Gallery in the sheet but not in this list, so
  // standing on the gallery lit no tab at all.
  const moreActive =
    moreOpen ||
    [...(guest ? [] : [STUDIO_ITEM, ...browseItems]), MY_IMAGES_ITEM, ...WORKSHOP, WALLET_ITEM, ...tailItems].some((item) =>
      isActive(item),
    );

  const onInbox = isActive(INBOX_PATH);

  // The bar's destination tabs, with the "+" seated in the middle of the five
  // slots (links · + · links · More). A guest with fewer public tabs still gets
  // it after what they have.
  const tabLinks = guest ? [...primaryItems, ...browseItems] : TABS;
  const CREATE_SLOT = 2;
  const tabLink = (item: NavItem) => {
    const Icon = item.icon;
    const active = isActive(item);
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={active ? "page" : undefined}
        data-attr={`nav:${item.label.toLowerCase()}`}
        className={cn(TAB_CLASS, active ? "text-primary" : "text-muted-foreground")}
      >
        <Icon className="h-5 w-5" strokeWidth={2} />
        {item.label}
      </Link>
    );
  };

  /**
   * THE desktop sidebar column — brand row, nav rows, freshness card, account
   * card. Every rendering (expanded, user-collapsed, forced rail, the rail's
   * overlay) is this ONE function with different knobs, so there is no second
   * sidebar markup to drift. `reduced` (the rail) keeps only the PRIMARY loop —
   * immersion surfaces stay quiet; everything else lives in the overlay.
   * Called as a plain function (factored JSX), not mounted as a component, so
   * it closes over the nav state without prop-threading or identity churn.
   */
  const sidebarColumn = (opts: {
    collapsed: boolean;
    reduced: boolean;
    toggle: { onClick: () => void; label: string; expanded: boolean };
  }) => (
    <>
      {/* Brand row. Both states share height and baseline, so toggling never
          makes the control jump. Collapsed: the mark morphs into the
          open-panel icon on hover — on the rail it opens the OVERLAY, on the
          user-collapsed sidebar it expands in place. Same affordance, the
          contextually right result. */}
      {opts.collapsed ? (
        <div className="mb-4 flex h-10 items-center justify-center">
          <button
            type="button"
            onClick={opts.toggle.onClick}
            title={opts.toggle.label}
            aria-label={opts.toggle.label}
            aria-expanded={opts.toggle.expanded}
            className="group relative grid h-8 w-8 place-items-center"
          >
            <BrandMark className="h-[26px] w-[26px] text-[14px] transition-opacity group-hover:opacity-0" />
            <span className="absolute inset-0 grid place-items-center rounded-sm bg-secondary text-foreground opacity-0 transition-opacity group-hover:opacity-100">
              <PanelLeftOpen className="h-4 w-4" />
            </span>
          </button>
        </div>
      ) : (
        <div className="mb-4 flex h-10 items-center gap-2.5 pl-3 pr-1">
          <Link
            href="/"
            className="flex min-w-0 items-center gap-2.5 text-foreground transition-opacity hover:opacity-80"
          >
            <BrandMark className="h-[26px] w-[26px] text-[14px]" />
            <span className="text-[15.5px] font-semibold -tracking-[0.01em]">Char</span>
          </Link>
          <button
            type="button"
            onClick={opts.toggle.onClick}
            title={opts.toggle.label}
            aria-label={opts.toggle.label}
            aria-expanded={opts.toggle.expanded}
            className="ml-auto rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <PanelLeftClose className="h-[15px] w-[15px]" />
          </button>
        </div>
      )}

      <nav
        aria-label="Primary"
        className={cn(
          "scroll-shadow-y flex min-h-0 flex-1 flex-col overflow-y-auto",
          // One collapsed metric system: 4px between icon rows (design 2a).
          // Expanded rows sit flush, so the gap is collapsed-only.
          opts.collapsed ? "items-center gap-1" : "w-full"
        )}
      >
        {/* Both variants open with the PRIMARY loop; the rail carries ONLY
            these — no browse extras, no WORKSHOP, no chrome cluster. */}
        {primaryItems.map((item) => (
          <SidebarLink
            key={item.href}
            item={item}
            active={isActive(item)}
            collapsed={opts.collapsed}
          />
        ))}

        {!opts.reduced ? (
          <>
            {/* My images (1a) — the viewer's own cross-character library, which
                is a different thing from the community Gallery below it. */}
            {!guest ? (
              <MyImagesRow
                active={isActive(MY_IMAGES_PATH)}
                collapsed={opts.collapsed}
                unseen={navImages.unseen}
                rowClass={ROW}
                railClass={RAIL_ROW}
                idleClass={ROW_IDLE}
                activeClass={ROW_ACTIVE}
              />
            ) : null}

            {browseItems.map((item) => (
              <SidebarLink
                key={item.href}
                item={item}
                active={isActive(item)}
                collapsed={opts.collapsed}
              />
            ))}

            {opts.collapsed ? (
              <div className="my-2 h-px w-7 bg-secondary" aria-hidden />
            ) : (
              <p className="px-3 pb-[5px] pt-3.5 text-[10.5px] font-semibold tracking-[0.09em] text-muted-foreground/70">
                {guest ? GUEST_SECTION : "WORKSHOP"}
              </p>
            )}

            {(guest ? GUEST_TEASERS : WORKSHOP).map((item) => (
              <SidebarLink
                key={item.href}
                item={item}
                active={isActive(item)}
                collapsed={opts.collapsed}
              />
            ))}
          </>
        ) : null}

        {/* Pins the community + account cluster to the bottom. */}
        <div className="flex-1" />

        {!opts.reduced ? (
          <>
            {!guest ? (
              <BellRow
                active={isActive(INBOX_PATH)}
                collapsed={opts.collapsed}
                unread={unreadNotifications}
              />
            ) : null}

            <SocialIconLink
              platform="discord"
              location="nav"
              label={discordTitle}
              className={cn(
                opts.collapsed ? `${RAIL_ROW} relative` : ROW,
                "text-discord hover:bg-secondary hover:text-discord"
              )}
            >
              <span
                title={opts.collapsed ? discordTitle : undefined}
                className="flex items-center"
              >
                <DiscordIcon className={opts.collapsed ? "h-[17px] w-[17px]" : "h-4 w-4"} />
              </span>
              {opts.collapsed ? (
                discordOnline == null ? null : (
                  // Corner badge — the rail has no room for the count, but the
                  // dot still says "people are in there right now".
                  <span
                    aria-hidden
                    className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-online ring-[1.5px] ring-sidebar"
                  />
                )
              ) : (
                <>
                  Discord
                  {discordOnline == null ? null : (
                    <span className="ml-auto flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-online" />
                      {discordOnline.toLocaleString()}
                    </span>
                  )}
                </>
              )}
            </SocialIconLink>

            {/* Wallet — the balance's home. Beside Settings, not beside
                "Generate more": a labelled row in the account cluster is what
                keeps the figure from reading as a price. */}
            {!guest ? (
              <WalletRow
                active={isActive(WALLET_ITEM)}
                collapsed={opts.collapsed}
                balance={walletBalance}
                rowClass={ROW}
                railClass={RAIL_ROW}
                idleClass={ROW_IDLE}
                activeClass={ROW_ACTIVE}
              />
            ) : null}

            {tailItems.map((item) => (
              <SidebarLink
                key={item.href}
                item={item}
                active={isActive(item)}
                collapsed={opts.collapsed}
              />
            ))}
          </>
        ) : null}
      </nav>

      {/* "Your latest" (1a): freshness above the profile row. The collapsed
          states deliberately have none — a floating content thumb beside the
          account avatar read as a second account. */}
      {!guest && !opts.collapsed && !opts.reduced ? (
        <YourLatestCard images={navImages.images} inflight={navImages.inflight} />
      ) : null}

      {/* Guest: the account slot is the conversion point — always-visible auth
          CTAs at the bottom of the sidebar (the PublicHeader's old pair).
          Collapsed, the pair reduces to one door: the sign-in icon (the login
          page links onward to signup). */}
      {guest ? (
        opts.collapsed ? (
          <Link
            href={authHref("/login")}
            title="Sign in"
            aria-label="Sign in"
            data-attr="nav:sign-in"
            className={cn(RAIL_ROW, ROW_IDLE, "mt-2")}
          >
            <LogIn className="h-[17px] w-[17px]" strokeWidth={2} />
          </Link>
        ) : (
          <div className="mt-2 flex w-full flex-col gap-1.5">
            <Link href={authHref("/signup")} data-attr="nav:create-account" className={cn(buttonVariants(), "w-full")}>Create account</Link>
            <Link href={authHref("/login")} data-attr="nav:sign-in" className={cn(buttonVariants({ variant: "ghost" }), "w-full")}>Sign in</Link>
          </div>
        )
      ) : (
      <>
      {/* Account card — the only place Sign out lives on desktop. */}
      <div
        data-account-menu
        className={cn("relative mt-2", opts.collapsed ? "" : "w-full")}
      >
        {menuOpen ? (
          <AccountMenu
            userName={userName}
            userEmail={userEmail}
            signingOut={signingOut}
            onSignOut={handleSignOut}
            className={
              opts.collapsed ? "bottom-full left-0 mb-2 w-56" : "inset-x-0 bottom-full mb-2"
            }
          />
        ) : null}
        <button
          type="button"
          onClick={() => setMenuOpen((o) => !o)}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label="Account menu"
          data-attr="nav:account"
          title={opts.collapsed ? userName || userEmail : undefined}
          className={cn(
            "flex items-center transition-colors",
            opts.collapsed
              ? "rounded-full"
              : "w-full gap-2.5 rounded-9 border border-sidebar-border bg-card px-2.5 py-[9px] text-left hover:bg-secondary"
          )}
        >
          {/* 28px on the rail (design 2a), 26px inside the account card. */}
          <Avatar className={opts.collapsed ? "h-7 w-7" : "h-[26px] w-[26px]"}>
            <AvatarFallback className="bg-primary/25 text-[10.5px] font-semibold text-primary">
              {initials}
            </AvatarFallback>
          </Avatar>
          {opts.collapsed ? null : (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-medium leading-tight">
                  {userName || "Account"}
                </span>
                <span className="block truncate text-[10.5px] text-muted-foreground">
                  {userEmail}
                </span>
              </span>
              <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </>
          )}
        </button>
      </div>
      </>
      )}
    </>
  );

  return (
    // Rail mode is h-dvh, not min-h-screen: chat owns the viewport, and
    // min-h-screen (100vh) exceeds 100dvh under a mobile dynamic URL bar,
    // which would hand mobile chat a body scrollbar it doesn't have today.
    <div className={isRail ? "flex h-dvh" : "flex min-h-screen"}>
      {/* ── Desktop sidebar ─────────────────────────────────────────────── */}
      <aside
        // While the overlay is up it fully covers this rail — `inert` keeps
        // the covered copy out of the tab order and the accessibility tree.
        inert={isRail && overlayOpen}
        className={cn(
          "sticky top-0 hidden h-screen shrink-0 flex-col self-start border-r border-sidebar-border bg-sidebar pb-3 pt-3.5 lg:flex",
          // Chat zen mode: the room mirrors `data-zen` onto <html>
          // (lib/hooks/use-zen-mode.ts) and this is the ONE reader — the rail
          // is rendered by the layout above the room, so a DOM attribute is
          // the seam, as the theme class is for portals. Beats `lg:flex` on
          // specificity; nothing else in the shell changes.
          "[[data-zen]_&]:hidden",
          // ponytail: a collapse-preferring user sees one 200ms shut animation
          // per hard page load (SSR renders expanded). The shell survives soft
          // navigations, so it's once per session — an inline pre-paint script
          // like the theme ones is the fix if that ever grates.
          !isRail && "transition-[width] duration-200 ease-out",
          collapsed ? "w-16 items-center px-0" : "w-56 px-2.5"
        )}
      >
        {isRail
          ? sidebarColumn({
              collapsed: true,
              reduced: true,
              toggle: {
                onClick: openOverlay,
                label: "Open navigation",
                expanded: overlayOpen,
              },
            })
          : sidebarColumn({
              collapsed,
              reduced: false,
              toggle: {
                onClick: toggleCollapsed,
                label: collapsed ? "Expand sidebar" : "Collapse sidebar",
                expanded: !collapsed,
              },
            })}
      </aside>

      {/* ── Rail overlay: the FULL sidebar floating over the content ────── */}
      {isRail && overlayOpen ? (
        <aside
          data-nav-overlay
          className="fixed inset-y-0 left-0 z-shell hidden w-56 flex-col border-r border-sidebar-border bg-sidebar px-2.5 pb-3 pt-3.5 shadow-2xl shadow-black/40 lg:flex"
        >
          {sidebarColumn({
            collapsed: false,
            reduced: false,
            toggle: {
              onClick: closeOverlay,
              label: "Close navigation",
              expanded: true,
            },
          })}
        </aside>
      ) : null}

      {/* ── Content column ──────────────────────────────────────────────── */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile header: brand + account only. Navigation is the bottom bar.
            Rail mode renders no mobile chrome at all — the chat page owns the
            mobile viewport (its own art header carries back + controls). */}
        {variant === "full" ? (
        <header className="flex h-14 shrink-0 items-center justify-between px-4 lg:hidden">
          <Link
            href="/"
            className="flex items-center gap-2 text-foreground transition-opacity hover:opacity-80"
          >
            <BrandMark className="h-6 w-6 text-[12.5px]" />
            <span className="text-[15px] font-semibold tracking-tight">Char</span>
          </Link>
          {guest ? (
            // Guest: ONE door on the narrow header — Sign in (the login page
            // links onward to signup); the sheet carries the full pair.
            // Quiet, like desktop's (the page's own CTA carries the accent). The
            // 44px touch target lives on the LINK, not the visible button.
            <Link href={authHref("/login")} data-attr="nav:sign-in" className={cn(buttonVariants({ variant: "outline", size: "sm" }), TOUCH_ZONE)}>Sign in</Link>
          ) : (
          <div className="flex items-center gap-1.5">
          {/* Wireframe §3a: the bell sits top-right of the mobile header, since
              the bottom bar's four slots are destinations and this is chrome. */}
          {/* The bell is /inbox's only door below lg (it's in neither the tab
              bar nor the More sheet), so it carries the current state there —
              lit like a tab, so the chrome never reads "you are nowhere". */}
          {/* …and lit, next to the avatar's real toggle, it reads as a toggle. So
              on /inbox the bell is the way back out: tap again → where you were
              (M-5). Still a real link (to Discover) without JS or history. */}
          <Link
            href={onInbox ? "/" : INBOX_PATH}
            prefetch={false}
            aria-current={onInbox ? "page" : undefined}
            aria-label={
              onInbox
                ? "Close notifications"
                : unreadNotifications > 0
                  ? `Notifications, ${unreadNotifications} unread`
                  : "Notifications"
            }
            onClick={(e) => {
              if (!onInbox || !arrivedInApp(INBOX_PATH)) return;
              e.preventDefault();
              router.back();
            }}
            className={cn(
              "relative flex h-11 w-11 items-center justify-center rounded-full transition-colors hover:bg-secondary hover:text-foreground",
              onInbox ? "bg-secondary text-primary" : "text-muted-foreground",
            )}
          >
            {/* Badge anchored to the glyph, not the 44px box (M-18). */}
            <span className="relative flex">
              <Bell className="h-5 w-5" strokeWidth={2} />
              {unreadNotifications > 0 ? (
                <span
                  aria-hidden
                  // The unread badge, mobile chrome: masked in visual captures (§5).
                  data-visual="volatile"
                  className="absolute -right-2.5 -top-2 min-w-[15px] rounded-full bg-primary px-1 text-[9.5px] font-semibold leading-[15px] tabular-nums text-primary-foreground"
                >
                  {unreadLabel(unreadNotifications)}
                </span>
              ) : null}
            </span>
          </Link>
          <div data-account-menu className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((o) => !o)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label="Account menu"
              data-attr="nav:account"
              // 44px hit area around the 28px avatar — the mock draws the avatar,
              // the ≥44px touch-target rule sizes the button around it.
              className="flex h-11 w-11 items-center justify-center rounded-full transition-opacity hover:opacity-90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Avatar className="h-7 w-7">
                <AvatarFallback className="bg-primary/25 text-[10.5px] font-semibold text-primary">
                  {initials}
                </AvatarFallback>
              </Avatar>
            </button>
            {menuOpen ? (
              <AccountMenu
                userName={userName}
                userEmail={userEmail}
                signingOut={signingOut}
                onSignOut={handleSignOut}
                className="right-0 top-full mt-2 w-60 max-w-[calc(100vw-1rem)]"
              />
            ) : null}
          </div>
          </div>
          )}
        </header>
        ) : null}

        {/* No bottom padding here: AppFooter always follows the page body and
            owns the mobile tab-bar clearance (it lives in the root layout,
            outside this shell). Padding here would only open a dead gap
            between the content and the footer.
            Rail: min-h-0 so the body is bounded by the h-dvh row. Without it
            the wrapper grows to its content and a viewport-owning page (the
            studio session below lg) scrolls the document instead of its own
            inner scroller, taking the composer below the fold. */}
        <PageTransition>
          <div className={isRail ? "min-h-0 flex-1" : "flex-1"}>{children}</div>
        </PageTransition>
      </div>

      {/* ── Mobile bottom tab bar ───────────────────────────────────────── */}
      {variant === "full" ? (
      <nav
        aria-label="Primary"
        // Design 2b's bar is `padding: 2px 6px 14px` — 64px tall in total, which
        // is exactly the clearance AppFooter reserves under it (`64px + inset`).
        // The bottom pad is an inline style, never a Tailwind arbitrary value:
        // `pb-[max(14px,env(…))]` is the class that Turbopack mangles into an
        // unparseable rule and takes the whole stylesheet down (see ui/modal.tsx).
        style={{ paddingBottom: "max(14px, env(safe-area-inset-bottom))" }}
        className="fixed inset-x-0 bottom-0 z-40 flex border-t border-sidebar-border bg-sidebar px-1.5 pt-0.5 lg:hidden"
      >
        {tabLinks.slice(0, CREATE_SLOT).map(tabLink)}
        {/* The centre "+": the one accent in the bar, in the thumb zone on every
            page. It opens a sheet (New character / New image), so it is a
            button, not a destination, and never reads "current". */}
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={createOpen}
          aria-label="Create"
          data-attr="nav:create"
          className="flex min-h-11 flex-1 items-center justify-center"
        >
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Plus className="h-5 w-5" strokeWidth={2.4} />
          </span>
        </button>
        {tabLinks.slice(CREATE_SLOT).map(tabLink)}
        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          data-attr="nav:more"
          className={cn(TAB_CLASS, moreActive ? "text-primary" : "text-muted-foreground")}
        >
          <MoreHorizontal className="h-5 w-5" strokeWidth={2} />
          More
        </button>
      </nav>
      ) : null}

      {/* ── "+" bottom sheet — same shape as More below ─────────────────── */}
      <BottomSheet
        ref={createSheetRef}
        open={variant === "full" && createOpen}
        onClose={() => setCreateOpen(false)}
        aria-label="Create"
        layerClassName={SHEET_LAYER}
        style={SHEET_PAD}
        className={SHEET_POPUP}
      >
        <DrawerHandle className="mb-3.5" />
        {CREATE_ITEMS.map((item) => (
          <SheetLink
            key={item.href}
            item={item}
            active={false}
            onNavigate={() => setCreateOpen(false)}
          />
        ))}
      </BottomSheet>

      {/* ── "More" bottom sheet ─────────────────────────────────────────── */}
      <BottomSheet
        ref={moreSheetRef}
        open={variant === "full" && moreOpen}
        onClose={() => setMoreOpen(false)}
        aria-label="More"
        layerClassName={SHEET_LAYER}
        style={SHEET_PAD}
        className={SHEET_POPUP}
      >
            <DrawerHandle className="mb-3.5" />
            {/* Mobile has no sidebar and the bottom bar's three destination tabs
                are fixed, so the sheet is where the browse entries live —
                without this Gallery and Favorites would be unreachable from the
                phone chrome. Same array the sidebar and `moreActive` read. */}
            {(guest ? [] : [STUDIO_ITEM, ...browseItems]).map((item) => (
              <SheetLink
                key={item.href}
                item={item}
                active={isActive(item)}
                onNavigate={() => setMoreOpen(false)}
              />
            ))}
            {!guest ? (
              // Mobile has no sidebar, so the sheet is the only door to the
              // image library from the phone chrome.
              <SheetLink
                item={MY_IMAGES_ITEM}
                active={isActive(MY_IMAGES_PATH)}
                onNavigate={() => setMoreOpen(false)}
              />
            ) : null}
            {guest ? null : <div className="mx-2.5 my-2 h-px bg-sidebar-border" aria-hidden />}
            <p className="px-2.5 pb-2 text-[11px] font-semibold tracking-[0.08em] text-muted-foreground/80">
              {guest ? GUEST_SECTION : "WORKSHOP"}
            </p>
            {(guest ? GUEST_TEASERS : WORKSHOP).map((item) => (
              <SheetLink
                key={item.href}
                item={item}
                active={isActive(item)}
                onNavigate={() => setMoreOpen(false)}
              />
            ))}

            <div className="mx-2.5 my-2 h-px bg-sidebar-border" aria-hidden />

            <SocialIconLink
              platform="discord"
              location="nav"
              label={discordTitle}
              className={cn(SHEET_ROW, "text-discord hover:bg-secondary")}
            >
              <DiscordIcon className="h-4 w-4" />
              Discord
              {discordOnline == null ? null : (
                <span className="ml-auto flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-online" />
                  {discordOnline.toLocaleString()} online
                </span>
              )}
            </SocialIconLink>

            {guest ? (
              <>
                {/* Guest: the sheet's account cluster is the auth pair —
                    Create account carries the accent, Sign in stays quiet. */}
                <Link
                  href={authHref("/signup")}
                  onClick={() => setMoreOpen(false)}
                  data-attr="nav:create-account"
                  className={cn(SHEET_ROW, "text-primary hover:bg-secondary")}
                >
                  <LogIn className="h-4 w-4" strokeWidth={2} />
                  Create account
                </Link>
                <Link
                  href={authHref("/login")}
                  onClick={() => setMoreOpen(false)}
                  data-attr="nav:sign-in"
                  className={cn(SHEET_ROW, ROW_IDLE)}
                >
                  <LogIn className="h-4 w-4" strokeWidth={2} />
                  Sign in
                </Link>
              </>
            ) : (
              <>
            <WalletRow
              active={isActive(WALLET_ITEM)}
              collapsed={false}
              balance={walletBalance}
              rowClass={SHEET_ROW}
              railClass={RAIL_ROW}
              idleClass={ROW_IDLE}
              activeClass={ROW_ACTIVE}
              onNavigate={() => setMoreOpen(false)}
            />

            {tailItems.map((item) => (
              <SheetLink
                key={item.href}
                item={item}
                active={isActive(item)}
                onNavigate={() => setMoreOpen(false)}
              />
            ))}

            <button
              type="button"
              onClick={handleSignOut}
              disabled={signingOut}
              data-attr="nav:sign-out"
              className={cn(SHEET_ROW, ROW_IDLE, "disabled:opacity-60")}
            >
              <LogOut className="h-4 w-4" strokeWidth={2} />
              {signingOut ? "Signing out…" : "Sign out"}
            </button>
              </>
            )}
      </BottomSheet>
    </div>
  );
}
