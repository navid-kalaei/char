// The finder's behaviour as a combobox: opens on focus/typing with grouped
// options, ↑/↓ + Enter navigate to the highlighted character, a community row
// clones-then-goes (and shows Opening…), the create row opens the creator, the
// page's doors open it pre-scoped, Escape/outside click close it, and a failed
// community read says so inside the list.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { StudioFinder, useStudioFinder, type StudioFinderState } from "./studio-finder";
import type {
  StudioCommunityCharacter,
  StudioPickerCharacter,
} from "@/lib/studio/studio-schema";

const push = vi.fn();
const apiSend = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (url: string) => push(url), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});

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
function comm(name: string): StudioCommunityCharacter {
  return {
    publicId: `pub-${name.toLowerCase()}`,
    name,
    avatarPath: "/c",
    creatorHandle: "maker",
    popularity: 3,
    chatStarted: 0,
    tags: [],
    isMine: false,
    searchText: `${name.toLowerCase()} @maker`,
  };
}

const MINE = [char("Astrid", { studioUsedAt: 1 }), char("Hester", { studioUsedAt: 5 })];
const COMMUNITY = [comm("Senna")];

/** The page's half: owns the finder state and exposes the two doors. */
function Harness({
  characters = MINE,
  community = COMMUNITY,
  expose,
}: {
  characters?: StudioPickerCharacter[];
  community?: StudioCommunityCharacter[] | null;
  expose?: (f: StudioFinderState) => void;
}) {
  const finder = useStudioFinder();
  expose?.(finder);
  return (
    <div>
      <StudioFinder characters={characters} community={community} finder={finder} />
      <button type="button" onClick={() => finder.openWith("mine")}>
        View all
      </button>
      <button type="button" onClick={() => finder.openWith("community")}>
        Browse all
      </button>
      <p>outside</p>
    </div>
  );
}

const input = () => screen.getByRole("combobox", { name: "Find a character to create with" });

beforeEach(() => {
  push.mockReset();
  apiSend.mockReset();
});
afterEach(() => vi.restoreAllMocks());

describe("StudioFinder", () => {
  it("is closed until focused, then lists grouped options with the resume door first", () => {
    render(<Harness />);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(input().getAttribute("aria-expanded")).toBe("false");
    fireEvent.focus(input());
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(screen.getByText("My characters · 2")).toBeTruthy();
    expect(screen.getByText("From the community · 1")).toBeTruthy();
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      expect.stringMatching(/^HesterContinue · /),
      expect.stringMatching(/^Astridno images yet/),
      "Senna@maker · 3",
      "Create a new character",
    ]);
    // The first option is highlighted and announced as the active descendant.
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");
    expect(input().getAttribute("aria-activedescendant")).toBe(options[0]?.id);
  });

  it("typing filters with match counts; ↓ + Enter opens the highlighted character", () => {
    render(<Harness />);
    fireEvent.change(input(), { target: { value: "as" } });
    expect(screen.getByText("My characters · 1 match")).toBeTruthy();
    const options = screen.getAllByRole("option");
    expect(options[0]?.textContent).toMatch(/^Astrid/);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(push).toHaveBeenCalledWith("/studio/astrid");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("↓ walks past the groups to the create row, which opens the creator", () => {
    render(<Harness />);
    fireEvent.focus(input());
    for (let i = 0; i < 5; i++) fireEvent.keyDown(input(), { key: "ArrowDown" });
    const options = screen.getAllByRole("option");
    expect(options.at(-1)?.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(push).toHaveBeenCalledWith("/ideas/new");
  });

  it("a community option clones then lands in the clone's studio, showing Opening…", async () => {
    apiSend.mockResolvedValue({ ref: "clone1" });
    render(<Harness />);
    fireEvent.focus(input());
    fireEvent.click(screen.getByRole("option", { name: /Senna/ }));
    expect(screen.getByRole("option", { name: /Senna.*Opening…/ })).toBeTruthy();
    await waitFor(() => expect(push).toHaveBeenCalledWith("/studio/clone1"));
    expect(apiSend).toHaveBeenCalledWith(
      "POST",
      "/api/community/characters/pub-senna/clone",
      undefined,
      expect.anything(),
      expect.anything(),
    );
  });

  it("a search with no hits says so and still offers Create", () => {
    render(<Harness />);
    fireEvent.change(input(), { target: { value: "zzz" } });
    expect(screen.getByText("No character matches “zzz”.")).toBeTruthy();
    expect(screen.getByText("From the community · 0 matches")).toBeTruthy();
    expect(screen.getByRole("option", { name: "Create a new character" })).toBeTruthy();
  });

  it("the page's doors open it pre-scoped; closing resets the scope", () => {
    let state: StudioFinderState | undefined;
    render(<Harness expose={(f) => (state = f)} />);
    fireEvent.click(screen.getByRole("button", { name: "View all" }));
    expect(screen.getByText("My characters · 2")).toBeTruthy();
    expect(screen.queryByText(/From the community/)).toBeNull();
    expect(screen.getByRole("button", { name: "My characters" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Browse all" }));
    expect(screen.queryByText(/My characters ·/)).toBeNull();
    expect(screen.getByText("From the community · 1")).toBeTruthy();

    // Escape closes (dialog-stack owns the key) and the narrowing does not outlive it.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(state?.scope).toBe("all");
  });

  it("Tab and an outside click close it", () => {
    render(<Harness />);
    fireEvent.focus(input());
    fireEvent.keyDown(input(), { key: "Tab" });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.focus(input());
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.mouseDown(screen.getByText("outside"));
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("a FAILED community read is an alert inside the list, never 'nobody' (rule 13)", () => {
    render(<Harness community={null} />);
    fireEvent.focus(input());
    expect(screen.getByRole("alert").textContent).toMatch(/Couldn’t load community characters/);
    // The scope chips still offer Community, so the user can see it broke.
    expect(screen.getByRole("button", { name: "Community" })).toBeTruthy();
  });

  it("with nothing to show at all, it still says so and offers Create", () => {
    render(<Harness characters={[]} community={[]} />);
    fireEvent.focus(input());
    expect(screen.getByText("You don’t have any characters yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Community" })).toBeNull();
    expect(screen.getByRole("option", { name: "Create a new character" })).toBeTruthy();
  });
});
