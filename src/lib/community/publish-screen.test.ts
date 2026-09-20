import { afterEach, describe, expect, it, vi } from "vitest";

import { screenPublishText } from "@/lib/community/publish-screen";

// The publish screen's operator switch, from the caller's side. The ON path
// (refuse blocks, flag is stored, a screen failure 503s) is covered end-to-end
// over HTTP by scripts/chat-publish-tests.mjs, and the switch's parsing by
// moderation-config.test.ts; what can only be asserted here is that
// screenPublishText consults the switch BEFORE touching a prompt row, the
// catalog or a model — and that a missing switch stops the publish instead of
// quietly allowing it.
describe("screenPublishText honours CHAR_PUBLISH_SCREEN", () => {
  afterEach(() => vi.unstubAllEnvs());

  const args = { kind: "persona", userId: "no-such-user", content: "FAKE_SCREEN_REFUSE" } as const;

  it("off → `allow` without resolving a prompt, catalog or model", async () => {
    vi.stubEnv("CHAR_PUBLISH_SCREEN", "off");
    // Content a live screen would REFUSE, from a user id that doesn't exist, in
    // a process with no catalog: this can only resolve if the switch
    // short-circuits on the first line.
    await expect(screenPublishText({ ...args })).resolves.toEqual({ verdict: "allow", reason: null });
  });

  it("off → never `flag`: the moderation queue's trail stays honest", async () => {
    vi.stubEnv("CHAR_PUBLISH_SCREEN", "off");
    const verdict = await screenPublishText({ ...args, kind: "chat", content: "FAKE_SCREEN_FLAG" });
    expect(verdict.verdict).toBe("allow");
    expect(verdict.reason).toBeNull();
  });

  it("unset → THROWS, it does not fall back to a default", async () => {
    // The whole point of the 2026-09-19 rule: an absent switch is a
    // misconfiguration, not a posture. (The boot gate means a real server never
    // reaches this — it refuses to start.)
    vi.stubEnv("CHAR_PUBLISH_SCREEN", "");
    await expect(screenPublishText({ ...args })).rejects.toThrow(/CHAR_PUBLISH_SCREEN is REQUIRED/);
  });

  it("an unrecognised value THROWS rather than reading as on or off", async () => {
    vi.stubEnv("CHAR_PUBLISH_SCREEN", "onn");
    await expect(screenPublishText({ ...args })).rejects.toThrow(/invalid value/);
  });
});
