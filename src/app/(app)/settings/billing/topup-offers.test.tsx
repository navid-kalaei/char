// TopupOffers is ADVISORY: a load error or empty set must render NOTHING —
// never break or clutter the funding page (the server grants bonuses
// regardless of what this component shows). The SWR mount-time error branch
// can't be staged deterministically in a browser, so it's pinned here.

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TopupOffers } from "./topup-offers";

let response: { data?: unknown; error?: Error } = {};

vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: () => ({ data: response.data, error: response.error, mutate: vi.fn() }),
}));

beforeEach(() => {
  response = {};
});

describe("TopupOffers", () => {
  it("renders nothing while loading", () => {
    const { container } = render(<TopupOffers />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing on a load error (advisory content fails silent)", () => {
    response = { error: new Error("boom") };
    const { container } = render(<TopupOffers />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when no offer is live", () => {
    response = { data: { offers: [] } };
    const { container } = render(<TopupOffers />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders every live offer with its qualifiers", () => {
    response = {
      data: {
        offers: [
          { name: "A", minTopupUsd: 10, bonusPercent: 20, maxBonusUsd: 5, everyTopup: false, endsAt: null },
          { name: "B", minTopupUsd: 0, bonusUsd: 2, everyTopup: true, endsAt: null },
        ],
      },
    };
    render(<TopupOffers />);
    expect(
      screen.getByText("Top up $10.00+ → +20% bonus credit (up to $5.00) · first top-up only")
    ).toBeInTheDocument();
    expect(screen.getByText("Any top-up → +$2.00 bonus credit")).toBeInTheDocument();
  });
});
