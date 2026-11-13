// The pass card + purchase dialog. The WIRE is real (fetch stubbed per URL), so
// the assertions are on what is actually sent. Each test names the line it guards.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BILLING_BALANCE_API, PRIVACY_PASS_API, SETTINGS_API } from "@/lib/api-urls";
import type { PassView } from "@/lib/privacy/pass-schema";
import { PassCard } from "./pass-card";
import { json } from "./test-fixtures";

vi.mock("@/components/studio/top-up-sheet", () => ({
  TopUpSheet: ({ open, onPaid }: { open: boolean; onPaid?: () => void }) =>
    open ? (
      <button type="button" onClick={onPaid}>
        stub: top-up lands
      </button>
    ) : null,
}));

const PRICE = 5_990_000;
const base: PassView = {
  state: "none",
  periodEnd: null,
  graceEnd: null,
  autoRenew: true,
  priceMicro: PRICE,
  paidAvailableMicro: 20_000_000,
  coversRenewal: true,
  twoFactorEnabled: true,
  available: true,
};
const DAY = 86_400_000;
const later = Date.now() + 10 * DAY;

type Call = { method: string; url: string; body: string | undefined };
let calls: Call[];
let pass: () => Response;
let post: () => Response;
let totalMicro = 20_000_000;

beforeEach(() => {
  calls = [];
  pass = () => json(base);
  post = () => json({ ...base, state: "active", periodEnd: later }, 201);
  totalMicro = 20_000_000;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: typeof init?.body === "string" ? init.body : undefined });
      if (url === PRIVACY_PASS_API) return method === "POST" ? post() : method === "PATCH" ? json({ ...base, state: "active", autoRenew: false, periodEnd: later }) : pass();
      if (url === BILLING_BALANCE_API) return json({ availableMicro: totalMicro });
      if (url === SETTINGS_API) return json({ settings: { privacyPassReminders: true } });
      return json({}, 404);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderCard() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <PassCard />
    </SWRConfig>,
  );
}
const posts = () => calls.filter((c) => c.method === "POST");

describe("status card", () => {
  it("shows no price and no $ before the view loads", () => {
    renderCard();
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\$/);
  });

  it("a failed load is NOT 'no pass': error + Retry, no Get Private", async () => {
    pass = () => json({ error: "boom" }, 500);
    renderCard();
    await screen.findByText(/Couldn’t load your Private pass/);
    expect(screen.queryByText("Get Private")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("switched off: says unavailable, no buy button", async () => {
    pass = () => json({ ...base, available: false });
    renderCard();
    await screen.findByText("Private chats aren’t available yet.");
    expect(screen.queryByRole("button", { name: "Get Private" })).toBeNull();
  });

  it.each([
    ["none", { state: "none" }, "Get Private"],
    ["active, renewing", { state: "active", periodEnd: later, autoRenew: true }, "Cancel renewal"],
    ["active, ending", { state: "active", periodEnd: later, autoRenew: false }, "Turn renewal back on"],
    ["grace", { state: "grace", periodEnd: later, graceEnd: later, autoRenew: true }, "Renew"],
    ["lapsed", { state: "lapsed", periodEnd: later, autoRenew: true }, "Renew"],
  ] as const)("%s: primary button is %s", async (_n, over, label) => {
    pass = () => json({ ...base, ...over });
    renderCard();
    expect(await screen.findByRole("button", { name: label })).toBeTruthy();
    expect(document.body.textContent).toContain("$5.99");
  });

  it("active with a short balance asks for funds before the renewal date", async () => {
    pass = () => json({ ...base, state: "active", periodEnd: later, coversRenewal: false });
    renderCard();
    await screen.findByText(/Add funds before/);
  });

  it("cancel renewal PATCHes autoRenew:false after a confirm", async () => {
    pass = () => json({ ...base, state: "active", periodEnd: later });
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel renewal" }));
    fireEvent.click(within_dialog("Cancel renewal"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH" && c.body === '{"autoRenew":false}')).toBe(true));
  });
});

function within_dialog(name: string): HTMLElement {
  const dialog = screen.getByRole("dialog");
  const btn = Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === name);
  if (!btn) throw new Error(`no ${name} button in dialog`);
  return btn;
}

/** Tick the consent box (the reminders toggle is also a checkbox on the page). */
function tick() {
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("checkbox", { name: /lose my 14-day right of withdrawal/ }),
  );
}

describe("purchase dialog", () => {
  async function openDialog() {
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Get Private" }));
    return screen.getByRole("dialog");
  }

  it("cannot be confirmed until the consent box is ticked, then POSTs exactly {consent, attemptKey}", async () => {
    await openDialog();
    const buy = screen.getByRole<HTMLButtonElement>("button", { name: "Get Private for $5.99" });
    expect(buy.disabled).toBe(true);
    fireEvent.click(buy);
    expect(posts()).toHaveLength(0);
    tick();
    expect(buy.disabled).toBe(false);
    fireEvent.click(buy);
    await waitFor(() => expect(posts()).toHaveLength(1));
    const body = JSON.parse(posts()[0]?.body ?? "{}") as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["attemptKey", "consent"]);
    expect(body.consent).toBe(true);
  });

  it("402 -> Add funds; promo-only note when total >= price > paid; top-up resumes with the SAME attemptKey", async () => {
    pass = () => json({ ...base, paidAvailableMicro: 20_000_000 });
    let first = true;
    post = () => {
      if (first) {
        first = false;
        return json({ error: "no", code: "insufficient_credit" }, 402);
      }
      return json({ ...base, state: "active", periodEnd: later }, 201);
    };
    totalMicro = 30_000_000;
    await openDialog();
    tick();
    fireEvent.click(screen.getByRole("button", { name: "Get Private for $5.99" }));
    const add = await screen.findByRole("button", { name: "Add funds" });
    fireEvent.click(add);
    fireEvent.click(await screen.findByText("stub: top-up lands"));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]?.body).toBe(posts()[0]?.body);
  });

  it("promo-only: paid balance short but total covers it -> the promo note", async () => {
    pass = () => json({ ...base, paidAvailableMicro: 1_000_000 });
    totalMicro = 30_000_000;
    await openDialog();
    expect(await screen.findByText(/Promotional credit can’t be used for Private\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add funds" })).toBeTruthy();
  });

  it("no 2FA: enrolment button, no consent box, link carries a safe next", async () => {
    pass = () => json({ ...base, twoFactorEnabled: false });
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, pathname: "/settings/privacy", search: "", assign });
    await openDialog();
    expect(within(screen.getByRole("dialog")).queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Set up two-factor" }));
    expect(assign).toHaveBeenCalledWith("/settings/account?enroll=2fa&next=%2Fsettings%2Fprivacy");
  });

  it("403 two_factor_required from the server flips to the enrolment step", async () => {
    post = () => json({ error: "2fa", code: "two_factor_required" }, 403);
    await openDialog();
    tick();
    fireEvent.click(screen.getByRole("button", { name: "Get Private for $5.99" }));
    expect(await screen.findByRole("button", { name: "Set up two-factor" })).toBeTruthy();
  });

  it("a failure stays inline and the button is the retry", async () => {
    post = () => json({ error: "Nope", code: "private_unavailable" }, 403);
    await openDialog();
    tick();
    fireEvent.click(screen.getByRole("button", { name: "Get Private for $5.99" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/aren’t available/);
    // The button IS the retry: clicking it sends a second POST, same key.
    fireEvent.click(screen.getByRole("button", { name: "Get Private for $5.99" }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]?.body).toBe(posts()[0]?.body);
  });

  it("a top-up that lands while the consent box is NOT ticked sends no purchase", async () => {
    pass = () => json({ ...base, paidAvailableMicro: 1_000_000 });
    await openDialog();
    fireEvent.click(screen.getByRole("button", { name: "Add funds" }));
    fireEvent.click(await screen.findByText("stub: top-up lands"));
    await waitFor(() => expect(calls.filter((c) => c.url === PRIVACY_PASS_API && c.method === "GET").length).toBeGreaterThan(1));
    expect(posts()).toHaveLength(0);
  });
});
