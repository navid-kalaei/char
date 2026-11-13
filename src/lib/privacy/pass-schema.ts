// The Privacy Pass wire shapes — ONE declaration (hygiene rule 11). Pure and
// client-safe: the route parses with these, the browser imports them.

import { z } from "zod";

export const PASS_STATES = ["none", "active", "grace", "lapsed"] as const;
export type PassState = (typeof PASS_STATES)[number];

export const PassViewSchema = z.object({
  state: z.enum(PASS_STATES),
  /** Epoch ms; null when there has never been a pass. */
  periodEnd: z.number().nullable(),
  /** periodEnd + grace while auto-renew is on and the pass wasn't ended; else null. */
  graceEnd: z.number().nullable(),
  autoRenew: z.boolean(),
  priceMicro: z.number().int(),
  /** Balance − held reserves − promo credit remaining (the pass is paid-only). */
  paidAvailableMicro: z.number().int(),
  coversRenewal: z.boolean(),
  twoFactorEnabled: z.boolean(),
  /** The launch switch (`CHAR_PRIVATE_CHATS`): false = no new purchases. */
  available: z.boolean(),
});
export type PassView = z.infer<typeof PassViewSchema>;

/** POST's 200 body when the pass was already active (no debit). */
export const PassPurchaseResponseSchema = PassViewSchema.extend({ already: z.boolean().optional() });
export type PassPurchaseResponse = z.infer<typeof PassPurchaseResponseSchema>;

export const PRIVATE_PASS_LAPSED_CODE = "private_pass_lapsed";
export const TWO_FACTOR_REQUIRED_CODE = "two_factor_required";
export const PRIVATE_UNAVAILABLE_CODE = "private_unavailable";
export const INSUFFICIENT_CREDIT_CODE = "insufficient_credit";

/** `consent`: the express consent to immediate performance (paid-characters.md §6.1).
 *  `attemptKey`: one per click; a retried POST is idempotent (an active pass is
 *  never charged twice — the check runs under the wallet lock). */
export const PassPurchaseBodySchema = z.object({ consent: z.literal(true), attemptKey: z.uuid() });
export type PassPurchaseBody = z.infer<typeof PassPurchaseBodySchema>;

export const PassPatchBodySchema = z.object({ autoRenew: z.boolean() });
