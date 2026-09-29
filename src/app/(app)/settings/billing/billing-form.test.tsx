// VT-057 (rule 13): a failed or pending ledger is its own state, never
// "No transactions yet.", and a failed balance says so instead of a silent "—".
// SWR's mount-time error can't be staged in the crawl, so it's pinned here.

import { render, screen } from "@testing-library/react";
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
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/hooks/use-topup-return-poll", () => ({ useTopupReturnPoll: () => {} }));
vi.mock("./spend-overview", () => ({ SpendOverview: () => null }));
vi.mock("./topup-offers", () => ({ TopupOffers: () => null }));
vi.mock("./redeem-card", () => ({ RedeemCard: () => null }));

const LEDGER = BILLING_LEDGER_API;
const BALANCE = BILLING_BALANCE_API;

beforeEach(() => {
  byKey = {};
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
