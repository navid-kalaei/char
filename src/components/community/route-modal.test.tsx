import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dialogLayerCount } from "@/lib/hooks/dialog-stack";
import { studioUrl } from "@/lib/app-urls";
import {
  GALLERY_PATH,
  characterUrl,
  profileUrl,
  publishedChatUrl,
  publishedImageUrl,
  startChatUrl,
  tagUrl,
} from "@/lib/community/urls";
import { RouteModal } from "./route-modal";

// ── RouteModal leaving through a link (discover-character-overlay-audit RC1) ──
//
// On a soft navigation Next keeps the @modal slot's stale content, so the sheet
// must (a) render nothing once the URL is no longer a character page and (b)
// turn a click on a link to another (public) page into a REPLACE, so Back from
// that page lands on the grid rather than on the sheet's history entry.

const nav = vi.hoisted(() => ({
  pathname: "/c/abc/astrid",
  back: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => nav,
}));

/** Every click that reaches the body records whether RouteModal prevented it,
 *  then prevents it itself so jsdom never attempts a real navigation. */
const seen: boolean[] = [];
function Sheet({ hrefs }: { hrefs: Array<{ href: string; target?: string }> }) {
  return (
    <RouteModal label="Character">
      <div
        onClick={(e) => {
          seen.push(e.defaultPrevented);
          e.preventDefault();
        }}
      >
        {hrefs.map(({ href, target }) => (
          <a key={href} href={href} target={target}>
            {href}
          </a>
        ))}
      </div>
    </RouteModal>
  );
}

beforeEach(() => {
  nav.pathname = "/c/abc/astrid";
  seen.length = 0;
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("RouteModal — render guard", () => {
  it("unmounts the sheet and releases the scroll lock when the pathname leaves /c/", () => {
    const { rerender } = render(<Sheet hrefs={[]} />);
    expect(document.querySelector("[data-route-modal]")).not.toBeNull();
    expect(document.body.style.overflow).toBe("hidden");
    expect(dialogLayerCount()).toBe(1);

    nav.pathname = tagUrl("scholar");
    rerender(<Sheet hrefs={[]} />);
    expect(document.querySelector("[data-route-modal]")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(dialogLayerCount()).toBe(0);

    // Escape no longer belongs to a sheet that isn't there.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(nav.back).not.toHaveBeenCalled();
  });

  it("stays open across a sheet-to-sheet swap, and Escape still goes back", () => {
    const { rerender } = render(<Sheet hrefs={[]} />);
    nav.pathname = characterUrl("other", "Other");
    rerender(<Sheet hrefs={[]} />);
    expect(document.querySelector("[data-route-modal]")).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(nav.back).toHaveBeenCalledTimes(1);
  });
});

describe("RouteModal — links to other (public) pages replace the sheet's entry", () => {
  const replaced = [
    tagUrl("scholar"),
    profileUrl("mika"),
    publishedImageUrl("img1"),
    publishedChatUrl("st1", "A long night"),
    `${publishedChatUrl("st1", "A long night")}#m-12`,
    `${profileUrl("mika")}?tab=images`,
    GALLERY_PATH,
    "/",
  ];

  it.each(replaced)("%s → router.replace, default prevented", (href) => {
    render(<Sheet hrefs={[{ href }]} />);
    fireEvent.click(screen.getByText(href));
    expect(seen).toEqual([true]);
    expect(nav.replace).toHaveBeenCalledWith(href);
    expect(nav.push).not.toHaveBeenCalled();
  });

  const untouched = [
    characterUrl("other", "Other"),
    `${characterUrl("abc", "Astrid")}?stories=new#stories`,
    startChatUrl("abc"),
    "/login?next=%2Fc%2Fabc",
    studioUrl("ref1"),
    "https://www.reddit.com/submit?url=x",
  ];

  it.each(untouched)("%s → left to the link", (href) => {
    render(<Sheet hrefs={[{ href }]} />);
    fireEvent.click(screen.getByText(href));
    expect(seen).toEqual([false]);
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("leaves modified clicks and new-tab links alone", () => {
    const tag = tagUrl("scholar");
    const blank = profileUrl("mika");
    render(<Sheet hrefs={[{ href: tag }, { href: blank, target: "_blank" }]} />);
    fireEvent.click(screen.getByText(tag), { metaKey: true });
    fireEvent.click(screen.getByText(tag), { ctrlKey: true });
    fireEvent.click(screen.getByText(tag), { button: 1 });
    fireEvent.click(screen.getByText(blank));
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("does not touch the same link outside the overlay (page presentation)", () => {
    const href = tagUrl("scholar");
    render(
      <a
        href={href}
        onClick={(e) => {
          seen.push(e.defaultPrevented);
          e.preventDefault();
        }}
      >
        {href}
      </a>,
    );
    fireEvent.click(screen.getByText(href));
    expect(seen).toEqual([false]);
    expect(nav.replace).not.toHaveBeenCalled();
  });
});

describe("RouteModal — backdrop close (audit N1)", () => {
  function backdrop() {
    const el = document.querySelector<HTMLElement>("[data-route-modal]");
    if (!el) throw new Error("no sheet");
    // jsdom lays nothing out: a 1000px-wide scroller whose gutter starts there.
    Object.defineProperty(el, "clientWidth", { configurable: true, value: 1000 });
    return el;
  }

  it("closes on a press and click that both land on the backdrop", () => {
    render(<Sheet hrefs={[]} />);
    const el = backdrop();
    fireEvent.pointerDown(el, { clientX: 10 });
    fireEvent.click(el, { clientX: 10 });
    expect(nav.back).toHaveBeenCalledTimes(1);
  });

  it("ignores a press in the scrollbar gutter (Firefox clicks the scroller)", () => {
    render(<Sheet hrefs={[]} />);
    const el = backdrop();
    fireEvent.pointerDown(el, { clientX: 1005 });
    fireEvent.click(el, { clientX: 1005 });
    expect(nav.back).not.toHaveBeenCalled();
  });

  it("ignores a press that started in the panel, and a click without a press", () => {
    render(<Sheet hrefs={[{ href: "#x" }]} />);
    const el = backdrop();
    fireEvent.pointerDown(screen.getByText("#x"), { clientX: 10 });
    fireEvent.click(el, { clientX: 10 });
    fireEvent.click(el, { clientX: 10 });
    fireEvent.click(screen.getByText("#x"));
    expect(nav.back).not.toHaveBeenCalled();
  });
});
