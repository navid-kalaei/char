import { REFUND_HANDLING_DAYS } from "@/lib/billing/refund-policy";
import type { EmailMessage } from "@/lib/email/send";
import { resolveAppUrl } from "@/lib/billing/app-url";
import { publicAvatarApi } from "@/lib/api-urls";
import { IDEA_NEW_PATH, studioUrl } from "@/lib/app-urls";
import { characterUrl } from "@/lib/community/urls";
import {
  REPORT_REASON_LABELS,
  type ReportReason,
  type ReportTargetKind,
} from "@/lib/community/types";

/**
 * Dependency-free email templates in Char's own skin. Inline styles only (email
 * clients ignore <style>/external CSS), every mail paints its OWN background
 * (a dark-mode client repainting the body must never leave dark text on a dark
 * surface), and every HTML mail ships with a text/ fallback that reads fine if
 * the markup is stripped.
 *
 * The palette is the app's dark theme copied by token name, the same way
 * `og/[kind]/[id]/route.tsx` does it — a mail inherits no stylesheet, so
 * `globals.css` cannot reach here. Hex, not hsl(): Outlook (web and desktop)
 * drops a colour it can't parse, and on a dark card "dropped" means black on
 * black. Chat is dark-only; so is its mail.
 */
const BG = "#0e1016"; // --background  hsl(222 24% 7%)
const PANEL = "#14171f"; // --card  hsl(222 22% 10%)
const CHIP = "#212630"; // --chat-user-bg  hsl(222 18% 16%) — a lifted neutral
const BORDER = "#2a2f3c"; // --border, a touch lifted for mail
const FG = "#e8eaed"; // --foreground  hsl(220 14% 92%)
const MUTED = "#9ba0ab"; // --muted-foreground  hsl(220 9% 64%)
const BRAND = "#3c83f6"; // --primary  hsl(217 91% 60%)
const WARNING = "#f7aa45"; // --warning (also the dialogue amber)
const SUCCESS = "#59cf8a"; // --success — "money in"
const DANGER = "#e05252"; // --destructive
const DISCORD = "#7288da"; // --discord

const FONT = "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

/** The name pieces a mail may greet by. Both optional: a webhook path may only
 *  know the email. */
export type Greetable = { name?: string | null; handle?: string | null };

/**
 * A character a mail can show: the name, and — only when the character is
 * PUBLISHED — the public page and the portrait. `/api/public-avatars/<cardId>`
 * is the one avatar URL a mail client can fetch with no session (proxy-public,
 * cacheable); a private character's avatar is behind auth, so it gets no
 * portrait, and the mail says its name only. Built by `emailCharacter()` so the
 * "published ⇒ URLs" rule has one home.
 */
export type EmailCharacter = { name: string; url: string | null; avatarUrl: string | null };

export function emailCharacter(name: string, cardId: string, publicId: string | null): EmailCharacter {
  if (!publicId) return { name, url: null, avatarUrl: null };
  const base = resolveAppUrl();
  return {
    name,
    url: `${base}${characterUrl(publicId, name)}`,
    avatarUrl: `${base}${publicAvatarApi(cardId)}`,
  };
}

/**
 * How a mail addresses the reader: the claimed @handle first (it's the name they
 * chose for this place), else the account's first name, else nothing — never the
 * prompt resolver's lowercase "you", which is the right fallback in dialogue and
 * the wrong one in a greeting. Better Auth's `name` is whatever signup captured;
 * an address-shaped one is dropped rather than greeted.
 */
export function greetingName(who: Greetable | undefined): string | null {
  const handle = who?.handle?.trim();
  if (handle) return `@${handle}`;
  const first = who?.name?.trim().split(/\s+/)[0];
  if (!first || first.includes("@")) return null;
  return first;
}

/**
 * Escape text that came from a USER before it goes into email HTML — a
 * reporter's note, a character's name. Without this they choose markup that
 * renders in someone's mail client (a spoofed "verified" badge, a link that
 * isn't the one it claims to be). The closed-union / server-built values run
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

/**
 * The frame every mail sits in: the app's dark page, one card, the blue mark +
 * wordmark with a tracked-caps eyebrow naming the lane on the same row
 * (ACCOUNT · WALLET · …), and the footer line the app shows on every page.
 * `preheader` is the inbox preview text — hidden in the body, padded with
 * zero-width joiners so Gmail doesn't append the first paragraph after it.
 * Declared once — the six templates used to each carry their own wrapper,
 * which is how they drifted to six max-widths and zero brand.
 */
function frame(preheader: string, eyebrow: string, eyebrowColor: string, body: string): string {
  const termsUrl = `${resolveAppUrl()}/terms`;
  return `
  <div style="background: ${BG}; padding: 32px 16px; font-family: ${FONT}; color: ${FG};">
    <div style="display: none; font-size: 1px; line-height: 1px; max-height: 0; max-width: 0; opacity: 0; overflow: hidden; mso-hide: all; color: ${BG};">${esc(preheader)}${"&nbsp;&zwnj;".repeat(40)}</div>
    <div style="max-width: 480px; margin: 0 auto; background: ${PANEL}; border: 1px solid ${BORDER}; border-radius: 16px; padding: 28px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 0 0 22px;"><tr>
        <td style="vertical-align: middle;">
          <span style="display: inline-block; vertical-align: middle; width: 32px; height: 32px; line-height: 32px; text-align: center; border-radius: 10px; background: ${BRAND}; color: #fff; font-size: 18px; font-weight: 700;">C</span>
          <span style="display: inline-block; vertical-align: middle; margin-left: 10px; font-size: 18px; font-weight: 600; letter-spacing: -0.01em; color: ${FG};">Char</span>
        </td>
        <td align="right" style="vertical-align: middle; font-size: 11px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: ${eyebrowColor}; white-space: nowrap;">${eyebrow}</td>
      </tr></table>
      ${body}
    </div>
    <p style="max-width: 480px; margin: 20px auto 0; text-align: center; font-size: 12px; line-height: 1.6; color: ${MUTED};">
      <span style="font-weight: 600;">18+</span> · AI-generated fiction ·
      <a href="${termsUrl}" style="color: ${MUTED}; text-decoration: underline;">Terms</a> · © 2026 Char
    </p>
  </div>`.trim();
}

/** The text/ part's twin of the frame footer. */
function textFooter(): string {
  return `\n\n—\n18+ · AI-generated fiction · Terms: ${resolveAppUrl()}/terms · © 2026 Char`;
}

const h1 = (t: string) =>
  `<h1 style="font-size: 22px; font-weight: 600; letter-spacing: -0.01em; line-height: 1.25; color: ${FG}; margin: 0 0 14px;">${t}</h1>`;
const p = (t: string, last = false) =>
  `<p style="font-size: 15px; line-height: 1.55; color: ${FG}; margin: 0 0 ${last ? 0 : 18}px;">${t}</p>`;
const fine = (t: string, last = false) =>
  `<p style="font-size: 12px; line-height: 1.55; color: ${MUTED}; margin: 0 0 ${last ? 0 : 10}px;">${t}</p>`;
const button = (href: string, label: string) =>
  `<p style="margin: 0 0 24px;">
        <a href="${href}" style="display: inline-block; background: ${BRAND}; color: #fff; text-decoration: none; padding: 12px 22px; border-radius: 10px; font-size: 14px; font-weight: 600;">${label}</a>
      </p>`;
/** The "button didn't work" fallback for a TOKEN link: the raw URL, wrapped so
 *  it can't overflow the card. A plain page link doesn't need this — see the
 *  low-balance mail. */
const rawLink = (href: string) =>
  fine("If the button doesn't work, paste this into your browser:") +
  `<p style="font-size: 12px; line-height: 1.55; color: ${MUTED}; word-break: break-all; margin: 0 0 22px; font-family: ${MONO};">${href}</p>`;
/** A hairline between the message and its fine print. */
const rule = `<div style="border-top: 1px solid ${BORDER}; margin: 0 0 18px;"></div>`;

/**
 * A character tile: portrait (when public), name, an optional line under it,
 * and the public page as the link when there is one. Layout is a table so the
 * portrait and the text sit side by side in every client.
 */
function characterTile(c: EmailCharacter, caption: string): string {
  const name = esc(c.name);
  const title = c.url
    ? `<a href="${esc(c.url)}" style="color: ${FG}; text-decoration: none; font-weight: 600;">${name}</a>`
    : `<span style="color: ${FG}; font-weight: 600;">${name}</span>`;
  const portrait = c.avatarUrl
    ? `<td width="56" style="vertical-align: middle; padding-right: 14px;"><img src="${esc(c.avatarUrl)}" width="56" height="56" alt="" style="display: block; width: 56px; height: 56px; border-radius: 12px; object-fit: cover; background: ${BORDER};"></td>`
    : "";
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width: 100%; background: ${CHIP}; border: 1px solid ${BORDER}; border-radius: 12px; margin: 0 0 20px;"><tr>
        ${portrait}
        <td style="vertical-align: middle; padding: 12px 14px 12px ${c.avatarUrl ? "0" : "14px"};">
          <p style="font-size: 15px; line-height: 1.3; margin: 0 0 3px;">${title}</p>
          <p style="font-size: 12px; line-height: 1.4; color: ${MUTED}; margin: 0;">${caption}</p>
        </td>
      </tr></table>`.replace(
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width: 100%;`,
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width: 100%; ${c.avatarUrl ? "padding-left: 12px;" : ""}`
  );
}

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
      <div style="margin-top: 24px; padding-top: 18px; border-top: 1px solid ${BORDER};">
        <p style="font-size: 13px; line-height: 1.55; color: ${MUTED}; margin: 0;">
          Once you're in, <a href="${url}" style="color: ${DISCORD}; text-decoration: none; font-weight: 600;">join the Char community on Discord</a> — new character drops land there first.
        </p>
      </div>`;

  return { text, html };
}

export function resetPasswordEmail(to: string, url: string, who?: Greetable): EmailMessage {
  const subject = "Reset your Char password";
  const name = greetingName(who);
  const hopefully = name ? `hopefully you, ${name}` : "hopefully you";

  const text =
    [
      `Someone — ${hopefully} — asked to reset the password on your Char account.`,
      "",
      "Pick a new one here (the link is good for the next hour):",
      url,
      "",
      "Didn't ask for this? Ignore it and your password stays exactly as it is.",
    ].join("\n") + textFooter();

  const html = frame(
    "Good for the next hour. Didn't ask? Ignore it and nothing changes.",
    "Account",
    MUTED,
    h1("Pick a new password") +
      p(
        `Someone — ${esc(hopefully)} — asked to reset the password on your Char account. The link below is good for the next hour.`
      ) +
      button(url, "Reset password") +
      rawLink(url) +
      rule +
      fine("Didn't ask for this? Ignore it and your password stays exactly as it is.", true)
  );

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
  ref: string,
  who?: Greetable
): EmailMessage {
  const subject = `Your Char top-up of ${usd(amountUsd)}`;
  const name = greetingName(who);
  const landed = name
    ? `${usd(amountUsd)} just landed in your Char balance, ${name}.`
    : `${usd(amountUsd)} just landed in your Char balance.`;

  const text =
    [
      landed,
      "",
      `New balance: ${usd(balanceUsd)}`,
      `Reference: ${ref}`,
      "",
      "Credit is spent as you chat — metered per token, so it goes exactly as far as you take it.",
      "",
      "Changed your mind, or something looks off? Reply to this email and we'll refund purchased credit to your original payment method.",
    ].join("\n") + textFooter();

  const html = frame(
    `${usd(amountUsd)} added · new balance ${usd(balanceUsd)}`,
    "Wallet",
    SUCCESS,
    h1("Funds added") +
      p(
        `<strong style="color: ${SUCCESS};">${usd(amountUsd)}</strong> just landed in your Char balance${name ? `, ${esc(name)}` : ""}.`
      ) +
      `<div style="background: ${CHIP}; border: 1px solid ${BORDER}; border-radius: 12px; padding: 14px 16px; margin: 0 0 20px;">
        <p style="font-size: 12px; letter-spacing: 0.06em; text-transform: uppercase; color: ${MUTED}; margin: 0 0 4px;">New balance</p>
        <p style="font-size: 26px; font-weight: 600; letter-spacing: -0.01em; color: ${FG}; margin: 0 0 8px;">${usd(balanceUsd)}</p>
        <p style="font-size: 12px; color: ${MUTED}; margin: 0; font-family: ${MONO};">ref ${esc(ref)}</p>
      </div>` +
      fine(
        "Credit is spent as you chat — metered per token, so it goes exactly as far as you take it."
      ) +
      rule +
      fine(
        "Changed your mind, or something looks off? Reply to this email and we'll refund purchased credit to your original payment method.",
        true
      )
  );

  return { to, subject, html, text };
}

/**
 * Low-balance notice, sent (debounced) when a debit drops the wallet below the
 * configured threshold. `balanceUsd` is the current balance; `topupUrl` deep-
 * links to the funding page. `scene` is the character whose turn tripped it —
 * the mail's reason to exist is that a conversation is about to stall, so it
 * names who with.
 */
export function lowBalanceNoticeEmail(
  to: string,
  balanceUsd: number,
  topupUrl: string,
  who?: Greetable,
  scene?: EmailCharacter | null
): EmailMessage {
  const subject = "Your Char balance is running low";
  const name = greetingName(who);
  const opener = scene
    ? `You're mid-scene with ${scene.name}${name ? `, ${name}` : ""}.`
    : name
      ? `${name}, your balance is running low.`
      : null;

  const text =
    [
      ...(opener ? [opener, ""] : []),
      `Your Char balance is down to ${usd(balanceUsd)} — enough for a few more lines, not a whole scene.`,
      "",
      "Top up to keep the conversation going:",
      topupUrl,
    ].join("\n") + textFooter();

  const html = frame(
    `${usd(balanceUsd)} left — top up to keep the scene going.`,
    "Wallet",
    WARNING,
    h1(scene ? "Don't leave them hanging" : "Running low") +
      (scene ? characterTile(scene, "You're mid-scene. This is who's waiting.") : "") +
      p(
        `Your balance is down to <strong style="color: ${WARNING};">${usd(balanceUsd)}</strong> — enough for a few more lines, not a whole scene. Top up to keep the conversation going${name ? `, ${esc(name)}` : ""}.`
      ) +
      button(topupUrl, "Add funds") +
      fine(
        `Or open <a href="${esc(topupUrl)}" style="color: ${MUTED}; text-decoration: underline;">Billing</a> in the app.`,
        true
      )
  );

  return { to, subject, html, text };
}

/**
 * Two-factor email code. Sent when a user with 2FA enabled chooses "email me a
 * code" on the /two-factor challenge page (the fallback to their authenticator
 * app). Purely transactional — no Discord footer, no greeting — and deliberately
 * spare so it reads as a security message, not marketing. The code is
 * short-lived (minutes; see otpOptions.period in auth.ts). Never include a
 * link: a 2FA code mailed with a one-click action is a phishing foot-gun. The
 * code stays out of the subject and preheader too — a lock-screen preview
 * would show it to whoever is holding the phone.
 */
export function twoFactorOtpEmail(to: string, code: string): EmailMessage {
  const subject = "Your Char verification code";

  const text =
    [
      "Your Char sign-in code is:",
      "",
      code,
      "",
      "Type it on the verification screen to finish signing in. It's good for a few minutes.",
      "",
      "Didn't try to sign in? Someone may have your password — change it as soon as you can.",
    ].join("\n") + textFooter();

  const html = frame(
    "Your code is inside. It's good for a few minutes.",
    "Security",
    MUTED,
    h1("Your sign-in code") +
      p("Type this on the verification screen to finish signing in.") +
      `<p style="margin: 0 0 12px;">
        <span style="display: inline-block; font-size: 32px; font-weight: 700; letter-spacing: 8px; font-family: ${MONO}; color: ${FG}; background: ${CHIP}; border: 1px solid ${BORDER}; padding: 14px 20px 14px 28px; border-radius: 12px;">${esc(code)}</span>
      </p>` +
      fine("Good for a few minutes.") +
      `<p style="font-size: 12px; line-height: 1.55; color: ${MUTED}; margin: 8px 0 0; padding: 12px 14px; border-left: 3px solid ${WARNING}; background: ${CHIP}; border-radius: 0 10px 10px 0;">
        Didn't try to sign in? Someone may have your password — change it as soon as you can.
      </p>`
  );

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
 * caller. Admin-facing, so the voice stays clinical — the skin is Char's, the
 * words are the SLA's.
 */
export function priorityReportEmail(report: {
  reason: ReportReason;
  targetKind: ReportTargetKind;
  targetId: string;
  /** Absolute URL of the reported item, or null when its surface isn't built yet. */
  url: string | null;
  note: string | null;
}): Omit<EmailMessage, "to"> {
  const label = REPORT_REASON_LABELS[report.reason];
  const subject = `[Char · action within 24h] ${label} report on a ${report.targetKind}`;

  const text =
    [
      `A PRIORITY report was filed: ${label}.`,
      "",
      `Target: ${report.targetKind} · ${report.targetId}`,
      report.url ? `Review: ${report.url}` : "Review: (no public page for this target kind yet)",
      report.note ? `\nReporter note: ${report.note}` : "",
      "",
      "This category carries a 24-hour human-review SLA. On a confirmed underage hit:",
      "remove first, investigate second.",
    ].join("\n") + textFooter();

  const html = frame(
    `24h SLA · ${label} on a ${report.targetKind}`,
    "Priority report · 24h SLA",
    DANGER,
    h1(esc(label)) +
      p(
        `Target: <strong>${esc(report.targetKind)}</strong>
        <span style="font-family: ${MONO}; font-size: 13px; color: ${MUTED};">${esc(report.targetId)}</span>`
      ) +
      (report.note
        ? `<p style="font-size: 14px; line-height: 1.55; color: ${FG}; margin: 0 0 20px; padding: 12px 14px; background: ${CHIP}; border: 1px solid ${BORDER}; border-radius: 10px;"><span style="color: ${MUTED};">Reporter note:</span> ${esc(report.note)}</p>`
        : "") +
      (report.url
        ? button(esc(report.url), "Review the content")
        : fine("No public page exists for this target kind yet — look it up by id.")) +
      rule +
      fine(
        "This category carries a 24-hour human-review SLA. On a confirmed underage hit: remove first, investigate second.",
        true
      )
  );

  return { subject, html, text };
}

/**
 * The admin notice for a CSAM upload-screen match (L19). Carries everything the
 * CyberTipline form asks for that we hold — WHO (id, email, handle, name,
 * signup), WHERE FROM (the upload's IP + user agent), WHEN, WHICH DOOR — and
 * the ids to find the sealed evidence. Deliberately NEVER the image, a link to
 * it, or a thumbnail: the material must not travel by email
 * (moderation-runbook.md §3).
 */
export function csamMatchEmail(m: {
  quarantineId: string;
  reportId: string;
  matchedAt: string;
  uploader: { id: string; email: string | null; name: string | null; handle: string | null; signedUpAt: string | null };
  ip: string | null;
  userAgent: string | null;
  route: string;
  filename: string | null;
  sourceUrl: string | null;
  originalSha256: string;
  originalMd5: string;
  providerRef: string | null;
  holdUntil: string | null;
}): Omit<EmailMessage, "to"> {
  const subject = "[Char · action within 24h] CSAM hash match on an upload";
  const rows: Array<[string, string]> = [
    ["Matched at (UTC)", m.matchedAt],
    ["Uploader id", m.uploader.id],
    ["Uploader email", m.uploader.email ?? "(unknown)"],
    ["Uploader handle", m.uploader.handle ?? "(none)"],
    ["Uploader name", m.uploader.name ?? "(none)"],
    ["Signed up (UTC)", m.uploader.signedUpAt ?? "(unknown)"],
    ["Upload IP", m.ip ?? "(not determinable)"],
    ["User agent", m.userAgent ?? "(none)"],
    ["Upload door", m.route],
    ["Original filename", m.filename ?? "(none)"],
    ...(m.sourceUrl ? ([["Fetched from URL", m.sourceUrl]] as Array<[string, string]>) : []),
    ["Original SHA-256", m.originalSha256],
    ["Original MD5", m.originalMd5],
    ["Provider reference", m.providerRef ?? "(none)"],
    ["Quarantine row", m.quarantineId],
    ["Report row", m.reportId],
    ["Legal hold until (UTC)", m.holdUntil ?? "NOT PLACED — place one now"],
  ];
  const steps =
    "The upload was refused and never stored or served. The original file is sealed in upload_quarantine. " +
    "Next: review, file the CyberTipline report, record its number — moderation-runbook.md §3. " +
    "The image is deliberately not attached or linked.";

  const text =
    ["A CSAM hash match was quarantined.", "", ...rows.map(([k, v]) => `${k}: ${v}`), "", steps].join("\n") +
    textFooter();

  const html = frame(
    "CSAM hash match · 24h SLA",
    "Priority · 24h SLA",
    DANGER,
    h1("CSAM hash match on an upload") +
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width: 100%; margin: 0 0 20px; font-size: 13px; line-height: 1.5;">${rows
        .map(
          ([k, v]) =>
            `<tr><td style="color: ${MUTED}; padding: 3px 12px 3px 0; vertical-align: top; white-space: nowrap;">${esc(k)}</td><td style="color: ${FG}; padding: 3px 0; font-family: ${MONO}; word-break: break-all;">${esc(v)}</td></tr>`,
        )
        .join("")}</table>` +
      rule +
      fine(esc(steps), true),
  );
  return { subject, html, text };
}

/**
 * Email-verification message. Sent on signup (and on a failed unverified login);
 * it is a hard gate only when REQUIRE_EMAIL_VERIFICATION is on, so the copy
 * claims nothing about the account "going live" — it asks for one tap and says
 * why the address matters. Single-purpose on purpose: the welcome (with the
 * spotlight and the Discord nudge) is `welcomeEmail`, sent once onboarding is
 * done — Discord signups never receive this mail at all, and a "welcome + please
 * verify" hybrid dilutes the one click this mail exists for.
 */
export function verificationEmail(to: string, url: string, who?: Greetable): EmailMessage {
  const subject = "Confirm your email";
  const name = greetingName(who);

  const text =
    [
      `${name ? `${name}, c` : "C"}onfirm this address so we know it's yours — password resets and sign-in codes go here.`,
      "",
      "Confirm here (the link is good for the next hour):",
      url,
      "",
      "Didn't create a Char account? Ignore this — nothing happens without the tap.",
    ].join("\n") + textFooter();

  const html = frame(
    "One tap, so we know this address is yours.",
    "Account",
    MUTED,
    h1("Confirm your email") +
      p(
        `${name ? `${esc(name)}, c` : "C"}onfirm this address so we know it's yours — password resets and sign-in codes go here. The link is good for the next hour.`
      ) +
      button(url, "Confirm email") +
      rawLink(url) +
      rule +
      fine("Didn't create a Char account? Ignore this — nothing happens without the tap.", true)
  );

  return { to, subject, html, text };
}

/**
 * The deletion receipt — sent from Better Auth's `afterDelete` hook, once the
 * auth rows are gone. A receipt, not a confirmation (deletion is already
 * password-gated) and not a farewell pitch: no button, no Discord, eyebrow in
 * muted rather than red because it was their choice. It says what is TRUE,
 * dated from `account-erasure.ts` — published content is off the site now,
 * private content is erased after `retentionDays`, billing records stay — and
 * it never promises a restore, because there is no undelete: the auth rows are
 * gone and a re-signup is a new account. What it can promise is that for the
 * window the content still exists, so a hijacked deletion can be looked into.
 * `refundRequestedUsd` > 0 confirms the request made in the delete dialog,
 * `balanceUsd` > 0 says how to ask; zero says nothing about money at all.
 */
export function deletionReceiptEmail(
  to: string,
  who: Greetable,
  facts: { retentionDays: number; balanceUsd: number; refundRequestedUsd: number }
): EmailMessage {
  const subject = "Your Char account has been deleted";
  const name = greetingName(who);
  const days = `${facts.retentionDays} days`;
  // Three-way, matching what the delete dialog said: a ticked refund box
  // states the figure and that a person handles it; money left without a
  // request says how to ask; zero says nothing about money at all.
  const refund =
    facts.refundRequestedUsd > 0
      ? `You asked us to refund ${usd(facts.refundRequestedUsd)} to your original payment method. A person handles refunds — expect it within ${REFUND_HANDLING_DAYS}.`
      : facts.balanceUsd > 0
        ? `Your remaining balance was ${usd(facts.balanceUsd)}. Purchased credit can be refunded to your original payment method — reply to this email.`
        : null;

  const text =
    [
      `Your account is gone${name ? `, ${name}` : ""}.`,
      "",
      "You deleted your Char account just now. Sign-in is off, and this address is free to sign up again — as a new account; nothing carries over.",
      "",
      "What happens now:",
      "· Anything you published is off the site as of now.",
      `· Your private chats, characters and images are erased after ${days}.`,
      "· Billing records are kept, as financial records.",
      ...(refund ? ["", refund] : []),
      "",
      `Wasn't you? Reply to this email right away. For ${days} the content still exists, so we can look into it.`,
    ].join("\n") + textFooter();

  const row = (t: string) =>
    `<tr><td style="padding: 6px 0; font-size: 14px; line-height: 1.5; color: ${FG}; border-top: 1px solid ${BORDER};">${t}</td></tr>`;

  const html = frame(
    "Sign-in is off. Here's what happens to your data.",
    "Account",
    MUTED,
    h1(`Your account is gone${name ? `, ${esc(name)}` : ""}.`) +
      p(
        "You deleted your Char account just now. Sign-in is off, and this address is free to sign up again — as a new account; nothing carries over."
      ) +
      `<p style="font-size: 12px; letter-spacing: 0.06em; text-transform: uppercase; color: ${MUTED}; margin: 0 0 4px;">What happens now</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 0 0 20px;">
        ${row("Anything you published is <strong>off the site as of now</strong>.")}
        ${row(`Your private chats, characters and images are <strong>erased after ${days}</strong>.`)}
        ${row("Billing records are kept, as financial records.")}
      </table>` +
      (refund
        ? `<div style="background: ${CHIP}; border: 1px solid ${BORDER}; border-radius: 12px; padding: 12px 14px; margin: 0 0 18px;">
        <p style="font-size: 13px; line-height: 1.5; color: ${FG}; margin: 0;">${
          facts.refundRequestedUsd > 0
            ? `You asked us to refund <strong style="color: ${SUCCESS};">${usd(facts.refundRequestedUsd)}</strong> to your original payment method. A person handles refunds — expect it within ${REFUND_HANDLING_DAYS}.`
            : `Your remaining balance was <strong style="color: ${SUCCESS};">${usd(facts.balanceUsd)}</strong>. Purchased credit can be refunded to your original payment method — reply to this email.`
        }</p>
      </div>`
        : "") +
      `<p style="font-size: 13px; line-height: 1.55; color: ${FG}; margin: 0; padding: 12px 14px; border-left: 3px solid ${WARNING}; background: ${CHIP}; border-radius: 0 10px 10px 0;">
        <strong>Wasn't you?</strong> Reply to this email right away. For ${days} the content still exists, so we can look into it.
      </p>`
  );

  return { to, subject, html, text };
}

/**
 * The welcome — sent ONCE, the moment onboarding completes (18+ confirmed,
 * @handle claimed), which is when the account is real on both signup rails
 * and in both verification modes. It's the relationship mail, so it does the
 * three things a welcome is for: what you can do here (three doors, one
 * primary), what it costs (prepaid, no subscription — the first fear on an
 * adult platform is surprise billing), and who to talk to (reply, or Discord —
 * the "high-trust moment" the Discord footer was written for). It also says
 * it's the only one: no series, no drip.
 */
export function welcomeEmail(
  to: string,
  who: Greetable,
  spotlight: EmailCharacter | null
): EmailMessage {
  const subject = "Welcome to Char — you're in";
  const discord = discordFooter();
  const name = greetingName(who);
  const base = resolveAppUrl();
  const discoverUrl = `${base}/`;
  const createUrl = `${base}${IDEA_NEW_PATH}`;
  const studio = `${base}${studioUrl()}`;
  const startUrl = spotlight?.url ?? discoverUrl;

  const text =
    [
      `You're in${name ? `, ${name}` : ""}.`,
      "",
      "Your account is set — 18+ confirmed, handle claimed, nothing left to fill in. From here it's just conversations.",
      "",
      ...(spotlight ? [`Today's spotlight — a good first conversation: ${spotlight.name}`, startUrl, ""] : []),
      `Discover — browse every public character: ${discoverUrl}`,
      `Create — one sentence in, a cast of characters out: ${createUrl}`,
      `Studio — turn any character into images: ${studio}`,
      "",
      "How it works: prepaid credit, no subscription. You're metered per token as you chat and can top up any time. Something off? Reply to this email — purchased credit refunds to your original payment method.",
      "",
      "This is the one welcome you'll get. No series, no drip — the next mail from us is one you asked for.",
    ].join("\n") +
    discord.text +
    textFooter();

  const door = (href: string, title: string, blurb: string) =>
    `<tr>
        <td style="padding: 10px 0; border-top: 1px solid ${BORDER};">
          <a href="${href}" style="color: ${FG}; text-decoration: none; font-weight: 600; font-size: 15px;">${title} →</a>
          <p style="font-size: 13px; line-height: 1.45; color: ${MUTED}; margin: 2px 0 0;">${blurb}</p>
        </td>
      </tr>`;

  const html = frame(
    "Your account is set. Here's where to start.",
    "Welcome",
    BRAND,
    h1(`You're in${name ? `, ${esc(name)}` : ""}.`) +
      p(
        "Your account is set — 18+ confirmed, handle claimed, nothing left to fill in. From here it's just conversations."
      ) +
      (spotlight ? characterTile(spotlight, "Today's spotlight — a good first conversation.") : "") +
      button(startUrl, "Start chatting") +
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 0 0 22px;">
        ${door(discoverUrl, "Discover", "Browse every public character — new ones land daily.")}
        ${door(createUrl, "Create", "One sentence in, a cast of characters out. Pick the one that's yours.")}
        ${door(studio, "Studio", "Turn any character into images, in the same conversation.")}
      </table>` +
      `<div style="background: ${CHIP}; border: 1px solid ${BORDER}; border-radius: 12px; padding: 12px 14px; margin: 0 0 18px;">
        <p style="font-size: 12px; letter-spacing: 0.06em; text-transform: uppercase; color: ${SUCCESS}; margin: 0 0 4px;">How it works</p>
        <p style="font-size: 13px; line-height: 1.5; color: ${FG}; margin: 0;">Prepaid credit, no subscription. You're metered per token as you chat and can top up any time. Something off? Reply to this email — purchased credit refunds to your original payment method.</p>
      </div>` +
      fine(
        "This is the one welcome you'll get. No series, no drip — the next mail from us is one you asked for.",
        true
      ) +
      discord.html
  );

  return { to, subject, html, text };
}

/** The warning box both private-chat security mails end on. */
const warnBox = (t: string) =>
  `<p style="font-size: 13px; line-height: 1.55; color: ${FG}; margin: 0; padding: 12px 14px; border-left: 3px solid ${WARNING}; background: ${CHIP}; border-radius: 0 10px 10px 0;">${t}</p>`;

/**
 * Sent once, the moment a user enrols in private chats (they set a passphrase
 * and were shown a recovery key). A security receipt — not user-switchable —
 * and the one place that repeats, in writing, what the enrolment screen said:
 * Char cannot recover the passphrase. It names the event and nothing else: no
 * chat, no character, no text (private-encrypted-chats.md §11.4).
 */
export function privateChatsEnabledEmail(to: string, who?: Greetable): EmailMessage {
  const subject = "Private chats are on for your Char account";
  const name = greetingName(who);
  const noRecovery =
    "Char can't recover your passphrase or your recovery key. We never receive either, so if you lose both, your private chats can't be opened again — by you or by us.";
  const notYou = "Didn't set this up? Someone may be signed in as you. Change your password now and reply to this email.";

  const text =
    [
      `Private chats are on${name ? `, ${name}` : ""}.`,
      "",
      "You just set a private-chat passphrase on your Char account. Private chats are encrypted in your browser before they're stored, and only your passphrase or your recovery key can open them.",
      "",
      noRecovery,
      "",
      "Keep your recovery key somewhere safe and offline.",
      "",
      notYou,
    ].join("\n") + textFooter();

  const html = frame(
    "Char can't recover your passphrase. Keep your recovery key safe.",
    "Security",
    MUTED,
    h1(`Private chats are on${name ? `, ${esc(name)}` : ""}.`) +
      p(
        "You just set a private-chat passphrase on your Char account. Private chats are encrypted in your browser before they're stored, and only your passphrase or your recovery key can open them."
      ) +
      p(`<strong>${noRecovery}</strong>`) +
      p("Keep your recovery key somewhere safe and offline.") +
      rule +
      warnBox(notYou)
  );

  return { to, subject, html, text };
}

/** Sent after a private-chat passphrase change (a re-wrap). Same rules as
 *  {@link privateChatsEnabledEmail}: a security receipt, the event only. */
export function privateChatPassphraseChangedEmail(to: string, who?: Greetable): EmailMessage {
  const subject = "Your Char private-chat passphrase was changed";
  const name = greetingName(who);
  const notYou =
    "Didn't change it? Someone may be signed in as you and know your old passphrase. Change your password and your passphrase now, and reply to this email.";

  const text =
    [
      `Your private-chat passphrase was changed${name ? `, ${name}` : ""}.`,
      "",
      "Your private chats now open with the new passphrase. Your recovery key still works unless you made a new one.",
      "",
      "Char still can't recover a lost passphrase.",
      "",
      notYou,
    ].join("\n") + textFooter();

  const html = frame(
    "Your private chats now open with the new passphrase.",
    "Security",
    MUTED,
    h1("Private-chat passphrase changed") +
      p(
        "Your private chats now open with the new passphrase. Your recovery key still works unless you made a new one."
      ) +
      fine("Char still can't recover a lost passphrase.") +
      rule +
      warnBox(notYou)
  );

  return { to, subject, html, text };
}

// ── Paid character unlock — the receipt ─────────────────────────────────────
// The durable confirmation of a wallet-funded purchase (Stripe sends none: it
// only ever saw a credit top-up). Restates what was bought, the price, the date
// and the consent given at the dialog.

export type CharacterUnlockEmailData = {
  characterName: string;
  priceUsd: number;
  /** Purchase date, already formatted. */
  date: string;
  characterUrl: string;
};

export function characterUnlockEmail(to: string, d: CharacterUnlockEmailData, who?: Greetable): EmailMessage {
  const subject = `Receipt: you unlocked ${d.characterName} on Char`;
  const body = [
    `You unlocked ${d.characterName} on ${d.date} for ${usd(d.priceUsd)}, taken from your paid balance.`,
    "It is yours to chat with on Char, every version, with no further unlock charge. Messages still cost credits as usual.",
    "You asked for immediate access and acknowledged that this ends your 14-day right of withdrawal. An unlock is a personal licence to use the character on Char, not a sale; this email is your record of both.",
  ];
  const name = greetingName(who);
  const text = [...(name ? [`${name},`, ""] : []), ...body.flatMap((l) => [l, ""]), d.characterUrl].join("\n") + textFooter();
  const html = frame(
    body[0] ?? subject,
    "Receipt",
    SUCCESS,
    h1("Character unlocked") + body.map((l) => p(esc(l))).join("") + button(d.characterUrl, `Open ${d.characterName}`),
  );
  return { to, subject, html, text };
}

// ── Privacy Pass (private-encrypted-chats.md §11.4) ─────────────────────────
// Event + money + dates ONLY: no chat text, no character name, no title, no
// count of chats. Receipts/ending notices always send; reminders are switchable.

export type PassEmailKind =
  | "activated"
  | "renewed"
  | "renewal_warning"
  | "grace_started"
  | "grace_ending"
  | "lapsed"
  | "cancelled"
  | "ended_clawback";

export type PassEmailData = {
  priceUsd?: number;
  /** Date the period (or grace) ends, already formatted. */
  date?: string;
  days?: number;
  billingUrl: string;
};

export function privacyPassEmail(
  kind: PassEmailKind,
  to: string,
  d: PassEmailData,
  who?: Greetable
): EmailMessage {
  const price = d.priceUsd != null ? usd(d.priceUsd) : "";
  const date = d.date ?? "";
  const n = d.days ?? 0;
  const dayWord = `${n} day${n === 1 ? "" : "s"}`;
  const copy: Record<PassEmailKind, { subject: string; eyebrow: string; color: string; head: string; body: string[]; cta?: string }> = {
    activated: {
      subject: "Your Char Privacy Pass is active",
      eyebrow: "Receipt",
      color: SUCCESS,
      head: "Privacy Pass active",
      body: [
        `We took ${price} from your paid balance. Your pass runs until ${date}.`,
        "You agreed to the Privacy Pass terms when you bought it; this email is your record of that.",
      ],
    },
    renewed: {
      subject: "Your Char Privacy Pass renewed",
      eyebrow: "Receipt",
      color: SUCCESS,
      head: "Privacy Pass renewed",
      body: [`We took ${price} from your paid balance. Your pass now runs until ${date}.`],
    },
    renewal_warning: {
      subject: "Your balance won't cover your Privacy Pass renewal",
      eyebrow: "Heads up",
      color: WARNING,
      head: "Renewal coming up",
      body: [
        `Your Privacy Pass renews on ${date} for ${price}, and your paid balance won't cover it.`,
        "Add funds to keep creating and continuing private chats.",
      ],
      cta: "Add funds",
    },
    grace_started: {
      subject: "Your Privacy Pass renewal didn't go through",
      eyebrow: "Action needed",
      color: WARNING,
      head: "Renewal didn't go through",
      body: [
        `Your paid balance didn't cover the ${price} renewal. You have ${dayWord} of grace (until ${date}); everything keeps working meanwhile.`,
        "Add funds and it renews at once.",
      ],
      cta: "Add funds",
    },
    grace_ending: {
      subject: "Your Privacy Pass grace ends tomorrow",
      eyebrow: "Action needed",
      color: WARNING,
      head: "Grace ends tomorrow",
      body: [
        `Your grace period ends on ${date}. Add funds before then to keep creating and continuing private chats.`,
      ],
      cta: "Add funds",
    },
    lapsed: {
      subject: "Your Privacy Pass has ended",
      eyebrow: "Notice",
      color: MUTED,
      head: "Privacy Pass ended",
      body: [
        "Your private chats are now read-only. Nothing was deleted, and you can still open and export them.",
        "Renew any time to create and continue private chats again.",
      ],
      cta: "Renew",
    },
    cancelled: {
      subject: "Your Privacy Pass won't renew",
      eyebrow: "Notice",
      color: MUTED,
      head: "Auto-renew is off",
      body: [`Your pass keeps working until ${date}, then private chats become read-only. We won't charge you again.`],
    },
    ended_clawback: {
      subject: "Your Privacy Pass ended after a payment was reversed",
      eyebrow: "Notice",
      color: DANGER,
      head: "Privacy Pass ended",
      body: [
        "A payment on your account was refunded or disputed, which took back the paid balance behind your pass, so it ended immediately.",
        "Your private chats are read-only, not deleted. Add funds to renew.",
      ],
      cta: "Billing",
    },
  };
  const c = copy[kind];
  const name = greetingName(who);
  const text =
    [...(name ? [`${name},`, ""] : []), ...c.body.flatMap((l) => [l, ""]), ...(c.cta ? [d.billingUrl] : [])].join("\n") +
    textFooter();
  const html = frame(
    c.body[0] ?? c.head,
    c.eyebrow,
    c.color,
    h1(c.head) + c.body.map((l, i) => p(esc(l), !c.cta && i === c.body.length - 1)).join("") + (c.cta ? button(d.billingUrl, c.cta) : "")
  );
  return { to, subject: c.subject, html, text };
}
