import { afterEach, describe, expect, it, vi } from "vitest";

// captureServer must be best-effort in every failure mode: no key → silent
// no-op; SDK constructor or capture throwing → swallowed. A throw here would
// take down a queue runner, so these are the load-bearing assertions.

const captureSpy = vi.fn();
const ctorSpy = vi.fn();

vi.mock("posthog-node", () => ({
  PostHog: class {
    constructor(...args: unknown[]) {
      ctorSpy(...args);
    }
    capture = captureSpy;
    on = vi.fn();
  },
}));

async function freshModule() {
  vi.resetModules();
  return import("@/lib/analytics/analytics-server");
}

afterEach(() => {
  vi.unstubAllEnvs();
  captureSpy.mockReset();
  ctorSpy.mockReset();
});

describe("captureServer", () => {
  it("is a no-op without a key (no client constructed, no throw)", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
    const { captureServer } = await freshModule();
    expect(() => captureServer("u1", "job_started", { kind: "task" })).not.toThrow();
    expect(ctorSpy).not.toHaveBeenCalled();
    expect(captureSpy).not.toHaveBeenCalled();
  });

  it("captures with the userId as distinct_id when a key is set", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
    const { captureServer } = await freshModule();
    captureServer("u1", "job_started", { kind: "task" });
    expect(captureSpy).toHaveBeenCalledWith({
      distinctId: "u1",
      event: "job_started",
      properties: { kind: "task" },
    });
  });

  it("never throws when the SDK capture throws", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
    captureSpy.mockImplementation(() => {
      throw new Error("transport down");
    });
    const { captureServer } = await freshModule();
    expect(() => captureServer("u1", "job_failed", { kind: "task" })).not.toThrow();
  });

  it("never throws when the SDK constructor throws (client stays disabled)", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
    ctorSpy.mockImplementation(() => {
      throw new Error("bad init");
    });
    const { captureServer } = await freshModule();
    expect(() => captureServer("u1", "job_started", { kind: "task" })).not.toThrow();
    expect(() => captureServer("u1", "job_started", { kind: "task" })).not.toThrow();
    expect(captureSpy).not.toHaveBeenCalled();
  });
});
