import { describe, expect, it } from "vitest";
import {
  classifyUpstreamError,
  failureCodeForThrown,
  isConnectionFixable,
  isManagedCredentialFailure,
  isTimeoutError,
  messageForCode,
} from "@/lib/inference/upstream-error";
import { APICallError, RetryError } from "ai";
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

// 2026-11-03: a managed chat turn showed "This conversation is too long for the
// selected model's context window" on a 20k-token prompt to a 1M-window model.
// The real cause was the OpenRouter key's DAILY limit (a 402) — the overflow
// sniff's `tokens.{0,30}exceed` matched "Prompt tokens limit exceeded".
describe("key spend limits are quota, never context_overflow", () => {
  const DAILY_LIMIT_402 = JSON.stringify({
    error: {
      message:
        "Prompt tokens limit exceeded: 21585 > 19682. To increase, visit https://openrouter.ai/settings/keys and adjust the key's daily limit",
    },
  });
  const AFFORD_402 = JSON.stringify({
    error: {
      message:
        "This request requires more credits, or fewer max_tokens. You requested up to 16384 tokens, but can only afford 9000.",
    },
  });

  it("classifies OpenRouter's key daily-limit 402 as quota", () => {
    const e = classifyUpstreamError(402, DAILY_LIMIT_402);
    expect(e.code).toBe("quota");
    expect(e.message).not.toMatch(/context window/);
  });

  it("classifies the same body as quota mid-stream (no status)", () => {
    expect(classifyUpstreamError(null, DAILY_LIMIT_402).code).toBe("quota");
  });

  it("never reads a 402 as context_overflow, whatever the body says about tokens", () => {
    expect(classifyUpstreamError(402, AFFORD_402).code).toBe("quota");
    expect(classifyUpstreamError(402, '{"error":{"message":"maximum context length exceeded"}}').code).toBe("quota");
  });

  it("still classifies a real overflow (400) as context_overflow", () => {
    const body = '{"error":{"message":"This model\'s maximum context length is 8192 tokens. However, you requested 9000 tokens"}}';
    expect(classifyUpstreamError(400, body).code).toBe("context_overflow");
  });

  it("treats credential codes as ours on the managed path, everything else as-is", () => {
    for (const c of ["auth", "no_key", "quota"] as const) expect(isManagedCredentialFailure(c)).toBe(true);
    for (const c of ["context_overflow", "rate_limit", "provider_down", "model", "bad_request"] as const) {
      expect(isManagedCredentialFailure(c)).toBe(false);
    }
    // The code the managed path swaps in must not point at Connection settings.
    expect(isConnectionFixable("provider_down")).toBe(false);
  });
});

// Every way an AI SDK call can THROW maps to one short usage_event failure code
// (2026-10-12): before this, a 402 credit-reserve refusal, a dead socket and the
// SDK's own exhausted retries wrote no row at all, so the creator build's retry
// rate could only be guessed from GlitchTip.
describe("failureCodeForThrown — one code per way a model call can throw", () => {
  const api = (statusCode: number | undefined, responseBody?: string, cause?: unknown) =>
    new APICallError({ message: "x", url: "u", requestBodyValues: {}, statusCode, responseBody, cause });

  it("keeps the code the timeout rows already use for our abort budget", () => {
    expect(failureCodeForThrown(new DOMException("The operation was aborted due to timeout", "TimeoutError"))).toBe(
      "timeout",
    );
  });

  it("classifies a provider response off status + body and keeps the status", () => {
    expect(
      failureCodeForThrown(api(402, '{"error":{"message":"This request would exceed your available credits"}}')),
    ).toBe("quota:402");
    expect(failureCodeForThrown(api(429, ""))).toBe("rate_limit:429");
    expect(failureCodeForThrown(api(502, ""))).toBe("provider_down:502");
  });

  it("marks the SDK's own retries as exhausted around the last failure", () => {
    const last = api(429, "");
    const err = new RetryError({ message: "x", reason: "maxRetriesExceeded", errors: [last, last, last] });
    expect(failureCodeForThrown(err)).toBe("retry_exhausted:rate_limit:429");
  });

  it("names the errno of a dead socket, through the SDK's and undici's wrappers", () => {
    const dns = Object.assign(new Error("getaddrinfo ENOTFOUND openrouter.ai"), { code: "ENOTFOUND" });
    expect(failureCodeForThrown(api(undefined, undefined, new TypeError("fetch failed", { cause: dns })))).toBe(
      "network:ENOTFOUND",
    );
  });

  it("never carries prose: an unknown error is its name only", () => {
    expect(failureCodeForThrown(new RangeError("provider body text that must not land in the log"))).toBe(
      "error:RangeError",
    );
    expect(failureCodeForThrown("not even an error")).toBe("error:unknown");
  });
});
