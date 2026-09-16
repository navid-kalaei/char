// The studio home's fill states (2026-09-15): prompt starters seed (never
// send) the TOP character's composer via `?prompt=`, the "Recent work" row
// distinguishes failed / empty / present, and the community chips + "Browse
// all" door only render when there is enough behind them.

import { render, screen, fireEvent } from "@testing-library/react";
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

  it("hide with no character to open, and while searching", () => {
    const { rerender } = render(
      <StudioHome characters={[]} community={[]} recent={[]} starters={STARTERS} />,
    );
    expect(screen.queryByText(/^Try with/)).toBeNull();

    rerender(
      <StudioHome characters={[char("Hester")]} community={[]} recent={[]} starters={STARTERS} />,
    );
    expect(screen.getByText("Try with Hester:")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search characters"), { target: { value: "he" } });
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
  it("one card: no filter chips and no Browse all door", () => {
    render(
      <StudioHome characters={[char("Hester")]} community={community(1)} recent={[]} starters={[]} />,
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
    expect(screen.getByRole("button", { name: /Browse all/ })).toBeTruthy();
    // The grid still caps at 11 cards + the door.
    expect(screen.queryByText("Comm 11")).toBeNull();
  });
});
