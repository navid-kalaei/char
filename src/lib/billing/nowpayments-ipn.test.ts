import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  IpnSchema,
  NOWPAYMENTS_STATUSES,
  TERMINAL_STATUSES,
  ipnSignature,
  sortKeysDeep,
  verifyIpnSignature,
} from "@/lib/billing/nowpayments-ipn";

const SECRET = "test-ipn-secret";

/** Independent re-statement of NOWPayments' documented algorithm (their SDK's
 * ipn.js): deep-sort keys, JSON.stringify, HMAC-SHA512 hex. If the shipped
 * implementation drifts from the documented one, these two disagree. */
function referenceSignature(payload: unknown, secret: string): string {
  function sorted(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(sorted);
    if (v && typeof v === "object" && v.constructor === Object) {
      const rec = v as Record<string, unknown>;
      return Object.keys(rec)
        .sort()
        .reduce<Record<string, unknown>>((acc, k) => ((acc[k] = sorted(rec[k])), acc), {});
    }
    return v;
  }
  return createHmac("sha512", secret.trim()).update(JSON.stringify(sorted(payload))).digest("hex");
}

const IPN = {
  payment_id: 5077125051,
  payment_status: "finished",
  price_amount: 16,
  price_currency: "usd",
  order_id: "9c5b1c2e-8d1f-4d38-9a0a-2f4f7a1b6c3d",
  invoice_id: 5142781661,
  actually_paid: 0.1489,
  pay_currency: "ltc",
  outcome: { amount: 15.7, currency: "usd" }, // nested — deep sort must cover it
};

describe("nowpayments IPN signature", () => {
  it("matches the documented algorithm", () => {
    const raw = JSON.stringify(IPN);
    expect(ipnSignature(raw, SECRET)).toBe(referenceSignature(IPN, SECRET));
  });

  it("is independent of the sender's key order (deep)", () => {
    // Same body, keys spelled in a different order at both levels.
    const reordered =
      '{"price_currency":"usd","payment_id":5077125051,"outcome":{"currency":"usd","amount":15.7},' +
      '"payment_status":"finished","price_amount":16,"pay_currency":"ltc",' +
      '"order_id":"9c5b1c2e-8d1f-4d38-9a0a-2f4f7a1b6c3d","invoice_id":5142781661,"actually_paid":0.1489}';
    const canonical = JSON.stringify(IPN);
    expect(JSON.parse(reordered)).toEqual(JSON.parse(canonical));
    expect(ipnSignature(reordered, SECRET)).toBe(ipnSignature(canonical, SECRET));
    const sig = ipnSignature(canonical, SECRET);
    expect(verifyIpnSignature(reordered, sig, SECRET)).toBe(true);
  });

  it("trims secret and header like their SDK", () => {
    const raw = JSON.stringify(IPN);
    const sig = ipnSignature(raw, SECRET);
    expect(sig).not.toBeNull();
    expect(ipnSignature(raw, `  ${SECRET}\n`)).toBe(sig);
    expect(verifyIpnSignature(raw, ` ${sig} `, SECRET)).toBe(true);
  });

  it("rejects tampering, wrong secrets, and malformed headers without throwing", () => {
    const raw = JSON.stringify(IPN);
    const sig = ipnSignature(raw, SECRET);
    if (!sig) throw new Error("signature was null");
    const tampered = raw.replace('"price_amount":16', '"price_amount":500');
    expect(verifyIpnSignature(tampered, sig, SECRET)).toBe(false);
    expect(verifyIpnSignature(raw, sig, "other-secret")).toBe(false);
    expect(verifyIpnSignature(raw, null, SECRET)).toBe(false);
    expect(verifyIpnSignature(raw, "", SECRET)).toBe(false);
    expect(verifyIpnSignature(raw, "deadbeef", SECRET)).toBe(false); // wrong length
    expect(verifyIpnSignature(raw, "zz".repeat(64), SECRET)).toBe(false); // not hex
    expect(verifyIpnSignature("not json", sig, SECRET)).toBe(false);
  });

  it("sortKeysDeep leaves arrays ordered and primitives untouched", () => {
    expect(sortKeysDeep({ b: [3, { z: 1, a: 2 }], a: null })).toEqual({
      a: null,
      b: [3, { a: 2, z: 1 }],
    });
  });
});

describe("nowpayments IPN schema", () => {
  it("accepts a real-shaped body, coercing ids to string and currency to lowercase", () => {
    const parsed = IpnSchema.parse({ ...IPN, price_currency: "USD", price_amount: "16" });
    expect(parsed.payment_id).toBe("5077125051");
    expect(parsed.invoice_id).toBe("5142781661");
    expect(parsed.price_amount).toBe(16);
    expect(parsed.price_currency).toBe("usd");
  });

  it("rejects junk and unknown statuses", () => {
    expect(IpnSchema.safeParse({}).success).toBe(false);
    expect(
      IpnSchema.safeParse({ ...IPN, payment_status: "cancelled" }).success
    ).toBe(false);
  });

  it("partitions the 9 documented statuses into terminal and non-terminal", () => {
    // Drift guard: adding a status without deciding its terminality is an error.
    expect(NOWPAYMENTS_STATUSES).toHaveLength(9);
    const terminal = NOWPAYMENTS_STATUSES.filter((s) => TERMINAL_STATUSES.has(s));
    expect(terminal).toEqual(["finished", "failed", "refunded", "expired"]);
  });
});
