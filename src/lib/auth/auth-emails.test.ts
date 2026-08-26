import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Failure-path coverage for the transactional-email callbacks Better Auth
 * triggers (auth-emails.ts). The point of this suite is the SECURITY behavior
 * when a send fails — item #25 in docs/archive/code-quality/code-fragility-audit.md:
 *
 *   1. Anti-enumeration: a failed send in the pre-auth flows (password reset,
 *      email verification) must NOT throw and must leave the SAME observable
 *      as the "nothing to send" no-op, so a real address can't be distinguished
 *      from a fake one.
 *   2. No leak: the raw Resend provider string must never ride out on any of the
 *      three flows — it is logged server-side only. The mid-challenge 2FA OTP
 *      surfaces a GENERIC failure instead of the raw string.
 *
 * We inject the failure at the real provider boundary: the `resend` package is
 * mocked so `resend.emails.send` returns an `{ error }` (exactly what a real
 * delivery failure looks like), which drives send.ts's real throwing/swallowing
 * logic. RESEND_API_KEY is stubbed so send.ts actually constructs the client.
 */

// A raw provider detail containing a request id — the kind of string that must
// never reach a client. If any assertion sees this outside a server log, we leak.
const RAW_DETAIL = "domain char.chat is not verified [req_SEKRET_9f8a]";

// Flipped per test so the same mocked client can succeed or fail.
let sendOutcome: { error: { message: string } | null } = { error: null };

vi.mock("resend", () => ({
  Resend: class {
    emails = {
      send: async () => sendOutcome,
    };
  },
}));

// send.ts captures RESEND_API_KEY + builds the client at module-eval, so each
// scenario imports it fresh after the env is in place.
async function freshEmails(withKey: boolean) {
  vi.resetModules();
  if (withKey) vi.stubEnv("RESEND_API_KEY", "test-key-abc");
  else vi.stubEnv("RESEND_API_KEY", "");
  return import("@/lib/auth/auth-emails");
}

// Flatten a spy's call args into searchable text, including Error.message
// (which JSON.stringify drops because it's non-enumerable).
function loggedText(spy: ReturnType<typeof vi.spyOn>): string {
  return spy.mock.calls
    .flat()
    .map((a: unknown) =>
      a instanceof Error ? a.message : typeof a === "string" ? a : JSON.stringify(a)
    )
    .join(" | ");
}

let warnSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  sendOutcome = { error: null };
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  warnSpy.mockRestore();
  errorSpy.mockRestore();
});

describe("pre-auth email flows are anti-enumeration (swallow on failure)", () => {
  it("deliverPasswordReset resolves identically whether the send fails or no-ops", async () => {
    // Real address whose send FAILS.
    sendOutcome = { error: { message: RAW_DETAIL } };
    const failing = await freshEmails(true);
    const failed = await failing.deliverPasswordReset("real@user.dev", "https://x/reset");
    expect(failed).toBeUndefined(); // resolved, did not throw

    // "Nonexistent address" analogue: no key configured → nothing is sent.
    const noop = await freshEmails(false);
    const skipped = await noop.deliverPasswordReset("ghost@user.dev", "https://x/reset");
    expect(skipped).toBeUndefined();

    // The whole point: the two outcomes are indistinguishable to the caller.
    expect(failed).toEqual(skipped);
  });

  it("deliverEmailVerification swallows a send failure (no throw)", async () => {
    sendOutcome = { error: { message: RAW_DETAIL } };
    const { deliverEmailVerification } = await freshEmails(true);
    await expect(
      deliverEmailVerification("real@user.dev", "https://x/verify")
    ).resolves.toBeUndefined();
  });

  it("logs the raw provider detail server-side only (never returned/thrown)", async () => {
    sendOutcome = { error: { message: RAW_DETAIL } };
    const { deliverPasswordReset } = await freshEmails(true);
    await deliverPasswordReset("real@user.dev", "https://x/reset");
    // Raw detail is captured in a server-side warn, and nowhere the caller sees.
    expect(loggedText(warnSpy)).toContain("req_SEKRET_9f8a");
  });
});

describe("2FA OTP surfaces a generic failure, never the raw provider string", () => {
  it("throws a generic APIError (no raw detail) when the send fails", async () => {
    sendOutcome = { error: { message: RAW_DETAIL } };
    const { deliverTwoFactorOtp } = await freshEmails(true);

    const err = await deliverTwoFactorOtp("real@user.dev", "123456").then(
      () => null,
      (e) => e
    );

    expect(err).toBeTruthy();
    const message = String(err?.message ?? "");
    // Generic + actionable, and crucially free of the raw provider string.
    expect(message).not.toContain("req_SEKRET_9f8a");
    expect(message).not.toContain("send failed");
    expect(message).not.toContain(RAW_DETAIL);
    expect(message.toLowerCase()).toContain("verification code");
    // It is a classified API error (controlled status), not a raw Error bubble.
    expect((err as { status?: string }).status).toBe("INTERNAL_SERVER_ERROR");

    // The raw detail is still captured for operators — server-side only.
    expect(loggedText(errorSpy)).toContain("req_SEKRET_9f8a");
  });

  it("resolves cleanly on a successful send", async () => {
    sendOutcome = { error: null };
    const { deliverTwoFactorOtp } = await freshEmails(true);
    await expect(deliverTwoFactorOtp("real@user.dev", "123456")).resolves.toBeUndefined();
  });
});
