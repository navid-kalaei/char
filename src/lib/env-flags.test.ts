import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { disabledEnv, numEnv, truthyEnv } from "@/lib/env-flags";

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

  it("accepts uppercase/whitespace affirmatives (the incident-time `=true` footgun)", () => {
    // `CHAR_ALLOW_UNRESERVED_REASONING=true` set mid-incident used to be a no-op
    // (only literal "1" worked). truthyEnv must read these as ON.
    for (const on of ["TRUE", " on ", "YES", " 1 "]) {
      expect(truthyEnv(on)).toBe(true);
    }
  });
});

describe("disabledEnv", () => {
  it("is TRUE (disabled) only for an explicit off-token", () => {
    // The inverse guard for a DEFAULT-ON flag (e.g. import moderation): an
    // operator must deliberately set an off-token to turn it off.
    for (const off of ["off", "0", "false", "no", "OFF", " No "]) {
      expect(disabledEnv(off)).toBe(true);
    }
  });

  it("is FALSE (not disabled) for absent/empty — the default-ON path", () => {
    // Absent/empty must NOT read as disabled, or a safety feature would ship OFF.
    for (const on of [undefined, "", "   "]) {
      expect(disabledEnv(on)).toBe(false);
    }
  });

  it("is FALSE (not disabled) for an affirmative value", () => {
    for (const on of ["1", "true", "on", "yes"]) {
      expect(disabledEnv(on)).toBe(false);
    }
  });

  it("is the exact inverse of truthyEnv on any NON-EMPTY value", () => {
    // Only the empty/absent case diverges (both false there); every explicit
    // value must satisfy disabledEnv(x) === !truthyEnv(x).
    for (const v of ["off", "0", "false", "no", "1", "true", "on", "enabled"]) {
      expect(disabledEnv(v)).toBe(!truthyEnv(v));
    }
  });
});

// ── Source-drift guard (docs/archive/code-quality/code-fragility-audit.md item #12) ────────────────
// The five boolean flags item #12 fixed must stay routed through truthyEnv/
// disabledEnv. Assert no site reverts to a bespoke `process.env.X === "1"` /
// `!== "1"` / `=== "off"` literal — the same drift-regression style as item #8's
// `? 64 : 256` guard, so a future "simplify" that re-inlines the literal fails here.
describe("env-flag conventions stay centralized (item #12 drift guard)", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const SITES = [
    { flag: "AUTH_DISABLE_RATELIMIT", file: "./auth/auth.ts", helper: "truthyEnv" },
    { flag: "CHAR_MIGRATE_NONFATAL", file: "../instrumentation.ts", helper: "truthyEnv" },
    { flag: "CHAR_ALLOW_UNRESERVED_REASONING", file: "../instrumentation.ts", helper: "truthyEnv" },
    { flag: "CHAR_PROMPT_INSPECTOR", file: "./chat/prepare-chat-turn.ts", helper: "truthyEnv" },
    { flag: "REQUIRE_EMAIL_VERIFICATION", file: "./auth/auth.ts", helper: "truthyEnv" },
    { flag: "NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION", file: "../components/auth-form.tsx", helper: "truthyEnv" },
  ];
  // NOTE: the moderation flags used to be listed here (CHAR_IMPORT_MODERATION →
  // disabledEnv). They moved to lib/moderation-config.ts on 2026-09-19, which
  // parses them STRICTLY instead: they are mandatory, so `disabledEnv`'s
  // "unset reads as on" default is exactly what they must not have.
  // moderation-config.test.ts is their drift guard now.

  for (const { flag, file, helper } of SITES) {
    it(`${flag} is read via ${helper}(), not a bare literal`, () => {
      const src = read(file);
      // No `process.env.<flag> === "1"` / `!== "1"` / `=== "off"` literal remains.
      const legacy = new RegExp(`process\\.env\\.${flag}\\s*[!=]==?\\s*"(?:1|off)"`);
      expect(legacy.test(src), `${flag} still compared to a bare literal in ${file}`).toBe(false);
      // ...and the file routes the flag through the shared parser.
      expect(src.includes(`${helper}(process.env.${flag})`), `${flag} not routed through ${helper}() in ${file}`).toBe(true);
    });
  }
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

  it("treats a BLANK string as unset → fallback (changed 2026-09-03)", () => {
    // `Number("")` is 0, so the old behaviour read an explicitly-empty env var as a
    // literal 0. That bit twice in one afternoon: a compose pass-through
    // (`${X:-}`) or a blank `X=` line in an env file made a reply cap mean
    // "model max" and would make a worker interval mean "off". A blank var is
    // "not configured", and not configured means the default.
    expect(numEnv("", 8192)).toBe(8192);
    expect(numEnv("   ", 8192)).toBe(8192);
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
    // Failure-path guard for docs/archive/code-quality/code-fragility-audit.md item #20's worst case.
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
