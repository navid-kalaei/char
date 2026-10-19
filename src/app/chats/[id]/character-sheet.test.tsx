// Audit S2/S3: the character sheet is a right-hand SLOT panel on desktop (no
// scrim, not modal — the composer beside it stays usable) and a modal bottom
// sheet on mobile. Its payload is a whitelist, its label carries the name, and
// the footer keeps the editor as the full-page door.

import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CharacterSheet, type CharacterSheetData } from "./character-sheet";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const data: CharacterSheetData = {
  name: "Sander Yeo",
  avatarPath: "/api/avatars/sander.png",
  tags: ["lighthouse-keeper"],
  description: "Keeps the light at Skerry Point.",
  personality: "Careful and unhurried.",
  scenario: "Letter 848 arrived today.",
  desire: undefined,
  lorebooks: [],
  editHref: "/characters/k8u8tjrpe38j/edit",
  origin: undefined,
};

function viewport(desktop: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: desktop,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })
  );
}

const sheet = () => screen.getByRole("dialog", { name: "Sander Yeo — character sheet" });
// The phone sheet's backdrop (`ui/drawer`) is portaled to <body>.
const scrim = () => document.querySelector('[data-slot="drawer-backdrop"]');

afterEach(() => vi.restoreAllMocks());

describe("CharacterSheet", () => {
  it("renders nothing while closed (it mounts with the slot, like memory/gallery)", () => {
    viewport(true);
    const { container } = render(<CharacterSheet data={data} open={false} onClose={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("desktop: a slot panel — no scrim, not modal, focus stays with the conversation, Escape closes", () => {
    viewport(true);
    const onClose = vi.fn();
    render(<CharacterSheet data={data} open onClose={onClose} />);
    expect(sheet()).not.toHaveAttribute("aria-modal");
    expect(sheet()).toHaveClass("absolute", "right-0", "ph-no-capture");
    // No scrim on desktop: the slot panel sits beside the conversation.
    expect(scrim()).toBeNull();
    expect(sheet().contains(document.activeElement)).toBe(false);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("mobile: a modal bottom sheet over a scrim — focus moves in, scrim and Escape close", () => {
    viewport(false);
    const onClose = vi.fn();
    render(<CharacterSheet data={data} open onClose={onClose} />);
    expect(sheet()).toHaveAttribute("aria-modal", "true");
    expect(sheet().contains(document.activeElement)).toBe(true);
    const s = scrim();
    expect(s).not.toBeNull();
    if (s) fireEvent.click(s);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("S3: the footer keeps 'Open in editor →' as the full-page door", () => {
    viewport(true);
    render(<CharacterSheet data={data} open onClose={vi.fn()} />);
    expect(screen.getByRole("link", { name: "Open in editor →" })).toHaveAttribute("href", data.editHref);
  });

  it("shows Into / Not into from the card's desire block, and nothing when the card has none", () => {
    viewport(true);
    const { unmount } = render(<CharacterSheet data={data} open onClose={vi.fn()} />);
    expect(screen.queryByRole("list", { name: "Into" })).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Not into" })).not.toBeInTheDocument();
    unmount();

    render(
      <CharacterSheet
        data={{ ...data, desire: { kinks: ["confined spaces"], turnOns: ["whispered filth", "confined spaces"], turnOffs: ["cruelty"] } }}
        open
        onClose={vi.fn()}
      />,
    );
    // Kinks + turn-ons read as ONE "Into" list, de-duplicated; limits are their own row.
    const into = screen.getByRole("list", { name: "Into" });
    expect(within(into).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["confined spaces", "whispered filth"]);
    expect(within(screen.getByRole("list", { name: "Not into" })).getByText("cruelty")).toBeInTheDocument();
    // Inside the sheet's masked container (18+ replay invariant).
    expect(into.closest(".ph-no-capture")).not.toBeNull();
  });

  it("shows the origin idea with the doors to make more and edit it, and no section without one", () => {
    viewport(true);
    const { unmount } = render(<CharacterSheet data={data} open onClose={vi.fn()} />);
    expect(screen.queryByText("Original idea")).not.toBeInTheDocument();
    unmount();

    render(
      <CharacterSheet
        data={{ ...data, origin: { ideaRef: "abc123def456", text: "a lighthouse keeper who talks to storms" } }}
        open
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText("Original idea")).toBeInTheDocument();
    const sentence = screen.getByText("a lighthouse keeper who talks to storms");
    // The quotes are CSS, never copyable text (creator-states IdeaSentence rule).
    expect(sentence.textContent).toBe("a lighthouse keeper who talks to storms");
    expect(screen.getByRole("link", { name: "Make more from this idea" })).toHaveAttribute(
      "href",
      "/ideas/abc123def456",
    );
    expect(screen.getByRole("link", { name: "Edit idea" })).toHaveAttribute("href", "/ideas/abc123def456/spark");
    // Inside the masked container (18+ replay invariant).
    expect(sentence.closest(".ph-no-capture")).not.toBeNull();
  });

  it("renders only whitelisted fields, even if a caller smuggles more in", () => {
    viewport(true);
    const leaky = { ...data, systemPrompt: "SECRET_SYSTEM", firstMessage: "SECRET_FIRST" };
    render(<CharacterSheet data={leaky} open onClose={vi.fn()} />);
    expect(screen.getByText("Letter 848 arrived today.")).toBeInTheDocument();
    expect(screen.queryByText(/SECRET_/)).not.toBeInTheDocument();
  });

  it("avatar tiers: blur-fill and the contained header art share the tile (one request), the lightbox = master", () => {
    viewport(true);
    render(<CharacterSheet data={{ ...data, avatarPath: "/api/avatars/card-1" }} open onClose={vi.fn()} />);
    const srcs = [...sheet().querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(srcs).toEqual(["/api/avatars/card-1?s=400", "/api/avatars/card-1?s=400"]);
    fireEvent.click(screen.getByRole("button", { name: "View Sander Yeo's full image" }));
    const viewer = document.querySelector('[data-slot="carousel-item"][aria-current="true"] img');
    expect(viewer?.getAttribute("src")).toBe("/api/avatars/card-1");
  });

  it("no avatar (VT-120): initials in the header, no image and no lightbox door", () => {
    viewport(true);
    render(<CharacterSheet data={{ ...data, avatarPath: null }} open onClose={vi.fn()} />);
    expect(sheet().querySelector("img")).toBeNull();
    expect(screen.queryByRole("button", { name: /full image/ })).toBeNull();
    expect(sheet()).toHaveTextContent("SA");
  });
});
