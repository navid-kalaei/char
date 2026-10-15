import { z } from "zod";
import { apiGet } from "@/lib/api-client";
import { PROMO_GRANTS_API } from "@/lib/api-urls";
import type { PromoGrantKind } from "@/lib/billing/promo/promo-config";

/** The slice of GET /api/promo/grants the welcome reads (rule 4: parsed). */
const WelcomeGrantSchema = z.object({
  grants: z.array(z.object({ kind: z.string(), expiresAt: z.string().nullable() })),
});
const SIGNUP_GRANT_KIND = "signup_grant" satisfies PromoGrantKind;
/** A slow grants read never holds the welcome back longer than this. */
export const WELCOME_GRANT_WAIT_MS = 3000;
const expiryFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });

/**
 * The credit note, ONLY when the signup grant is live — it is granted on the
 * server once the email is verified and only while its campaign has budget, so
 * a user who just finished onboarding may not have it yet. Never promise it.
 */
export async function welcomeCreditNote(signal: AbortSignal): Promise<string | undefined> {
  const { grants } = await apiGet(PROMO_GRANTS_API, WelcomeGrantSchema, { signal });
  const grant = grants.find((g) => g.kind === SIGNUP_GRANT_KIND);
  if (!grant) return undefined;
  const note = "Free credit on the house to get you started.";
  return grant.expiresAt ? `${note} Use it by ${expiryFormat.format(new Date(grant.expiresAt))}.` : note;
}
