import { describe, expect, it } from "vitest";
import { numEnv, truthyEnv } from "./env-flags";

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

describe("numEnv", () => {
  it("falls back on a non-numeric string (the NaN footgun `??` misses)", () => {
    // `Number("thirty")` is NaN, and `NaN ?? 30` is NaN (?? only fires on undefined).
    // numEnv is the whole point: garbage must reach the default, not leak NaN through.
    expect(numEnv("thirty", 30)).toBe(30);
    expect(numEnv("12px", 30)).toBe(30);
  });

  it("falls back on undefined (unset var)", () => {
    // `Number(undefined)` is NaN → fallback. This is the common "var not set" path.
    expect(numEnv(undefined, 8192)).toBe(8192);
  });

  it("treats an empty string as a literal 0 (preserving the prior `Number(x)` semantics)", () => {
    // `Number("")` is 0, which is finite — so an explicitly-empty env var reads as 0,
    // NOT the fallback. This exactly matches the code we replaced (`Number(env ?? d)`
    // gave 0 for "" too, since `??` only catches undefined). Documented so a future
    // reader doesn't "fix" it into a fallback and silently change behavior.
    expect(numEnv("", 8192)).toBe(0);
  });

  it("falls back on non-finite numbers", () => {
    expect(numEnv("Infinity", 900)).toBe(900);
    expect(numEnv("-Infinity", 900)).toBe(900);
    expect(numEnv("NaN", 900)).toBe(900);
  });

  it("preserves a deliberate 0 (must NOT fall back — unlike `Number(x) || fallback`)", () => {
    // `0` is a legitimate operator choice: temperature=0 (deterministic sampling),
    // or a limiter set to 0 to DISABLE it. `0 || fallback` would silently override it.
    expect(numEnv("0", 0.9)).toBe(0);
    expect(numEnv("0", 30)).toBe(0);
  });

  it("preserves valid finite numbers, including negatives and decimals", () => {
    expect(numEnv("30", 0)).toBe(30);
    expect(numEnv("0.5", 0.9)).toBe(0.5);
    expect(numEnv("-1", 0)).toBe(-1);
  });

  it("keeps the chat rate-limiter's brake ENABLED under a garbage CHAT_RATE_PER_MIN", () => {
    // Failure-path guard for docs/CODE-FRAGILITY-AUDIT.md item #20's worst case.
    // chat-rate-limit.ts derives `minOn = PER_MIN > 0` from `numEnv(env, 30)`. A full
    // integration test is disproportionate here (PER_MIN is a module-load-time const,
    // and checkChatRateLimit hits Postgres), so we assert the exact deciding
    // expression: a typo'd value falls back to the default → the brake stays ON.
    const perMinGarbage = numEnv("thirty", 30);
    expect(perMinGarbage > 0).toBe(true); // brake ON despite the typo

    // ...and the operator's explicit "disabled" signal (<= 0) still survives.
    const perMinDisabled = numEnv("0", 30);
    expect(perMinDisabled > 0).toBe(false); // brake deliberately OFF, as configured
  });
});
