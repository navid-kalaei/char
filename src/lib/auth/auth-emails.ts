import { APIError } from "better-auth/api";
import { sendEmail, sendEmailBestEffort } from "@/lib/email/send";
import {
  resetPasswordEmail,
  twoFactorOtpEmail,
  verificationEmail,
  type Greetable,
} from "@/lib/email/templates";
import { logUpstreamError } from "@/lib/inference/upstream-error";

/**
 * The three transactional emails Better Auth triggers, factored out of the
 * betterAuth() config so the failure handling is explicit, shared, and unit
 * testable (auth-emails.test.ts). They are deliberately NOT symmetric — the
 * pre-auth flows swallow a delivery failure, the mid-challenge 2FA flow surfaces
 * a generic one — because the security concern differs:
 *
 *  - Reset / verification are PRE-auth and enumeration-sensitive. A failed send
 *    must leave the response shape identical to the "address doesn't exist"
 *    no-op, or an attacker can distinguish real from fake accounts. → swallow +
 *    log (sendEmailBestEffort).
 *
 *  - The 2FA OTP is sent MID-challenge to an already-identified user, so
 *    enumeration is moot; deliverability is the concern. A silent failure would
 *    strand the user with no code, so we surface a failure — but a GENERIC,
 *    classified one, never the raw provider string (which would bypass the
 *    no-leak guarantee upstream-error.ts exists to enforce).
 *
 * In every case the raw provider detail is logged server-side only and never
 * reaches the client. The welcome mail is NOT here: it isn't a Better Auth
 * hook — it fires on onboarding completion (auth/welcome-email.ts).
 */

/**
 * The greeting pieces from a Better Auth `user`. `handle` is an additionalField
 * (input:false) that the hook's `user` type doesn't always carry, so it's read
 * by narrowing rather than assumed — a missing handle is "greet by first name",
 * never a type error at the seam.
 */
export function greetableFrom(user: { name: string } & object): Greetable {
  return {
    name: user.name,
    handle: "handle" in user && typeof user.handle === "string" ? user.handle : null,
  };
}

export function deliverPasswordReset(email: string, url: string, who?: Greetable): Promise<void> {
  return sendEmailBestEffort(resetPasswordEmail(email, url, who), "reset-password");
}

export function deliverEmailVerification(email: string, url: string, who?: Greetable): Promise<void> {
  return sendEmailBestEffort(verificationEmail(email, url, who), "email-verification");
}

export async function deliverTwoFactorOtp(email: string, otp: string): Promise<void> {
  try {
    await sendEmail(twoFactorOtpEmail(email, otp));
  } catch (err) {
    // Log the raw provider failure server-side (→ report-error/Sentry), then
    // throw a generic, non-leaking message. We route the raw detail through the
    // upstream-error logging seam rather than letting it ride on the thrown
    // Error; upstream-error's own message codes are LLM-provider-flavored, so we
    // hand back a purpose-written 2FA-delivery message instead of misusing one.
    logUpstreamError("email:2fa-otp", null, err);
    throw new APIError("INTERNAL_SERVER_ERROR", {
      message:
        "Couldn't send your verification code right now. Try again in a moment, or use your authenticator app or a backup code.",
    });
  }
}
