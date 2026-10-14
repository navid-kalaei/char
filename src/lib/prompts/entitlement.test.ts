import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "@/lib/settings/settings";

const balance = vi.hoisted(() => ({ availableMicro: 0 }));
vi.mock("@/lib/billing/wallet", () => ({
  getBalance: vi.fn(() => Promise.resolve({ balanceMicro: balance.availableMicro, heldMicro: 0, availableMicro: balance.availableMicro, currency: "USD" })),
}));
vi.mock("@/lib/settings/settings", () => ({ readEffectiveSettings: vi.fn() }));

import { getBalance } from "@/lib/billing/wallet";
import { canRunMemoryWork } from "@/lib/prompts/entitlement";

// Only `connection.source` is read by the predicate.
const withSource = (source: string) => ({ connection: { source } }) as unknown as AppSettings;

// Billing audit F5 — the memory gate: managed needs a positive AVAILABLE balance;
// BYOK runs on the user's own key and is never balance-gated.
describe("canRunMemoryWork", () => {
  beforeEach(() => vi.mocked(getBalance).mockClear());

  it.each([
    [0, false],
    [-1_000, false],
    [1, true],
  ])("managed at %i µUSD → %s", async (micro, expected) => {
    balance.availableMicro = micro;
    expect(await canRunMemoryWork("u1", withSource("char"))).toBe(expected);
  });

  it("BYOK at $0 is allowed without reading the wallet", async () => {
    balance.availableMicro = 0;
    expect(await canRunMemoryWork("u1", withSource("openrouter"))).toBe(true);
    expect(getBalance).not.toHaveBeenCalled();
  });
});
