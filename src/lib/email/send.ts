import { Resend } from "resend";

/**
 * The one place char sends email from. Today this is backed by Resend, but the
 * surface is deliberately provider-agnostic: callers only ever see sendEmail(),
 * so swapping to SMTP/Postmark/SES later is a single-file change here.
 *
 * Degrade-gracefully, like the rest of char's env-driven integrations: if
 * RESEND_API_KEY is blank the sender no-ops (and warns once) instead of
 * throwing, so a self-hosted instance without email still runs and the
 * password-reset flow simply can't deliver mail until it's configured.
 */
export type EmailMessage = {
  to: string;
  subject: string;
  html: string;
  text: string;
};

const apiKey = process.env.RESEND_API_KEY?.trim();
const from = process.env.EMAIL_FROM?.trim() || "Char <onboarding@resend.dev>";

const resend = apiKey ? new Resend(apiKey) : null;

let warnedDisabled = false;

export async function sendEmail(message: EmailMessage): Promise<void> {
  if (!resend) {
    if (!warnedDisabled) {
      console.warn(
        "[email] RESEND_API_KEY is not set — skipping email send. " +
          "Password-reset and other emails will not be delivered until it is configured."
      );
      warnedDisabled = true;
    }
    return;
  }

  const { error } = await resend.emails.send({
    from,
    to: message.to,
    subject: message.subject,
    html: message.html,
    text: message.text,
  });

  if (error) {
    // Surface so the auth handler can log it; never leak provider detail to the client.
    throw new Error(`[email] send failed: ${error.message}`);
  }
}

/**
 * Best-effort send for flows where a delivery failure must NOT change the
 * outcome the client observes — password reset, email verification. These
 * endpoints are anti-enumeration by design: they return the same "if this
 * address exists, check your email" result whether or not the account is real.
 * If a send failure were allowed to throw, a REAL address whose send fails would
 * error while a NONEXISTENT one silently no-ops — the differing response shape
 * would leak which addresses are real. So we swallow-and-log here, mirroring the
 * pattern already used for non-critical notices in billing/notify.ts and
 * billing/stripe.ts. The raw provider string is logged server-side only and
 * never reaches the client.
 *
 * `sendEmail` keeps its throwing contract for callers that must surface the
 * outcome (e.g. a 2FA OTP mid-challenge — see auth/auth-emails.ts).
 */
export async function sendEmailBestEffort(
  message: EmailMessage,
  scope: string
): Promise<void> {
  try {
    await sendEmail(message);
  } catch (err) {
    console.warn(`[email] ${scope} send failed (swallowed):`, err);
  }
}
