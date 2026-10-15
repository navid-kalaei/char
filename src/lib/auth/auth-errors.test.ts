import { describe, expect, it } from "vitest";
import {
  BANNED_USER_MESSAGE,
  SOCIAL_ERROR_MARKER,
  socialErrorCode,
  socialErrorMessage,
} from "@/lib/auth/auth-errors";

// The errorCallbackURL auth-form builds, then Better Auth's redirectOnError
// (oauth2/errors.mjs) appending its code, then Next's searchParams shape
// (a repeated key becomes an array).
function landing(code: string, description?: string) {
  const ours = new URLSearchParams({ next: "/chats" });
  ours.set(SOCIAL_ERROR_MARKER.key, SOCIAL_ERROR_MARKER.value);
  const theirs = new URLSearchParams({ error: code });
  if (description) theirs.set("error_description", description);
  const qs = new URLSearchParams(`${ours.toString()}&${theirs.toString()}`);
  const sp: Record<string, string | string[]> = {};
  for (const key of new Set(qs.keys())) {
    const all = qs.getAll(key);
    sp[key] = all.length > 1 ? all : (all[0] ?? "");
  }
  return sp;
}

describe("socialErrorCode", () => {
  it("reads Better Auth's code off a real Discord error landing", () => {
    expect(socialErrorCode(landing("BANNED_USER", "anything"))).toBe("BANNED_USER");
    expect(socialErrorCode(landing("access_denied"))).toBe("access_denied");
  });

  it("is undefined without the marker (plain /login, or an ?error from elsewhere)", () => {
    expect(socialErrorCode({})).toBeUndefined();
    expect(socialErrorCode({ error: "BANNED_USER" })).toBeUndefined();
  });

  it("still flags a marked landing that carries no code", () => {
    expect(socialErrorCode({ social: "discord" })).toBe("");
  });
});

describe("socialErrorMessage", () => {
  it("names the ban for BANNED_USER", () => {
    expect(socialErrorMessage("BANNED_USER")).toBe(BANNED_USER_MESSAGE);
  });

  it("falls back to the generic retry copy, never echoing the URL", () => {
    const msg = socialErrorMessage("<script>evil</script>");
    expect(msg).not.toContain("evil");
    expect(msg).toMatch(/Discord sign-in didn't complete/);
  });
});
