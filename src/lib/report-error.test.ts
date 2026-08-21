import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alertPaymentAnomaly, discordAnomalyMessage, resetAlertThrottle } from "@/lib/report-error";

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
      adminUrl: "https://app.example/admin/billing?user=u-42",
    });
    const [title, facts, link] = msg.split("\n");
    // No CHAR_ENV in the test process → a local dev server.
    expect(title).toBe("🚨 **[dev] payment-anomaly: topup-velocity**");
    expect(facts).toBe("user `u-42` · $50");
    expect(link).toBe("https://app.example/admin/billing?user=u-42");
    // The lossless record stays.
    expect(msg).toContain('```json');
    expect(msg).toContain('"count":6');
  });

  it("self-serves legacy wallet payloads: µUSD → dollars, source, ref, billing link", () => {
    // wallet-went-negative / negative-margin etc. predate payment-watch: they
    // carry userId/amountMicro/source/refId but never built an adminUrl. The
    // renderer must promote all of it centrally.
    //
    // The link is UN-preselected since §10 A2: the billing page selects by
    // `user.short_id` and `detail.userId` is the uuid, which this renderer
    // cannot resolve (it is synchronous, on the money path, and must never
    // throw). Producers that CAN resolve pass a ready `adminUrl` — asserted in
    // the test above. The uuid stays on the facts line either way.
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
    expect(link).toMatch(/\/admin\/billing$/);
    expect(msg).toContain('"newBalanceMicro":-300000');
  });

  it("renders margin-sweep payloads with a readable facts line (C10)", () => {
    // realized-margin-thin/-loss used to arrive with an EMPTY facts line — the
    // model id only inside the truncated JSON blob. The facts line must now name
    // the offender and its numbers in the text a human reads at a glance.
    const msg = discordAnomalyMessage("realized-margin-thin", {
      group: "llm_task|char-rp",
      product: "llm_task",
      model: "char-rp",
      ratio: 1.25,
      revenueMicro: 5_000_000,
      costMicro: 4_000_000,
      lossMicroPerDay: 0,
    });
    const [, facts] = msg.split("\n");
    expect(facts).toBe("model `char-rp` · llm_task · ratio 1.25× · rev $5.00 / cogs $4.00");
    // A LOSS group additionally names the bleed rate.
    const loss = discordAnomalyMessage("realized-margin-loss", {
      model: "char-rp",
      ratio: 0.5,
      lossMicroPerDay: 428_571,
    });
    expect(loss.split("\n")[1]).toContain("bleeding $0.43/day");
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
    resetAlertThrottle();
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

// N1: without a throttle, one underwater model with traffic fires per DEBIT,
// floods the webhook into Discord's rate limit, and every OTHER alert is
// silently dropped during the exact incident the channel exists for.
describe("alertPaymentAnomaly throttle (N1)", () => {
  let logged: string[];
  beforeEach(() => {
    resetAlertThrottle();
    logged = [];
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
      logged.push(a.map((x) => String(x)).join(" "));
    });
    vi.stubEnv("DISCORD_BILLING_WEBHOOK_URL", HOOK);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const posts = (m: ReturnType<typeof vi.fn>) =>
    m.mock.calls.map((c) => JSON.parse(String((c[1] as { body?: string }).body)) as { content: string });

  it("posts once per (scope, key) and keeps the console log lossless", () => {
    const fetchMock = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", fetchMock);
    for (let i = 0; i < 5; i++) {
      alertPaymentAnomaly("negative-margin", { model: "char-mini", refId: `turn-${i}` });
    }
    expect(fetchMock).toHaveBeenCalledOnce();
    // The lossless record is unthrottled: every occurrence is in the container log.
    expect(logged.filter((l) => l.includes("negative-margin"))).toHaveLength(5);
  });

  it("does not let one problem suppress a different one", () => {
    const fetchMock = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", fetchMock);
    // Same scope, different model — two distinct problems.
    alertPaymentAnomaly("negative-margin", { model: "char-mini" });
    alertPaymentAnomaly("negative-margin", { model: "char-max" });
    // Different scope entirely (a breaker trip must never be eaten by a margin flood).
    alertPaymentAnomaly("wallet-went-negative", { userId: "u-1" });
    alertPaymentAnomaly("wallet-went-negative", { userId: "u-2" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    // ...but a repeat of one of them still collapses.
    alertPaymentAnomaly("wallet-went-negative", { userId: "u-1" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("carries the suppressed count on the next allowed post", () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", fetchMock);
    for (let i = 0; i < 4; i++) alertPaymentAnomaly("negative-margin", { model: "char-mini" });
    expect(fetchMock).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(11 * 60_000); // past the ~10 min window
    alertPaymentAnomaly("negative-margin", { model: "char-mini" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const second = posts(fetchMock)[1]?.content ?? "";
    expect(second).toContain("+3 suppressed");
    expect(second).toContain('"suppressedCount":3');
    // ...and the count resets after it has been reported.
    vi.advanceTimersByTime(11 * 60_000);
    alertPaymentAnomaly("negative-margin", { model: "char-mini" });
    expect(posts(fetchMock)[2]?.content ?? "").not.toContain("suppressed");
  });

  it("never throws on a hostile payload (the throttle must not break the money path)", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(undefined));
    const circular: Record<string, unknown> = { model: { toString: null } };
    circular.self = circular;
    expect(() => alertPaymentAnomaly("negative-margin", circular)).not.toThrow();
  });
});
