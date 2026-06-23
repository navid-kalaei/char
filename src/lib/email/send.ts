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
const from = process.env.EMAIL_FROM?.trim() || "char <onboarding@resend.dev>";

const resend = apiKey ? new Resend(apiKey) : null;

let warnedDisabled = false;

export function isEmailConfigured(): boolean {
  return resend !== null;
}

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
