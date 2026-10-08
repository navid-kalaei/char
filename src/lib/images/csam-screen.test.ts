// The upload screen's decision table (csam-screen.ts): what each provider
// outcome turns into for the uploader, what gets quarantined, what gets
// reported, who gets told. The provider is the real fake adapter driven by
// marker fixtures; the quarantine (DB), the admin notifier (DB + mail) and the
// error reporter are mocked — the DB-backed suite (scripts/csam-screen-tests.ts)
// proves the rows.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const RECORD = {
  quarantineId: "q-1",
  reportId: "r-1",
  matchedAt: Date.UTC(2026, 9, 8, 12, 0, 0),
  originalSha256: "a".repeat(64),
  originalMd5: "b".repeat(32),
  snapshot: {
    id: "u1",
    found: true,
    email: "uploader@example.test",
    name: "Up Loader",
    handle: "uploader",
    birthdate: "1990-01-01",
    signedUpAt: "2026-01-01T00:00:00.000Z",
    sessions: [],
  },
};
const quarantine = vi.fn<(input: unknown) => Promise<typeof RECORD>>(async () => RECORD);
vi.mock("@/lib/images/csam-quarantine", () => ({
  quarantineUpload: (input: unknown) => quarantine(input),
}));
const notify = vi.fn<(message: { subject: string; text: string; html: string }, scope: string, ctx: unknown) => Promise<void>>(
  async () => {},
);
vi.mock("@/lib/community/reports", () => ({
  notifyAdmins: (message: { subject: string; text: string; html: string }, scope: string, ctx: unknown) =>
    notify(message, scope, ctx),
}));
const hold = vi.fn<(input: { userId: string; reason: string; until: number; placedBy: string }) => Promise<{ until: number }>>(
  async (input) => ({ until: input.until }),
);
vi.mock("@/lib/community/legal-hold", () => ({
  HOLD_DAYS_US: 365,
  SYSTEM_CSAM_SCREEN: "system:csam-screen",
  holdUntil: (days: number, from: number) => from + days * 86_400_000,
  placeHold: (input: { userId: string; reason: string; until: number; placedBy: string }) => hold(input),
}));
const report = vi.fn();
vi.mock("@/lib/report-error", () => ({
  reportError: (...args: unknown[]) => report(...args),
}));

const { screenUploadForCsam, CSAM_REJECTION, CSAM_UNAVAILABLE } = await import("@/lib/images/csam-screen");
const { fakeCsamFixturePng } = await import("@/lib/images/csam-provider");
const { uploadContext } = await import("@/lib/images/upload-context");

const CTX = {
  ...uploadContext(
    new Request("https://char.test/api/personas/p/avatar", {
      headers: { "x-forwarded-for": "198.51.100.23", "user-agent": "UA/1.0" },
    }),
    "persona_avatar",
  ),
  filename: "me.png",
  mime: "image/png",
};

async function screen(kind: "match" | "infra" | "misconfig" | null) {
  const bytes = await fakeCsamFixturePng(kind);
  return screenUploadForCsam({ userId: "u1", stored: bytes, original: Buffer.concat([bytes, Buffer.from("exif")]), ctx: CTX });
}

beforeEach(() => {
  vi.stubEnv("CHAR_CSAM_SCREEN", "on");
  vi.stubEnv("CHAR_CSAM_PROVIDER", "fake");
  quarantine.mockClear();
  notify.mockClear();
  hold.mockClear();
  report.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe("screenUploadForCsam", () => {
  it("clear → ok, nothing quarantined, nothing reported, nobody emailed", async () => {
    expect(await screen(null)).toEqual({ ok: true });
    expect(quarantine).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("match → quarantined WITH the original + request context, generic 422 that never says why", async () => {
    const out = await screen("match");
    expect(out).toEqual(CSAM_REJECTION);
    if (out.ok) return;
    expect(out.status).toBe(422);
    expect(out.message).not.toMatch(/csam|hash|match|illegal|report/i);
    expect(quarantine).toHaveBeenCalledTimes(1);
    const input = quarantine.mock.calls[0]?.[0] as { original: Buffer; ctx: unknown };
    expect(input).toMatchObject({ userId: "u1", provider: "fake", providerRef: "fake-track-id" });
    expect(input.original.subarray(-4).toString()).toBe("exif");
    expect(input.ctx).toMatchObject({ route: "persona_avatar", ip: "198.51.100.23", userAgent: "UA/1.0", filename: "me.png" });
  });

  it("match → an error-tracker event with IDS ONLY (no email, no IP) so a mail outage can't hide it", async () => {
    await screen("match");
    const call = report.mock.calls.find((c) => c[0] === "csam-screen.match");
    expect(call?.[2]).toEqual({ quarantineId: "q-1", reportId: "r-1", userId: "u1" });
    expect(JSON.stringify(call)).not.toMatch(/198\.51\.100\.23|uploader@example/);
  });

  it("match → every admin is emailed the uploader + request context, never the image or a link", async () => {
    await screen("match");
    expect(notify).toHaveBeenCalledTimes(1);
    const [message, scope] = notify.mock.calls[0] ?? [];
    expect(scope).toBe("csam-screen.notify");
    expect(message?.subject).toMatch(/CSAM hash match/);
    for (const field of ["uploader@example.test", "uploader", "198.51.100.23", "UA/1.0", "persona_avatar", "me.png", "q-1", "r-1", "a".repeat(64)]) {
      expect(message?.text).toContain(field);
    }
    expect(message?.text).not.toMatch(/https?:\/\/[^\s]*\/(img|api)\//);
    expect(message?.html).not.toMatch(/<img\b/);
  });

  it("match → the uploader is put on a csam_report legal hold, and the email says until when", async () => {
    await screen("match");
    expect(hold).toHaveBeenCalledTimes(1);
    expect(hold.mock.calls[0]?.[0]).toMatchObject({ userId: "u1", reason: "csam_report", placedBy: "system:csam-screen" });
    const until = hold.mock.calls[0]?.[0].until ?? 0;
    expect(new Date(until).toISOString()).toBe(new Date(RECORD.matchedAt + 365 * 86_400_000).toISOString());
    expect(notify.mock.calls[0]?.[0].text).toContain(`Legal hold until (UTC): ${new Date(until).toISOString()}`);
  });

  it("a failed hold still emails — saying the hold is NOT placed — and pages", async () => {
    hold.mockRejectedValueOnce(new Error("db down"));
    await screen("match");
    expect(report.mock.calls.some((c) => c[0] === "csam-screen.hold-failed")).toBe(true);
    expect(notify.mock.calls[0]?.[0].text).toContain("NOT PLACED");
  });

  it("provider down (timeout/5xx) → 503, ZERO quarantine, a warning-level report, nobody emailed", async () => {
    expect(await screen("infra")).toEqual(CSAM_UNAVAILABLE);
    expect(quarantine).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]?.[0]).toBe("csam-screen.provider-down");
    expect(report.mock.calls[0]?.[3]).toBe("warning");
  });

  it("rejected credential → 503 AND an error report — never 'allowed' (audit F1)", async () => {
    expect(await screen("misconfig")).toEqual(CSAM_UNAVAILABLE);
    expect(quarantine).not.toHaveBeenCalled();
    expect(report.mock.calls[0]?.[0]).toBe("csam-screen.misconfig");
    expect(report.mock.calls[0]?.[3]).toBeUndefined();
  });

  it("an unconfigured provider with the screen ON is a misconfig refusal, not a pass", async () => {
    vi.stubEnv("CHAR_CSAM_PROVIDER", "photodna");
    vi.stubEnv("PHOTODNA_SUBSCRIPTION_KEY", "");
    expect(await screen(null)).toEqual(CSAM_UNAVAILABLE);
    expect(report.mock.calls[0]?.[0]).toBe("csam-screen.misconfig");
  });

  it("a failed quarantine write still refuses the upload, pages, and emails nobody", async () => {
    quarantine.mockRejectedValueOnce(new Error("db down"));
    expect(await screen("match")).toEqual(CSAM_UNAVAILABLE);
    expect(report.mock.calls[0]?.[0]).toBe("csam-screen.quarantine-failed");
    expect(notify).not.toHaveBeenCalled();
  });

  it("screen OFF → the provider is never consulted (even a match fixture passes)", async () => {
    vi.stubEnv("CHAR_CSAM_SCREEN", "off");
    vi.stubEnv("CHAR_CSAM_PROVIDER", "");
    expect(await screen("match")).toEqual({ ok: true });
    expect(quarantine).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it("a blank switch THROWS (mandatory posture) rather than defaulting either way", async () => {
    vi.stubEnv("CHAR_CSAM_SCREEN", "");
    await expect(screen(null)).rejects.toThrow(/CHAR_CSAM_SCREEN is REQUIRED/);
  });
});
