// The Private pass, client side: one read hook, the two writes and the
// formatting every surface shares (card, purchase dialog, room banner). Wire
// shapes live in `lib/privacy/pass-schema.ts`; the price is ALWAYS taken from
// the view (which prints `pass-config.ts`), never a literal.

import { z } from "zod";
import { apiSend } from "@/lib/api-client";
import { PRIVACY_PASS_API } from "@/lib/api-urls";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { DAY_MS } from "@/lib/privacy/pass-config";
import { PassViewSchema, type PassPurchaseBody, type PassView } from "@/lib/privacy/pass-schema";
import { AppSettingsSchema } from "@/lib/settings/settings-schema";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

/** SWR read of the pass. `false` = skip (a normal chat never asks). */
export function usePass(enabled = true) {
  return useApiQuery(enabled ? PRIVACY_PASS_API : null, PassViewSchema, { revalidateOnFocus: false });
}

/** Plain read for the start sequence. A failed read is its own result. */
export type PassLoad = { ok: true; view: PassView } | { ok: false };
export async function fetchPass(signal?: AbortSignal): Promise<PassLoad> {
  try {
    const res = await fetch(PRIVACY_PASS_API, { signal });
    if (!res.ok) return { ok: false };
    const parsed = PassViewSchema.safeParse(await res.json());
    return parsed.success ? { ok: true, view: parsed.data } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** The body is EXACTLY `{ consent, attemptKey }` — `consent` is the checkbox's
 *  value, so a request without the box ticked cannot be made. */
export function buyPass(attemptKey: string, consent: boolean): Promise<PassView> {
  if (!consent) return Promise.reject(new Error("Tick the box to continue."));
  const body: PassPurchaseBody = { consent, attemptKey };
  return apiSend("POST", PRIVACY_PASS_API, body, PassViewSchema);
}

export function setAutoRenew(autoRenew: boolean): Promise<PassView> {
  return apiSend("PATCH", PRIVACY_PASS_API, { autoRenew }, PassViewSchema);
}

export function formatPrice(micro: number): string {
  return `$${(micro / MICRO_PER_USD).toFixed(2)}`;
}

export function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** Whole days left until `end` (a part-day counts as a day; never negative). */
export function daysLeft(end: number, now: number): number {
  return Math.max(0, Math.ceil((end - now) / DAY_MS));
}

/** The reminders setting: one key of THE settings schema, never re-typed. */
export const RemindersSettingsSchema = z.object({
  settings: AppSettingsSchema.pick({ privacyPassReminders: true }),
});
