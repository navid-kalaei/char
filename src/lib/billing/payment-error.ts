// Payment-path error sanitization — the money-path sibling of upstream-error.ts.
// Provider (Stripe/PayPal) errors and webhook failures are logged in full
// SERVER-SIDE, but the browser only ever sees a generic, actionable message.
// Raw provider bodies — request ids, customer ids, internal endpoints — never
// reach the client.

import { logUpstreamError } from "@/lib/inference/upstream-error";

export type PaymentErrorCode =
  | "config" // provider not configured server-side
  | "invalid_amount" // below the minimum / not a number
  | "provider" // provider rejected / errored
  | "card_declined" // the card/payment method couldn't be charged
  | "signature" // webhook signature verification failed
  | "unknown";

const PUBLIC_MESSAGE: Record<PaymentErrorCode, string> = {
  config: "Payments aren't available right now. Please try again later.",
  invalid_amount: "That top-up amount isn't valid.",
  provider: "We couldn't start the payment. Please try again.",
  card_declined: "Your card couldn't be charged — try another payment method.",
  signature: "Invalid request.",
  unknown: "Something went wrong. Please try again.",
};

export function publicPaymentMessage(code: PaymentErrorCode): string {
  return PUBLIC_MESSAGE[code] ?? PUBLIC_MESSAGE.unknown;
}

/** Thrown by a provider's createTopupCheckout when the server-side amount check
 * fails. Provider-neutral (every rail's belt-and-braces validation throws it),
 * so it lives here rather than in any provider module. */
export class InvalidAmountError extends Error {
  constructor() {
    super("invalid_amount");
    this.name = "InvalidAmountError";
  }
}

/** Thrown by the saved-card confirm path when the payment method can't be
 * charged (declined, foreign/unknown pm id, expired). The route maps it to a
 * clean 402 — the raw Stripe error stays server-side. */
export class CardDeclinedError extends Error {
  constructor() {
    super("card_declined");
    this.name = "CardDeclinedError";
  }
}

/** Log a payment error in full server-side (scoped, like logUpstreamError) and
 * return the safe code. Never pass the raw error to the client — call
 * publicPaymentMessage(code) for that. */
export function logPaymentError(
  scope: string,
  code: PaymentErrorCode,
  raw: unknown
): PaymentErrorCode {
  logUpstreamError(`payment:${scope}`, null, raw);
  return code;
}
