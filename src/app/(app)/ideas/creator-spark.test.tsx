// The Spark screen's cap pills claim to be the user's stored SETTING, so they
// must never guess it: on a fresh load the shelf read is still in flight, and
// rendering the write-path default (6) as checked flashed a wrong "6" over a
// real "4" on every visit (fragility rule 13's client half — an unloaded value
// is its own state, never a plausible-looking one).

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CreatorSpark } from "./creator-spark";
import { usdRoughFromMicro } from "@/components/images/price";
import { IDEAS_API } from "@/lib/api-urls";

let responses: Record<string, { data?: unknown; error?: Error }> = {};

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: vi.fn() };
});

vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: (key: string | null) => {
    const r = key ? responses[key] : undefined;
    return { data: r?.data, error: r?.error, isLoading: false, mutate: vi.fn() };
  },
}));

function shelfLoaded(cap: 4 | 6 | 8) {
  responses[IDEAS_API] = {
    data: {
      ideas: [],
      estimate: { cap, priceMicro: 2_100, maxMicro: 2_100 * cap, buildPriceMicro: 34_000 },
    },
  };
}

beforeEach(() => {
  responses = {};
});

describe("the cap pills never guess the setting", () => {
  it("checks NO pill while the shelf read is still in flight", () => {
    render(<CreatorSpark editRef={null} />);
    for (const pill of screen.getAllByRole("radio")) {
      expect(pill).toHaveAttribute("aria-checked", "false");
    }
    // The primary button is equally honest: no price, not pressable.
    expect(screen.getByRole("button", { name: /suggest characters/i })).toBeDisabled();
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
describe("the two doors and the one money line", () => {
  it("offers the blank editor as a full-width peer link, not a footnote", () => {
    shelfLoaded(4);
    render(<CreatorSpark editRef={null} />);
    const door = screen.getByRole("link", { name: /write it yourself/i });
    expect(door).toHaveAttribute("href", "/characters/new");
    expect(door.className).toContain("w-full");
    expect(screen.queryByText(/skip AI/i)).toBeNull();
  });

  it("prices the primary button and explains the charge exactly once", () => {
    shelfLoaded(4);
    render(<CreatorSpark editRef={null} />);
    // Cost-plus ⇒ an ESTIMATE: the rough figure, never the exact $0.0084.
    expect(screen.getByRole("button", { name: /suggest characters/i })).toHaveTextContent(
      usdRoughFromMicro(2_100 * 4),
    );
    expect(screen.getByRole("button", { name: /suggest characters/i })).not.toHaveTextContent(
      "✦",
    );
    expect(screen.getAllByText(/charged per suggestion/i)).toHaveLength(1);
    expect(screen.queryByText(/not a quote|first portrait|empty box/i)).toBeNull();
  });

  it("keeps the manual door open when the shelf read fails (rule 13)", () => {
    responses[IDEAS_API] = { error: new Error("boom") };
    render(<CreatorSpark editRef={null} />);
    expect(screen.getByRole("status")).toHaveTextContent(/couldn.t load your creator settings/i);
    expect(screen.getByRole("button", { name: /suggest characters/i })).toBeDisabled();
    expect(screen.getByRole("link", { name: /write it yourself/i })).toBeVisible();
  });
});
