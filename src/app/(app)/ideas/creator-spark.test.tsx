// The Spark screen's cap pills claim to be the user's stored SETTING, so they
// must never guess it: on a fresh load the shelf read is still in flight, and
// rendering the write-path default (6) as checked flashed a wrong "6" over a
// real "4" on every visit (fragility rule 13's client half — an unloaded value
// is its own state, never a plausible-looking one).

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CreatorSpark } from "./creator-spark";
import { usdFromMicro, usdRoughFromMicro } from "@/components/images/price";
import { ApiError } from "@/lib/api-client";
import { IDEAS_API, ideaCastApi } from "@/lib/api-urls";
import { creatorIdeaCastUrl } from "@/lib/app-urls";
import { START_FROM_IDEA_KEY } from "@/lib/start-from-idea";

let responses: Record<string, { data?: unknown; error?: Error }> = {};
const apiSend = vi.fn();
const push = vi.fn();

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

function shelfLoaded(cap: 4 | 6 | 8, rest: Record<string, unknown> = {}) {
  responses[IDEAS_API] = {
    data: {
      ideas: [],
      estimate: { cap, priceMicro: 2_100, maxMicro: 2_100 * cap, buildPriceMicro: BUILD_PRICE, buildMaxMicro: BUILD_MAX },
      ...rest,
    },
  };
}

const BUILD_PRICE = 34_000; // the ESTIMATE the button shows
const BUILD_MAX = 120_000; // the hold — what a 402 quotes
// The two paid buttons. Create's label follows the box ("this" / "a surprise").
const create = () => screen.getByRole("button", { name: /^or create /i });
const suggest = () => screen.getByRole("button", { name: /suggestions first/i });

beforeEach(() => {
  responses = {};
  apiSend.mockReset();
  push.mockReset();
});

describe("Start from this idea: the one-shot handoff seeds the box", () => {
  it("prefills the stashed sentence ONCE (cleared on read) and a keystroke still wins", () => {
    shelfLoaded(4);
    sessionStorage.setItem(START_FROM_IDEA_KEY, "a ranger who bands {{user}}'s birds");
    const { unmount } = render(<CreatorSpark editRef={null} />);
    const box = screen.getByRole("textbox");
    expect(box).toHaveValue("a ranger who bands {{user}}'s birds");
    expect(sessionStorage.getItem(START_FROM_IDEA_KEY)).toBeNull();
    fireEvent.change(box, { target: { value: "a ranger who bands gulls" } });
    expect(box).toHaveValue("a ranger who bands gulls");
    unmount();
    // A later visit starts blank — the handoff was about the arrival.
    render(<CreatorSpark editRef={null} />);
    expect(screen.getByRole("textbox")).toHaveValue("");
  });
});

describe("the cap pills never guess the setting", () => {
  it("checks NO pill while the shelf read is still in flight", () => {
    render(<CreatorSpark editRef={null} />);
    for (const pill of screen.getAllByRole("radio")) {
      expect(pill).toHaveAttribute("aria-checked", "false");
    }
    // Both paid buttons are equally honest: no price, not pressable.
    for (const button of [create(), suggest()]) {
      expect(button).toBeDisabled();
      expect(button).not.toHaveTextContent("$");
    }
  });

  it("checks the SERVER's cap once the estimate lands, not the default", () => {
    shelfLoaded(4);
    render(<CreatorSpark editRef={null} />);
    expect(screen.getByRole("radio", { name: "4" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "6" })).toHaveAttribute("aria-checked", "false");
  });
});

// 2026-09-16: the manual path is a PEER of the AI one, and the money rule is
// said once. A regression back to the footnote link (or a second disclaimer)
// is what made the blank form unfindable.
// 2026-09-25 (owner): "Try:" is REAL sentences — the user's own shelf, then
// other accounts' ideas that became a live published character — not a
// hardcoded pool. The curated pool only pads the row when those run short.
describe("Try: shows real ideas, the static pool only as padding", () => {
  const ideaRow = (text: string) => ({
    ref: text.slice(0, 12).padEnd(12, "x"),
    text,
    createdAt: 1,
    lastOpenedAt: 1,
    suggestionCounts: {},
    readyCount: 0,
    buildingCount: 0,
    stalledCount: 0,
    castCount: 0,
    castAvatars: [],
    dealing: false,
  });
  const chips = () =>
    screen
      .getAllByRole("button")
      .filter((b) => b.closest("div")?.textContent?.startsWith("Try:") && !/shuffle/i.test(b.textContent ?? ""))
      .map((b) => b.textContent);

  it("leads with the user's own sentences, then the community pool, and pads only when short", () => {
    shelfLoaded(4, {
      ideas: [ideaRow("my own lighthouse keeper"), ideaRow("")],
      examples: ["{{user}}'s flower-shop villain", "my own lighthouse keeper"],
    });
    render(<CreatorSpark editRef={null} />);
    // Own first, the blank shelf row skipped, the duplicate collapsed, nothing
    // static — and {{user}} shown LITERALLY, as stored (owner decision 2026-09-26).
    expect(chips()).toEqual(["my own lighthouse keeper", "{{user}}'s flower-shop villain"]);
    fireEvent.click(screen.getByRole("button", { name: /shuffle/i }));
    expect(chips()).toEqual(["my own lighthouse keeper", "{{user}}'s flower-shop villain"]);
    // The box gets the sentence as STORED, so the idea keeps its placeholder.
    fireEvent.click(screen.getByRole("button", { name: "{{user}}'s flower-shop villain" }));
    expect(screen.getByRole("textbox", { name: /your idea/i })).toHaveValue("{{user}}'s flower-shop villain");
  });

  it("ghosts the box with a REAL sentence the chips are not showing", () => {
    shelfLoaded(4, {
      ideas: [ideaRow("my own lighthouse keeper")],
      examples: ["{{user}}'s flower-shop villain", "the ship's AI that lies for {{user}}"],
    });
    render(<CreatorSpark editRef={null} />);
    expect(screen.getByRole("textbox", { name: /your idea/i })).toHaveAttribute(
      "placeholder",
      "the ship's AI that lies for {{user}} — or leave it blank and we'll surprise you",
    );
  });

  it("pads from the static pool while fewer than two real sentences exist", () => {
    shelfLoaded(4, { ideas: [ideaRow("my only idea")], examples: [] });
    render(<CreatorSpark editRef={null} />);
    const shown = chips();
    expect(shown).toHaveLength(2);
    expect(shown[0]).toBe("my only idea");
    expect(shown[1]).toMatch(/rival ace pilot/);
  });
});

describe("the two doors and the one money line", () => {
  it("offers the blank editor as a button-styled peer link, not a footnote", () => {
    shelfLoaded(4);
    render(<CreatorSpark editRef={null} />);
    const door = screen.getByRole("link", { name: /write it yourself/i });
    expect(door).toHaveAttribute("href", "/characters/new");
    // A real outline button (not an underlined text link), but NOT a third
    // full-width slab competing with Create (owner report 2026-09-18).
    expect(door.className).toContain("border");
    expect(door.className).not.toContain("w-full");
    expect(screen.queryByText(/skip AI/i)).toBeNull();
  });

  // Owner report 2026-09-18: two prices side by side with no reason given. Each
  // button says what it buys, and ONE sentence says why they differ.
  it("prices both buttons and explains the difference exactly once", () => {
    shelfLoaded(4);
    render(<CreatorSpark editRef={null} />);
    // Both doors are cost-plus (builds since 2026-09-23) ⇒ both quote an
    // ESTIMATE: the rough figure, and only that marker.
    expect(create()).toHaveTextContent(`Or create a surprise character ${usdRoughFromMicro(BUILD_PRICE)} →`);
    expect(suggest()).toHaveTextContent(`4 suggestions first · ${usdRoughFromMicro(2_100 * 4)}`);
    for (const button of [create(), suggest()]) expect(button).not.toHaveTextContent(/✦|est\./);
    expect(screen.getAllByText(/suggestions are short pitches/i)).toHaveLength(1);
    expect(screen.queryByText(/charged per suggestion dealt/i)).toBeNull();
  });

  it("names the character once a sentence is typed", () => {
    shelfLoaded(4);
    render(<CreatorSpark editRef={null} />);
    fireEvent.change(screen.getByRole("textbox", { name: /your idea/i }), {
      target: { value: "a knight who lost her god" },
    });
    expect(create()).toHaveTextContent(/^Or create this character/);
  });

  it("keeps the manual door open when the shelf read fails (rule 13)", () => {
    responses[IDEAS_API] = { error: new Error("boom") };
    render(<CreatorSpark editRef={null} />);
    expect(screen.getByRole("status")).toHaveTextContent(/couldn.t load your creator settings/i);
    expect(create()).toBeDisabled();
    expect(suggest()).toBeDisabled();
    expect(screen.getByRole("link", { name: /write it yourself/i })).toBeVisible();
  });
});

describe("create this character — straight from the sentence", () => {
  it("stores the idea, creates ONE character as written, and opens the cast", async () => {
    shelfLoaded(4);
    apiSend
      .mockResolvedValueOnce({ idea: { ref: "idea-1", dealing: false } })
      .mockResolvedValueOnce({ members: [{ memberRef: "m-1" }] });
    render(<CreatorSpark editRef={null} />);
    fireEvent.change(screen.getByRole("textbox", { name: /your idea/i }), {
      target: { value: "a knight who lost her god" },
    });
    fireEvent.click(create());
    await waitFor(() => expect(push).toHaveBeenCalledWith(creatorIdeaCastUrl("idea-1")));
    const calls = apiSend.mock.calls as [string, string, unknown][];
    expect(calls.map(([m, url, body]) => [m, url, body])).toEqual([
      ["POST", IDEAS_API, { text: "a knight who lost her god" }],
      ["POST", ideaCastApi("idea-1"), { asWritten: true }],
    ]);
  });

  // A failed create stays on the screen as a notice, and its Retry
  // repeats the CREATE — never the suggest press.
  it("a refused create is a notice here, and Retry creates again", async () => {
    shelfLoaded(4);
    apiSend
      .mockResolvedValueOnce({ idea: { ref: "idea-1", dealing: false } })
      .mockRejectedValueOnce(new ApiError(503, "The writer is unavailable right now."));
    render(<CreatorSpark editRef={null} />);
    fireEvent.click(create());
    await screen.findByText(/the writer is unavailable/i);
    expect(push).not.toHaveBeenCalled();

    apiSend
      .mockResolvedValueOnce({ idea: { ref: "idea-1", dealing: false } })
      .mockResolvedValueOnce({ members: [{ memberRef: "m-1" }] });
    fireEvent.click(screen.getByRole("button", { name: /retry|try again/i }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(creatorIdeaCastUrl("idea-1")));
    const urls = (apiSend.mock.calls as [string, string][]).map(([, url]) => url);
    expect(urls.filter((u) => u.endsWith("/deal"))).toHaveLength(0);
  });
});
