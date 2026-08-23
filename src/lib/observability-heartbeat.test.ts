// The heartbeat's contract: skip without a usable DSN/with the opt-out;
// send-only without the API token; ok when the canary is stored; failed —
// with a Discord scream — when it never lands. Sentry + fetch + time are all
// injected, so no network and no SDK init.
import { afterEach, describe, expect, it, vi } from "vitest";
import { runObservabilityHeartbeat, __resetHeartbeatForTest } from "@/lib/observability-heartbeat";

const GOOD_DSN = "http://4116db96238642319b748a31f499607c@localhost:8010/1";

const baseDeps = () => ({
  capture: () => "e".repeat(32),
  flush: async () => true,
  sleep: async () => {},
});

const jsonRes = (status: number, body?: unknown) =>
  ({ status, ok: status >= 200 && status < 300, json: async () => body }) as Response;

const PROJECTS = [{ id: 1, slug: "loob", organization: { slug: "loob" } }];

afterEach(() => {
  vi.unstubAllEnvs();
  __resetHeartbeatForTest();
});

describe("runObservabilityHeartbeat", () => {
  it("skips on the opt-out and on an unusable DSN", async () => {
    vi.stubEnv("CHAR_ALLOW_NO_OBSERVABILITY", "1");
    expect((await runObservabilityHeartbeat(baseDeps())).status).toBe("skipped");
    vi.stubEnv("CHAR_ALLOW_NO_OBSERVABILITY", "");
    vi.stubEnv("SENTRY_DSN", "");
    expect((await runObservabilityHeartbeat(baseDeps())).status).toBe("skipped");
  });

  it("degrades to send-only without the API token", async () => {
    vi.stubEnv("CHAR_ALLOW_NO_OBSERVABILITY", "");
    vi.stubEnv("SENTRY_DSN", GOOD_DSN);
    vi.stubEnv("GLITCHTIP_API_TOKEN", "");
    const r = await runObservabilityHeartbeat(baseDeps());
    expect(r.status).toBe("sent-only");
  });

  it("returns ok when the canary is stored", async () => {
    vi.stubEnv("CHAR_ALLOW_NO_OBSERVABILITY", "");
    vi.stubEnv("SENTRY_DSN", GOOD_DSN);
    vi.stubEnv("GLITCHTIP_API_TOKEN", "tok");
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) =>
      String(url).endsWith("/api/0/projects/") ? jsonRes(200, PROJECTS) : jsonRes(200, {}),
    ) as unknown as typeof fetch;
    const r = await runObservabilityHeartbeat({ ...baseDeps(), fetchImpl });
    expect(r.status).toBe("ok");
  });

  it("fails (and screams) when the canary is never stored", async () => {
    vi.stubEnv("CHAR_ALLOW_NO_OBSERVABILITY", "");
    vi.stubEnv("SENTRY_DSN", GOOD_DSN);
    vi.stubEnv("GLITCHTIP_API_TOKEN", "tok");
    vi.stubEnv("DISCORD_BILLING_WEBHOOK_URL", ""); // Discord seam no-ops cleanly
    let t = 0;
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) =>
      String(url).endsWith("/api/0/projects/") ? jsonRes(200, PROJECTS) : jsonRes(404, {}),
    ) as unknown as typeof fetch;
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await runObservabilityHeartbeat({
      ...baseDeps(),
      fetchImpl,
      now: () => (t += 30_000), // three polls then deadline
    });
    expect(r.status).toBe("failed");
    expect(err).toHaveBeenCalledWith(expect.stringContaining("errors are being DROPPED"));
    err.mockRestore();
  });

  it("fails when the token is rejected", async () => {
    vi.stubEnv("CHAR_ALLOW_NO_OBSERVABILITY", "");
    vi.stubEnv("SENTRY_DSN", GOOD_DSN);
    vi.stubEnv("GLITCHTIP_API_TOKEN", "tok");
    vi.stubEnv("DISCORD_BILLING_WEBHOOK_URL", "");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => jsonRes(401, {})) as unknown as typeof fetch;
    const r = await runObservabilityHeartbeat({ ...baseDeps(), fetchImpl });
    expect(r.status).toBe("failed");
    err.mockRestore();
  });
});
