import { describe, expect, it } from "vitest";
import { returnTo } from "./gate-redirects";

describe("returnTo", () => {
  it("appends the return path as ?next=, encoded", () => {
    expect(returnTo("/login", "/personas")).toBe("/login?next=%2Fpersonas");
    expect(returnTo("/onboarding", "/start/x?to=images&prompt=hi")).toBe(
      "/onboarding?next=%2Fstart%2Fx%3Fto%3Dimages%26prompt%3Dhi",
    );
  });

  it("stays bare for Discover and for no path (the gates' default landing)", () => {
    expect(returnTo("/login", "/")).toBe("/login");
    expect(returnTo("/login", null)).toBe("/login");
    expect(returnTo("/onboarding", undefined)).toBe("/onboarding");
  });
});
