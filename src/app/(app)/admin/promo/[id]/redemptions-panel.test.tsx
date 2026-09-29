// VT-074: a code-less redemption is labelled by its campaign's kind — every one
// used to read "Top-up bonus", the studio free-image grant included.

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RedemptionsPanel } from "./redemptions-panel";

const first = {
  total: 1,
  redemptions: [
    {
      id: "r1",
      userId: "u1",
      email: "someone@example.test",
      code: null,
      amountMicro: 68_376,
      remainingMicro: 0,
      expiresAt: null,
      createdAt: "2026-09-05T00:00:00.000Z",
    },
  ],
};

describe("RedemptionsPanel source column", () => {
  it("labels a studio free grant by its kind, not as a top-up bonus", () => {
    render(<RedemptionsPanel campaignId="c1" kind="studio_first_free" first={first} />);
    expect(screen.getByText("Studio free first image")).toBeInTheDocument();
    expect(screen.queryByText("Top-up bonus")).not.toBeInTheDocument();
  });

  it("still labels a top-up bonus redemption as one", () => {
    render(<RedemptionsPanel campaignId="c1" kind="topup_bonus" first={first} />);
    expect(screen.getByText("Top-up bonus")).toBeInTheDocument();
  });
});
