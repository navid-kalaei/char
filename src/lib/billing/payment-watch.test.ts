import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import {
  noteBlockedReplay,
  notePromoRedeemFailure,
  noteTopupCapBlocked,
  noteWebhookSignatureFailure,
} from "@/lib/billing/payment-watch";
import { providerSourcesSql } from "@/lib/billing/margin-sql";

// The admin deep link names an account by `user.short_id` (§10 A2), so the
// alert path resolves uuid → ref. Mocked rather than DB-backed: these are pure
// burst-counter tests, and a null ref would silently drop the preselect this
// suite exists to assert.
vi.mock("@/lib/auth/user-refs", () => ({
  userRefFor: (userId: string) => Promise.resolve(`ref-${userId}`),
}));

// Burst-counter logic only — the SQL sweeps are executed against real Postgres
// in scripts/billing-wallet-tests.ts (fragility rule 15: run a query, don't
// just typecheck it). Time is injected via each note-fn's `at` param, so no
// fake timers; distinct provider keys isolate module-level state per test.

const MIN = 60_000;
let errSpy: MockInstance;

beforeEach(() => {
  // alertPaymentAnomaly always console.errors — silence and observe.
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  errSpy.mockRestore();
});

function lastAlertLine(): string {
  const call = errSpy.mock.calls.at(-1) ?? [];
  return call.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
}

describe("webhook burst counters", () => {
  it("stays silent below the threshold", () => {
    const t0 = 1_000_000_000;
    for (let i = 0; i < 4; i++) {
      expect(noteWebhookSignatureFailure("p-below", "1.2.3.4", t0 + i * MIN)).toBe(false);
    }
    expect(errSpy).not.toHaveBeenCalled();
  });

  it("alerts on the 5th failure within the window, naming the distinct IPs", () => {
    const t0 = 1_000_000_000;
    for (let i = 0; i < 4; i++) noteWebhookSignatureFailure("p-burst", `10.0.0.${i % 2}`, t0 + i * MIN);
    expect(noteWebhookSignatureFailure("p-burst", "10.0.0.9", t0 + 4 * MIN)).toBe(true);
    expect(errSpy).toHaveBeenCalledOnce();
    const line = lastAlertLine();
    expect(line).toContain("[payment-anomaly] webhook-signature-burst");
    expect(line).toContain("10.0.0.0");
    expect(line).toContain("10.0.0.1");
    expect(line).toContain("10.0.0.9");
  });

  it("does not count events that fell out of the window", () => {
    const t0 = 2_000_000_000;
    // 4 failures, then a 5th more than 10 min after the first — the first has
    // expired, so only 2..5 are in-window (4 events → below threshold).
    for (let i = 0; i < 4; i++) noteWebhookSignatureFailure("p-window", null, t0 + i * MIN);
    expect(noteWebhookSignatureFailure("p-window", null, t0 + 11 * MIN)).toBe(false);
  });

  it("cools down for an hour after alerting, then can alert again", () => {
    const t0 = 3_000_000_000;
    for (let i = 0; i < 5; i++) noteWebhookSignatureFailure("p-cool", null, t0 + i * 1000);
    expect(errSpy).toHaveBeenCalledOnce();
    // Sustained probing right after the alert: threshold trips again but the
    // cooldown suppresses a second alert.
    for (let i = 0; i < 6; i++) {
      expect(noteWebhookSignatureFailure("p-cool", null, t0 + 6_000 + i * 1000)).toBe(false);
    }
    expect(errSpy).toHaveBeenCalledOnce();
    // Past the 60-min cooldown a fresh burst alerts again.
    const t1 = t0 + 61 * MIN;
    for (let i = 0; i < 4; i++) noteWebhookSignatureFailure("p-cool", null, t1 + i * 1000);
    expect(noteWebhookSignatureFailure("p-cool", null, t1 + 5_000)).toBe(true);
    expect(errSpy).toHaveBeenCalledTimes(2);
  });

  it("keeps signature and replay counters independent, and replay names user·event", () => {
    const t0 = 4_000_000_000;
    for (let i = 0; i < 4; i++) {
      noteWebhookSignatureFailure("p-mix", "9.9.9.9", t0 + i * 1000);
      noteBlockedReplay("p-mix", { userId: "victim-1", refId: `evt_${i}` }, t0 + i * 1000);
    }
    // 4 + 4 across two kinds — neither bucket at 5.
    expect(errSpy).not.toHaveBeenCalled();
    expect(noteBlockedReplay("p-mix", { userId: "victim-1", refId: "evt_5" }, t0 + 5_000)).toBe(true);
    const line = lastAlertLine();
    expect(line).toContain("webhook-replay-burst");
    expect(line).toContain("victim-1·evt_5");
    // The signature bucket is still one short.
    expect(noteWebhookSignatureFailure("p-mix", "9.9.9.9", t0 + 6_000)).toBe(true);
  });
});

describe("topup-cap-blocked alert", () => {
  it("alerts once per user per hour bucket with count + admin deep link", async () => {
    const t0 = 5_000_000_000;
    expect(await noteTopupCapBlocked("u-cap", 10, 12, t0)).toBe(true);
    expect(errSpy).toHaveBeenCalledOnce();
    const line = lastAlertLine();
    expect(line).toContain("[payment-anomaly] topup-cap-blocked");
    expect(line).toContain('"recentCount":12');
    expect(line).toContain("/admin/billing?user=ref-u-cap");
    // A hammering bot: same user, same hour → no alert storm.
    expect(await noteTopupCapBlocked("u-cap", 10, 13, t0 + 1000)).toBe(false);
    expect(errSpy).toHaveBeenCalledOnce();
    // Next hour bucket re-alerts; other users are independent.
    expect(await noteTopupCapBlocked("u-cap", 10, 14, t0 + 3_600_000)).toBe(true);
    expect(await noteTopupCapBlocked("u-cap-2", 10, 11, t0 + 1000)).toBe(true);
  });
});

describe("promo redeem burst counter", () => {
  it("alerts on the 5th failed attempt within the window, naming the IPs", () => {
    // The DB rate limiter fails OPEN — this in-memory counter is the alerting
    // backstop that must fire regardless, so it shares the burst machinery.
    const t0 = 4_000_000_000;
    for (let i = 0; i < 4; i++) {
      expect(notePromoRedeemFailure(`ip-${i % 2}`, t0 + i * MIN)).toBe(false);
    }
    expect(notePromoRedeemFailure("ip-9", t0 + 4 * MIN)).toBe(true);
    const line = lastAlertLine();
    expect(line).toContain("[payment-anomaly] promo-redeem-burst");
    expect(line).toContain("ip-0");
    expect(line).toContain("ip-9");
  });
});

describe("provider source tuple", () => {
  it("derives from the registry", () => {
    expect(providerSourcesSql()).toBe("('stripe','nowpayments')");
  });
});
