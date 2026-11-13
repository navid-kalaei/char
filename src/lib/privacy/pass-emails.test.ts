import { describe, expect, it } from "vitest";
import { privacyPassEmail, type PassEmailKind } from "@/lib/email/templates";
import { claimBillingNoticeSlot } from "@/lib/billing/notify";
import { sweepPassRow, type PassRowLike } from "@/lib/privacy/pass-state";
import { DAY_MS, PASS_GRACE_MS, PRIVACY_PASS_PRICE_MICRO } from "@/lib/privacy/pass-config";
import type { PassEmailInput } from "@/lib/privacy/pass-emails";

const KINDS: PassEmailKind[] = [
  "activated", "renewed", "renewal_warning", "grace_started", "grace_ending", "lapsed", "cancelled", "ended_clawback",
];

/** The data each kind REALLY gets: the sweep's kinds captured from a real
 *  sweepPassRow lifecycle; pass.ts's inline call sites mirrored below. */
async function realData(): Promise<Map<PassEmailKind, PassEmailInput>> {
  const out = new Map<PassEmailKind, PassEmailInput>();
  const END = 1_800_000_000_000;
  const r: PassRowLike = {
    periodStart: END - 30 * DAY_MS, periodEnd: END, autoRenew: true, endedAt: null, warnedPeriodEnd: null,
    graceStartedPeriodEnd: null, graceEndingPeriodEnd: null, lapsedPeriodEnd: null, lastAttemptAt: null,
  };
  const io = {
    paidAvailableMicro: () => Promise.resolve(0),
    claimWarningSlot: () => Promise.resolve(true),
    tryRenew: () => Promise.resolve(false),
    stamp: (p: object) => Promise.resolve(void Object.assign(r, p)),
    email: (k: PassEmailKind, d: PassEmailInput) => Promise.resolve(void out.set(k, d)),
  };
  for (let t = END - DAY_MS; t < END + PASS_GRACE_MS + DAY_MS; t += 3_600_000) await sweepPassRow(r, t, io);
  // pass.ts: purchase receipt, grace/top-up renewal, cancel, clawback end.
  out.set("activated", { priceMicro: PRIVACY_PASS_PRICE_MICRO, date: END });
  out.set("renewed", { priceMicro: PRIVACY_PASS_PRICE_MICRO, date: END });
  out.set("cancelled", { date: END });
  out.set("ended_clawback", {});
  return out;
}

describe("privacyPassEmail", () => {
  it("every kind, with the data its call site really passes: renders whole, carries no content words", async () => {
    const data = await realData();
    for (const k of KINDS) {
      const d = data.get(k);
      expect(d, k).toBeDefined();
      const m = privacyPassEmail(
        k,
        "a@b.c",
        {
          priceUsd: d?.priceMicro != null ? d.priceMicro / 1_000_000 : undefined,
          date: d?.date != null ? "December 1, 2026" : undefined,
          days: d?.days,
          billingUrl: "https://x/settings/billing",
        },
        { name: "Ada" },
      );
      expect(m.to).toBe("a@b.c");
      expect(m.subject.length).toBeGreaterThan(5);
      const body = m.text + m.html;
      expect(body, k).not.toMatch(/undefined|NaN/);
      // A field the copy uses but the call site left out renders as "0 days",
      // "$0.00" or a dangling "until ." — the bug that shipped for grace_started.
      expect(m.text, k).not.toMatch(/\b0 days?\b|\$0\.00|\b(until|on|for|the) [.,)]/);
      expect(body).not.toMatch(/\bchats? (named|titled)|character/i);
    }
  });
  it("receipts state price + date; lapsed says nothing was deleted", () => {
    const a = privacyPassEmail("activated", "a@b.c", { priceUsd: 5.99, date: "December 1, 2026", billingUrl: "u" });
    expect(a.text).toContain("$5.99");
    expect(a.text).toContain("December 1, 2026");
    expect(privacyPassEmail("lapsed", "a@b.c", { billingUrl: "u" }).text).toContain("Nothing was deleted");
  });
});

describe("claimBillingNoticeSlot", () => {
  it("one notice a day per user, free again after 24h", () => {
    const t = 10 * 24 * 3600_000;
    expect(claimBillingNoticeSlot("u-slot", t)).toBe(true);
    expect(claimBillingNoticeSlot("u-slot", t + 3600_000)).toBe(false);
    expect(claimBillingNoticeSlot("other", t)).toBe(true);
    expect(claimBillingNoticeSlot("u-slot", t + 24 * 3600_000)).toBe(true);
  });
});
