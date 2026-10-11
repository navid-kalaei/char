// Guest-shell regression guard (2026-08-26): logged-out visitors get the SAME
// sidebar (public destinations only + auth CTAs), and none of the
// per-user chrome. The dangerous drift directions are (a) private rows leaking
// into the guest render and (b) the authed data hooks firing for guests — every
// public page view would then 401 into the error tracker.

import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppNav, GUEST_TEASERS } from "./app-nav";
import { authIntro } from "@/lib/auth/auth-intro";
import { navigationSettled, navigationStarted } from "@/lib/hooks/nav-progress";

let pathname = "/";
const back = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back }),
}));

// The body's view-transition boundary is React canary; the npm `react` here
// has no ViewTransition, so the wrapper is a passthrough in this render.
vi.mock("@/components/page-transition", () => ({
  PageTransition: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: React.ComponentProps<"a"> & { prefetch?: boolean }) => (
    <a href={typeof href === "string" ? href : undefined} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/auth/client", () => ({ signOut: vi.fn() }));

// The image/wallet concerns are their own modules; here only WHETHER they are
// mounted/enabled matters, so light stubs with distinctive text stand in.
const useNavImages = vi.fn((_enabled: boolean) => ({ images: [], unseen: 0, inflight: 0 }));
vi.mock("@/components/nav-images", () => ({
  useNavImages: (enabled: boolean) => useNavImages(enabled),
  MyImagesRow: () => <span>My images</span>,
  YourLatestCard: () => null,
}));

const useWalletBalance = vi.fn((_enabled: boolean) => null);
vi.mock("@/components/nav-wallet", () => ({
  useWalletBalance: (enabled: boolean) => useWalletBalance(enabled),
  WalletRow: () => <span>Wallet</span>,
}));

function renderNav(props: Partial<React.ComponentProps<typeof AppNav>> = {}) {
  return render(
    <AppNav
      isAdmin={false}
      guest={false}
      userName="Nova"
      userEmail="nova@example.com"
      showGallery
      showStories
      {...props}
    >
      <p>page body</p>
    </AppNav>
  );
}

beforeEach(() => {
  pathname = "/";
  useNavImages.mockClear();
  useWalletBalance.mockClear();
});

describe("AppNav guest mode", () => {
  it("renders public destinations, a labelled account section and auth CTAs — no private chrome", () => {
    renderNav({ guest: true, userName: "", userEmail: "" });

    // The public destinations, plain.
    for (const label of ["Discover", "Gallery", "Stories"]) {
      expect(screen.getAllByText(label).length, label).toBeGreaterThan(0);
    }
    // The signed-in FEATURE pages, under their own header so neither group
    // misreads as the other (the closed More sheet carries the same header).
    expect(screen.getAllByText("WITH A FREE ACCOUNT").length).toBeGreaterThan(0);
    for (const label of ["Chats", "My characters", "Studio", "My images", "Favorites", "Personas", "Lorebooks", "Import"]) {
      expect(screen.getAllByText(label).length, label).toBeGreaterThan(0);
    }
    // Guest tab bar stays public-only (the sheet is where the section lives).
    expect(screen.queryByText("Characters")).toBeNull();
    // The conversion CTAs (desktop sidebar + mobile header at least).
    expect(screen.getAllByText("Sign in").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Create account").length).toBeGreaterThan(0);

    // Account plumbing must be absent.
    for (const label of ["Wallet", "Settings", "Notifications", "Sign out"]) {
      expect(screen.queryByText(label), label).toBeNull();
    }
    expect(screen.queryByLabelText("Account menu")).toBeNull();

    // The authed data hooks never fire for a guest.
    expect(useNavImages).toHaveBeenCalledWith(false);
    expect(useWalletBalance).toHaveBeenCalledWith(false);
    expect(useNavImages).not.toHaveBeenCalledWith(true);
    expect(useWalletBalance).not.toHaveBeenCalledWith(true);
  });

  it("every guest teaser has sign-in copy — a bounced click must say what it was for", () => {
    for (const item of GUEST_TEASERS) {
      expect(authIntro("login", item.href), item.href).toBeDefined();
    }
  });

  it("auth CTAs carry ?next= back to the page being read (bare on /)", () => {
    pathname = "/c/abc";
    const { unmount } = renderNav({ guest: true, userName: "", userEmail: "" });
    const withNext = screen
      .getAllByText("Sign in")
      .map((el) => el.closest("a")?.getAttribute("href"));
    expect(withNext).toContain("/login?next=%2Fc%2Fabc");
    unmount();

    pathname = "/";
    renderNav({ guest: true, userName: "", userEmail: "" });
    const bare = screen
      .getAllByText("Sign in")
      .map((el) => el.closest("a")?.getAttribute("href"));
    expect(bare).toContain("/login");
    expect(bare.some((h) => h?.includes("next="))).toBe(false);
  });

  it("signed-in render keeps the full chrome and enables the data hooks", () => {
    renderNav();

    for (const label of ["Wallet", "Settings", "Notifications", "My images", "Favorites", "Personas"]) {
      expect(screen.getAllByText(label).length, label).toBeGreaterThan(0);
    }
    expect(screen.queryByText("Create account")).toBeNull();
    expect(screen.getAllByLabelText("Account menu").length).toBeGreaterThan(0);
    expect(useNavImages).toHaveBeenCalledWith(true);
    expect(useWalletBalance).toHaveBeenCalledWith(true);
  });
});

// M-3: the mobile bar seats a "+" in the middle of its five slots; Studio's tab
// went into it ("New image") and the studio home became a More-sheet row.
describe("AppNav mobile create button", () => {
  it("sits mid-bar, replaces the Studio tab, and opens the two creation doors", () => {
    renderNav();
    const create = screen.getByLabelText("Create");
    const bar = create.parentElement;
    const slots = [...(bar?.children ?? [])].map(
      (el) => el.getAttribute("aria-label") ?? el.textContent
    );
    expect(slots).toEqual(["Discover", "Chats", "Create", "Characters", "More"]);

    expect(screen.queryByText("New character")).toBeNull();
    fireEvent.click(create);
    expect(screen.getByText("New character").closest("a")?.getAttribute("href")).toBe("/ideas/new");
    expect(screen.getByText("New image").closest("a")?.getAttribute("href")).toBe("/studio");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText("New character")).toBeNull();
  });
});

// VT-056: /inbox is in neither the tab bar nor the More sheet, so below lg
// nothing read as current there. Its door, the header bell, carries it.
describe("AppNav current state on /inbox", () => {
  it("marks every Notifications door current, and no other", () => {
    pathname = "/inbox";
    renderNav();
    // Sidebar row + mobile bell. On /inbox the bell is the way back out, so it
    // is named for that (M-5) — still the current door.
    const doors = [
      ...screen.getAllByLabelText("Notifications"),
      screen.getByLabelText("Close notifications"),
    ];
    for (const door of doors) expect(door).toHaveAttribute("aria-current", "page");
    expect(document.querySelectorAll("[aria-current='page']")).toHaveLength(doors.length);
  });
});

// M-6: the tapped tab lights the moment the navigation starts, not when the
// new page arrives.
describe("AppNav lights the destination while a navigation is in flight", () => {
  it("moves the current tab to where you are going, and back if it settles", () => {
    pathname = "/";
    renderNav();
    const current = () =>
      [...document.querySelectorAll("nav[aria-label='Primary'] a[aria-current='page']")].map(
        (a) => a.getAttribute("href"),
      );
    expect(new Set(current())).toEqual(new Set(["/"]));
    act(() => navigationStarted("/chats", "push"));
    expect(new Set(current())).toEqual(new Set(["/chats"]));
    act(() => navigationSettled());
    expect(new Set(current())).toEqual(new Set(["/"]));
  });
});

// M-5: lit, beside the avatar's real toggle, the bell reads as a toggle — so a
// second tap leaves /inbox: back when we got here in-app, else the link (/).
describe("AppNav bell on /inbox is the way back", () => {
  const loadedAt = (path: string) => {
    // jsdom has no PerformanceNavigationTiming; the code only needs the class
    // (for instanceof) and the entry's `name`.
    class Timing {
      name = `http://localhost${path}`;
    }
    vi.stubGlobal("PerformanceNavigationTiming", Timing);
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([new Timing() as unknown as PerformanceEntry]);
  };
  beforeEach(() => {
    back.mockClear();
    pathname = "/inbox";
  });

  it("goes back when /inbox was reached from inside the app", () => {
    loadedAt("/chats");
    renderNav();
    const bell = screen.getByLabelText("Close notifications");
    expect(fireEvent.click(bell)).toBe(false); // default prevented
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("follows its link to Discover when the tab was loaded at /inbox", () => {
    loadedAt("/inbox");
    renderNav();
    const bell = screen.getByLabelText("Close notifications");
    expect(bell).toHaveAttribute("href", "/");
    fireEvent.click(bell);
    expect(back).not.toHaveBeenCalled();
  });

  it("off /inbox it is the plain door in", () => {
    pathname = "/chats";
    renderNav();
    const bells = screen.getAllByLabelText("Notifications");
    expect(bells.every((b) => b.getAttribute("href") === "/inbox")).toBe(true);
    expect(screen.queryByLabelText("Close notifications")).toBeNull();
  });
});
