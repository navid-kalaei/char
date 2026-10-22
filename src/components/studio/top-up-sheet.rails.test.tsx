// CHAR_PAYMENT_RAILS in the studio sheet: which CTAs render comes from the
// balance payload's `activeProviders`. Card off ⇒ crypto is the primary CTA
// with packs above its $15 floor; no rail ⇒ an honest "not available" line.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = "pk_test_dom";
});

let activeProviders: string[] = [];
const apiSend = vi.fn(async (..._args: unknown[]): Promise<unknown> => new Promise(() => {}));
const apiGet = vi.fn(async (url: string) => {
  if (url === BILLING_BALANCE_API) return { availableMicro: 0, topupEnabled: activeProviders.length > 0, activeProviders };
  if (url === BILLING_PAYMENT_METHODS_API) return { cards: [{ id: "pm_1", brand: "visa", last4: "4242", expMonth: 4, expYear: 2030 }] };
  if (url === PROMO_OFFERS_API) return { offers: [] };
  return {};
});
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args), apiGet: (url: string) => apiGet(url) };
});
vi.mock("next/navigation", () => ({ usePathname: () => "/studio/char1/sess1" }));
vi.mock("@stripe/stripe-js", () => ({ loadStripe: async () => ({}) }));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PaymentElement: () => null,
  useStripe: () => null,
  useElements: () => null,
}));

import { SWRConfig } from "swr";
import { TopUpSheet } from "./top-up-sheet";
import { BILLING_BALANCE_API, BILLING_PAYMENT_METHODS_API, BILLING_TOPUPS_API, PROMO_OFFERS_API } from "@/lib/api-urls";

function sheet() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <TopUpSheet open onClose={() => {}} tierPriceMicro={2_500} hasQueuedTurn={false} />
    </SWRConfig>,
  );
}

beforeEach(() => {
  apiSend.mockClear();
  apiGet.mockClear();
});

describe("TopUpSheet payment rails", () => {
  it("crypto only: crypto is the primary CTA on $15+ packs, no card path, no saved-card tiles", async () => {
    activeProviders = ["nowpayments"];
    sheet();
    const cta = await screen.findByRole("button", { name: /^pay \$30 with crypto$/i });
    expect(screen.getByRole("button", { name: /\$30.*most popular/i })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: /^\$5/ })).toBeNull();
    // Saved cards may be fetched before the rails load (unknown ⇒ card path),
    // but are never offered once card is known to be off.
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith(BILLING_PAYMENT_METHODS_API));
    expect(screen.queryByRole("button", { name: /visa/i })).toBeNull();

    fireEvent.change(screen.getByLabelText(/custom amount/i), { target: { value: "10" } });
    expect(screen.getByText(/minimum top-up is \$15/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^pay \$10 with crypto$/i })).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/custom amount/i), { target: { value: "" } });
    fireEvent.click(cta);
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "POST",
        BILLING_TOPUPS_API,
        expect.objectContaining({ amountUsd: 30, provider: "nowpayments" }),
        expect.anything(),
      ),
    );
  });

  it("card only: card CTA + saved cards, no crypto line", async () => {
    activeProviders = ["stripe"];
    sheet();
    expect(await screen.findByRole("button", { name: /visa ·· 4242/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /pay \$12 with a new card/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pay with crypto/i })).toBeNull();
  });

  it("both: card CTA primary, crypto as the quiet secondary line", async () => {
    activeProviders = ["stripe", "nowpayments"];
    sheet();
    expect(await screen.findByRole("button", { name: /pay with crypto \(min \$15\)/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^pay \$12/i })).toBeEnabled();
  });

  it("no rail: says top-ups aren't available, offers no pay button", async () => {
    activeProviders = [];
    sheet();
    expect(await screen.findByText(/top-ups aren’t available right now/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^pay/i })).toBeNull();
  });
});
