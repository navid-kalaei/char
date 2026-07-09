"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Archive,
  Import as ImportIcon,
  LogOut,
  Menu,
  MessagesSquare,
  Plus,
  Shield,
  X,
} from "lucide-react";
import { signOut } from "@/lib/auth/client";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { DiscordIcon } from "@/components/brand-icons";
import { SocialIconLink } from "@/components/social-links";
import { cn } from "@/lib/utils";

type NavItem = { href: string; label: string };

// Build-time inlined (static property access only) — gates the divider that
// separates the community zone from the library actions, so an unconfigured
// invite URL doesn't leave a stray rule at the cluster's edge.
const HAS_DISCORD = Boolean(process.env.NEXT_PUBLIC_DISCORD_INVITE_URL);

const PRIMARY: NavItem[] = [
  { href: "/", label: "Discover" },
  { href: "/library", label: "My characters" },
  { href: "/chats", label: "Chats" },
  { href: "/personas", label: "Personas" },
  { href: "/lorebooks", label: "Lorebooks" },
  { href: "/connection", label: "Connection" },
  { href: "/settings", label: "Settings" },
];

function initialsFrom(nameOrEmail: string) {
  // split() always yields at least one element, so [0] is never truly undefined.
  const base = nameOrEmail.includes("@") ? nameOrEmail.split("@")[0] ?? "" : nameOrEmail;
  const parts = base.split(/[\s._-]+/).filter(Boolean);
  const letters = (parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "");
  return (letters || base.slice(0, 2)).toUpperCase();
}

/** Row in the mobile hamburger panel: full-width, finger-sized. */
function MobileNavLink({
  href,
  label,
  active,
  icon,
}: NavItem & { active: boolean; icon?: React.ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-2 rounded-md px-3 py-2.5 text-sm font-medium transition-colors",
        active
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
      )}
    >
      {icon}
      {label}
    </Link>
  );
}

function NavLink({ href, label, active }: NavItem & { active: boolean }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        // py-2 keeps the tap target finger-sized on phones; shrink-0 +
        // nowrap stop labels from wrapping mid-word when the nav row is
        // tight — the row scrolls sideways instead.
        "shrink-0 whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium transition-colors",
        active
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
      )}
    >
      {label}
    </Link>
  );
}

export function AppNav({
  isAdmin,
  archivedCount,
  userName,
  userEmail,
  discordOnline = null,
}: {
  isAdmin: boolean;
  archivedCount: number;
  userName: string;
  userEmail: string;
  /** Live member count from getDiscordOnlineCount — null hides the count. */
  discordOnline?: number | null;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLDivElement>(null);

  // Navigating anywhere closes the mobile nav panel. Adjusted during render (the
  // alternative to a sync effect) so it never sets state synchronously in one.
  const [prevPath, setPrevPath] = useState(pathname);
  if (prevPath !== pathname) {
    setPrevPath(pathname);
    setNavOpen(false);
  }

  // Close the mobile nav on outside click or Escape (same contract as the
  // account menu below).
  useEffect(() => {
    if (!navOpen) return;
    function onClick(e: MouseEvent) {
      if (navRef.current && !navRef.current.contains(e.target as Node)) {
        setNavOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setNavOpen(false);
    }
    document.addEventListener("pointerdown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [navOpen]);

  // Close the account menu on outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    function onClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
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

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signOut();
      router.push("/login");
      router.refresh();
    } catch {
      setSigningOut(false);
    }
  }

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname.startsWith(href);

  // Import / Create build the character library, so they only belong where
  // you're working with characters — Discover, your roster, character pages,
  // and chats. On Settings, Connection, Personas, Lorebooks, or Admin they're
  // out-of-context noise, so the header there is just nav + your account.
  const showLibraryActions =
    pathname === "/" ||
    pathname.startsWith("/library") ||
    pathname.startsWith("/characters") ||
    pathname.startsWith("/chats");

  return (
    <header className="sticky top-0 z-40 border-b border-border/60 bg-background/80 backdrop-blur-sm supports-backdrop-filter:bg-background/60">
      <div className="container relative mx-auto flex h-14 items-center gap-3">
        {/* Phones/tablets: the full nav lives behind a hamburger — a
            sideways-scrolling link row read as clipped/broken. */}
        <div ref={navRef} className="lg:hidden">
          <button
            type="button"
            onClick={() => setNavOpen((o) => !o)}
            aria-expanded={navOpen}
            aria-label={navOpen ? "Close navigation" : "Open navigation"}
            className="flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            {navOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>

          {navOpen && (
            <nav
              aria-label="Primary"
              className="absolute inset-x-0 top-full z-40 border-b border-border/60 bg-background shadow-lg"
            >
              <div className="container mx-auto flex flex-col gap-0.5 py-2">
                {PRIMARY.map((item) => (
                  <MobileNavLink
                    key={item.href}
                    {...item}
                    active={isActive(item.href)}
                  />
                ))}
                {archivedCount > 0 && (
                  <MobileNavLink
                    href="/characters/archived"
                    label={`Archived (${archivedCount})`}
                    active={isActive("/characters/archived")}
                  />
                )}
                {isAdmin && (
                  <MobileNavLink
                    href="/admin"
                    label="Admin"
                    active={isActive("/admin")}
                    icon={<Shield className="h-4 w-4" />}
                  />
                )}
                {/* External link, so it can't be a MobileNavLink (Next Link +
                    active state) — same row styling, opens Discord. */}
                <SocialIconLink
                  platform="discord"
                  location="nav"
                  label="Join the Char Discord"
                  className="flex items-center gap-2 rounded-md px-3 py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                >
                  <DiscordIcon className="h-4 w-4 text-[#7984f5]" />
                  Community
                  {discordOnline != null && (
                    <span className="text-xs text-muted-foreground">
                      {discordOnline.toLocaleString()} online
                    </span>
                  )}
                </SocialIconLink>
              </div>
            </nav>
          )}
        </div>

        <Link
          href="/"
          className="flex shrink-0 items-center gap-2 text-foreground transition-opacity hover:opacity-80"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-linear-to-br from-primary to-primary/70 text-primary-foreground shadow-xs shadow-primary/25">
            <MessagesSquare className="h-4 w-4" />
          </span>
          <span className="text-lg font-semibold tracking-tight">Char</span>
        </Link>

        <nav
          aria-label="Primary"
          className="hidden min-w-0 flex-1 items-center gap-1 overflow-x-auto px-1 scrollbar-none lg:flex [&::-webkit-scrollbar]:hidden"
        >
          {PRIMARY.map((item) => (
            <NavLink key={item.href} {...item} active={isActive(item.href)} />
          ))}
          {archivedCount > 0 && (
            <NavLink
              href="/characters/archived"
              label={`Archived (${archivedCount})`}
              active={isActive("/characters/archived")}
            />
          )}
          {isAdmin && (
            <Link
              href="/admin"
              aria-current={isActive("/admin") ? "page" : undefined}
              className={cn(
                "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium transition-colors",
                isActive("/admin")
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
              )}
            >
              <Shield className="h-3.5 w-3.5" />
              Admin
            </Link>
          )}
        </nav>

        {/* Mobile: the hamburger replaces the link row, so push the actions
            to the right edge. */}
        <div className="min-w-0 flex-1 lg:hidden" />

        <div className="flex shrink-0 items-center gap-2">
          {/* Community zone opens the cluster, set apart from the library
              actions by the divider: a lone blurple element with whitespace
              around it is more findable than one crammed mid-cluster, and
              Create stays anchored next to the avatar. Permanent on every
              page (unlike Import/Create). Icon-only below lg; the smallest
              screens keep the drawer's Community row instead of crowding
              the bar. */}
          <SocialIconLink
            platform="discord"
            location="nav"
            label="Join the Char Discord"
            className="hidden h-9 shrink-0 items-center justify-center gap-1.5 rounded-md border border-[#5865F2]/50 bg-[#5865F2]/15 px-2.5 text-sm font-medium text-[#a5aef9] transition-colors hover:bg-[#5865F2]/30 hover:text-white focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring sm:flex"
          >
            <DiscordIcon className="h-4 w-4 text-[#7984f5]" />
            <span className="hidden lg:inline">
              Discord
              {discordOnline != null && (
                <span className="text-[#a5aef9]/70">
                  {" "}
                  · {discordOnline.toLocaleString()} online
                </span>
              )}
            </span>
          </SocialIconLink>

          {showLibraryActions && (
            <>
              {HAS_DISCORD && (
                <div className="mx-1 hidden h-6 w-px bg-border sm:block" aria-hidden />
              )}
              <Link href="/import">
                <Button variant="outline" size="sm">
                  <ImportIcon className="h-4 w-4 sm:mr-1.5" />
                  <span className="hidden sm:inline">Import</span>
                </Button>
              </Link>
              <Link href="/characters/new">
                <Button size="sm">
                  <Plus className="h-4 w-4 sm:mr-1" />
                  <span className="hidden sm:inline">Create</span>
                </Button>
              </Link>
            </>
          )}

          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((o) => !o)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label="Account menu"
              className="flex items-center rounded-full ring-offset-background transition-opacity hover:opacity-90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <Avatar className="h-8 w-8 border border-border">
                <AvatarFallback className="bg-primary/15 text-xs font-semibold text-primary">
                  {initialsFrom(userName || userEmail)}
                </AvatarFallback>
              </Avatar>
            </button>

            {menuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-full z-50 mt-2 w-60 max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border bg-card text-card-foreground shadow-lg shadow-black/20"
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
                    onClick={handleSignOut}
                    disabled={signingOut}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-sm text-foreground transition-colors hover:bg-accent disabled:opacity-60"
                  >
                    <LogOut className="h-4 w-4" />
                    {signingOut ? "Signing out…" : "Sign out"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
