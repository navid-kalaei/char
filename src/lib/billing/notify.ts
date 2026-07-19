// Low-balance notice. Best-effort and out-of-band: called fire-and-forget from
// the settle path so it never delays a turn. Debounced per process so a user
// isn't mailed on every cheap turn once they dip below the threshold.

import { getBalance } from "@/lib/billing/wallet";
import { emailForUser } from "@/lib/billing/stripe";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { sendEmail } from "@/lib/email/send";
import { lowBalanceNoticeEmail } from "@/lib/email/templates";
import { sweepMap } from "@/lib/utils";

/** Notify when available balance drops below this (µUSD). $1.00. */
const LOW_BALANCE_MICRO = 1 * MICRO_PER_USD;
/** Don't re-notify the same user within this window. */
const DEBOUNCE_MS = 24 * 60 * 60 * 1000;

const lastNotified = new Map<string, number>();

function topupUrl(): string {
  const base = (
    process.env.APP_URL ||
    process.env.BETTER_AUTH_URL ||
    "http://localhost:3000"
  ).replace(/\/$/, "");
  return `${base}/settings/billing`;
}

export async function maybeNotifyLowBalance(userId: string, now = Date.now()): Promise<void> {
  try {
    const { availableMicro } = await getBalance(userId);
    if (availableMicro >= LOW_BALANCE_MICRO) return;
    const prev = lastNotified.get(userId) ?? 0;
    if (now - prev < DEBOUNCE_MS) return;
    lastNotified.set(userId, now);
    // Bound the debounce map on a long-lived process; entries still inside the
    // window keep gating re-sends.
    sweepMap(lastNotified, 5000, (ts) => now - ts >= DEBOUNCE_MS);
    const email = await emailForUser(userId);
    if (!email) return;
    await sendEmail(lowBalanceNoticeEmail(email, availableMicro / MICRO_PER_USD, topupUrl()));
  } catch (err) {
    console.warn("[billing] low-balance notice failed (swallowed):", err);
  }
}
