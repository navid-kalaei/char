// Renders every transactional email template to one HTML file you can open, so
// "did the copy/markup come out right?" is answerable without sending anything.
// The CHAR_FAKE_EMAIL_LOG sink records only {to, subject} by design (a stray log
// must never become a copy of user content) — this is the other half: real
// bodies, from the same pure template functions, with obviously-fake arguments.
//
//   npm run email:preview        → /tmp/char-email-preview.html
//
// ponytail: fixed sample args, no CLI. Add flags when a template needs a real
// value (e.g. a live reset token) more than it needs to be readable.
import { writeFile } from "node:fs/promises";
import {
  deletionReceiptEmail,
  lowBalanceNoticeEmail,
  priorityReportEmail,
  resetPasswordEmail,
  topupReceiptEmail,
  twoFactorOtpEmail,
  verificationEmail,
  welcomeEmail,
  type EmailCharacter,
} from "@/lib/email/templates";

const TO = "you@example.com";
const LINK = "http://127.0.0.1:3000/reset-password?token=SAMPLE_TOKEN";
const WHO = { name: "Navid Kalaei", handle: "vossin" };
// A stand-in portrait so the tile renders without a published card on disk.
const PORTRAIT =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 56 56"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#3c83f6"/><stop offset="1" stop-color="#7c3aed"/></linearGradient></defs><rect width="56" height="56" fill="url(#g)"/></svg>'
  );
const published: EmailCharacter = {
  name: "Vossin",
  url: "http://127.0.0.1:3000/c/sample/vossin",
  avatarUrl: PORTRAIT,
};
const privateChar: EmailCharacter = { name: "Mara (private)", url: null, avatarUrl: null };

const samples = [
  resetPasswordEmail(TO, LINK, WHO),
  verificationEmail(TO, LINK.replace("reset-password", "verify-email"), WHO),
  welcomeEmail(TO, WHO, published),
  twoFactorOtpEmail(TO, "123456"),
  topupReceiptEmail(TO, 20, 23.47, "pi_sample_1234", WHO),
  lowBalanceNoticeEmail(TO, 0.42, "http://127.0.0.1:3000/settings/billing", WHO, published),
  lowBalanceNoticeEmail(TO, 0.42, "http://127.0.0.1:3000/settings/billing", { name: "Navid" }, privateChar),
  deletionReceiptEmail(TO, WHO, { retentionDays: 30, balanceUsd: 4.2, refundRequestedUsd: 3 }),
  { to: "admin@example.com", ...priorityReportEmail({
    reason: "underage",
    targetKind: "character",
    targetId: "abc123",
    url: "http://127.0.0.1:3000/c/abc123",
    note: "Sample note from the reporter.",
  }) },
];

// A light, inbox-grey page on purpose: the templates paint their OWN dark
// background, and this is where you'd see it if one didn't. The envelope strip
// (to/subject) and the plain-text toggle are preview chrome, not the email.
const out = `<!doctype html><meta charset="utf-8"><title>Char email preview</title>
<body style="margin:0;background:#e9ebef;font:14px system-ui;color:#333">
${samples
  .map(
    (m) => `<section style="max-width:640px;margin:32px auto;border:1px solid #d5d8de;border-radius:8px;overflow:hidden;background:#fff">
  <header style="padding:10px 16px;border-bottom:1px solid #e3e5ea;font-size:12px">
    <span style="opacity:.55">to</span> ${m.to} &nbsp;·&nbsp; <span style="opacity:.55">subject</span> <strong>${m.subject}</strong>
  </header>
  ${m.html}
  <details style="padding:10px 16px;border-top:1px solid #e3e5ea;font-size:12px">
    <summary style="cursor:pointer">plain-text part</summary>
    <pre style="white-space:pre-wrap;font-size:12px">${m.text.replace(/</g, "&lt;")}</pre>
  </details>
</section>`
  )
  .join("\n")}
</body>`;

const path = "/tmp/char-email-preview.html";
await writeFile(path, out);
console.log(`${samples.length} templates → ${path}`);
