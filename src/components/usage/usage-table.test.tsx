// VT-058 (rule 13): a failed usage load shows its error and NOT the
// "No usage recorded" empty state beside it.

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { USAGE_API } from "@/lib/api-urls";
import { UsageTable } from "./usage-table";

let response: { data?: unknown; error?: Error } = {};

vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: () => ({ ...response, isLoading: false, isValidating: false }),
}));

const EMPTY = "No usage recorded for these filters yet.";

beforeEach(() => {
  response = {};
});

function mount() {
  render(<UsageTable mode="user" endpoint={USAGE_API} basePath="/settings/usage" providers={[]} models={[]} />);
}

describe("UsageTable load states", () => {
  it("shows the error without the empty state when the load fails", () => {
    response = { error: new Error("boom") };
    mount();
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to load usage.");
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it("shows the empty state for a loaded, empty log", () => {
    response = {
      data: { rows: [], total: 0, limit: 50, offset: 0, totals: { requests: 0, tokens: 0, costUsd: 0 } },
    };
    mount();
    expect(screen.getByText(EMPTY)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // The card layout (<lg) has no hover, so the "≈" must say why in words — the
  // table's `title` never reaches a phone.
  it("a card with an unpriced model explains its ≈; a priced one does not", () => {
    const row = (id: string, priceKnown: boolean) => ({
      id,
      createdAt: "2026-10-06T10:00:00.000Z",
      userId: "u1",
      kind: "chat",
      provider: "char",
      model: "m",
      characterId: null,
      characterName: null,
      chatId: null,
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
      costUsd: 0.001,
      priceKnown,
    });
    response = {
      data: {
        rows: [row("a", false), row("b", true)],
        total: 2,
        limit: 50,
        offset: 0,
        totals: { requests: 2, tokens: 4, costUsd: 0.002 },
      },
    };
    mount();
    const cards = screen.getAllByRole("listitem");
    expect(cards[0]).toHaveTextContent("≈ Model not in price table — rough estimate");
    expect(cards[1]).not.toHaveTextContent("price table");
  });
});
