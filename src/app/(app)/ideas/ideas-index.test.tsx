// The ideas index (/ideas). Load-bearing: a row with no cast has no cast door
// (audit B10), and the "More" label is the ONE `DealMoreLabel` every deal
// button shares (audit §3.7) — three surfaces, one set of words, one estimate.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IdeasIndex } from "./ideas-index";
import { creatorIdeaCastUrl, creatorIdeaUrl } from "@/lib/app-urls";
import { usdRoughFromMicro } from "@/components/images/price";

const push = vi.fn();
const apiSend = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (url: string) => push(url) }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});

beforeEach(() => {
  push.mockReset();
  apiSend.mockReset();
  apiSend.mockResolvedValue({ deal: { cap: 4 } });
});

const idea = (ref: string, castCount: number) => ({
  ref,
  text: `idea ${ref}`,
  createdAt: 1,
  lastOpenedAt: 1,
  suggestionCounts: {},
  readyCount: castCount,
  buildingCount: 0,
  stalledCount: 0,
  castCount,
  castAvatars: [],
  dealing: false,
});

const more = vi.fn();
let paged = { total: 2, error: undefined as Error | undefined };
vi.mock("@/lib/hooks/use-paged-query", () => ({
  usePagedQuery: (url: string) => {
    lastUrl = url;
    const rows = [idea("with", 2), idea("without", 0)];
    return {
      rows,
      total: paged.total,
      head: {
        items: rows,
        total: paged.total,
        all: paged.total,
        estimate: { cap: 4, priceMicro: 5_000, maxMicro: 20_000, buildPriceMicro: 49_500, buildMaxMicro: 150_000 },
      },
      error: paged.error,
      loadingMore: false,
      more,
      refresh: vi.fn(),
    };
  },
}));
let lastUrl = "";

beforeEach(() => {
  more.mockReset();
  paged = { total: 2, error: undefined };
});

describe("paging (M-24)", () => {
  it("reads the server-paged route, and the sort rides its URL", () => {
    render(<IdeasIndex userName="Nav" autoBuild={false} />);
    expect(lastUrl).toBe("/api/ideas/library");
    fireEvent.click(screen.getByRole("button", { name: "Biggest cast" }));
    expect(lastUrl).toBe("/api/ideas/library?sort=cast");
  });

  it("no Show more once every idea is on screen", () => {
    render(<IdeasIndex userName="Nav" autoBuild={false} />);
    expect(screen.queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
  });

  it("Show more + N of M while more ideas wait on the server", () => {
    paged.total = 60;
    render(<IdeasIndex userName="Nav" autoBuild={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(more).toHaveBeenCalledOnce();
    expect(screen.getByText("2 of 60")).toBeInTheDocument();
  });

  it("a failed page says so inline and the button becomes the retry (rule 13)", () => {
    paged = { total: 60, error: new Error("offline") };
    render(<IdeasIndex userName="Nav" autoBuild={false} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn.t load more/i);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(more).toHaveBeenCalledOnce();
  });
});

describe("the ideas index", () => {
  it("is one tab of the My characters section: the Characters tab is a link back", () => {
    render(<IdeasIndex userName="Nav" autoBuild={false} />);
    const strip = screen.getByRole("navigation", { name: /my characters sections/i });
    expect(within(strip).getByRole("link", { name: "Characters" })).toHaveAttribute("href", "/characters");
    expect(within(strip).getByRole("link", { name: "Ideas" })).toHaveAttribute("aria-current", "page");
  });

  it("sorts with the /characters chip group, not a select", () => {
    render(<IdeasIndex userName="Nav" autoBuild={false} />);
    const group = screen.getByRole("group", { name: /sort ideas/i });
    const newest = within(group).getByRole("button", { name: "Newest" });
    const cast = within(group).getByRole("button", { name: "Biggest cast" });
    expect(newest).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(cast);
    expect(cast).toHaveAttribute("aria-pressed", "true");
    expect(newest).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("shows the Cast door only on an idea that HAS a cast (B10)", () => {
    render(<IdeasIndex userName="Nav" autoBuild={false} />);
    const rows = screen.getAllByRole("link", { name: /^idea / }).map((a) => a.closest("li") as HTMLElement);
    const [withCast, without] = rows;
    expect(within(withCast as HTMLElement).getByRole("link", { name: "Cast" })).toHaveAttribute(
      "href",
      creatorIdeaCastUrl("with"),
    );
    expect(within(without as HTMLElement).queryByRole("link", { name: "Cast" })).not.toBeInTheDocument();
    expect(within(without as HTMLElement).getByRole("link", { name: /no cast yet/i })).toHaveAttribute(
      "href",
      creatorIdeaUrl("without"),
    );
  });

  it("quotes the hand's estimate (price × cap) on every row", () => {
    render(<IdeasIndex userName="Nav" autoBuild={false} />);
    for (const b of screen.getAllByRole("button", { name: /4 more/ })) {
      expect(b).toHaveTextContent(usdRoughFromMicro(5_000 * 4));
    }
  });

  it("drift guard: every deal button renders the ONE DealMoreLabel — no hand-typed copy", () => {
    for (const file of ["ideas-index.tsx", "creator-suggestions.tsx", "creator-cast.tsx"]) {
      const src = readFileSync(join(process.cwd(), "src/app/(app)/ideas", file), "utf8");
      expect(src, file).toContain("<DealMoreLabel");
      expect(src, file).not.toMatch(/more · est\./);
      expect(src, file).not.toMatch(/free to (meet|look)/i);
    }
  });
});

describe("create directly off a row", () => {
  it("prices both charges, deals with autoBuild, and opens the cast", async () => {
    render(<IdeasIndex userName="Nav" autoBuild />);
    const [first] = screen.getAllByRole("button", { name: /^create 4 more/i });
    expect(first).toHaveTextContent(usdRoughFromMicro((5_000 + 49_500) * 4));
    fireEvent.click(first as HTMLElement);
    await waitFor(() => expect(push).toHaveBeenCalledWith(creatorIdeaCastUrl("with")));
    expect(apiSend).toHaveBeenCalledWith(
      "POST",
      "/api/ideas/with/deal",
      { autoBuild: true },
      expect.anything(),
      expect.anything(),
    );
  });

  it("a 402 quotes the whole-press requirement and stays put", async () => {
    const { ApiError } = await import("@/lib/api-client");
    apiSend.mockRejectedValue(new ApiError(402, "Add credit.", undefined, { requiredMicro: 400_000 }));
    render(<IdeasIndex userName="Nav" autoBuild />);
    const [first] = screen.getAllByRole("button", { name: /^create 4 more/i });
    fireEvent.click(first as HTMLElement);
    await waitFor(() => expect(screen.getByText(/4 characters need/i)).toBeInTheDocument());
    expect(push).not.toHaveBeenCalled();
  });

  it("one mode for every row: switching it on one relabels all and saves it", async () => {
    apiSend.mockResolvedValue(undefined);
    render(<IdeasIndex userName="Nav" autoBuild={false} />);
    const [trigger] = screen.getAllByRole("button", { name: /choose what this button does/i });
    fireEvent.click(trigger as HTMLElement);
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /create directly/i }));
    expect(apiSend).toHaveBeenCalledWith("PUT", "/api/settings", { creatorAutoBuild: true });
    expect(screen.getAllByRole("button", { name: /^create 4 more/i })).toHaveLength(2);
  });
});
