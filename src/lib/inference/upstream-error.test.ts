import { describe, expect, it } from "vitest";
import {
  classifyUpstreamError,
  isConnectionFixable,
  isTimeoutError,
  messageForCode,
} from "@/lib/inference/upstream-error";
import { providerTimeoutMsFor, type CharModel } from "@/lib/billing/char-catalog";

// The bug this suite pins: a generation that ran past OUR abort budget surfaced
// as a synthetic 504, which classified as `provider_down` ("the AI provider is
// having trouble") — so a model that simply thinks for too long looked like an
// outage, in the user's message, in the logs, and in the run record. A timeout
// is its own code now, and the budget is per-model rather than one flat number.

describe("timeout classification", () => {
  it("classifies our synthetic 504 abort as a timeout, not a provider outage", () => {
    // The exact body provider.ts emits when AbortSignal.timeout fires.
    const { code, message } = classifyUpstreamError(
      504,
      JSON.stringify({ error: { message: "Upstream generation timed out" } }),
    );
    expect(code).toBe("timeout");
    expect(message).toBe(messageForCode("timeout"));
    // The old behaviour, spelled out so a regression is unmistakable.
    expect(code).not.toBe("provider_down");
  });

  it("treats a gateway 408 the same way", () => {
    expect(classifyUpstreamError(408, "").code).toBe("timeout");
  });

  it("still calls a real 5xx a provider problem", () => {
    expect(classifyUpstreamError(500, "internal server error").code).toBe("provider_down");
    expect(classifyUpstreamError(503, "upstream unavailable").code).toBe("provider_down");
  });

  it("does not let the word 'timeout' in a rate-limit body outrank the 429", () => {
    // Providers commonly say "rate limit exceeded, retry after timeout" — that is
    // a rate limit, and telling the user to shorten their prompt would be wrong.
    expect(classifyUpstreamError(429, "rate limit exceeded; connection timeout").code).toBe(
      "rate_limit",
    );
  });

  it("sniffs a timeout out of an unstatused body (mid-stream SSE error)", () => {
    expect(classifyUpstreamError(null, "the operation was aborted due to timeout").code).toBe(
      "timeout",
    );
  });
});

describe("isTimeoutError", () => {
  it("recognises AbortSignal.timeout's DOMException by name", () => {
    const err = new Error("The operation was aborted");
    err.name = "TimeoutError";
    expect(isTimeoutError(err)).toBe(true);
  });

  it("recognises a manual abort", () => {
    const err = new Error("aborted");
    err.name = "AbortError";
    expect(isTimeoutError(err)).toBe(true);
  });

  it("unwraps undici's `fetch failed` cause chain", () => {
    const cause = new Error("timed out");
    cause.name = "TimeoutError";
    expect(isTimeoutError(new Error("fetch failed", { cause }))).toBe(true);
  });

  it("does not claim ordinary failures", () => {
    expect(isTimeoutError(new Error("ECONNREFUSED"))).toBe(false);
    expect(isTimeoutError(null)).toBe(false);
    expect(isTimeoutError("timed out")).toBe(false); // a string is not an error
  });
});

describe("providerTimeoutMsFor", () => {
  const model = (over: Partial<CharModel>): CharModel => ({
    id: "m",
    name: "m",
    description: "",
    enabled: true,
    showToUsers: true,
    price: { inputPerMillion: 1, outputPerMillion: 1 },
    backends: [],
    ...over,
  });

  it("leaves a plain model on the base budget", () => {
    expect(providerTimeoutMsFor(model({}), 60_000, 150_000)).toBe(60_000);
    // reasoning-flagged is what stretches it — a multiplier alone must not.
    expect(providerTimeoutMsFor(model({ reasoningReserveMultiplier: 3 }), 60_000, 150_000)).toBe(
      60_000,
    );
  });

  it("stretches a reasoning model by its own reserve multiplier", () => {
    expect(
      providerTimeoutMsFor(model({ reasoning: true, reasoningReserveMultiplier: 2 }), 60_000, 150_000),
    ).toBe(120_000);
  });

  it("never exceeds the caller's ceiling", () => {
    // char-prime's real shape: reasoning + 3x. 180s of budget, capped at the
    // chain ceiling — the reserve sweep (RESERVE_TTL_MIN) must not race a call.
    expect(
      providerTimeoutMsFor(model({ reasoning: true, reasoningReserveMultiplier: 3 }), 60_000, 150_000),
    ).toBe(150_000);
  });

  it("ignores a nonsense multiplier below 1 instead of shrinking the budget", () => {
    expect(
      providerTimeoutMsFor(model({ reasoning: true, reasoningReserveMultiplier: 0 }), 60_000, 150_000),
    ).toBe(60_000);
  });
});

describe("routing_unavailable (OpenRouter routing funnel, measured 2026-09-06)", () => {
  // The verbatim body of a max_price miss — a 404 that the status ladder would
  // otherwise call `model` ("pick a different model in Connection settings").
  const MAX_PRICE_MISS = JSON.stringify({
    error: {
      message: "No endpoints found that satisfy the max price for this request",
      code: 404,
      metadata: { routing_funnel: [{ step: "Initial Endpoints", endpoint_count: 19 }], failed_routing_step: "Filter by Max Price" },
    },
  });
  const CLOSED_PIN_MISS = JSON.stringify({
    error: {
      message: "No endpoints found for deepseek/deepseek-v4-pro-0813.",
      code: 404,
      metadata: { routing_funnel: [{ step: "Filter by Fallback", endpoint_count: 0 }] },
    },
  });

  it("classifies a max_price miss by its body, before the 404 → model ladder", () => {
    const e = classifyUpstreamError(404, MAX_PRICE_MISS);
    expect(e.code).toBe("routing_unavailable");
    expect(e.message).toMatch(/price ceiling/);
  });

  it("classifies a closed-pin / guardrail miss the same way", () => {
    expect(classifyUpstreamError(404, CLOSED_PIN_MISS).code).toBe("routing_unavailable");
  });

  it("still calls a plain unknown model `model`", () => {
    expect(classifyUpstreamError(404, JSON.stringify({ error: { message: "Model not found", code: 404 } })).code).toBe("model");
  });

  it("is not something the user fixes in Connection settings", () => {
    expect(isConnectionFixable("routing_unavailable")).toBe(false);
  });
});
