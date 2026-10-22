// PaymentRails render states that can't be staged deterministically in a
// browser: the load-error line (SWR mount-time failure) plus the badge and
// truncation branches, pinned with the real component.

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentRails } from "./payment-rails";

let response: { data?: unknown; error?: Error } = {};

vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: () => ({ data: response.data, error: response.error, mutate: vi.fn() }),
}));

beforeEach(() => {
  response = {};
});

describe("PaymentRails", () => {
  it("shows the loading state before data lands", () => {
    render(<PaymentRails />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("a load error is its OWN state, never an empty panel", () => {
    response = { error: new Error("boom") };
    render(<PaymentRails />);
    expect(screen.getByText(/Couldn.t load rail health\./)).toBeInTheDocument();
  });

  it("renders badges, drift incidents, and the truncation note", () => {
    response = {
      data: {
        providers: [
          {
            provider: "stripe",
            configured: true,
            active: false,
            lastWebhookAt: new Date().toISOString(),
            lastExportAt: null,
            snapshotCount: 3,
            driftCount: 21,
            drifts: [
              { kind: "settled_uncredited", provider: "stripe", externalId: "cs_x", amountMicro: 5_000_000 },
            ],
          },
          {
            provider: "nowpayments",
            configured: false,
            active: false,
            lastWebhookAt: null,
            lastExportAt: null,
            snapshotCount: 0,
            driftCount: 0,
            drifts: [],
          },
        ],
      },
    };
    render(<PaymentRails />);
    expect(screen.getByText("Configured")).toBeInTheDocument();
    expect(screen.getByText("Not configured")).toBeInTheDocument();
    // Keyed but off in CHAR_PAYMENT_RAILS → flagged; unkeyed → no extra badge.
    expect(screen.getAllByText("Switched off")).toHaveLength(1);
    expect(screen.getByText("21 drifts")).toBeInTheDocument();
    expect(screen.getByText("No drift")).toBeInTheDocument();
    expect(
      screen.getByText("Settled at stripe but never credited: cs_x ($5.00)")
    ).toBeInTheDocument();
    expect(screen.getByText("Showing the first 1 of 21.")).toBeInTheDocument();
    expect(screen.getAllByText("never").length).toBeGreaterThan(0);
  });
});
