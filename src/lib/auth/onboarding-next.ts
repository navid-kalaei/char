import { ENROLL_2FA_PATH, ONBOARDING_PATH, WELCOME_PARAM } from "@/lib/auth/auth-paths";
import { returnTo } from "@/lib/auth/gate-redirects";
import { withParam } from "@/lib/url-params";

/**
 * Where the onboarding step on screen sends the user when it succeeds.
 *
 * - Demographics while a handle is still owed → back to onboarding (not `next`:
 *   the gate at `next` would bounce here anyway, costing a round trip).
 * - The FINAL step → `next` with `?welcome=1`, so the landing page celebrates
 *   once (components/celebrations). Only the final step: a param on an
 *   intermediate hop would be carried into the handle step and lost or doubled.
 * - An admin who still owes 2FA → enrollment, never celebrated: they are not
 *   done yet, and the settings page is not where the welcome belongs.
 *
 * `next` is already `safeNextPath` output; withParam keeps its query + fragment.
 */
export function onboardingStepNext({
  step,
  next,
  needsHandle,
  adminNeedsEnroll,
}: {
  step: "demographics" | "handle";
  next: string;
  needsHandle: boolean;
  adminNeedsEnroll: boolean;
}): string {
  if (step === "demographics" && needsHandle) return returnTo(ONBOARDING_PATH, next);
  if (adminNeedsEnroll) return ENROLL_2FA_PATH;
  return withParam(next, WELCOME_PARAM, "1");
}
