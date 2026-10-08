import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MODERATION_ENV_VARS,
  cardScreenEnabled,
  chatPublishMaxScreenChunks,
  collectModerationConfigProblems,
  csamScreenEnabled,
  imageScreenEnabled,
  moderationPolicyPath,
  publishScreenEnabled,
  verifyModerationConfigAtBoot,
} from "@/lib/moderation-config";

// The rule under test (owner, 2026-09-19): no moderation setting may be
// optional. Unset, blank or unrecognised must FAIL LOUD — never resolve to a
// default — because a default is a safety posture nobody typed.

/** A fully-valid environment; individual cases break exactly one thing. */
function setValid(): void {
  vi.stubEnv("CHAR_PUBLISH_SCREEN", "on");
  vi.stubEnv("CHAR_IMAGE_SCREEN", "on");
  vi.stubEnv("CHAR_CARD_SCREEN", "on");
  vi.stubEnv("CHAR_CSAM_SCREEN", "on");
  vi.stubEnv("CHAR_CSAM_PROVIDER", "fake");
  vi.stubEnv("CHAR_QUARANTINE_KEY", "Y2hhci1jaS1xdWFyYW50aW5lLWtleS1ub3QtcmVhbCE=");
  vi.stubEnv("CHAR_MODERATION_POLICY", "config/moderation-policy.yaml");
  vi.stubEnv("CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS", "12");
  vi.stubEnv("CHAR_IMPORT_MODERATION", "");
}

const READERS: Array<[string, () => unknown]> = [
  ["CHAR_PUBLISH_SCREEN", publishScreenEnabled],
  ["CHAR_IMAGE_SCREEN", imageScreenEnabled],
  ["CHAR_CARD_SCREEN", cardScreenEnabled],
  ["CHAR_CSAM_SCREEN", csamScreenEnabled],
  ["CHAR_MODERATION_POLICY", moderationPolicyPath],
  ["CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS", chatPublishMaxScreenChunks],
];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("every moderation setting is mandatory", () => {
  it("covers exactly the documented list", () => {
    expect(READERS.map(([name]) => name)).toEqual([...MODERATION_ENV_VARS]);
  });

  for (const [name, read] of READERS) {
    it(`${name}: unset throws, naming the var`, () => {
      setValid();
      vi.stubEnv(name, "");
      expect(read).toThrow(new RegExp(`${name} is REQUIRED`));
    });

    it(`${name}: whitespace-only is not a value`, () => {
      setValid();
      vi.stubEnv(name, "   ");
      expect(read).toThrow(new RegExp(`${name} is REQUIRED`));
    });
  }
});

describe("strict parsing (narrower than truthyEnv on purpose)", () => {
  const BOOLS = ["CHAR_PUBLISH_SCREEN", "CHAR_IMAGE_SCREEN", "CHAR_CARD_SCREEN"] as const;
  const readerFor = (name: string) => READERS.find(([n]) => n === name)?.[1] as () => boolean;

  for (const name of BOOLS) {
    it(`${name}: the four on-tokens and the four off-tokens, case/space-insensitive`, () => {
      setValid();
      for (const on of ["on", "1", "true", "yes", "ON", " On "]) {
        vi.stubEnv(name, on);
        expect(readerFor(name)(), `"${on}"`).toBe(true);
      }
      for (const off of ["off", "0", "false", "no", "OFF", " off "]) {
        vi.stubEnv(name, off);
        expect(readerFor(name)(), `"${off}"`).toBe(false);
      }
    });

    it(`${name}: an unrecognised value throws — truthyEnv would have read it as ON`, () => {
      setValid();
      for (const junk of ["onn", "enabled", "y", "ofF!", "0.0"]) {
        vi.stubEnv(name, junk);
        expect(readerFor(name), `"${junk}"`).toThrow(/invalid value/);
      }
    });
  }

  it("CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS takes a whole number >= 1, nothing else", () => {
    setValid();
    vi.stubEnv("CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS", "24");
    expect(chatPublishMaxScreenChunks()).toBe(24);
    // numEnv's old behaviour silently fell back to 12 for every one of these.
    for (const junk of ["0", "-1", "12.5", "twelve", "12px"]) {
      vi.stubEnv("CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS", junk);
      expect(chatPublishMaxScreenChunks, `"${junk}"`).toThrow(/invalid value/);
    }
  });

  it("CHAR_MODERATION_POLICY resolves a relative path against cwd, keeps an absolute one", () => {
    setValid();
    vi.stubEnv("CHAR_MODERATION_POLICY", "config/moderation-policy.yaml");
    expect(moderationPolicyPath()).toBe(`${process.cwd()}/config/moderation-policy.yaml`);
    vi.stubEnv("CHAR_MODERATION_POLICY", "/srv/data/policy.yaml");
    expect(moderationPolicyPath()).toBe("/srv/data/policy.yaml");
  });
});

describe("the boot gate", () => {
  it("reports EVERY problem at once, not just the first", () => {
    setValid();
    vi.stubEnv("CHAR_PUBLISH_SCREEN", "");
    vi.stubEnv("CHAR_IMAGE_SCREEN", "maybe");
    vi.stubEnv("CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS", "lots");
    const problems = collectModerationConfigProblems();
    expect(problems).toHaveLength(3);
    expect(problems.join("\n")).toMatch(/CHAR_PUBLISH_SCREEN/);
    expect(problems.join("\n")).toMatch(/CHAR_IMAGE_SCREEN/);
    expect(problems.join("\n")).toMatch(/CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS/);
  });

  it("refuses to start, naming the count and the vars", async () => {
    setValid();
    vi.stubEnv("CHAR_CARD_SCREEN", "");
    await expect(verifyModerationConfigAtBoot()).rejects.toThrow(/refusing to start/);
    await expect(verifyModerationConfigAtBoot()).rejects.toThrow(/CHAR_CARD_SCREEN/);
  });

  it("refuses a leftover CHAR_IMPORT_MODERATION instead of ignoring it", async () => {
    setValid();
    vi.stubEnv("CHAR_IMPORT_MODERATION", "off");
    await expect(verifyModerationConfigAtBoot()).rejects.toThrow(/renamed to CHAR_CARD_SCREEN/);
  });

  it("passes on a fully-valid environment and loads the real policy file", async () => {
    setValid();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(verifyModerationConfigAtBoot()).resolves.toBeUndefined();
    expect(log.mock.calls.flat().join(" ")).toMatch(/publish_screen ON · image_screen ON · card_screen ON/);
  });

  it("refuses to start when the policy file can't be loaded (fail-closed at BOOT)", async () => {
    setValid();
    vi.stubEnv("CHAR_MODERATION_POLICY", "/nope/does-not-exist-policy.yaml");
    await expect(verifyModerationConfigAtBoot()).rejects.toThrow(/could not be read/);
  });

  it("an ARMED CSAM screen with no usable provider refuses the boot, naming the var", () => {
    setValid();
    vi.stubEnv("CHAR_CSAM_PROVIDER", "");
    expect(collectModerationConfigProblems().join()).toMatch(/CHAR_CSAM_PROVIDER is REQUIRED/);
    vi.stubEnv("CHAR_CSAM_PROVIDER", "photodna");
    vi.stubEnv("PHOTODNA_SUBSCRIPTION_KEY", "");
    expect(collectModerationConfigProblems().join()).toMatch(/PHOTODNA_SUBSCRIPTION_KEY is REQUIRED/);
    // The evidence key is required too: a match must be sealable.
    vi.stubEnv("PHOTODNA_SUBSCRIPTION_KEY", "0123456789abcdef0123456789abcdef");
    vi.stubEnv("CHAR_QUARANTINE_KEY", "");
    expect(collectModerationConfigProblems().join()).toMatch(/CHAR_QUARANTINE_KEY is REQUIRED/);
    // Off: the provider is not consulted, so a blank one is not a problem.
    vi.stubEnv("CHAR_CSAM_SCREEN", "off");
    vi.stubEnv("CHAR_CSAM_PROVIDER", "");
    expect(collectModerationConfigProblems()).toEqual([]);
  });

  it("a disarmed CSAM screen logs the same ⚠ + screen-disabled breadcrumb as the others", async () => {
    setValid();
    vi.stubEnv("CHAR_CSAM_SCREEN", "off");
    vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await verifyModerationConfigAtBoot();
    const warned = err.mock.calls.flat().join(" ");
    expect(warned).toMatch(/CHAR_CSAM_SCREEN=off/);
    expect(warned).toMatch(/CSAM hash database/);
  });

  it("makes a disarmed screen LOUD — the off switch's only audit trail", async () => {
    setValid();
    vi.stubEnv("CHAR_PUBLISH_SCREEN", "off");
    vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await verifyModerationConfigAtBoot();
    const warned = err.mock.calls.flat().join(" ");
    expect(warned).toMatch(/CHAR_PUBLISH_SCREEN=off/);
    expect(warned).toMatch(/UNSCREENED/);
  });
});
