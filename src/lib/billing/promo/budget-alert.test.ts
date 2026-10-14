import { afterEach, describe, expect, it, vi } from "vitest";
import { adminPromoCampaignUrl } from "@/lib/app-urls";
import { resolveAppUrl } from "@/lib/billing/app-url";

vi.mock("@/db/index", () => ({ db: {} }));
const { budgetExhaustedMessage } = await import("@/lib/billing/promo/budget-alert");

const facts = {
  campaignId: "signup-grant",
  campaignName: "Welcome credit",
  budgetMicro: 200_000_000,
  grantedMicro: 199_500_000,
  amountMicro: 1_000_000,
  people: 200,
};

describe("budgetExhaustedMessage", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("leads with the env tag, then one facts line in dollars, then the campaign link", () => {
    vi.stubEnv("CHAR_ENV", "staging");
    const lines = budgetExhaustedMessage(facts).split("\n");
    expect(lines).toEqual([
      "💸 **[staging] Welcome credit budget used up**",
      "$199.50 of $200.00 granted · 200 people · grant $1.00",
      `${resolveAppUrl()}${adminPromoCampaignUrl("signup-grant")}`,
    ]);
  });

  it("tags a local server as dev", () => {
    vi.stubEnv("CHAR_ENV", "");
    expect(budgetExhaustedMessage(facts).startsWith("💸 **[dev] ")).toBe(true);
  });

  it("never renders µUSD", () => {
    expect(budgetExhaustedMessage(facts)).not.toMatch(/200000000|199500000|1000000/);
  });

  it("names no user even when the caller passes one", () => {
    const leaky = { ...facts, userId: "user-uuid-123", email: "someone@example.com" };
    const msg = budgetExhaustedMessage(leaky);
    expect(msg).not.toContain("user-uuid-123");
    expect(msg).not.toContain("someone@example.com");
  });
});
