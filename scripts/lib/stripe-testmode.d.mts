import type { ChildProcess } from "node:child_process";

export function stripeCliReady(key: string | undefined): boolean;
export function stripeListenSecret(key: string): string;
export function startStripeListener(opts: { key: string; forwardTo: string; events: string[] }): {
  child: ChildProcess;
  ready: Promise<void>;
  stop(): void;
};
export function warnOtherStripeListeners(forwardTo: string): string[];
export function confirmTestPaymentIntent(opts: { key: string; clientSecret: string; returnUrl: string }): Promise<{
  paymentIntentId: string;
  ok: boolean;
  body: { status?: string; [k: string]: unknown };
}>;
