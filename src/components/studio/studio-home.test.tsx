// The studio home's fill states (2026-09-15): prompt starters seed (never
// send) the TOP character's composer via `?prompt=`, the "Recent work" row
// distinguishes failed / empty / present, and the community chips + "Browse
// all" door only render when there is enough behind them — counted by the
// SERVER's total, since the page holds only the first rows. A chip other than
// Popular is a request over the whole opted-in set (a fake server here).

import { render as rtlRender, screen, fireEvent, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { SWRConfig } from "swr";
import { StudioHome } from "./studio-home";
import type {
  StudioCommunityCharacter,
  StudioCommunityList,
  StudioCommunityPage,
  StudioPickerCharacter,
  StudioPickerPage,
} from "@/lib/studio/studio-schema";
import type { GeneratedImageView } from "@/lib/validators";

const server = vi.hoisted(() => ({
  rows: [] as StudioCommunityCharacter[],
  own: [] as StudioPickerCharacter[],
  failWith: null as Error | null,
  apiGet: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiGet: (url: string) => server.apiGet(url) };
});

/** The fake endpoints: own characters (`/api/characters?shape=studio`) by
 *  name; community — `chip=tag:<key>` filters by tag, `q` by name; 48/page. */
function serve(url: string): StudioCommunityPage | StudioPickerPage {
  const u = new URL(url, "http://test");
  const q = (u.searchParams.get("q") ?? "").toLowerCase();
  if (u.pathname === "/api/characters") {
    const hits = server.own.filter((r) => r.name.toLowerCase().includes(q));
    return { items: hits.slice(0, 48), total: hits.length };
  }
  const chip = u.searchParams.get("chip") ?? "all";
  const offset = Number(u.searchParams.get("offset") ?? 0);
  const hits = server.rows.filter(
    (r) =>
      r.name.toLowerCase().includes(q) &&
      (!chip.startsWith("tag:") || r.tags.includes(chip.slice("tag:".length))),
  );
  return { items: hits.slice(offset, offset + 48), total: hits.length };
}

beforeEach(() => {
  server.rows = [];
  server.own = [];
  server.failWith = null;
  server.apiGet.mockReset();
  server.apiGet.mockImplementation((url: string) =>
    server.failWith ? Promise.reject(server.failWith) : Promise.resolve(serve(url)),
  );
});

/** A fresh SWR cache per mount, so one test's pages never seed another's. */
function Fresh({ children }: { children: React.ReactNode }) {
  return <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>;
}
const render = (ui: React.ReactElement) => rtlRender(ui, { wrapper: Fresh });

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

const NONE: StudioCommunityList = { items: [], total: 0 };
/** The page's first own rows (server studio order) + the library count. */
const own = (items: StudioPickerCharacter[], total = items.length) => ({ items, total });

/** `n` opted-in characters on the (fake) server; the page renders with the
 *  first 24 of them, like `loadCommunityCharacters`. */
function community(n: number, tags: (i: number) => string[] = () => []): StudioCommunityList {
  server.rows = Array.from({ length: n }, (_, i) => ({
    publicId: `pub${i}`,
    name: `Comm ${i}`,
    avatarPath: "/c",
    creatorHandle: null,
    price: null,
    popularity: 0,
    chatStarted: 0,
    tags: tags(i),
    isMine: false,
  }));
  return { items: server.rows.slice(0, 24), total: n };
}

function image(id: string, subjectName: string | null = "Mirelle"): GeneratedImageView {
  return {
    id,
    hash: "h".repeat(64),
    url: `/img/${id}`,
    tileUrl: `/img/${id}?tile=1`,
    viewUrl: `/img/${id}?view=1`,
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
    avatarFor: [],
    anchor: null,
  };
}

const STARTERS = ["a close-up portrait with soft warm lighting", "in a misty forest"];

describe("prompt starters", () => {
  it("link to the TOP (most recently used in studio) character with the prompt seeded", () => {
    render(
      <StudioHome
        mine={own([char("Hester", { studioUsedAt: 5 }), char("Astrid", { studioUsedAt: 1 })])}
        community={NONE}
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

  it("a 52 px tile avatar asks for the 160 px derivative of the master path", () => {
    render(<StudioHome mine={own([char("Hester")])} community={community(4)} recent={[]} starters={[]} />);
    const srcs = [...document.querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(srcs).toContain("/a?s=160");
    expect(srcs).toContain("/c?s=160");
    expect(srcs.filter((s) => s === "/a" || s === "/c")).toEqual([]);
  });

  it("the section counts the WHOLE library (server count), not the rows held", () => {
    render(<StudioHome mine={own([char("Hester"), char("Astrid"), char("Wren"), char("Ida"), char("Bo")], 57)} community={NONE} recent={[]} starters={[]} />);
    expect(screen.getByRole("heading", { name: "My characters · 57" })).toBeTruthy();
    // The row shows 3; "View all" opens the finder pre-scoped to them.
    expect(screen.getByRole("link", { name: /Wren/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Ida/ })).toBeNull();
    expect(screen.getByRole("button", { name: "View all" })).toBeTruthy();
  });

  it("hide with no character to open", () => {
    render(<StudioHome mine={own([])} community={NONE} recent={[]} starters={STARTERS} />);
    expect(screen.queryByText(/^Try with/)).toBeNull();
  });
});

describe("recent work", () => {
  it("renders one tile per image linking to the private viewer, plus View all", () => {
    render(
      <StudioHome
        mine={own([char("Hester")])}
        community={NONE}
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
    render(<StudioHome mine={own([char("Hester")])} community={NONE} recent={[]} starters={[]} />);
    expect(screen.queryByText("Recent work")).toBeNull();
  });

  it("a FAILED read is its own state, never the empty one (rule 13)", () => {
    render(
      <StudioHome mine={own([char("Hester")])} community={NONE} recent={null} starters={[]} />,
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
      <StudioHome mine={own([char("Hester")])} community={community(3)} recent={[]} starters={[]} />,
    );
    expect(screen.queryByText("From the community")).toBeNull();
    fireEvent.focus(screen.getByRole("combobox"));
    expect(within(screen.getByRole("listbox")).getByText("From the community · 3")).toBeTruthy();
  });

  it("at the minimum: the section renders, but no filter chips and no Browse all door", () => {
    render(
      <StudioHome mine={own([char("Hester")])} community={community(4)} recent={[]} starters={[]} />,
    );
    expect(screen.getByText("From the community")).toBeTruthy();
    expect(screen.getByText("Comm 0")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Popular" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Browse all/ })).toBeNull();
  });

  it("a full row: chips render; more than the grid cap: Browse all renders", () => {
    const { rerender } = render(
      <StudioHome mine={own([char("Hester")])} community={community(6)} recent={[]} starters={[]} />,
    );
    expect(screen.getByRole("button", { name: "Popular" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Browse all/ })).toBeNull();

    rerender(
      <StudioHome mine={own([char("Hester")])} community={community(12)} recent={[]} starters={[]} />,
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

  it("gates on the SERVER's total, not the rows the page holds", () => {
    // 30 opted in, 24 on the page: the door still says there is more.
    render(<StudioHome mine={own([char("Hester")])} community={community(30)} recent={[]} starters={[]} />);
    expect(screen.getByRole("button", { name: /Browse all/ })).toBeTruthy();
  });
});

describe("community chips", () => {
  it("a tag chip asks the server over the WHOLE set, not the page's rows", async () => {
    // The only fantasy character is the 40th — not among the 24 the page holds.
    const list = community(40, (i) => (i === 39 ? ["fantasy"] : []));
    render(<StudioHome mine={own([char("Hester")])} community={list} recent={[]} starters={[]} />);
    expect(screen.queryByText("Comm 39")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fantasy" }));
    expect(await screen.findByText("Comm 39")).toBeTruthy();
    expect(server.apiGet).toHaveBeenCalledWith("/api/studio/community?chip=tag%3Afantasy&offset=0");
    expect(screen.queryByText("Comm 0")).toBeNull();
  });

  it("Trending asks for the chats order; Popular is the page's own rows again", async () => {
    render(<StudioHome mine={own([char("Hester")])} community={community(12)} recent={[]} starters={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Trending" }));
    await vi.waitFor(() =>
      expect(server.apiGet).toHaveBeenCalledWith("/api/studio/community?sort=chats&offset=0"),
    );
    server.apiGet.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Popular" }));
    expect(screen.getByText("Comm 0")).toBeTruthy();
    expect(server.apiGet).not.toHaveBeenCalled();
  });

  it("a failed chip is its own state with a retry, never 'No matches' (rule 13)", async () => {
    const list = community(12, () => ["anime"]);
    server.failWith = new Error("down");
    render(<StudioHome mine={own([char("Hester")])} community={list} recent={[]} starters={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Anime" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn’t load these characters/);
    expect(screen.queryByText("No matches.")).toBeNull();
    server.failWith = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Comm 0")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the finder replaces the page's inline filtering", () => {
  it("typing in the search never reshapes the sections beneath it", async () => {
    server.own = [char("Hester"), char("Astrid")];
    render(
      <StudioHome
        mine={own(server.own)}
        community={community(4)}
        recent={[]}
        starters={STARTERS}
      />,
    );
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "zzz" } });
    // Cast row, starters and community grid all still stand.
    expect(screen.getByRole("link", { name: /Hester/ })).toBeTruthy();
    expect(screen.getByText("Try with Hester:")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Comm 0/ })).toBeTruthy();
    // The list is where the miss is reported.
    expect(await screen.findByText("No character matches “zzz”.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Hester/ })).toBeTruthy();
  });

  it("View all opens the finder scoped to my characters, whole roster from the server", async () => {
    server.own = ["A", "B", "C", "D", "E", "F", "G"].map((n) => char(n));
    render(
      <StudioHome
        mine={own(server.own.slice(0, 5), 7)}
        community={NONE}
        recent={[]}
        starters={[]}
      />,
    );
    // Only 3 cast tiles on the page.
    expect(screen.queryByRole("link", { name: /^E/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View all" }));
    const list = within(screen.getByRole("listbox"));
    expect(list.getByText("My characters · 7")).toBeTruthy();
    // G is past the page's 5 rows: only the server's list holds it.
    expect(await list.findByRole("option", { name: /^G/ })).toBeTruthy();
  });
});
