// The Spark screen's cap pills claim to be the user's stored SETTING, so they
// must never guess it: on a fresh load the shelf read is still in flight, and
// rendering the write-path default (6) as checked flashed a wrong "6" over a
// real "4" on every visit (fragility rule 13's client half — an unloaded value
// is its own state, never a plausible-looking one).

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CreatorSpark } from "./creator-spark";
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
