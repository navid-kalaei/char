// Guest-shell regression guard (2026-08-26): logged-out visitors get the SAME
// sidebar (public destinations only + auth CTAs), and none of the
// per-user chrome. The dangerous drift directions are (a) private rows leaking
// into the guest render and (b) the authed data hooks firing for guests — every
// public page view would then 401 into the error tracker.

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppNav } from "./app-nav";

let pathname = "/";

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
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
  it("renders public destinations, teasers and auth CTAs — no private chrome", () => {
    renderNav({ guest: true, userName: "", userEmail: "" });

    // Only the public destinations — no signed-in teasers.
    for (const label of ["Discover", "Gallery", "Stories"]) {
      expect(screen.getAllByText(label).length, label).toBeGreaterThan(0);
    }
    for (const label of ["Chats", "My characters", "Characters", "Studio"]) {
      expect(screen.queryByText(label), label).toBeNull();
    }
    // The conversion CTAs (desktop sidebar + mobile header at least).
    expect(screen.getAllByText("Sign in").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Create account").length).toBeGreaterThan(0);

    // Per-user chrome must be absent.
    for (const label of ["Wallet", "Settings", "Notifications", "My images", "Favorites", "Personas", "Lorebooks", "Import", "Sign out"]) {
      expect(screen.queryByText(label), label).toBeNull();
    }
    expect(screen.queryByLabelText("Account menu")).toBeNull();

    // The authed data hooks never fire for a guest.
    expect(useNavImages).toHaveBeenCalledWith(false);
    expect(useWalletBalance).toHaveBeenCalledWith(false);
    expect(useNavImages).not.toHaveBeenCalledWith(true);
    expect(useWalletBalance).not.toHaveBeenCalledWith(true);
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
    const doors = screen.getAllByLabelText("Notifications");
    expect(doors.length).toBeGreaterThan(1); // sidebar row + mobile bell
    for (const door of doors) expect(door).toHaveAttribute("aria-current", "page");
    const current = [...document.querySelectorAll("[aria-current='page']")];
    expect(current.every((el) => el.getAttribute("href") === "/inbox")).toBe(true);
  });
});
