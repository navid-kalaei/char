import { describe, expect, it } from "vitest";
import { ENROLL_2FA_PATH } from "@/lib/auth/auth-paths";
import { onboardingStepNext } from "@/lib/auth/onboarding-next";
import { safeNextPath } from "@/lib/auth/safe-redirect";

const user = { needsHandle: false, adminNeedsEnroll: false };

describe("onboardingStepNext — only the final step carries ?welcome=1", () => {
  it("handle step (always final) lands on next with the flag", () => {
    expect(onboardingStepNext({ ...user, step: "handle", next: "/" })).toBe("/?welcome=1");
  });

  it("demographics is final when the handle already exists", () => {
    expect(onboardingStepNext({ ...user, step: "demographics", next: "/chats" })).toBe("/chats?welcome=1");
  });

  it("demographics with a handle still owed returns to onboarding WITHOUT the flag", () => {
    const out = onboardingStepNext({ ...user, step: "demographics", needsHandle: true, next: "/studio" });
    expect(out).toBe("/onboarding?next=%2Fstudio");
    expect(out).not.toContain("welcome");
  });

  it("an admin headed to 2FA enrollment is never celebrated", () => {
    for (const step of ["handle", "demographics"] as const) {
      expect(onboardingStepNext({ step, next: "/admin", needsHandle: false, adminNeedsEnroll: true })).toBe(
        ENROLL_2FA_PATH,
      );
    }
  });

  it("safeNextPath keeps the query + fragment, and the flag is appended after them", () => {
    const next = safeNextPath("/c/abc?img=2#comments");
    expect(next).toBe("/c/abc?img=2#comments");
    expect(onboardingStepNext({ ...user, step: "handle", next })).toBe("/c/abc?img=2&welcome=1#comments");
  });

  it("an unsafe next has already collapsed to / before the flag is added", () => {
    expect(onboardingStepNext({ ...user, step: "handle", next: safeNextPath("//evil.com") })).toBe("/?welcome=1");
  });
});
