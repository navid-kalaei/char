import type { EmailMessage } from "./send";

/**
 * Plain, dependency-free email templates. Kept deliberately minimal: inline
 * styles only (email clients ignore <style>/external CSS), and every HTML mail
 * ships with a text/ fallback so it renders in any client and reads fine if the
 * markup is stripped.
 */

/**
 * Discord funnel footer, appended only to the welcome/verification email — the
 * one high-trust moment where a community nudge belongs. Deliberately NOT added
 * to the password-reset mail: that stays purely transactional so it doesn't
 * read as phishy and doesn't drag down deliverability on the email we most need
 * to land. Self-gates on NEXT_PUBLIC_DISCORD_INVITE_URL like every other Discord
 * touchpoint, so it renders nothing when the invite is unconfigured.
 */
function discordFooter(): { text: string; html: string } {
  const url = process.env.NEXT_PUBLIC_DISCORD_INVITE_URL?.trim();
  if (!url) return { text: "", html: "" };

  const text = [
    "",
    "—",
    "Once you're in, join the loob community on Discord — new character drops land there first:",
    url,
  ].join("\n");

  const html = `
    <div style="margin-top: 28px; padding-top: 20px; border-top: 1px solid #eee;">
      <p style="font-size: 13px; line-height: 1.5; color: #666; margin: 0;">
        Once you're in, <a href="${url}" style="color: #5865F2; text-decoration: none;">join the loob community on Discord</a> — new character drops land there first.
      </p>
    </div>`;

  return { text, html };
}
export function resetPasswordEmail(to: string, url: string): EmailMessage {
  const subject = "Reset your loob password";

  const text = [
    "We received a request to reset your loob password.",
    "",
    "Reset it here (link expires in 1 hour):",
    url,
    "",
    "If you didn't request this, you can safely ignore this email — your password won't change.",
  ].join("\n");

  const html = `
  <div style="font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111;">
    <h1 style="font-size: 20px; margin: 0 0 16px;">Reset your password</h1>
    <p style="font-size: 14px; line-height: 1.5; margin: 0 0 20px;">
      We received a request to reset your loob password. Click the button below to choose a new one.
      This link expires in 1 hour.
    </p>
    <p style="margin: 0 0 24px;">
      <a href="${url}" style="display: inline-block; background: #111; color: #fff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-size: 14px;">
        Reset password
      </a>
    </p>
    <p style="font-size: 12px; line-height: 1.5; color: #666; margin: 0 0 8px;">
      If the button doesn't work, paste this URL into your browser:
    </p>
    <p style="font-size: 12px; line-height: 1.5; color: #666; word-break: break-all; margin: 0 0 24px;">
      ${url}
    </p>
    <p style="font-size: 12px; line-height: 1.5; color: #666; margin: 0;">
      If you didn't request this, you can safely ignore this email — your password won't change.
    </p>
  </div>`.trim();

  return { to, subject, html, text };
}

/**
 * Email-verification message, mirroring the reset template's plain inline-style
 * approach. Sent on signup (and on a failed unverified login) when
 * REQUIRE_EMAIL_VERIFICATION is enabled.
 */
export function verificationEmail(to: string, url: string): EmailMessage {
  const subject = "Verify your loob email";
  const discord = discordFooter();

  const text = [
    "Welcome to loob! Confirm this email address to activate your account.",
    "",
    "Verify here (link expires in 1 hour):",
    url,
    "",
    "If you didn't create a loob account, you can safely ignore this email.",
  ].join("\n") + discord.text;

  const html = `
  <div style="font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111;">
    <h1 style="font-size: 20px; margin: 0 0 16px;">Verify your email</h1>
    <p style="font-size: 14px; line-height: 1.5; margin: 0 0 20px;">
      Welcome to loob! Confirm this email address to activate your account.
      This link expires in 1 hour.
    </p>
    <p style="margin: 0 0 24px;">
      <a href="${url}" style="display: inline-block; background: #111; color: #fff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-size: 14px;">
        Verify email
      </a>
    </p>
    <p style="font-size: 12px; line-height: 1.5; color: #666; margin: 0 0 8px;">
      If the button doesn't work, paste this URL into your browser:
    </p>
    <p style="font-size: 12px; line-height: 1.5; color: #666; word-break: break-all; margin: 0 0 24px;">
      ${url}
    </p>
    <p style="font-size: 12px; line-height: 1.5; color: #666; margin: 0;">
      If you didn't create a loob account, you can safely ignore this email.
    </p>${discord.html}
  </div>`.trim();

  return { to, subject, html, text };
}
