// The Suggestions screen's two load-bearing behaviours (Creator v2 §02):
//
//   • The bar's number is the one number the system fully controls — it counts
//     YOUR picks and prices them from the SERVER estimate. Zero is disabled, one
//     names the character, N counts them. A wrong figure here is a wrong charge.
//     Every dealt card STARTS picked (selection is stored inverted), so a tap
//     is an unpick and the deck is the offer.
//   • Cards stream in while the deal runs, and a selected card must survive the
//     arrival of its siblings — the whole screen re-renders from one polled
//     payload, so "selection never moves" is a claim worth pinning down.
//
// Also covers what leaving the screen records: leaving two of three picked
// builds those two and SKIPS the third (the pick-rate signal), never the other
// way round.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CreatorSuggestions, buildBarLead } from "./creator-suggestions";
import { BILLING_BALANCE_API, SETTINGS_API } from "@/lib/api-urls";
import { usdFromMicro, usdRoughFromMicro } from "@/components/images/price";

const apiSend = vi.fn();
const push = vi.fn();
let responses: Record<string, { data?: unknown; error?: Error }> = {};

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: (url: string) => push(url) }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});

vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: (key: string | null) => {
    const r = key ? responses[key] : undefined;
    return { data: r?.data, error: r?.error, isLoading: false, mutate: vi.fn() };
  },
}));

const IDEA_REF = "idea-abc";
const KEY = `/api/ideas/${IDEA_REF}`;
/** The live constants, not copies — the point is that the screen prices from
 *  the server's estimate, whatever it currently is. */
const PRICE = 1_400;
const BUILD_PRICE = 34_000; // the ESTIMATE the bar shows
const BUILD_MAX = 120_000; // the hold — what a 402 quotes

function card(id: string, name: string, status: "dealt" | "picked" = "dealt") {
  return {
    id,
    name,
    hook: `${name} hook`,
    blurb: `${name} blurb`,
    tags: ["a"],
    status,
    memberRef: status === "picked" ? `m-${id}` : null,
  };
}

function wire(
  suggestions: ReturnType<typeof card>[],
  opts: { dealing?: boolean; lastDealFailure?: string | null; castCount?: number } = {},
) {
  responses[KEY] = {
    data: {
      idea: {
        ref: IDEA_REF,
        text: "a melancholy lighthouse keeper",
        createdAt: 1,
        lastOpenedAt: 1,
        suggestionCounts: {},
        readyCount: 0,
        buildingCount: 0,
        stalledCount: 0,
        castCount: opts.castCount ?? 0,
        castAvatars: [],
        dealing: opts.dealing ?? false,
      },
      suggestions,
      cast: [],
      estimate: { cap: 6, priceMicro: PRICE, maxMicro: PRICE * 6, buildPriceMicro: BUILD_PRICE, buildMaxMicro: BUILD_MAX },
      lastDealFailure: opts.lastDealFailure ?? null,
    },
  };
  responses[BILLING_BALANCE_API] = { data: { availableMicro: 5_000_000, availableUsd: 5 } };
}

// The Create BAR, as distinct from the as-written escape hatch (which now also
// leads with "Create" — it is a build action and must read as one).
const bar = () => screen.getByRole("button", { name: /^create(?! from)/i });
// The deal button: "N more suggestions" beside the title on a live deck, and
// the primary inside the block on an empty one — one label, same tap.
const more = () => screen.getByRole("button", { name: /^(\d+ )?more suggestions/i });

beforeEach(() => {
  apiSend.mockReset();
  push.mockReset();
  responses = {};
});

describe("the bar counts your picks, honestly", () => {
  it("is disabled once every card is unpicked, and quotes no price", () => {
    wire([card("s1", "Maren"), card("s2", "Ilya")]);
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    fireEvent.click(screen.getByText("Maren"));
    fireEvent.click(screen.getByText("Ilya"));
    expect(bar()).toBeDisabled();
    expect(bar()).not.toHaveTextContent("$");
  });

  // Owner-reported: the page's two prices read as two kinds of number. Every
  // cost-plus estimate wears `~` and ONLY that marker — no "est.", no ✦ — and
  // the deal button says how many cards its figure buys. (Builds joined the
  // cost-plus side on 2026-09-23; before that the build figure was flat and
  // exact, and this test pinned the absence of `~` on it.)
  it("quotes both prices in one money format", () => {
    wire([card("s1", "Maren"), card("s2", "Ilya")]);
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    const hatch = screen.getByRole("button", { name: /create from my sentence/i });
    for (const el of [bar(), hatch]) {
      expect(el).not.toHaveTextContent(/est\.|✦/);
      expect(el).toHaveTextContent(/~\$/);
    }
    expect(more()).toHaveTextContent(/^6 more suggestions · (~|under )\$/); // sub-cent reads `under $0.01`
  });

  it("names the character at one pick and prices one build", () => {
    wire([card("s1", "Maren"), card("s2", "Ilya")]);
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    fireEvent.click(screen.getByText("Ilya")); // unpick one of the two
    expect(bar()).toBeEnabled();
    expect(bar()).toHaveTextContent(/Create Maren/);
    expect(bar()).toHaveTextContent(usdRoughFromMicro(BUILD_PRICE));
  });

  it("counts every dealt card by default and multiplies the price", () => {
    wire([card("s1", "Maren"), card("s2", "Ilya")]);
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    expect(bar()).toHaveTextContent(/Create 2 characters/);
    expect(bar()).toHaveTextContent(usdRoughFromMicro(BUILD_PRICE * 2));
  });

  // Rule 13's client half: an estimate that hasn't loaded is its own state. It
  // used to fall back to 0 µUSD, so both build doors quoted "$0.00" — a paid
  // tap wearing a free price tag.
  it("quotes no figure at all while the estimate is missing — never $0.00", () => {
    wire([card("s1", "Maren")]);
    const payload = responses[KEY]?.data as { estimate?: unknown };
    delete payload.estimate;
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    expect(bar()).toHaveTextContent(/Create Maren/);
    expect(bar()).not.toHaveTextContent("$");
    expect(screen.getByRole("button", { name: /create from my sentence/i })).not.toHaveTextContent("$");
  });

  it("labels every count without ever promising a name it doesn't have", () => {
    expect(buildBarLead([])).toBe("Create characters");
    expect(buildBarLead(["Maren"])).toBe("Create Maren");
    expect(buildBarLead(["Maren", "Ilya"])).toBe("Create 2 characters");
  });
});

describe("cards stream in", () => {
  it("shows one writing card for a deal it didn't start, and none once done", () => {
    wire([card("s1", "Maren")], { dealing: true });
    const { rerender } = render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    expect(screen.getAllByLabelText(/suggestion writing/i)).toHaveLength(1);

    wire([card("s1", "Maren"), card("s2", "Ilya")], { dealing: false });
    rerender(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    expect(screen.queryByLabelText(/suggestion writing/i)).not.toBeInTheDocument();
  });

  // The staircase this replaced: one lone placeholder for a hand of six, so the
  // grid grew a card at a time with no seat held for what was still coming.
  it("holds a seat for every card of the hand it dealt, freeing each as one lands", async () => {
    wire([], { dealing: false });
    apiSend.mockResolvedValue({ deal: { id: "d1", cap: 6 }, estimate: {} });
    const { rerender } = render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    fireEvent.click(more());

    // All six seats are there from the tap — before the poll even reports dealing.
    await waitFor(() => expect(screen.getAllByLabelText(/suggestion writing/i)).toHaveLength(6));

    wire([card("s1", "Maren"), card("s2", "Ilya")], { dealing: true });
    rerender(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    expect(screen.getAllByLabelText(/suggestion writing/i)).toHaveLength(4);

    // Near-twins were dropped, so the hand ends short — the seats go with it.
    wire([card("s1", "Maren"), card("s2", "Ilya")], { dealing: false });
    rerender(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    expect(screen.queryByLabelText(/suggestion writing/i)).not.toBeInTheDocument();
  });

  // The per-press count: a pill narrows ONE hand and rides the deal request —
  // it must never touch the sticky settings cap (no PUT /api/settings).
  it("a count pill narrows the next hand, locally only", async () => {
    wire([card("s1", "Maren")]);
    apiSend.mockResolvedValue({ deal: { id: "d2", cap: 2 }, estimate: {} });
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    fireEvent.click(screen.getByRole("radio", { name: "2" }));
    fireEvent.click(more());

    await waitFor(() => expect(screen.getAllByLabelText(/suggestion writing/i)).toHaveLength(2));
    const calls = apiSend.mock.calls as [string, string, unknown][];
    const deal = calls.find(([, url]) => url.endsWith("/deal"));
    expect(deal?.[2]).toEqual({ count: 2 });
    expect(calls.some(([, url]) => url === SETTINGS_API)).toBe(false);
  });

  it("the default press still deals the full cap, body-less", async () => {
    wire([]);
    apiSend.mockResolvedValue({ deal: { id: "d3", cap: 6 }, estimate: {} });
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    fireEvent.click(more());

    await waitFor(() => expect(screen.getAllByLabelText(/suggestion writing/i)).toHaveLength(6));
    const calls = apiSend.mock.calls as [string, string, unknown][];
    const deal = calls.find(([, url]) => url.endsWith("/deal"));
    expect(deal?.[2]).toBeUndefined();
  });

  // A dropped near-twin is silently unpaid by design, but the HAND must not end
  // silently: seats that vanish with no explanation read as "More did
  // nothing" (a real confusion — a whole top-up hand twinned out at once).
  it("says how much of the hand didn't land when seats end without cards", async () => {
    wire([card("s1", "Maren")]);
    apiSend.mockResolvedValue({ deal: { id: "d4", cap: 4 }, estimate: {} });
    const { rerender } = render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    fireEvent.click(more());
    await waitFor(() => expect(screen.getAllByLabelText(/suggestion writing/i)).toHaveLength(4));

    wire([card("s1", "Maren"), card("s2", "Ilya")], { dealing: true });
    rerender(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    wire([card("s1", "Maren"), card("s2", "Ilya")], { dealing: false });
    rerender(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);

    const note = await screen.findByRole("status");
    expect(note).toHaveTextContent(/3 of those suggestions didn’t land/);
    expect(note).toHaveTextContent(/never charged/);
    // Near-twin dropping is switched off — the sentence must not blame it.
    expect(note).not.toHaveTextContent(/near-twin/i);
  });

  it("says ADD CREDIT when the wallet — not the cards — cut the hand short", async () => {
    wire([card("s1", "Maren")]);
    apiSend.mockResolvedValue({ deal: { id: "d4b", cap: 4 }, estimate: {} });
    const { rerender } = render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    fireEvent.click(more());
    await waitFor(() => expect(screen.getAllByLabelText(/suggestion writing/i)).toHaveLength(4));
    wire([card("s1", "Maren"), card("s2", "Ilya")], { dealing: true });
    rerender(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    wire([card("s1", "Maren"), card("s2", "Ilya")], { dealing: false, lastDealFailure: "insufficient_balance" });
    rerender(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    const note = await screen.findByRole("status");
    expect(note).toHaveTextContent(/3 of those suggestions didn’t land/);
    expect(note).toHaveTextContent(/add credit/i);
  });

  it("links to the idea's cast once it has one (audit §3.6)", () => {
    wire([card("s1", "Maren")], { castCount: 2 });
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    expect(screen.getByRole("link", { name: /Cast · 2/ })).toHaveAttribute("href", `/ideas/${IDEA_REF}/cast`);
  });

  it("says so plainly when NONE of the hand landed", async () => {
    wire([card("s1", "Maren")]);
    apiSend.mockResolvedValue({ deal: { id: "d5", cap: 2 }, estimate: {} });
    const { rerender } = render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    fireEvent.click(more());
    await waitFor(() => expect(screen.getAllByLabelText(/suggestion writing/i)).toHaveLength(2));

    wire([card("s1", "Maren")], { dealing: true });
    rerender(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    wire([card("s1", "Maren")], { dealing: false });
    rerender(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);

    expect(await screen.findByRole("status")).toHaveTextContent(/None of those suggestions landed/);
    // And the card that was already there never moved.
    expect(screen.getByText("Maren")).toBeInTheDocument();
  });

  // 15 preselected cards and a user who wants two = 13 taps. "Drop all" is
  // the bulk unpick; it flips to "Keep all" at zero. Both are LOCAL (the
  // inverted set), so a card that lands later is still picked by default.
  it("Drop all unpicks the deck; Keep all restores it", () => {
    wire([card("s1", "Maren"), card("s2", "Ilya"), card("s3", "Edda")]);
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    expect(screen.getByText(/3 of 3 picked/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /drop all/i }));
    expect(screen.getByText(/0 of 3 picked/)).toBeInTheDocument();
    expect(bar()).toBeDisabled();
    fireEvent.click(screen.getByText("Maren")); // one back in, by hand
    expect(bar()).toHaveTextContent(/Create Maren/);
    fireEvent.click(screen.getByRole("button", { name: /drop all/i }));
    fireEvent.click(screen.getByRole("button", { name: /keep all/i }));
    expect(bar()).toHaveTextContent(/Create 3 characters/);
  });

  it("picks a card that lands mid-deal, and keeps an unpick unpicked", () => {
    wire([card("s1", "Maren")], { dealing: true });
    const { rerender } = render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    fireEvent.click(screen.getByText("Maren")); // deliberately out
    expect(bar()).toBeDisabled();

    // The poll returns a bigger hand — the new card is in, the unpick stands.
    wire([card("s1", "Maren"), card("s2", "Ilya")], { dealing: false });
    rerender(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    expect(bar()).toHaveTextContent(/Create Ilya/);
    expect(bar()).toHaveTextContent(usdRoughFromMicro(BUILD_PRICE));
  });
});

describe("committing to a build", () => {
  it("builds the picks and records the unpicked as skipped", async () => {
    wire([card("s1", "Maren"), card("s2", "Ilya"), card("s3", "Edda")]);
    apiSend.mockImplementation((_m: string, url: string) =>
      url.endsWith("/cast")
        ? Promise.resolve({ members: [{ memberRef: "mbr-1" }], estimate: {} })
        : Promise.resolve({}),
    );
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    fireEvent.click(screen.getByText("Ilya")); // unpick the two we don't want
    fireEvent.click(screen.getByText("Edda"));
    fireEvent.click(bar());

    // Every build lands on the CAST PAGE — one page for a cast of 1 or 8.
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/ideas/${IDEA_REF}/cast`));
    const calls = apiSend.mock.calls as [string, string, unknown][];
    const build = calls.find(([, url]) => url.endsWith("/cast"));
    expect(build?.[2]).toEqual({ suggestionRefs: ["s1"] });
    const skipped = calls.filter(([, url]) => url.includes("/skip")).map(([, url]) => url);
    expect(skipped).toEqual([`${KEY}/suggestions/s2/skip`, `${KEY}/suggestions/s3/skip`]);
  });

  // The owner-reported misread this pins down: the escape hatch STARTS A PAID
  // BUILD, so it must read as one ("Build … →"), never as a back link, and its
  // tap must post asWritten + skip the whole deck.
  it("the as-written escape hatch is a build action, not a back link", async () => {
    wire([card("s1", "Maren"), card("s2", "Ilya")]);
    apiSend.mockImplementation((_m: string, url: string) =>
      url.endsWith("/cast")
        ? Promise.resolve({ members: [{ memberRef: "mbr-raw" }], estimate: {} })
        : Promise.resolve({}),
    );
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    const hatch = screen.getByRole("button", { name: /create from my sentence/i });
    expect(hatch).toHaveTextContent(/^Create from my sentence/);
    expect(hatch).not.toHaveTextContent("←");
    expect(hatch).toHaveTextContent(usdRoughFromMicro(BUILD_PRICE)); // priced before the tap
    fireEvent.click(hatch);

    // The 4-vs-5 fork is gone: the escape hatch lands on the cast page too.
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/ideas/${IDEA_REF}/cast`));
    const calls = apiSend.mock.calls as [string, string, unknown][];
    const build = calls.find(([, url]) => url.endsWith("/cast"));
    expect(build?.[2]).toEqual({ asWritten: true });
    const skipped = calls.filter(([, url]) => url.includes("/skip")).map(([, url]) => url);
    expect(skipped).toEqual([`${KEY}/suggestions/s1/skip`, `${KEY}/suggestions/s2/skip`]);
  });

  it("a refused build is a state on this screen, not a lost selection", async () => {
    const { ApiError } = await import("@/lib/api-client");
    wire([card("s1", "Maren")]);
    apiSend.mockRejectedValue(new ApiError(402, "Add credit to build characters."));
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    fireEvent.click(bar());

    const notice = await screen.findByText(/nothing was charged/i);
    // The whole press, priced at what the SERVER gates on: the hold, not the
    // estimate — a top-up sized to "~$0.03" would be refused again.
    expect(notice).toHaveTextContent(usdFromMicro(BUILD_MAX));
    expect(screen.getByRole("link", { name: /top up/i })).toHaveAttribute(
      "href",
      "/settings/billing",
    );
    expect(push).not.toHaveBeenCalled();
    expect(bar()).toHaveTextContent(/Create Maren/); // the pick survived
  });
});

// After a build every kept card is `picked` and the rest `skipped`, so the deck
// is EMPTY on a built idea — the normal state, not an error. It used to keep
// the pick-from-the-deck costume: a disabled "Create characters" bar under
// "tap to drop any you don't want" (owner report 2026-09-18: "the build button
// is disabled — why?").
describe("an empty deck changes costume instead of disabling the bar", () => {
  it("all built: no Build bar, the title says so, the cast is the way forward", () => {
    wire([card("s1", "Maren", "picked")], { castCount: 1 });
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    expect(screen.queryByRole("button", { name: /^create(?! from)/i })).toBeNull();
    // The h1 is the IDEA (the page's hero); the deck's state is the section title.
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/melancholy lighthouse keeper/);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/everyone you picked is in the cast/i);
    // ONE cast door — the strip of faces under the title — never two.
    expect(screen.getByRole("link", { name: /cast · 1/i })).toHaveAttribute(
      "href",
      `/ideas/${IDEA_REF}/cast`,
    );
    // The escape hatch survives, priced.
    expect(screen.getByRole("button", { name: /create from my sentence/i })).toBeEnabled();
    // Dealing is the primary: priced from the pills' hand size, and a tap deals.
    const deal = screen.getByRole("button", { name: /6 more suggestions/i });
    expect(deal).toBeEnabled();
    fireEvent.click(screen.getByRole("radio", { name: "2" }));
    expect(screen.getByRole("button", { name: /2 more suggestions/i })).toBeInTheDocument();
    apiSend.mockResolvedValueOnce({ deal: { cap: 2 } });
    fireEvent.click(screen.getByRole("button", { name: /2 more suggestions/i }));
    expect(apiSend).toHaveBeenCalledWith("POST", `/api/ideas/${IDEA_REF}/deal`, { count: 2 }, expect.anything(), expect.anything());
    // The tap holds seats: the deck is no longer "empty", so the grid is back.
    expect(screen.getAllByLabelText("suggestion writing")).toHaveLength(2);
  });

  it("never dealt: no bar, no cast door, the as-written build still offered", () => {
    wire([]);
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    expect(screen.queryByRole("button", { name: /^create(?! from)/i })).toBeNull();
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/no suggestions on this idea yet/i);
    expect(screen.queryByRole("link", { name: /cast ·/i })).toBeNull();
    expect(screen.getByRole("button", { name: /create from my sentence/i })).toBeEnabled();
  });

  it("a deal in flight is not an empty deck — the placeholder and the bar stay", () => {
    wire([], { dealing: true });
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    expect(screen.getByLabelText("suggestion writing")).toBeInTheDocument();
    expect(bar()).toBeDisabled();
  });
});

describe("create directly — the cast page's same mode menu", () => {
  it("prices both charges, deals with autoBuild, and lands on the cast page", async () => {
    wire([card("s1", "Maren")]);
    apiSend.mockResolvedValue({ deal: { cap: 6 } });
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild />);
    const create = screen.getByRole("button", { name: /^create 6 more/i });
    expect(create).toHaveTextContent(usdRoughFromMicro((PRICE + BUILD_PRICE) * 6));
    fireEvent.click(create);
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/ideas/${IDEA_REF}/cast`));
    expect(apiSend).toHaveBeenCalledWith("POST", `${KEY}/deal`, { autoBuild: true }, expect.anything(), expect.anything());
  });

  it("a 402 quotes the whole-press requirement and stays put", async () => {
    wire([card("s1", "Maren")]);
    const { ApiError } = await import("@/lib/api-client");
    apiSend.mockRejectedValue(new ApiError(402, "Add credit to create characters.", undefined, { requiredMicro: 300_000 }));
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild />);
    fireEvent.click(screen.getByRole("radio", { name: "2" }));
    fireEvent.click(screen.getByRole("button", { name: /^create 2 more/i }));
    await waitFor(() => expect(screen.getByText(/2 characters need/i)).toHaveTextContent(usdFromMicro(300_000)));
    expect(push).not.toHaveBeenCalled();
  });

  it("waits while a hand is still landing (a press would 409)", () => {
    wire([], { dealing: true });
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild />);
    expect(screen.getByRole("button", { name: /^create 6 more/i })).toBeDisabled();
  });

  it("the empty deck's copy follows the mode — never promises picking on a Create press", () => {
    wire([card("s1", "Maren", "picked")]);
    const { rerender } = render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild />);
    expect(screen.getByText(/create more to grow the cast/i)).toBeInTheDocument();
    expect(screen.queryByText(/get more suggestions/i)).toBeNull();
    wire([]);
    rerender(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild />);
    expect(screen.getByText(/create characters straight from this idea/i)).toBeInTheDocument();
    expect(screen.queryByText(/suggestions to pick from/i)).toBeNull();
  });

  it("switching the mode remembers it", async () => {
    wire([card("s1", "Maren")]);
    apiSend.mockResolvedValue(undefined);
    render(<CreatorSuggestions ideaRef={IDEA_REF} userName="Nav" autoBuild={false} />);
    fireEvent.keyDown(screen.getByRole("button", { name: /choose what this button does/i }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /create directly/i }));
    expect(apiSend).toHaveBeenCalledWith("PUT", SETTINGS_API, { creatorAutoBuild: true });
    expect(screen.getByRole("button", { name: /^create 6 more/i })).toBeInTheDocument();
  });
});
