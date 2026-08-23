// The top-up sheet's money grammar: $12 preselected, the custom row's $2
// floor, the CTA naming the amount (+ "generate now" only when a prompt is
// queued), and the returnPath riding the create call so the browser comes back
// to the studio.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// This file tests the FALLBACK (hosted-Checkout redirect) mode — pin the
// publishable key ABSENT before the module under test reads it, so a sibling
// test file's env can't leak in through a shared worker.
vi.hoisted(() => {
  delete process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
});

import { TopUpSheet } from "./top-up-sheet";
import { BILLING_TOPUPS_API } from "@/lib/api-urls";
import { TopupCheckoutResponseSchema } from "@/lib/validators";

const apiSend = vi.fn(async (..._args: unknown[]) => ({ url: "https://stripe.test/session" }));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});
vi.mock("next/navigation", () => ({ usePathname: () => "/studio/char1/sess1" }));

function sheet(over: Partial<React.ComponentProps<typeof TopUpSheet>> = {}) {
  return render(
    <TopUpSheet open onClose={() => {}} tierPriceMicro={2_500} hasQueuedTurn={false} {...over} />,
  );
}

beforeEach(() => {
  apiSend.mockClear();
});

describe("TopUpSheet", () => {
  it("preselects the $12 pack and prices the CTA from it", () => {
    sheet();
    expect(screen.getByRole("button", { name: /\$12.*most popular/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: /^pay \$12$/i })).toBeEnabled();
  });

  it("packs speak in image yield, not tokens", () => {
    sheet();
    // $5 at $0.0025/image ⇒ ~2000 images.
    expect(screen.getAllByText(/~\d+ images/).length).toBeGreaterThanOrEqual(3);
  });

  it("a custom amount below $2 disables the CTA and says why", () => {
    sheet();
    fireEvent.change(screen.getByLabelText(/custom amount/i), { target: { value: "1" } });
    expect(screen.getByText(/minimum top-up is \$2/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^pay/i })).toBeDisabled();
  });

  it("a valid custom amount reprices the CTA live", () => {
    sheet();
    fireEvent.change(screen.getByLabelText(/custom amount/i), { target: { value: "7" } });
    expect(screen.getByRole("button", { name: /^pay \$7$/i })).toBeEnabled();
  });

  it("a queued prompt turns the CTA into 'Pay … — generate now'", () => {
    sheet({ hasQueuedTurn: true });
    expect(screen.getByRole("button", { name: /pay \$12 — generate now/i })).toBeInTheDocument();
  });

  it("paying posts the studio's own returnPath (checkout comes BACK here)", async () => {
    sheet();
    fireEvent.click(screen.getByRole("button", { name: /^pay \$12$/i }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "POST",
        BILLING_TOPUPS_API,
        expect.objectContaining({ amountUsd: 12, returnPath: "/studio/char1/sess1" }),
        TopupCheckoutResponseSchema,
      ),
    );
  });

  it("an unknown tier price drops the estimates rather than faking them", () => {
    sheet({ tierPriceMicro: null });
    expect(screen.queryByText(/~\d+ images/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^pay \$12$/i })).toBeEnabled();
  });
});
