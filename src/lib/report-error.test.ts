import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alertPaymentAnomaly, discordAnomalyMessage } from "@/lib/report-error";

// The Discord channel of alertPaymentAnomaly: fires exactly when
// DISCORD_BILLING_WEBHOOK_URL is set; the message leads with a compact facts
// line (user / $amount / provider / IPs) + admin deep link so the actor is
// readable without opening the JSON, and keeps the full JSON payload as the
// lossless record — all under Discord's 2000-char limit. The console + Sentry
// channels are covered by billing-wallet-tests and live GlitchTip verification.

const HOOK = "https://discord.com/api/webhooks/123/abc";

describe("discordAnomalyMessage rendering", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("leads with env-stamped title, user/$amount facts + admin link, keeps the JSON blob", () => {
    const msg = discordAnomalyMessage("topup-velocity", {
      userId: "u-42",
      count: 6,
      windowMinutes: 60,
      amountUsd: 50,
      adminUrl: "https://app.example/admin/billing?userId=u-42",
    });
    const [title, facts, link] = msg.split("\n");
    // No CHAR_ENV in the test process → a local dev server.
    expect(title).toBe("🚨 **[dev] payment-anomaly: topup-velocity**");
    expect(facts).toBe("user `u-42` · $50");
    expect(link).toBe("https://app.example/admin/billing?userId=u-42");
    // The lossless record stays.
    expect(msg).toContain('```json');
    expect(msg).toContain('"count":6');
  });

  it("self-serves legacy wallet payloads: µUSD → dollars, source, ref, derived admin link", () => {
    // wallet-went-negative / negative-margin etc. predate payment-watch: they
    // carry userId/amountMicro/source/refId but never built an adminUrl. The
    // renderer must promote all of it centrally.
    const msg = discordAnomalyMessage("wallet-went-negative", {
      userId: "u-9",
      kind: "chargeback",
      source: "stripe",
      refId: "evt_cb1",
      amountMicro: -500_000,
      newBalanceMicro: -300_000,
    });
    const [, facts, link] = msg.split("\n");
    expect(facts).toBe("user `u-9` · $-0.50 · stripe · ref `evt_cb1`");
    expect(link).toMatch(/\/admin\/billing\?userId=u-9$/);
    expect(msg).toContain('"newBalanceMicro":-300000');
  });

  it("stamps the deploy environment from CHAR_ENV", () => {
    vi.stubEnv("CHAR_ENV", "production");
    expect(discordAnomalyMessage("x", {}).split("\n")[0]).toBe(
      "🚨 **[production] payment-anomaly: x**"
    );
    vi.stubEnv("CHAR_ENV", "staging");
    expect(discordAnomalyMessage("x", {}).split("\n")[0]).toBe(
      "🚨 **[staging] payment-anomaly: x**"
    );
  });

  it("surfaces provider + attacking IPs on burst alerts", () => {
    const msg = discordAnomalyMessage("webhook-signature-burst", {
      provider: "stripe",
      count: 5,
      ips: ["1.2.3.4", "5.6.7.8"],
    });
    const facts = msg.split("\n")[1] ?? "";
    expect(facts).toBe("stripe · ip 1.2.3.4, 5.6.7.8");
    expect(msg).toContain('"count":5');
  });

  it("stays under Discord's 2000-char limit on oversized detail", () => {
    const msg = discordAnomalyMessage("big", { blob: "x".repeat(5000) });
    expect(msg.length).toBeLessThan(2000);
  });
});

describe("alertPaymentAnomaly → Discord", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("posts the rendered message to the webhook when the env is set", () => {
    const fetchMock = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("DISCORD_BILLING_WEBHOOK_URL", HOOK);
    alertPaymentAnomaly("test-scope", { userId: "u1", amountMicro: 123 });
    expect(fetchMock).toHaveBeenCalledOnce();
    const call: unknown[] = fetchMock.mock.calls[0] ?? [];
    expect(call[0]).toBe(HOOK);
    const init = call[1] as { method?: string; body?: string } | undefined;
    expect(init?.method).toBe("POST");
    const body = JSON.parse(String(init?.body)) as { content: string };
    expect(body.content).toContain("payment-anomaly: test-scope");
    expect(body.content).toContain("user `u1`");
    expect(body.content).toContain('"amountMicro":123');
  });

  it("skips Discord entirely when the env is unset", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("DISCORD_BILLING_WEBHOOK_URL", "");
    alertPaymentAnomaly("test-scope", {});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never throws even when fetch itself throws synchronously", () => {
    vi.stubGlobal("fetch", () => {
      throw new Error("boom");
    });
    vi.stubEnv("DISCORD_BILLING_WEBHOOK_URL", HOOK);
    expect(() => alertPaymentAnomaly("test-scope", {})).not.toThrow();
  });
});
