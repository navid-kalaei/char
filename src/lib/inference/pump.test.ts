import { describe, expect, it } from "vitest";
import { pumpTurn, type PumpResult, type PumpHooks } from "./pump";

/** An SSE body from raw event payloads. */
function sse(...events: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      const enc = new TextEncoder();
      for (const e of events) c.enqueue(enc.encode(`data: ${e}\n\n`));
      c.enqueue(enc.encode("data: [DONE]\n\n"));
      c.close();
    },
  });
  return new Response(body, { status: 200 });
}
const textChunk = (t: string) => JSON.stringify({ choices: [{ delta: { content: t } }] });
const finishChunk = (r: string) => JSON.stringify({ choices: [{ delta: {}, finish_reason: r }] });
const usageChunk = (provider: string) =>
  JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 0, provider } });

/** Collect the pump's result and the bytes the client saw. */
async function run(upstream: Response, opts: Parameters<typeof pumpTurn>[2] = {}) {
  let result: PumpResult | undefined;
  const hooks: PumpHooks = {
    cleanReply: (a) => a.trim(),
    finalize: (c) => c,
    persistReply: async () => ({ messageId: "m1", swipeId: 0 }),
    meterTurn: (r) => {
      result = r;
    },
    classifyMidStreamError: (raw) => ({ code: "provider_down", message: raw }),
    classifyTransportError: () => ({ code: "unknown", message: "transport" }),
  };
  const stream = pumpTurn(upstream, hooks, opts);
  let seen = "";
  const dec = new TextDecoder();
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += dec.decode(value, { stream: true });
  }
  // meterTurn is fire-and-forget after close; let the microtask queue drain.
  await new Promise((r) => setTimeout(r, 0));
  return { result: result as PumpResult, seen };
}

describe("empty-stream retry", () => {
  it("retries once when the host accepts and streams nothing", async () => {
    let reopened = 0;
    const { result, seen } = await run(sse(), {
      reopen: async () => {
        reopened += 1;
        return sse(textChunk("second attempt"));
      },
    });
    expect(reopened).toBe(1);
    expect(result.attempts).toBe(2);
    expect(result.cleaned).toBe("second attempt");
    expect(seen).toContain("second attempt");
  });

  it("does NOT retry a refusal — content_filter refuses again", async () => {
    let reopened = 0;
    const { result } = await run(sse(finishChunk("content_filter")), {
      reopen: async () => {
        reopened += 1;
        return sse(textChunk("never reached"));
      },
    });
    expect(reopened).toBe(0);
    expect(result.attempts).toBe(1);
    expect(result.finishReason).toBe("content_filter");
    expect(result.cleaned).toBe("");
  });

  it("does NOT retry a stream that produced text", async () => {
    let reopened = 0;
    const { result } = await run(sse(textChunk("hello"), finishChunk("stop")), {
      reopen: async () => {
        reopened += 1;
        return sse(textChunk("x"));
      },
    });
    expect(reopened).toBe(0);
    expect(result.attempts).toBe(1);
    expect(result.finishReason).toBe("stop");
  });

  it("does NOT retry under a diagnosed mid-stream error", async () => {
    let reopened = 0;
    const { result } = await run(sse(JSON.stringify({ error: { message: "upstream exploded" } })), {
      reopen: async () => {
        reopened += 1;
        return sse(textChunk("x"));
      },
    });
    expect(reopened).toBe(0);
    expect(result.attempts).toBe(1);
  });

  it("leaves the empty result standing when there is nothing to retry with", async () => {
    const { result } = await run(sse(), { reopen: async () => null });
    expect(result.attempts).toBe(1);
    expect(result.cleaned).toBe("");
    // The turn stays non-billable — this is what releases the wallet hold.
    expect(result.assembled).toBe("");
  });

  it("still reports the serving host when the empty completion named one", async () => {
    const { result } = await run(sse(usageChunk("deepseek")));
    expect(result.cleaned).toBe("");
    expect(result.providerUsage?.servedHost).toBe("deepseek");
  });

  it("meters exactly one turn across a retry (no double charge)", async () => {
    let metered = 0;
    const hooks: PumpHooks = {
      cleanReply: (a) => a.trim(),
      finalize: (c) => c,
      persistReply: async () => ({ messageId: "m1", swipeId: 0 }),
      meterTurn: () => {
        metered += 1;
      },
      classifyMidStreamError: () => ({ code: "x", message: "x" }),
      classifyTransportError: () => ({ code: "x", message: "x" }),
    };
    const stream = pumpTurn(sse(), hooks, { reopen: async () => sse(textChunk("ok")) });
    const reader = stream.getReader();
    for (;;) {
      const { done } = await reader.read();
      if (done) break;
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(metered).toBe(1);
  });
});

describe("the notice is built from the finish reason", () => {
  it("hands the hook `length` when the reply was cut at the cap, and appends its result", async () => {
    const seen: (string | null)[] = [];
    const { result, seen: wire } = await run(sse(textChunk("half a sent"), finishChunk("length")), {
      notice: (fr) => {
        seen.push(fr);
        return fr === "length" ? "\u0000NOTICE" : "";
      },
    });
    expect(seen).toEqual(["length"]);
    expect(result.finishReason).toBe("length");
    expect(wire.endsWith("\u0000NOTICE")).toBe(true);
  });

  it("appends nothing when the hook has nothing to say", async () => {
    const { seen: wire } = await run(sse(textChunk("done"), finishChunk("stop")), { notice: () => "" });
    expect(wire.endsWith("done")).toBe(true);
  });
});

describe("an empty turn with a stop reason that explains it", () => {
  it("does NOT retry a `length` empty and reports it on the error channel", async () => {
    let reopened = 0;
    let result: PumpResult | undefined;
    const hooks: PumpHooks = {
      cleanReply: (a) => a.trim(),
      finalize: (c) => c,
      persistReply: async () => ({ messageId: "m1", swipeId: 0 }),
      meterTurn: (r) => { result = r; },
      classifyMidStreamError: (raw) => ({ code: "x", message: raw }),
      classifyTransportError: () => ({ code: "x", message: "x" }),
      emptyFinishError: (fr) => (fr === "length" ? { code: "reply_budget_exhausted", message: "budget" } : null),
    };
    const stream = pumpTurn(sse(finishChunk("length")), hooks, { reopen: async () => { reopened += 1; return sse(textChunk("x")); } });
    let seen = "";
    const dec = new TextDecoder();
    const reader = stream.getReader();
    for (;;) { const { value, done } = await reader.read(); if (done) break; seen += dec.decode(value, { stream: true }); }
    await new Promise((r) => setTimeout(r, 0));
    expect(reopened).toBe(0);
    expect(result?.attempts).toBe(1);
    expect(seen).toContain("reply_budget_exhausted");
  });
});
