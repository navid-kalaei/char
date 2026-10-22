// VT-057 (rule 13): a failed or pending ledger is its own state, never
// "No transactions yet.", and a failed balance says so instead of a silent "—".
// SWR's mount-time error can't be staged in the crawl, so it's pinned here.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BILLING_BALANCE_API, BILLING_LEDGER_API } from "@/lib/api-urls";
import { BillingForm } from "./billing-form";

let byKey: Record<string, { data?: unknown; error?: Error }> = {};

vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: (key: string) => {
    const hit = Object.entries(byKey).find(([k]) => key.startsWith(k))?.[1] ?? {};
    return { data: hit.data, error: hit.error, mutate: vi.fn() };
  },
}));
const apiSend = vi.fn(async (..._args: unknown[]): Promise<unknown> => new Promise(() => {}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/hooks/use-topup-return-poll", () => ({ useTopupReturnPoll: () => {} }));
vi.mock("./spend-overview", () => ({ SpendOverview: () => null }));
vi.mock("./topup-offers", () => ({ TopupOffers: () => null }));
vi.mock("./redeem-card", () => ({ RedeemCard: () => null }));

const LEDGER = BILLING_LEDGER_API;
const BALANCE = BILLING_BALANCE_API;

beforeEach(() => {
  byKey = {};
  apiSend.mockClear();
});

describe("BillingForm recent activity", () => {
  it("shows Loading…, not the empty copy, before the ledger arrives", () => {
    render(<BillingForm email="a@b.c" emailVerified />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByText("No transactions yet.")).toBeNull();
  });

  it("shows the error with Retry, not the empty copy, when the ledger fails", () => {
    byKey[LEDGER] = { error: new Error("boom") };
    render(<BillingForm email="a@b.c" emailVerified />);
    expect(screen.getByText("Couldn't load your recent activity.")).toBeInTheDocument();
    expect(screen.queryByText("No transactions yet.")).toBeNull();
  });

  it("shows the empty copy only for a loaded, empty ledger", () => {
    byKey[LEDGER] = { data: { entries: [] } };
    render(<BillingForm email="a@b.c" emailVerified />);
    expect(screen.getByText("No transactions yet.")).toBeInTheDocument();
  });

  it("says the balance failed instead of a silent dash", () => {
    byKey[BALANCE] = { error: new Error("boom") };
    render(<BillingForm email="a@b.c" emailVerified />);
    expect(screen.getByText("Couldn't load your balance.")).toBeInTheDocument();
  });
});

// CHAR_PAYMENT_RAILS reaches the page as `activeProviders` on the balance
// payload — buttons render from it, and only from it.
describe("BillingForm payment rails", () => {
  const rails = (activeProviders: string[]) => {
    byKey[BALANCE] = { data: { topupEnabled: activeProviders.length > 0, activeProviders } };
    render(<BillingForm email="a@b.c" emailVerified />);
  };

  it("both rails: card primary + crypto beside it, both minimums named", () => {
    rails(["stripe", "nowpayments"]);
    expect(screen.getByRole("button", { name: "Add funds" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pay with crypto" })).toBeInTheDocument();
    expect(screen.getByText(/Minimum \$2\.00 \(\$15\.00 for crypto\)/)).toBeInTheDocument();
  });

  it("card only: no crypto button", () => {
    rails(["stripe"]);
    expect(screen.getByRole("button", { name: "Add funds" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pay with crypto" })).toBeNull();
  });

  it("crypto only: no card button, crypto's floor, and it posts the crypto rail", async () => {
    rails(["nowpayments"]);
    expect(screen.queryByRole("button", { name: "Add funds" })).toBeNull();
    expect(screen.getByText(/^Minimum \$15\.00, maximum/)).toBeInTheDocument();
    // No preset below crypto's floor — every chip must be payable.
    expect(screen.queryByRole("button", { name: "$10.00" })).toBeNull();
    expect(screen.getByRole("button", { name: "$25.00" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Pay with crypto" }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "POST",
        expect.any(String),
        { amountUsd: 25, provider: "nowpayments" },
        expect.anything(),
      ),
    );
  });

  it("no rail: the not-configured copy, no pay buttons", () => {
    rails([]);
    expect(screen.getByText(/Top-ups aren't configured/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add funds" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pay with crypto" })).toBeNull();
  });

  it("balance not loaded: keeps the card button (an unknown never hides the way forward)", () => {
    render(<BillingForm email="a@b.c" emailVerified />);
    expect(screen.getByRole("button", { name: "Add funds" })).toBeInTheDocument();
  });
});
