// The boot gate must refuse every misconfigured-observability state (missing,
// malformed, dashed-key, rejected, unreachable) and pass only a live 2xx probe
// or the explicit opt-out. Each branch here maps to a way the 2026-08-22
// incident could recur silently.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyProbeStatus,
  parseDsn,
  probeIngest,
  verifyObservabilityAtBoot,
} from "@/lib/observability-gate";

const GOOD_DSN = "http://4116db96238642319b748a31f499607c@localhost:8010/1";

const okFetch = (status: number) =>
  vi.fn(async () => ({ status }) as Response) as unknown as typeof fetch;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("parseDsn", () => {
  it("parses a valid DSN into origin/key/project", () => {
    expect(parseDsn(GOOD_DSN)).toEqual({
      origin: "http://localhost:8010",
      key: "4116db96238642319b748a31f499607c",
      projectId: "1",
    });
  });

  it("rejects a dashed GlitchTip key (the silent-SDK-no-op gotcha)", () => {
    const r = parseDsn("http://4116db96-2386-4231-9b74-8a31f499607c@localhost:8010/1");
    expect(r).toHaveProperty("error");
    if ("error" in r) expect(r.error).toMatch(/dash/i);
  });

  it("rejects malformed shapes", () => {
    for (const bad of ["", "not-a-dsn", "http://localhost:8010/1", "http://key@host/notanumber"]) {
      expect(parseDsn(bad)).toHaveProperty("error");
    }
  });
});

describe("classifyProbeStatus", () => {
  it("passes 2xx", () => {
    expect(classifyProbeStatus(200).ok).toBe(true);
  });
  it("is fatal on 401/403/404 (rejected DSN) and every other non-2xx", () => {
    for (const s of [401, 403, 404, 400, 429, 500, 503]) {
      expect(classifyProbeStatus(s).ok).toBe(false);
    }
  });
});

describe("probeIngest", () => {
  const dsn = { origin: "http://localhost:8010", key: "k", projectId: "1" };

  it("succeeds on 2xx", async () => {
    expect((await probeIngest(dsn, okFetch(200))).ok).toBe(true);
  });

  it("does NOT retry a rejected key (403 never heals)", async () => {
    const f = okFetch(403);
    const r = await probeIngest(dsn, f);
    expect(r.ok).toBe(false);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("retries then fails fatal when the backend is unreachable", async () => {
    const f = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const r = await probeIngest(dsn, f);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fatalReason).toMatch(/UNREACHABLE/);
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe("verifyObservabilityAtBoot", () => {
  it("throws when SENTRY_DSN is missing", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    vi.stubEnv("CHAR_ALLOW_NO_OBSERVABILITY", "");
    await expect(verifyObservabilityAtBoot(okFetch(200))).rejects.toThrow(/REQUIRED/);
  });

  it("throws when SENTRY_DSN is malformed", async () => {
    vi.stubEnv("SENTRY_DSN", "not-a-dsn");
    vi.stubEnv("CHAR_ALLOW_NO_OBSERVABILITY", "");
    await expect(verifyObservabilityAtBoot(okFetch(200))).rejects.toThrow(/invalid/);
  });

  it("throws when the probe is rejected", async () => {
    vi.stubEnv("SENTRY_DSN", GOOD_DSN);
    vi.stubEnv("CHAR_ALLOW_NO_OBSERVABILITY", "");
    await expect(verifyObservabilityAtBoot(okFetch(403))).rejects.toThrow(/REJECTED/);
  });

  it("passes on a live 2xx probe", async () => {
    vi.stubEnv("SENTRY_DSN", GOOD_DSN);
    vi.stubEnv("CHAR_ALLOW_NO_OBSERVABILITY", "");
    await expect(verifyObservabilityAtBoot(okFetch(200))).resolves.toBeUndefined();
  });

  it("skips everything on the explicit opt-out (no fetch at all)", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    vi.stubEnv("CHAR_ALLOW_NO_OBSERVABILITY", "1");
    const f = okFetch(500);
    await expect(verifyObservabilityAtBoot(f)).resolves.toBeUndefined();
    expect(f).not.toHaveBeenCalled();
  });
});

// ── Trace platform (Langfuse) gate ───────────────────────────────────────────
import { verifyTracePlatformAtBoot } from "@/lib/observability-gate";

const stubLangfuse = (kind: string, host = "", pk = "", sk = "") => {
  vi.stubEnv("CHAR_PROMPT_PLATFORM", kind);
  vi.stubEnv("LANGFUSE_HOST", host);
  vi.stubEnv("LANGFUSE_PUBLIC_KEY", pk);
  vi.stubEnv("LANGFUSE_SECRET_KEY", sk);
  vi.stubEnv("CHAR_ALLOW_NO_OBSERVABILITY", "");
};

describe("verifyTracePlatformAtBoot", () => {
  it("is inert when the platform is off/fake", async () => {
    for (const kind of ["", "fake", "  FAKE  "]) {
      stubLangfuse(kind);
      const f = okFetch(500);
      await expect(verifyTracePlatformAtBoot(f)).resolves.toBeUndefined();
      expect(f).not.toHaveBeenCalled();
    }
  });

  it("throws NOW on an invalid platform value (not at first lazy use)", async () => {
    stubLangfuse("langfoose");
    await expect(verifyTracePlatformAtBoot(okFetch(200))).rejects.toThrow(/Invalid CHAR_PROMPT_PLATFORM/);
  });

  it("throws when langfuse is on but a key is missing", async () => {
    stubLangfuse("langfuse", "http://localhost:3100", "pk-lf-x", "");
    await expect(verifyTracePlatformAtBoot(okFetch(200))).rejects.toThrow(/LANGFUSE_SECRET_KEY/);
  });

  it("throws when the keys are rejected (401/403)", async () => {
    stubLangfuse("langfuse", "http://localhost:3100", "pk-lf-x", "sk-lf-x");
    await expect(verifyTracePlatformAtBoot(okFetch(401))).rejects.toThrow(/REJECTED/);
  });

  it("throws when the backend is unreachable (self-hosted: block everywhere)", async () => {
    stubLangfuse("langfuse", "http://localhost:3100", "pk-lf-x", "sk-lf-x");
    const f = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    await expect(verifyTracePlatformAtBoot(f)).rejects.toThrow(/UNREACHABLE/);
    expect(f).toHaveBeenCalledTimes(2); // the flaky class retries once
  });

  it("passes on a live 2xx probe", async () => {
    stubLangfuse("langfuse", "http://localhost:3100/", "pk-lf-x", "sk-lf-x");
    await expect(verifyTracePlatformAtBoot(okFetch(200))).resolves.toBeUndefined();
  });

  it("skips on the explicit opt-out", async () => {
    stubLangfuse("langfuse", "", "", "");
    vi.stubEnv("CHAR_ALLOW_NO_OBSERVABILITY", "1");
    const f = okFetch(500);
    await expect(verifyTracePlatformAtBoot(f)).resolves.toBeUndefined();
    expect(f).not.toHaveBeenCalled();
  });
});
