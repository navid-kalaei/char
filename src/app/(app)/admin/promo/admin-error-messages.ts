// Human messages for the admin promo API's typed errors. The admin routes send
// `{ error: <AdminPromoError> }` (NOT the redeem route's `{ error, code }`
// shape), so the enum arrives as ApiError.message / body.error.
//
// Record<AdminPromoError, string> is exhaustive on purpose: a new backend
// error variant becomes a compile error here, not a raw enum leaking into the UI.

import { ApiError } from "@/lib/api-client";
import type { AdminPromoError } from "@/lib/billing/promo/promo-admin";
import {
  MAX_CUSTOM_CODE_GRANT_MICRO,
  MIN_CUSTOM_CODE_LENGTH,
} from "@/lib/billing/promo/promo-config";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

const CUSTOM_CODE_CEILING_USD = MAX_CUSTOM_CODE_GRANT_MICRO / MICRO_PER_USD;

export const ADMIN_PROMO_ERROR_MESSAGE: Record<AdminPromoError, string> = {
  not_found: "Not found — it may have been deleted. Refresh and try again.",
  invalid_config: "That configuration isn't valid for this campaign kind.",
  invalid_transition:
    "That status change isn't allowed — ended campaigns are permanent.",
  wrong_kind: "Codes can only be generated on a code campaign.",
  budget_below_granted:
    "The budget can't be set below what this campaign has already granted.",
  code_taken: "That code is already taken — pick another.",
  code_invalid: `Codes need at least ${MIN_CUSTOM_CODE_LENGTH} letters or digits (spaces and dashes are ignored).`,
  custom_code_too_valuable: `This campaign grants more than $${CUSTOM_CODE_CEILING_USD} per code — custom (guessable) codes aren't allowed. Auto-generate unguessable ones instead.`,
};

export function adminPromoErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const body: unknown = err.body;
    const enumCode =
      typeof body === "object" && body !== null && "error" in body
        ? (body as { error?: unknown }).error
        : undefined;
    if (typeof enumCode === "string" && enumCode in ADMIN_PROMO_ERROR_MESSAGE) {
      return ADMIN_PROMO_ERROR_MESSAGE[enumCode as AdminPromoError];
    }
    return err.message;
  }
  return err instanceof Error ? err.message : "Something went wrong.";
}
