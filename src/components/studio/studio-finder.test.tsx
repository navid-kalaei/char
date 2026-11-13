// The finder's behaviour as a combobox: opens on focus/typing with grouped
// options, ↑/↓ + Enter navigate to the highlighted character, a community row
// clones-then-goes (and shows Opening…), the create row opens the creator, the
// page's doors open it pre-scoped, Escape/outside click close it, and a failed
// read says so inside the list. BOTH groups are the SERVER's answer — own
// characters from `GET /api/characters?shape=studio`, community from
// `GET /api/studio/community` (a fake server here) — so a query is a request,
// never a filter over the rows the page rendered with.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { SWRConfig } from "swr";
import { StudioFinder, useStudioFinder, type StudioFinderState } from "./studio-finder";
import type {
  StudioCommunityCharacter,
  StudioCommunityList,
  StudioCommunityPage,
  StudioPickerCharacter,
  StudioPickerPage,
} from "@/lib/studio/studio-schema";

const push = vi.fn();
const apiSend = vi.fn();
const server = vi.hoisted(() => ({
  rows: [] as StudioCommunityCharacter[],
  own: [] as StudioPickerCharacter[],
  failWith: null as Error | null,
  failOwn: false,
  apiGet: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (url: string) => push(url), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    apiSend: (...args: unknown[]) => apiSend(...args),
    apiGet: (url: string) => server.apiGet(url),
  };
});

/** The fake endpoints: a name-substring "search" over `server.own` (own
 *  characters) or `server.rows` (community), 48/page. */
function serve(url: string): StudioCommunityPage | StudioPickerPage {
  const u = new URL(url, "http://test");
  const q = (u.searchParams.get("q") ?? "").toLowerCase();
  const offset = Number(u.searchParams.get("offset") ?? 0);
  const page = <T extends { name: string }>(rows: T[]) => {
    const hits = rows.filter((r) => r.name.toLowerCase().includes(q));
    return { items: hits.slice(offset, offset + 48), total: hits.length };
  };
  return u.pathname === "/api/characters" ? page(server.own) : page(server.rows);
}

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
function comm(name: string): StudioCommunityCharacter {
  return {
    publicId: `pub-${name.toLowerCase()}`,
    name,
    avatarPath: "/c",
    creatorHandle: "maker",
    price: null,
    popularity: 3,
    chatStarted: 0,
    tags: [],
    isMine: false,
  };
}

// The page's first own rows, in the server's studio order.
const MINE: StudioPickerPage = {
  items: [char("Hester", { studioUsedAt: 5 }), char("Astrid", { studioUsedAt: 1 })],
  total: 2,
};
const COMMUNITY: StudioCommunityList = { items: [comm("Senna")], total: 1 };

/** The page's half: owns the finder state and exposes the two doors. */
function Harness({
  mine = MINE,
  community = COMMUNITY,
  expose,
}: {
  mine?: StudioPickerPage;
  community?: StudioCommunityList | null;
  expose?: (f: StudioFinderState) => void;
}) {
  const finder = useStudioFinder();
  expose?.(finder);
  return (
    // A fresh SWR cache per mount, so one test's pages never seed another's.
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <div>
      <StudioFinder mine={mine} community={community} finder={finder} />
      <button type="button" onClick={() => finder.openWith("mine")}>
        View all
      </button>
      <button type="button" onClick={() => finder.openWith("community")}>
        Browse all
      </button>
      <p>outside</p>
    </div>
    </SWRConfig>
  );
}

const input = () => screen.getByRole("combobox", { name: "Find a character to create with" });

beforeEach(() => {
  push.mockReset();
  apiSend.mockReset();
  server.rows = [comm("Senna")];
  server.own = MINE.items;
  server.failWith = null;
  server.failOwn = false;
  server.apiGet.mockReset();
  server.apiGet.mockImplementation((url: string) =>
    server.failWith || (server.failOwn && url.startsWith("/api/characters"))
      ? Promise.reject(server.failWith ?? new Error("down"))
      : Promise.resolve(serve(url)),
  );
});
afterEach(() => vi.restoreAllMocks());

describe("StudioFinder", () => {
  it("the 28 px row avatars ask for the 160 px derivative", () => {
    render(<Harness />);
    fireEvent.focus(input());
    const srcs = [...screen.getByRole("listbox").querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(srcs).toContain("/a?s=160");
    expect(srcs).toContain("/c?s=160");
    expect(srcs.filter((s) => !s?.endsWith("?s=160"))).toEqual([]);
  });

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

  it("typing searches with match counts; ↓ + Enter opens the highlighted character", async () => {
    render(<Harness />);
    fireEvent.change(input(), { target: { value: "as" } });
    expect(await screen.findByText("My characters · 1 match")).toBeTruthy();
    expect(server.apiGet).toHaveBeenCalledWith("/api/characters?shape=studio&q=as&offset=0");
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

  it("a search with no hits says so and still offers Create", async () => {
    render(<Harness />);
    fireEvent.change(input(), { target: { value: "zzz" } });
    expect(await screen.findByText("No character matches “zzz”.")).toBeTruthy();
    expect(await screen.findByText("From the community · 0 matches")).toBeTruthy();
    expect(screen.getByRole("option", { name: "Create a new character" })).toBeTruthy();
  });

  it("a community search is a server request over the WHOLE set, not the rows the page holds", async () => {
    // Morrow is the server's 60th row: past the page's rows AND past the
    // unqueried first page, so only the query's own request can find it.
    server.rows = [...Array.from({ length: 59 }, (_, i) => comm(`Filler ${i}`)), comm("Morrow")];
    render(<Harness community={{ items: server.rows.slice(0, 24), total: 60 }} />);
    fireEvent.change(input(), { target: { value: "morr" } });
    expect(await screen.findByRole("option", { name: /Morrow/ })).toBeTruthy();
    expect(server.apiGet).toHaveBeenCalledWith("/api/studio/community?q=morr&offset=0");
    expect(screen.getByText("From the community · 1 match")).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Filler/ })).toBeNull();
  });

  it("an own search is a server request over the WHOLE library, not the page's first rows", async () => {
    // Morrow is the 60th own character: past the page's 5 rows, so only the
    // query's own request can find it.
    server.own = [...Array.from({ length: 59 }, (_, i) => char(`Filler ${i}`)), char("Morrow")];
    render(<Harness mine={{ items: server.own.slice(0, 5), total: 60 }} />);
    fireEvent.focus(input());
    expect(screen.getByText("My characters · 60")).toBeTruthy();
    // Unsearched, the page's rows stand in — no request yet.
    expect(server.apiGet).not.toHaveBeenCalledWith(expect.stringContaining("/api/characters"));
    fireEvent.change(input(), { target: { value: "morr" } });
    expect(await screen.findByRole("option", { name: /Morrow/ })).toBeTruthy();
    expect(screen.getByText("My characters · 1 match")).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: /Morrow/ }));
    expect(push).toHaveBeenCalledWith("/studio/morrow");
  });

  it("an own 'Show more' row switches to the server list, then pages it", async () => {
    server.own = Array.from({ length: 57 }, (_, i) => char(`Own ${String(i).padStart(2, "0")}`));
    render(<Harness mine={{ items: server.own.slice(0, 5), total: 57 }} community={{ items: [], total: 0 }} />);
    fireEvent.focus(input());
    fireEvent.click(screen.getByRole("option", { name: /Show more.*5 of 57/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Show more.*48 of 57/ }));
    await screen.findByRole("option", { name: /Own 56/ });
    expect(server.apiGet.mock.calls.map((c) => c[0])).toEqual([
      "/api/characters?shape=studio&offset=0",
      "/api/characters?shape=studio&offset=48",
    ]);
    expect(screen.queryByRole("option", { name: /Show more/ })).toBeNull();
  });

  it("a FAILED own search is an alert with a retry, never 'No character matches' (rule 13)", async () => {
    server.failOwn = true;
    render(<Harness />);
    fireEvent.change(input(), { target: { value: "hes" } });
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn’t load your characters/);
    expect(screen.queryByText(/No character matches/)).toBeNull();
    server.failOwn = false;
    fireEvent.click(screen.getByRole("option", { name: "Try again" }));
    expect(await screen.findByRole("option", { name: /Hester/ })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a 'Show more' row pages the community group from the server", async () => {
    server.rows = Array.from({ length: 50 }, (_, i) => comm(`Extra ${String(i).padStart(2, "0")}`));
    render(<Harness community={{ items: server.rows.slice(0, 24), total: 50 }} />);
    fireEvent.click(screen.getByRole("button", { name: "Browse all" }));
    const more = await screen.findByRole("option", { name: /Show more.*48 of 50/ });
    fireEvent.click(more);
    await screen.findByRole("option", { name: /Extra 49/ });
    expect(server.apiGet.mock.calls.at(-1)?.[0]).toBe("/api/studio/community?offset=48");
    expect(screen.queryByRole("option", { name: /Show more/ })).toBeNull();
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

  it("a FAILED community read is an alert inside the list with a retry, never 'nobody' (rule 13)", async () => {
    server.failWith = new Error("down");
    render(<Harness community={null} />);
    fireEvent.focus(input());
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn’t load community characters/);
    // The scope chips still offer Community, so the user can see it broke.
    expect(screen.getByRole("button", { name: "Community" })).toBeTruthy();
    // The retry row is the way forward.
    server.failWith = null;
    fireEvent.click(screen.getByRole("option", { name: "Try again" }));
    expect(await screen.findByRole("option", { name: /Senna/ })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("with nothing to show at all, it still says so, offers Create, and asks no server", () => {
    render(<Harness mine={{ items: [], total: 0 }} community={{ items: [], total: 0 }} />);
    fireEvent.focus(input());
    expect(screen.getByText("You don’t have any characters yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Community" })).toBeNull();
    expect(screen.getByRole("option", { name: "Create a new character" })).toBeTruthy();
    expect(server.apiGet).not.toHaveBeenCalled();
  });
});
