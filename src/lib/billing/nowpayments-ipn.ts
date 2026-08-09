// NOWPayments IPN wire contract — PURE (zod + node:crypto only; no db, no env,
// no HTTP) so the webhook route, the provider module, billing-tests, and vitest
// all share ONE implementation (fragility rule 11: a shape that crosses the
// wire has one declaration).
//
// Signature contract (their documented algorithm, mirrored from the official
// SDK's ipn.js): `x-nowpayments-sig` = hex HMAC-SHA512 over
// JSON.stringify(sortKeysDeep(JSON.parse(rawBody))) keyed by the IPN secret.
// Like the SDK: secret and header are trimmed, and the comparison is a
// length-guarded timingSafeEqual.

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export const NOWPAYMENTS_STATUSES = [
  "waiting",
  "confirming",
  "confirmed",
  "sending",
  "partially_paid",
  "finished",
  "failed",
  "refunded",
  "expired",
] as const;
export type NowpaymentsStatus = (typeof NOWPAYMENTS_STATUSES)[number];
export const NowpaymentsStatusSchema = z.enum(NOWPAYMENTS_STATUSES);

/** Statuses that end a payment's lifecycle. The reconcile sweep stops polling
 * here, and a redelivered event for the SAME payment can never regress a row
 * out of one (nowpayments.ts persists with that guard). */
export const TERMINAL_STATUSES: ReadonlySet<NowpaymentsStatus> = new Set([
  "finished",
  "failed",
  "refunded",
  "expired",
] satisfies NowpaymentsStatus[]);

/**
 * The fields we act on, from an IPN body OR a GET /v1/payment/{id} response —
 * NOWPayments documents the two as the same shape. Their APIs are inconsistent
 * about number-vs-string (the invoice endpoint echoes price_amount as "20" and
 * the currency UPPERCASE, IPN examples send numbers), so ids coerce to string,
 * amounts to number, and currencies to lowercase. Unknown extra keys are
 * covered by the signature, not re-modelled here.
 */
export const IpnSchema = z.object({
  payment_id: z.union([z.string(), z.number()]).transform(String),
  payment_status: NowpaymentsStatusSchema,
  price_amount: z.coerce.number(),
  price_currency: z.string().transform((s) => s.trim().toLowerCase()),
  order_id: z.string().nullish(),
  invoice_id: z
    .union([z.string(), z.number()])
    .nullish()
    .transform((v) => (v == null ? null : String(v))),
  actually_paid: z.coerce.number().nullish(),
  pay_currency: z.string().nullish(),
});
export type NowpaymentsIpn = z.infer<typeof IpnSchema>;

/** Recursive alphabetical key sort — NOWPayments' reference canonicalization.
 * Arrays keep their order; only plain-object keys are sorted. */
export function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === "object" && value.constructor === Object) {
    const rec = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(rec).sort()) out[key] = sortKeysDeep(rec[key]);
    return out;
  }
  return value;
}

/** Hex HMAC-SHA512 of the deep-key-sorted JSON of `rawBody`; null when the body
 * isn't valid JSON (nothing to canonicalize → nothing to sign). */
export function ipnSignature(rawBody: string, secret: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }
  return createHmac("sha512", secret.trim())
    .update(JSON.stringify(sortKeysDeep(parsed)))
    .digest("hex");
}

/** Constant-time check of the `x-nowpayments-sig` header against the raw body.
 * Never throws: a missing header, non-JSON body, or malformed hex is false. */
export function verifyIpnSignature(
  rawBody: string,
  header: string | null | undefined,
  secret: string
): boolean {
  if (!header) return false;
  const expected = ipnSignature(rawBody, secret);
  if (!expected) return false;
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(header.trim(), "hex");
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
