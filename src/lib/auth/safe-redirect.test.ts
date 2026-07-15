import { describe, it, expect } from "vitest";
import { safeNextPath } from "@/lib/auth/safe-redirect";

describe("safeNextPath", () => {
  it("allows same-origin root-relative paths", () => {
    expect(safeNextPath("/library")).toBe("/library");
    expect(safeNextPath("/start/abc")).toBe("/start/abc");
    expect(safeNextPath("/settings/account?enroll=2fa")).toBe("/settings/account?enroll=2fa");
    expect(safeNextPath("/")).toBe("/");
  });

  it("falls back to / for missing / array input", () => {
    expect(safeNextPath(undefined)).toBe("/");
    expect(safeNextPath("")).toBe("/");
    expect(safeNextPath(["/library", "/x"])).toBe("/library");
  });

  it("blocks absolute and protocol-relative URLs (open redirect)", () => {
    expect(safeNextPath("https://evil.com")).toBe("/");
    expect(safeNextPath("http://evil.com")).toBe("/");
    expect(safeNextPath("//evil.com")).toBe("/");
    expect(safeNextPath("javascript:alert(1)")).toBe("/");
  });

  it("blocks backslash-normalized protocol-relative bypasses", () => {
    // Browsers normalize "\" to "/", so these collapse to "//evil.com".
    expect(safeNextPath("/\\evil.com")).toBe("/");
    expect(safeNextPath("/\\/evil.com")).toBe("/");
    expect(safeNextPath("/\\\\evil.com")).toBe("/");
  });

  it("blocks control-char / whitespace strip bypasses", () => {
    expect(safeNextPath("/\t/evil.com")).toBe("/");
    expect(safeNextPath("/\n//evil.com")).toBe("/");
    expect(safeNextPath("/ /evil.com")).toBe("/");
  });
});
