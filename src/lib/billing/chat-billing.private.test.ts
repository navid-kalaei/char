// @vitest-environment node
// The low-balance notice names the character whose turn tripped it. An email
// about a PRIVATE chat must never name the character (spec §11.4): it
// identifies the conversation as well as a title would. Guards the
// `args.privateChat ? {} : { cardId }` branch in settleMeteredTurn.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CharModel } from "@/lib/billing/char-catalog";

const notify = vi.fn(async (_userId: string, _opts: { cardId?: string }) => {});
vi.mock("@/lib/billing/notify", () => ({ maybeNotifyLowBalance: notify }));
vi.mock("@/lib/billing/wallet", () => ({
  cogsFromQuote: () => ({ kind: "measured", baseCostMicro: 1 }),
  getBalance: vi.fn(),
  recordSettleInputs: vi.fn(async () => {}),
  releaseReserve: vi.fn(async () => {}),
  reserveForTurn: vi.fn(),
  settleTurn: vi.fn(async () => ({ debited: true })),
}));
vi.mock("@/lib/billing/cost-plus", () => ({
  managedChargeMicro: () => ({ costMicro: 10, basis: "cost_plus" }),
  managedReserveMicro: vi.fn(),
}));
vi.mock("@/lib/billing/usage-pricing", () => ({
  MICRO_PER_USD: 1_000_000,
  quoteBaseCostMicro: () => ({ costMicro: 1, priceKnown: true }),
  quoteMaxFromPriceMicro: vi.fn(),
}));

const { settleMeteredTurn } = await import("@/lib/billing/chat-billing");

const charModel = { id: "char-test", price: {}, backends: [] } as unknown as CharModel;
const base = {
  userId: "u1",
  charModel,
  isManaged: true,
  reserveId: "r1",
  billable: true,
  promptTokens: 1,
  completionTokens: 1,
  providerCostUsd: 0.00001,
  servedBackend: null,
  servedHost: null,
  chatId: "c1",
  characterId: "card-1",
};

describe("settleMeteredTurn — low-balance notice and private chats", () => {
  beforeEach(() => notify.mockClear());

  it("names the character for a normal chat", async () => {
    await settleMeteredTurn({ ...base, privateChat: false });
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(notify).toHaveBeenCalledWith("u1", { cardId: "card-1" });
  });

  it("never passes the character for a private chat", async () => {
    await settleMeteredTurn({ ...base, privateChat: true });
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(notify).toHaveBeenCalledWith("u1", {});
  });
});
