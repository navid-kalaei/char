// The studio home's fill states (2026-09-15): prompt starters seed (never
// send) the TOP character's composer via `?prompt=`, the "Recent work" row
// distinguishes failed / empty / present, and the community chips + "Browse
// all" door only render when there is enough behind them.

import { render, screen, fireEvent, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { StudioHome } from "./studio-home";
import type {
  StudioCommunityCharacter,
  StudioPickerCharacter,
} from "@/lib/studio/studio-schema";
import type { GeneratedImageView } from "@/lib/validators";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

function char(name: string, over: Partial<StudioPickerCharacter> = {}): StudioPickerCharacter {
  return {
    ref: name.toLowerCase(),
    name,
    avatarPath: "/a",
    favorite: false,
    lastUsedAt: 0,
    studioUsedAt: 0,
    imageCount: 0,
    searchText: name.toLowerCase(),
    ...over,
  };
}

function community(n: number): StudioCommunityCharacter[] {
  return Array.from({ length: n }, (_, i) => ({
    publicId: `pub${i}`,
    name: `Comm ${i}`,
    avatarPath: "/c",
    creatorHandle: null,
    popularity: 0,
    chatStarted: 0,
    tags: [],
    isMine: false,
    searchText: `comm ${i}`,
  }));
}

function image(id: string, subjectName: string | null = "Mirelle"): GeneratedImageView {
  return {
    id,
    hash: "h".repeat(64),
    url: `/img/${id}`,
    tileUrl: `/img/${id}?tile=1`,
    modelId: "m",
    modelName: null,
    priceMicroPerImage: null,
    prompt: "p",
    negative: null,
    explicit: false,
    characterRef: "mirelle",
    subjectRef: "mirelle",
    subjectName,
    createdAt: 0,
    published: null,
    anchor: null,
  };
}

const STARTERS = ["a close-up portrait with soft warm lighting", "in a misty forest"];

describe("prompt starters", () => {
  it("link to the TOP (most recently used in studio) character with the prompt seeded", () => {
    render(
      <StudioHome
        characters={[char("Astrid", { studioUsedAt: 1 }), char("Hester", { studioUsedAt: 5 })]}
        community={[]}
        recent={[]}
        starters={STARTERS}
      />,
    );
    expect(screen.getByText("Try with Hester:")).toBeTruthy();
    const link = screen.getByRole("link", { name: STARTERS[0] });
    expect(link.getAttribute("href")).toBe(
      "/studio/hester?prompt=a+close-up+portrait+with+soft+warm+lighting",
    );
  });

  it("hide with no character to open", () => {
    render(<StudioHome characters={[]} community={[]} recent={[]} starters={STARTERS} />);
    expect(screen.queryByText(/^Try with/)).toBeNull();
  });
});

describe("recent work", () => {
  it("renders one tile per image linking to the private viewer, plus View all", () => {
    render(
      <StudioHome
        characters={[char("Hester")]}
        community={[]}
        recent={[image("img1"), image("img2", null)]}
        starters={[]}
      />,
    );
    expect(screen.getByText("Recent work")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open image of Mirelle" }).getAttribute("href")).toBe(
      "/images/img1",
    );
    expect(screen.getByRole("link", { name: "Open image" }).getAttribute("href")).toBe(
      "/images/img2",
    );
    expect(screen.getByRole("link", { name: "View all" }).getAttribute("href")).toBe("/images");
  });

  it("hides when there is genuinely nothing yet", () => {
    render(<StudioHome characters={[char("Hester")]} community={[]} recent={[]} starters={[]} />);
    expect(screen.queryByText("Recent work")).toBeNull();
  });

  it("a FAILED read is its own state, never the empty one (rule 13)", () => {
    render(
      <StudioHome characters={[char("Hester")]} community={[]} recent={null} starters={[]} />,
    );
    expect(screen.getByText("Recent work")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/Couldn’t load your recent images/);
    expect(screen.getByRole("link", { name: "Open My images" }).getAttribute("href")).toBe(
      "/images",
    );
  });
});

describe("community section gating", () => {
  it("below the minimum the section hides, but the finder still reaches them", () => {
    render(
      <StudioHome characters={[char("Hester")]} community={community(3)} recent={[]} starters={[]} />,
    );
    expect(screen.queryByText("From the community")).toBeNull();
    fireEvent.focus(screen.getByRole("combobox"));
    expect(within(screen.getByRole("listbox")).getByText("From the community · 3")).toBeTruthy();
  });

  it("at the minimum: the section renders, but no filter chips and no Browse all door", () => {
    render(
      <StudioHome characters={[char("Hester")]} community={community(4)} recent={[]} starters={[]} />,
    );
    expect(screen.getByText("From the community")).toBeTruthy();
    expect(screen.getByText("Comm 0")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Popular" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Browse all/ })).toBeNull();
  });

  it("a full row: chips render; more than the grid cap: Browse all renders", () => {
    const { rerender } = render(
      <StudioHome characters={[char("Hester")]} community={community(6)} recent={[]} starters={[]} />,
    );
    expect(screen.getByRole("button", { name: "Popular" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Browse all/ })).toBeNull();

    rerender(
      <StudioHome characters={[char("Hester")]} community={community(12)} recent={[]} starters={[]} />,
    );
    // The grid still caps at 11 cards + the door.
    expect(screen.queryByText("Comm 11")).toBeNull();
    // The door opens the finder scoped to the community — the 12th is in the list.
    fireEvent.click(screen.getByRole("button", { name: /Browse all/ }));
    const list = within(screen.getByRole("listbox"));
    expect(list.getByText("From the community · 12")).toBeTruthy();
    expect(list.queryByText(/^My characters ·/)).toBeNull();
    expect(list.getByRole("option", { name: /Comm 11/ })).toBeTruthy();
  });
});

describe("the finder replaces the page's inline filtering", () => {
  it("typing in the search never reshapes the sections beneath it", () => {
    render(
      <StudioHome
        characters={[char("Hester"), char("Astrid")]}
        community={community(4)}
        recent={[]}
        starters={STARTERS}
      />,
    );
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "zzz" } });
    // Cast row, starters and community grid all still stand.
    expect(screen.getByRole("link", { name: /Hester/ })).toBeTruthy();
    expect(screen.getByText("Try with Astrid:")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Comm 0/ })).toBeTruthy();
    // The list is where the miss is reported.
    expect(screen.getByText("No character matches “zzz”.")).toBeTruthy();
  });

  it("View all opens the finder scoped to my characters, whole roster listed", () => {
    render(
      <StudioHome
        characters={[char("A"), char("B"), char("C"), char("D"), char("E")]}
        community={[]}
        recent={[]}
        starters={[]}
      />,
    );
    // Only 3 cast tiles on the page.
    expect(screen.queryByRole("link", { name: /^E/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View all" }));
    const list = within(screen.getByRole("listbox"));
    expect(list.getByText("My characters · 5")).toBeTruthy();
    expect(list.getByRole("option", { name: /^E/ })).toBeTruthy();
  });
});
