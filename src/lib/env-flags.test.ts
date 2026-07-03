import { describe, expect, it } from "vitest";
import { truthyEnv } from "./env-flags";

describe("truthyEnv", () => {
  it("treats undefined, empty, 0, false, off, no as OFF", () => {
    // The whole point of the helper: `Boolean("0") === true` was the footgun.
    for (const off of [undefined, "", "0", "false", "off", "no"]) {
      expect(truthyEnv(off)).toBe(false);
    }
  });

  it("is case- and whitespace-insensitive for the OFF set", () => {
    for (const off of [" 0 ", "FALSE", "Off", " No"]) {
      expect(truthyEnv(off)).toBe(false);
    }
  });

  it("treats any other non-empty value as ON", () => {
    for (const on of ["1", "yes", "true", "on", "enabled", "cost=0.02"]) {
      expect(truthyEnv(on)).toBe(true);
    }
  });
});
