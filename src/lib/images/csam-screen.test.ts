// The upload screen's decision table (csam-screen.ts): what each provider
// outcome turns into for the uploader, what gets quarantined, what gets
// reported. The provider is the real fake adapter driven by marker fixtures;
// the quarantine (DB) and the error reporter are mocked — the DB-backed suite
// (scripts/csam-screen-tests.ts) proves the rows.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const quarantine = vi.fn<(input: unknown) => Promise<string>>(async () => "q-1");
vi.mock("@/lib/images/csam-quarantine", () => ({
  quarantineUpload: (input: unknown) => quarantine(input),
}));
const report = vi.fn();
vi.mock("@/lib/report-error", () => ({
  reportError: (...args: unknown[]) => report(...args),
}));

const { screenUploadForCsam, CSAM_REJECTION, CSAM_UNAVAILABLE } = await import("@/lib/images/csam-screen");
const { fakeCsamFixturePng } = await import("@/lib/images/csam-provider");

beforeEach(() => {
  vi.stubEnv("CHAR_CSAM_SCREEN", "on");
  vi.stubEnv("CHAR_CSAM_PROVIDER", "fake");
  quarantine.mockClear();
  report.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe("screenUploadForCsam", () => {
  it("clear → ok, nothing quarantined, nothing reported", async () => {
    expect(await screenUploadForCsam(await fakeCsamFixturePng(null), "u1")).toEqual({ ok: true });
    expect(quarantine).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it("match → quarantined under the uploader, generic 422 that never says why", async () => {
    const out = await screenUploadForCsam(await fakeCsamFixturePng("match"), "u1");
    expect(out).toEqual(CSAM_REJECTION);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.status).toBe(422);
    expect(out.message).not.toMatch(/csam|hash|match|illegal|report/i);
    expect(quarantine).toHaveBeenCalledTimes(1);
    expect(quarantine.mock.calls[0]?.[0]).toMatchObject({ userId: "u1", provider: "fake", providerRef: "fake-track-id" });
  });

  it("provider down (timeout/5xx) → 503, ZERO quarantine, a warning-level report", async () => {
    expect(await screenUploadForCsam(await fakeCsamFixturePng("infra"), "u1")).toEqual(CSAM_UNAVAILABLE);
    expect(quarantine).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]?.[0]).toBe("csam-screen.provider-down");
    expect(report.mock.calls[0]?.[3]).toBe("warning");
  });

  it("rejected credential → 503 AND an error report — never 'allowed' (audit F1)", async () => {
    expect(await screenUploadForCsam(await fakeCsamFixturePng("misconfig"), "u1")).toEqual(CSAM_UNAVAILABLE);
    expect(quarantine).not.toHaveBeenCalled();
    expect(report.mock.calls[0]?.[0]).toBe("csam-screen.misconfig");
    expect(report.mock.calls[0]?.[3]).toBeUndefined();
  });

  it("an unconfigured provider with the screen ON is a misconfig refusal, not a pass", async () => {
    vi.stubEnv("CHAR_CSAM_PROVIDER", "photodna");
    vi.stubEnv("PHOTODNA_SUBSCRIPTION_KEY", "");
    expect(await screenUploadForCsam(await fakeCsamFixturePng(null), "u1")).toEqual(CSAM_UNAVAILABLE);
    expect(report.mock.calls[0]?.[0]).toBe("csam-screen.misconfig");
  });

  it("a failed quarantine write still refuses the upload, and pages", async () => {
    quarantine.mockRejectedValueOnce(new Error("db down"));
    expect(await screenUploadForCsam(await fakeCsamFixturePng("match"), "u1")).toEqual(CSAM_UNAVAILABLE);
    expect(report.mock.calls[0]?.[0]).toBe("csam-screen.quarantine-failed");
  });

  it("screen OFF → the provider is never consulted (even a match fixture passes)", async () => {
    vi.stubEnv("CHAR_CSAM_SCREEN", "off");
    vi.stubEnv("CHAR_CSAM_PROVIDER", "");
    expect(await screenUploadForCsam(await fakeCsamFixturePng("match"), "u1")).toEqual({ ok: true });
    expect(quarantine).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it("a blank switch THROWS (mandatory posture) rather than defaulting either way", async () => {
    vi.stubEnv("CHAR_CSAM_SCREEN", "");
    await expect(screenUploadForCsam(await fakeCsamFixturePng(null), "u1")).rejects.toThrow(/CHAR_CSAM_SCREEN is REQUIRED/);
  });
});
