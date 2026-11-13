// Privacy Pass emails (private-encrypted-chats.md §11.4). Best-effort, never
// throws. Content-free by construction: the template takes only a price, a date
// and a day count — there is no parameter a chat/character/title could ride in.
// Receipts + ending notices always send; reminders honour `privacyPassReminders`.

import { BILLING_PATH } from "@/lib/app-urls";
import { claimBillingNoticeSlot, recipientForUser } from "@/lib/billing/notify";
import { resolveAppUrl } from "@/lib/billing/app-url";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { sendEmailBestEffort } from "@/lib/email/send";
import { privacyPassEmail, type PassEmailKind } from "@/lib/email/templates";
import { reportError } from "@/lib/report-error";
import { readSettings } from "@/lib/settings/settings";

export type { PassEmailKind };

/** What the caller knows; everything optional, rendered only where the kind uses it. */
export type PassEmailInput = {
  priceMicro?: number;
  /** Period end, or grace end — epoch ms or Date. */
  date?: number | Date;
  days?: number;
};

/** Reminders can be switched off; everything else cannot. Closed set. */
const REMINDER_KINDS: ReadonlySet<PassEmailKind> = new Set(["renewal_warning", "grace_started", "grace_ending"]);

const fmtDate = (d: number | Date) =>
  new Date(d).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

/** One billing notice a day: a renewal warning yields to a low-balance notice.
 *  Claimed by the sweep BEFORE it stamps the warning (a taken slot leaves it
 *  unstamped for the next tick). Reminders off → true without claiming: nothing
 *  will be sent, so the slot stays free and the warning is stamped as done. */
export async function claimRenewalWarningSlot(userId: string): Promise<boolean> {
  if (!(await readSettings(userId)).privacyPassReminders) return true;
  return claimBillingNoticeSlot(userId);
}

export async function sendPassEmail(userId: string, kind: PassEmailKind, data: PassEmailInput = {}): Promise<void> {
  try {
    if (REMINDER_KINDS.has(kind)) {
      const s = await readSettings(userId);
      if (!s.privacyPassReminders) return;
    }
    const who = await recipientForUser(userId);
    if (!who) return;
    await sendEmailBestEffort(
      privacyPassEmail(
        kind,
        who.email,
        {
          priceUsd: data.priceMicro != null ? data.priceMicro / MICRO_PER_USD : undefined,
          date: data.date != null ? fmtDate(data.date) : undefined,
          days: data.days,
          billingUrl: `${resolveAppUrl()}${BILLING_PATH}`,
        },
        who
      ),
      `privacy-pass:${kind}`
    );
  } catch (err) {
    reportError("privacy-pass.email", err, { kind });
  }
}
