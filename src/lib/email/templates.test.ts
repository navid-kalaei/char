import { describe, expect, it } from "vitest";
import {
  deletionReceiptEmail,
  emailCharacter,
  greetingName,
  lowBalanceNoticeEmail,
  priorityReportEmail,
  resetPasswordEmail,
  topupReceiptEmail,
  twoFactorOtpEmail,
  verificationEmail,
  welcomeEmail,
} from "@/lib/email/templates";

/**
 * The invariants the branded templates introduced, pinned so the next copy
 * edit can't silently undo them: every mail paints its own background in hex
 * (dark-mode clients + Outlook), the 2FA mail carries no link and keeps the
 * code out of the inbox preview, user-authored text is escaped, and the
 * "published ⇒ portrait" rule has exactly one outcome per input.
 */

const TO = "you@example.com";
const LINK = "https://char.test/reset-password?token=T";
const WHO = { name: "Navid Kalaei", handle: "vossin" };

function everyMail() {
  return [
    resetPasswordEmail(TO, LINK, WHO),
    verificationEmail(TO, LINK, WHO),
    welcomeEmail(TO, WHO, null),
    deletionReceiptEmail(TO, WHO, { retentionDays: 30, balanceUsd: 0, refundRequestedUsd: 0 }),
    twoFactorOtpEmail(TO, "123456"),
    topupReceiptEmail(TO, 20, 23.47, "pi_1", WHO),
    lowBalanceNoticeEmail(TO, 0.42, "https://char.test/settings/billing", WHO, null),
    {
      to: "admin@char.test",
      ...priorityReportEmail({
        reason: "underage",
        targetKind: "character",
        targetId: "abc123",
        url: "https://char.test/c/abc123",
        note: "a note",
      }),
    },
  ];
}

/** The hidden inbox-preview block at the top of the frame. */
function preheaderOf(html: string): string {
  const m = /<div style="display: none;[^>]*>([\s\S]*?)<\/div>/.exec(html);
  return m?.[1] ?? "";
}

describe("frame invariants", () => {
  it("every mail paints its own background, in hex — never hsl()", () => {
    for (const m of everyMail()) {
      expect(m.html).toContain("background: #0e1016");
      expect(m.html).not.toMatch(/hsl\(/);
    }
  });

  it("every mail has a preheader and the app footer in BOTH parts", () => {
    for (const m of everyMail()) {
      expect(preheaderOf(m.html).length).toBeGreaterThan(10);
      expect(m.html).toContain("AI-generated fiction");
      expect(m.html).toMatch(/href="[^"]+\/terms"/);
      expect(m.text).toContain("AI-generated fiction");
      expect(m.text).toContain("/terms");
    }
  });
});

describe("2FA mail", () => {
  const m = twoFactorOtpEmail(TO, "918273");

  it("carries no action link — the footer's Terms link is the only anchor", () => {
    const anchors = m.html.match(/<a\s[^>]*href="([^"]*)"/g) ?? [];
    expect(anchors).toHaveLength(1);
    expect(anchors[0]).toMatch(/\/terms"/);
  });

  it("keeps the code out of the subject and the inbox preview", () => {
    expect(m.subject).not.toContain("918273");
    expect(preheaderOf(m.html)).not.toContain("918273");
    expect(m.html).toContain("918273"); // …but it IS in the body
  });
});

describe("greeting", () => {
  it("prefers the claimed @handle over the account name", () => {
    expect(greetingName({ name: "Navid Kalaei", handle: "vossin" })).toBe("@vossin");
  });
  it("falls back to the first name", () => {
    expect(greetingName({ name: "Navid Kalaei", handle: null })).toBe("Navid");
  });
  it("drops an address-shaped name rather than greeting it", () => {
    expect(greetingName({ name: "navid@example.com" })).toBeNull();
    expect(greetingName(undefined)).toBeNull();
    expect(greetingName({ name: "  " })).toBeNull();
  });
  it("lands in the mail, escaped", () => {
    expect(welcomeEmail(TO, { name: "Navid Kalaei" }, null).html).toContain("You're in, Navid.");
    expect(welcomeEmail(TO, { name: "<b>X</b>" }, null).html).not.toContain("<b>X</b>");
    expect(welcomeEmail(TO, {}, null).html).toContain("You're in.</h1>");
  });
});

describe("deletion receipt", () => {
  it("is a receipt: no action link, no Discord, no restore promise, the window stated once", () => {
    const m = deletionReceiptEmail(TO, WHO, { retentionDays: 30, balanceUsd: 0, refundRequestedUsd: 0 });
    expect(m.subject).toBe("Your Char account has been deleted");
    expect(m.html).toContain("Your account is gone, @vossin.");
    const anchors = m.html.match(/<a\s[^>]*href="([^"]*)"/g) ?? [];
    expect(anchors).toHaveLength(1); // the footer's Terms link only
    expect(m.html).not.toContain("discord");
    expect(m.html.toLowerCase()).not.toMatch(/restor|undo|recover your account/);
    expect(m.html).toContain("erased after 30 days");
    expect(m.text).toContain("erased after 30 days");
    expect(m.html).toContain("Wasn't you?");
  });

  it("mentions money only when there is some", () => {
    const zero = deletionReceiptEmail(TO, WHO, { retentionDays: 30, balanceUsd: 0, refundRequestedUsd: 0 });
    expect(zero.html).not.toMatch(/balance|refund|\$/);
    expect(zero.text).not.toMatch(/balance|refund|\$/);
    const some = deletionReceiptEmail(TO, WHO, { retentionDays: 30, balanceUsd: 4.2, refundRequestedUsd: 0 });
    expect(some.html).toContain("$4.20");
    expect(some.html).toContain("original payment method");
    expect(some.text).toContain("$4.20");
    expect(some.text).not.toContain("You asked us");
  });

  it("a ticked refund box confirms the REQUESTED figure, not the whole balance", () => {
    const m = deletionReceiptEmail(TO, WHO, { retentionDays: 30, balanceUsd: 4.2, refundRequestedUsd: 3 });
    expect(m.text).toContain("You asked us to refund $3.00 to your original payment method");
    expect(m.html).toContain("$3.00");
    expect(m.html).not.toContain("$4.20");
    expect(m.text).toContain("A person handles refunds");
  });

  it("never promises 'no questions asked' — the Terms govern refunds", () => {
    const m = deletionReceiptEmail(TO, WHO, { retentionDays: 30, balanceUsd: 4.2, refundRequestedUsd: 0 });
    expect(m.text).not.toMatch(/no questions asked/i);
  });

  it("reads the window from the caller, never a retyped number", () => {
    const m = deletionReceiptEmail(TO, WHO, { retentionDays: 7, balanceUsd: 0, refundRequestedUsd: 0 });
    expect(m.html).toContain("7 days");
    expect(m.html).not.toContain("30 days");
  });
});

describe("verification vs welcome — two mails, two jobs", () => {
  it("verification is single-purpose: no spotlight, no Discord, no 'welcome'", () => {
    const m = verificationEmail(TO, LINK, WHO);
    expect(m.subject).toBe("Confirm your email");
    expect(m.html).not.toContain("spotlight");
    expect(m.html).not.toContain("discord");
    expect(m.html.toLowerCase()).not.toContain("welcome");
    // It makes no claim about the account "going live" — the flag decides that.
    expect(m.html).not.toContain("goes live");
  });

  it("welcome carries the three doors, the money line, and says it's the only one", () => {
    const m = welcomeEmail(TO, WHO, null);
    expect(m.subject).toBe("Welcome to Char — you're in");
    expect(m.html).toContain("You're in, @vossin.");
    for (const door of ["Discover", "Create", "Studio"]) expect(m.html).toContain(`${door} →`);
    expect(m.html).toMatch(/href="[^"]+\/ideas\/new"/);
    expect(m.html).toMatch(/href="[^"]+\/studio"/);
    expect(m.html).toContain("no subscription");
    expect(m.html).toContain("This is the one welcome you'll get");
    expect(m.text).toContain("/ideas/new");
  });

  it("welcome's primary action is the spotlight when there is one, else Discover", () => {
    const spot = emailCharacter("Vossin", "cardhash", "pub1");
    const withSpot = welcomeEmail(TO, WHO, spot);
    expect(withSpot.html).toContain(`href="${spot.url}"`);
    expect(withSpot.html).toContain("/api/public-avatars/cardhash");
    const without = welcomeEmail(TO, WHO, null);
    expect(without.html).not.toContain("<img");
    expect(without.html).toMatch(/href="https?:\/\/[^"/]+\/"[^>]*>Start chatting/);
  });
});

describe("user-authored text is escaped", () => {
  it("a reporter's note cannot inject markup", () => {
    const m = priorityReportEmail({
      reason: "underage",
      targetKind: "character",
      targetId: "abc",
      url: null,
      note: '<img src=x onerror="alert(1)">',
    });
    expect(m.html).not.toContain("<img src=x");
    expect(m.html).toContain("&lt;img src=x");
  });

  it("a character's name cannot inject markup", () => {
    const scene = emailCharacter("<b>Vossin</b>", "card1", null);
    const m = lowBalanceNoticeEmail(TO, 0.1, "https://char.test/settings/billing", undefined, scene);
    expect(m.html).not.toContain("<b>Vossin</b>");
    expect(m.html).toContain("&lt;b&gt;Vossin&lt;/b&gt;");
  });
});

describe("published ⇒ portrait", () => {
  it("a published character gets absolute page + avatar URLs", () => {
    const c = emailCharacter("Vossin", "cardhash", "pub1");
    expect(c.url).toMatch(/^https?:\/\/.+\/c\/pub1/);
    expect(c.avatarUrl).toMatch(/^https?:\/\/.+\/api\/public-avatars\/cardhash$/);
  });

  it("a private character is named, never pictured", () => {
    const c = emailCharacter("Vossin", "cardhash", null);
    expect(c).toEqual({ name: "Vossin", url: null, avatarUrl: null });
    const m = lowBalanceNoticeEmail(TO, 0.1, "https://char.test/settings/billing", WHO, c);
    expect(m.html).toContain("Vossin");
    expect(m.html).not.toContain("<img");
    expect(m.text).toContain("mid-scene with Vossin");
  });

  it("a published scene renders the portrait", () => {
    const c = emailCharacter("Vossin", "cardhash", "pub1");
    const m = lowBalanceNoticeEmail(TO, 0.1, "https://char.test/settings/billing", WHO, c);
    expect(m.html).toContain('<img src="');
    expect(m.html).toContain("/api/public-avatars/cardhash");
  });

  it("no scene, no tile", () => {
    const m = lowBalanceNoticeEmail(TO, 0.1, "https://char.test/settings/billing", WHO, null);
    expect(m.html).not.toContain("mid-scene");
    expect(m.html).toContain("Running low");
  });
});
