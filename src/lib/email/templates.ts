import type { EmailMessage } from "@/lib/email/send";
import {
  REPORT_REASON_LABELS,
  type CommunityTargetKind,
  type ReportReason,
} from "@/lib/community/types";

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
    "Once you're in, join the Char community on Discord — new character drops land there first:",
    url,
  ].join("\n");

  const html = `
    <div style="margin-top: 28px; padding-top: 20px; border-top: 1px solid #eee;">
      <p style="font-size: 13px; line-height: 1.5; color: #666; margin: 0;">
        Once you're in, <a href="${url}" style="color: #5865F2; text-decoration: none;">join the Char community on Discord</a> — new character drops land there first.
      </p>
    </div>`;

  return { text, html };
}
export function resetPasswordEmail(to: string, url: string): EmailMessage {
  const subject = "Reset your Char password";

  const text = [
    "We received a request to reset your Char password.",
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
      We received a request to reset your Char password. Click the button below to choose a new one.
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

/** Format a USD amount for display in emails. */
function usd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

/**
 * Top-up receipt, sent when a payment settles (webhook). Transactional — no
 * Discord footer. `amountUsd` is the credited amount; `balanceUsd` is the new
 * wallet balance; `ref` is a short reference (the Checkout Session id).
 */
export function topupReceiptEmail(
  to: string,
  amountUsd: number,
  balanceUsd: number,
  ref: string
): EmailMessage {
  const subject = `Your Char top-up of ${usd(amountUsd)}`;

  const text = [
    `Thanks! We've added ${usd(amountUsd)} to your Char balance.`,
    "",
    `New balance: ${usd(balanceUsd)}`,
    `Reference: ${ref}`,
    "",
    "Credit is used to run inference, metered per token.",
    "",
    "Questions about this charge, or changed your mind? Reply to this email and we'll refund you in full — no questions asked.",
  ].join("\n");

  const html = `
  <div style="font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111;">
    <h1 style="font-size: 20px; margin: 0 0 16px;">Top-up received</h1>
    <p style="font-size: 14px; line-height: 1.5; margin: 0 0 12px;">
      Thanks! We've added <strong>${usd(amountUsd)}</strong> to your Char balance.
    </p>
    <p style="font-size: 14px; line-height: 1.5; margin: 0 0 20px;">
      New balance: <strong>${usd(balanceUsd)}</strong>
    </p>
    <p style="font-size: 12px; line-height: 1.5; color: #666; margin: 0 0 4px;">
      Reference: ${ref}
    </p>
    <p style="font-size: 12px; line-height: 1.5; color: #666; margin: 0 0 12px;">
      Credit is used to run inference, metered per token.
    </p>
    <p style="font-size: 12px; line-height: 1.5; color: #666; margin: 0;">
      Questions about this charge, or changed your mind? Reply to this email and
      we&rsquo;ll refund you in full &mdash; no questions asked.
    </p>
  </div>`.trim();

  return { to, subject, html, text };
}

/**
 * Low-balance notice, sent (debounced) when a debit drops the wallet below the
 * configured threshold. `balanceUsd` is the current balance; `topupUrl` deep-
 * links to the funding page.
 */
export function lowBalanceNoticeEmail(
  to: string,
  balanceUsd: number,
  topupUrl: string
): EmailMessage {
  const subject = "Your Char balance is running low";

  const text = [
    `Your Char balance is down to ${usd(balanceUsd)}.`,
    "",
    "Top up to keep chatting without interruption:",
    topupUrl,
  ].join("\n");

  const html = `
  <div style="font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111;">
    <h1 style="font-size: 20px; margin: 0 0 16px;">Balance running low</h1>
    <p style="font-size: 14px; line-height: 1.5; margin: 0 0 20px;">
      Your Char balance is down to <strong>${usd(balanceUsd)}</strong>. Top up to
      keep chatting without interruption.
    </p>
    <p style="margin: 0 0 24px;">
      <a href="${topupUrl}" style="display: inline-block; background: #111; color: #fff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-size: 14px;">
        Add funds
      </a>
    </p>
    <p style="font-size: 12px; line-height: 1.5; color: #666; word-break: break-all; margin: 0;">
      ${topupUrl}
    </p>
  </div>`.trim();

  return { to, subject, html, text };
}

/**
 * Two-factor email code. Sent when a user with 2FA enabled chooses "email me a
 * code" on the /two-factor challenge page (the fallback to their authenticator
 * app). Purely transactional — no Discord footer — and deliberately spare so it
 * reads as a security message, not marketing. The code is short-lived (minutes;
 * see otpOptions.period in auth.ts). Never include a link: a 2FA code mailed
 * with a one-click action is a phishing foot-gun.
 */
export function twoFactorOtpEmail(to: string, code: string): EmailMessage {
  const subject = "Your Char verification code";

  const text = [
    "Your Char two-factor verification code is:",
    "",
    code,
    "",
    "It expires in a few minutes. Enter it on the verification screen to finish signing in.",
    "",
    "If you didn't try to sign in, someone may have your password — change it as soon as you can.",
  ].join("\n");

  const html = `
  <div style="font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111;">
    <h1 style="font-size: 20px; margin: 0 0 16px;">Your verification code</h1>
    <p style="font-size: 14px; line-height: 1.5; margin: 0 0 16px;">
      Enter this code on the verification screen to finish signing in:
    </p>
    <p style="margin: 0 0 16px;">
      <span style="display: inline-block; font-size: 30px; font-weight: 700; letter-spacing: 6px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: #f4f4f5; padding: 12px 18px; border-radius: 8px;">
        ${code}
      </span>
    </p>
    <p style="font-size: 13px; line-height: 1.5; color: #666; margin: 0 0 20px;">
      It expires in a few minutes.
    </p>
    <p style="font-size: 12px; line-height: 1.5; color: #666; margin: 0;">
      If you didn't try to sign in, someone may have your password — change it as soon as you can.
    </p>
  </div>`.trim();

  return { to, subject, html, text };
}

/**
 * The §10.4 priority-report alert (community slice 3b): sent to every admin the
 * moment an `underage` or `nonconsensual` report is filed. Until the moderation
 * queue UI ships (slice 7) this email is the ONLY thing that surfaces a report,
 * so it carries everything needed to act without a queue: the reason, a direct
 * link to the content, and the target's ids for a manual lookup if the link is
 * dead by the time it's read.
 *
 * Deliberately no reporter identity (the reporter is not the moderator's
 * business at triage time) and no report body beyond the optional note — the
 * reported CONTENT lives behind the link, so an inbox never becomes a copy of
 * material we may be about to take down. `to` is filled per-recipient by the
 * caller.
 */
/**
 * Escape text that came from a USER before it goes into email HTML. The
 * reporter writes the note; without this they choose markup that renders in an
 * admin's mail client (a spoofed "verified" badge, a link that isn't the one it
 * claims to be) — i.e. they get to phish the person triaging their report.
 * The other interpolations are closed-union / server-built values, but they run
 * through the same helper so nothing here depends on remembering which is which.
 */
function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function priorityReportEmail(report: {
  reason: ReportReason;
  targetKind: CommunityTargetKind;
  targetId: string;
  /** Absolute URL of the reported item, or null when its surface isn't built yet. */
  url: string | null;
  note: string | null;
}): Omit<EmailMessage, "to"> {
  const label = REPORT_REASON_LABELS[report.reason];
  const subject = `[Char · action within 24h] ${label} report on a ${report.targetKind}`;

  const text = [
    `A PRIORITY report was filed: ${label}.`,
    "",
    `Target: ${report.targetKind} · ${report.targetId}`,
    report.url ? `Review: ${report.url}` : "Review: (no public page for this target kind yet)",
    report.note ? `\nReporter note: ${report.note}` : "",
    "",
    "This category carries a 24-hour human-review SLA. On a confirmed underage hit:",
    "remove first, investigate second.",
  ].join("\n");

  const html = `
  <div style="font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #111;">
    <p style="font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #b91c1c; margin: 0 0 8px;">Priority report · 24h SLA</p>
    <h1 style="font-size: 20px; margin: 0 0 16px;">${label}</h1>
    <p style="font-size: 14px; line-height: 1.5; margin: 0 0 8px;">
      Target: <strong>${esc(report.targetKind)}</strong>
      <span style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; color: #555;">${esc(report.targetId)}</span>
    </p>
    ${
      report.note
        ? `<p style="font-size: 14px; line-height: 1.5; margin: 0 0 16px; padding: 10px 12px; background: #f4f4f5; border-radius: 6px;">Reporter note: ${esc(report.note)}</p>`
        : ""
    }
    ${
      report.url
        ? `<p style="margin: 16px 0 24px;">
      <a href="${esc(report.url)}" style="display: inline-block; background: #111; color: #fff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-size: 14px;">
        Review the content
      </a>
    </p>`
        : `<p style="font-size: 13px; color: #666; margin: 16px 0 24px;">No public page exists for this target kind yet — look it up by id.</p>`
    }
    <p style="font-size: 12px; line-height: 1.5; color: #666; margin: 0;">
      This category carries a 24-hour human-review SLA. On a confirmed underage hit: remove first, investigate second.
    </p>
  </div>`.trim();

  return { subject, html, text };
}

/**
 * Email-verification message, mirroring the reset template's plain inline-style
 * approach. Sent on signup (and on a failed unverified login) when
 * REQUIRE_EMAIL_VERIFICATION is enabled.
 */
export function verificationEmail(to: string, url: string): EmailMessage {
  const subject = "Verify your Char email";
  const discord = discordFooter();

  const text = [
    "Welcome to Char! Confirm this email address to activate your account.",
    "",
    "Verify here (link expires in 1 hour):",
    url,
    "",
    "If you didn't create a Char account, you can safely ignore this email.",
  ].join("\n") + discord.text;

  const html = `
  <div style="font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111;">
    <h1 style="font-size: 20px; margin: 0 0 16px;">Verify your email</h1>
    <p style="font-size: 14px; line-height: 1.5; margin: 0 0 20px;">
      Welcome to Char! Confirm this email address to activate your account.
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
      If you didn't create a Char account, you can safely ignore this email.
    </p>${discord.html}
  </div>`.trim();

  return { to, subject, html, text };
}
