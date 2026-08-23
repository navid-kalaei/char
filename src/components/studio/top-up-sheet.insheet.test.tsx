// The IN-SHEET payment mode (publishable key present): the CTA creates a
// PaymentIntent (never a Checkout redirect), the Payment Element step renders,
// saved cards show as one-tap tiles that confirm with their pm id, and a
// declined one-tap surfaces the server's clean message without leaving the
// amount step. Stripe.js itself is stubbed — this tests OUR wiring.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = "pk_test_dom";
});

const apiSend = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({}));
const apiGet = vi.fn(async (url: string) => {
  if (url === BILLING_PAYMENT_METHODS_API) return { cards: savedCards };
  if (url === BILLING_BALANCE_API) return { availableMicro: 0 };
  if (url === PROMO_OFFERS_API) return { offers: [] };
  return {};
});
let savedCards: unknown[] = [];

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    apiSend: (...args: unknown[]) => apiSend(...args),
    apiGet: (url: string) => apiGet(url),
  };
});
vi.mock("next/navigation", () => ({ usePathname: () => "/studio/char1/sess1" }));
vi.mock("@stripe/stripe-js", () => ({
  loadStripe: async () => ({ handleNextAction: vi.fn() }),
}));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PaymentElement: () => <div data-testid="payment-element" />,
  useStripe: () => ({ confirmPayment: vi.fn() }),
  useElements: () => ({}),
}));

import { SWRConfig } from "swr";
import { TopUpSheet } from "./top-up-sheet";
import { BILLING_BALANCE_API, BILLING_PAYMENT_METHODS_API, BILLING_TOPUPS_API, BILLING_TOPUP_INTENT_API, PROMO_OFFERS_API } from "@/lib/api-urls";
import { TopupIntentResponseSchema } from "@/lib/validators";

// Fresh SWR cache per render — without it, one test's saved-cards fetch is
// served from cache in the next and the mock's new roster never loads.
function sheet(over: Partial<React.ComponentProps<typeof TopUpSheet>> = {}) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <TopUpSheet open onClose={() => {}} tierPriceMicro={2_500} hasQueuedTurn={false} {...over} />
    </SWRConfig>,
  );
}

beforeEach(() => {
  apiSend.mockReset();
  apiGet.mockClear();
  savedCards = [];
});

describe("TopUpSheet (in-sheet payment mode)", () => {
  it("the CTA creates a PaymentIntent and swaps to the Payment Element step", async () => {
    apiSend.mockResolvedValueOnce({ clientSecret: "pi_dom_secret_x" });
    sheet();
    fireEvent.click(screen.getByRole("button", { name: /^pay \$12$/i }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "POST",
        BILLING_TOPUP_INTENT_API,
        { amountUsd: 12, idempotencyKey: expect.any(String) },
        TopupIntentResponseSchema,
      ),
    );
    expect(await screen.findByTestId("payment-element")).toBeInTheDocument();
    // Never the hosted-Checkout redirect in this mode.
    expect(apiSend).not.toHaveBeenCalledWith(
      "POST",
      BILLING_TOPUPS_API,
      expect.anything(),
    );
  });

  it("saved cards render as one-tap tiles and confirm with the pm id", async () => {
    savedCards = [{ id: "pm_dom1", brand: "visa", last4: "4242", expMonth: 4, expYear: 2030 }];
    apiSend.mockResolvedValueOnce({ status: "succeeded", clientSecret: null });
    sheet({ hasQueuedTurn: true });
    const tile = await screen.findByRole("button", { name: /visa ·· 4242/i });
    fireEvent.click(tile);
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "POST",
        BILLING_TOPUP_INTENT_API,
        { amountUsd: 12, paymentMethodId: "pm_dom1", idempotencyKey: expect.any(String) },
        TopupIntentResponseSchema,
      ),
    );
    // Client-side success NEVER credits — it waits on the webhook.
    expect(await screen.findByText(/confirming your payment/i)).toBeInTheDocument();
    expect(screen.getByText(/your image starts the moment it lands/i)).toBeInTheDocument();
  });

  it("…and the new-card CTA says so when tiles exist", async () => {
    savedCards = [{ id: "pm_dom1", brand: "visa", last4: "4242", expMonth: 4, expYear: 2030 }];
    sheet();
    expect(
      await screen.findByRole("button", { name: /pay \$12 with a new card/i }),
    ).toBeInTheDocument();
  });

  it("a declined one-tap shows the clean error and stays on the amount step", async () => {
    savedCards = [{ id: "pm_dom1", brand: "visa", last4: "4242", expMonth: 4, expYear: 2030 }];
    const { ApiError } = await import("@/lib/api-client");
    apiSend.mockRejectedValueOnce(
      new ApiError(402, "Your card couldn't be charged — try another payment method.", "card_declined"),
    );
    sheet();
    fireEvent.click(await screen.findByRole("button", { name: /visa ·· 4242/i }));
    expect(
      await screen.findByText(/your card couldn't be charged/i),
    ).toBeInTheDocument();
    // Still on the amount step, new-card path intact.
    expect(screen.getByRole("button", { name: /pay \$12 with a new card/i })).toBeEnabled();
  });

  it("a fresh user (no saved cards) gets the plain new-card CTA, never an error", async () => {
    sheet();
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith(BILLING_PAYMENT_METHODS_API));
    expect(screen.getByRole("button", { name: /^pay \$12$/i })).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  // ── the attempt key (audit S1) ──────────────────────────────────────────────
  // The client is the ONLY place that can mint an id stable across a retry: a
  // retry is a fresh HTTP request, so a server-side per-call uuid is a new key
  // every time and collapses nothing. Verified live against Stripe — without
  // this the card is charged TWICE on a double-tap
  // (scripts/billing-idempotency-livefire.mjs).
  // `.at()` not `[i]!` — noUncheckedIndexedAccess is on and a `!` would hide
  // the day a call simply never happened (rule 9).
  const keyOf = (i: number): string | undefined =>
    (apiSend.mock.calls.at(i)?.[2] as { idempotencyKey?: string } | undefined)?.idempotencyKey;

  it("sends a uuid attempt key, and RESENDS THE SAME ONE on a retry", async () => {
    const { ApiError } = await import("@/lib/api-client");
    apiSend.mockRejectedValueOnce(new ApiError(502, "network blip", "provider"));
    apiSend.mockResolvedValueOnce({ clientSecret: "pi_dom_secret_x" });
    sheet();

    fireEvent.click(screen.getByRole("button", { name: /^pay \$12$/i }));
    await screen.findByText(/network blip/i);
    fireEvent.click(screen.getByRole("button", { name: /^pay \$12$/i }));
    await waitFor(() => expect(apiSend).toHaveBeenCalledTimes(2));

    const first = keyOf(0);
    const second = keyOf(1);
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    // THE assertion: a retry must be the same attempt, or Stripe mints a
    // second intent and the user is charged twice.
    expect(second).toBe(first);
  });

  it("retires the key once a payment goes through, so the next one is a NEW attempt", async () => {
    savedCards = [{ id: "pm_dom1", brand: "visa", last4: "4242", expMonth: 4, expYear: 2030 }];
    apiSend.mockResolvedValue({ status: "succeeded", clientSecret: null });
    sheet();

    fireEvent.click(await screen.findByRole("button", { name: /visa ·· 4242/i }));
    // Entering "confirming" is what retires the key — every success path passes
    // through it, so the sheet need never be formally closed.
    await screen.findByText(/confirming your payment/i);
    const paid = keyOf(0);

    fireEvent.click(screen.getByRole("button", { name: /close/i }));
    fireEvent.click(await screen.findByRole("button", { name: /visa ·· 4242/i }));
    await waitFor(() => expect(apiSend).toHaveBeenCalledTimes(2));

    // A genuine repeat purchase must NOT be collapsed into the one already paid.
    expect(paid).toBeTruthy();
    expect(keyOf(1)).not.toBe(paid);
  });
});
