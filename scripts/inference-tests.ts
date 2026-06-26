// Pure-unit tests for the Phase 2 inference seam's SSE/JSON synthesis
// (docs/archive/sillytavern-decoupling/st-decoupling-and-character-storage.md §5c). Tests the
// provider-independent half — partsToSseResponse / partsToJsonResponse — by
// feeding a mock GenPart stream. No AI SDK, no provider, no network. This is the
// logic the chat route's reader + the summariser parser consume, so it must
// match the OpenAI SSE/JSON shape exactly.
//
//   npm run test:inference

import { partsToSseResponse, partsToJsonResponse, fullStreamToParts, type GenPart } from "../src/lib/inference/provider.ts";
import { streamText } from "ai";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

async function* mock(parts: GenPart[]): AsyncGenerator<GenPart> {
  for (const p of parts) yield p;
}

// Parse the synthesized SSE the way the chat route does: split on \n\n, take
// data: lines, JSON.parse, collect deltas + usage + error.
async function readSse(res: Response) {
  const raw = await res.text();
  const deltas: string[] = [];
  let usage: Record<string, number> | null = null;
  let error: string | null = null;
  let done = false;
  for (const event of raw.split("\n\n")) {
    const data = event
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    if (data === "[DONE]") {
      done = true;
      continue;
    }
    const json = JSON.parse(data);
    if (json.error?.message) error = json.error.message;
    if (json.usage) usage = json.usage;
    const d = json.choices?.[0]?.delta?.content;
    if (d) deltas.push(d);
  }
  return { deltas, usage, error, done };
}

async function main() {
  // --- streaming: text + usage ---------------------------------------------
  {
    const res = await partsToSseResponse(
      mock([
        { type: "text", text: "Hello" },
        { type: "text", text: ", world" },
        { type: "usage", promptTokens: 12, completionTokens: 3, costUsd: 0.0004 },
      ])
    );
    check("stream: status 200", res.status === 200);
    check("stream: content-type is event-stream", (res.headers.get("content-type") || "").includes("text/event-stream"));
    const { deltas, usage, done } = await readSse(res);
    check("stream: deltas assemble to full text", deltas.join("") === "Hello, world", deltas.join(""));
    check("stream: usage chunk present", usage?.prompt_tokens === 12 && usage?.completion_tokens === 3);
    check("stream: total_tokens summed", usage?.total_tokens === 15);
    check("stream: openrouter cost passed through", usage?.cost === 0.0004);
    check("stream: terminated with [DONE]", done === true);
  }

  // --- streaming: usage without cost omits the cost field ------------------
  {
    const res = await partsToSseResponse(
      mock([
        { type: "text", text: "hi" },
        { type: "usage", promptTokens: 5, completionTokens: 1, costUsd: null },
      ])
    );
    const { usage } = await readSse(res);
    check("stream: null cost omitted (route falls back to estimate)", usage !== null && !("cost" in (usage as object)));
  }

  // --- pre-stream error → non-ok Response (route fails over / classifies) ---
  {
    const res = await partsToSseResponse(mock([{ type: "error", status: 401, message: "bad key" }]));
    check("pre-stream error: NOT 200 (failover-able)", res.status === 401);
    const body = await res.json();
    check("pre-stream error: carries error.message", body?.error?.message === "bad key");
  }
  {
    // error with sub-400 status maps to 502 so classifyUpstreamError treats it as infra
    const res = await partsToSseResponse(mock([{ type: "error", status: 0, message: "transport" }]));
    check("pre-stream error: sub-400 status → 502", res.status === 502);
  }

  // --- mid-stream error (text already sent) → 200 + inline error chunk -----
  {
    const res = await partsToSseResponse(
      mock([
        { type: "text", text: "partial" },
        { type: "error", status: 500, message: "blew up mid-stream" },
      ])
    );
    check("mid-stream error: stays 200 (text already committed)", res.status === 200);
    const { deltas, error, done } = await readSse(res);
    check("mid-stream error: partial text preserved", deltas.join("") === "partial");
    check("mid-stream error: error surfaced inline", error === "blew up mid-stream");
    check("mid-stream error: still terminated [DONE]", done === true);
  }

  // --- non-stream JSON: accumulate text + usage ----------------------------
  {
    const res = await partsToJsonResponse(
      mock([
        { type: "text", text: "Sum" },
        { type: "text", text: "mary." },
        { type: "usage", promptTokens: 100, completionTokens: 20, costUsd: null },
      ])
    );
    check("json: status 200", res.status === 200);
    const j = await res.json();
    check("json: choices[0].message.content assembled", j.choices?.[0]?.message?.content === "Summary.");
    check("json: usage counts present", j.usage?.prompt_tokens === 100 && j.usage?.completion_tokens === 20);
    check("json: total summed", j.usage?.total_tokens === 120);
  }

  // --- non-stream pre-stream error → non-ok JSON ---------------------------
  {
    const res = await partsToJsonResponse(mock([{ type: "error", status: 429, message: "rate limited" }]));
    check("json error: status 429", res.status === 429);
    const j = await res.json();
    check("json error: error.message present", j?.error?.message === "rate limited");
  }

  // --- AI SDK fullStream → GenPart translation (real streamText, mock model) -
  // Guards the SDK-facing half of provider.ts against version drift: drives a
  // mock LanguageModelV3 through real streamText and asserts fullStreamToParts
  // maps text-delta→text, finish-step usage (inputTokens/outputTokens), and the
  // OpenRouter cost in providerMetadata. No network, no real provider.
  const mockModel = (chunks: unknown[]) =>
    new MockLanguageModelV3({
      doStream: async () => ({
        stream: simulateReadableStream({ chunks: chunks as never[], initialDelayInMs: 0, chunkDelayInMs: 0 }),
      }),
    });
  const drain = async (fullStream: AsyncIterable<unknown>) => {
    const out: GenPart[] = [];
    for await (const p of fullStreamToParts(fullStream as never)) out.push(p);
    return out;
  };

  {
    const result = streamText({
      model: mockModel([
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "0" },
        { type: "text-delta", id: "0", delta: "Hel" },
        { type: "text-delta", id: "0", delta: "lo!" },
        { type: "text-end", id: "0" },
        {
          type: "finish",
          finishReason: "stop",
          usage: {
            inputTokens: { total: 42, noCache: 42, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 7, text: 7, reasoning: 0 },
          },
          providerMetadata: { openrouter: { usage: { cost: 0.0009 } } },
        },
      ]),
      prompt: "hi",
    });
    const parts = await drain(result.fullStream);
    const text = parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("");
    const usage = parts.find((p) => p.type === "usage") as
      | { promptTokens: number; completionTokens: number; costUsd: number | null }
      | undefined;
    check("sdk: text-delta parts assemble via .text", text === "Hello!", text);
    check("sdk: finish-step usage maps inputTokens→promptTokens", usage?.promptTokens === 42);
    check("sdk: finish-step usage maps outputTokens→completionTokens", usage?.completionTokens === 7);
    check("sdk: openrouter cost extracted from providerMetadata", usage?.costUsd === 0.0009);
  }

  {
    // No OpenRouter metadata → costUsd null (route falls back to token estimate).
    const result = streamText({
      model: mockModel([
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "0" },
        { type: "text-delta", id: "0", delta: "ok" },
        { type: "text-end", id: "0" },
        {
          type: "finish",
          finishReason: "stop",
          usage: {
            inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
        },
      ]),
      prompt: "hi",
    });
    const usage = (await drain(result.fullStream)).find((p) => p.type === "usage") as
      | { costUsd: number | null }
      | undefined;
    check("sdk: no provider cost → costUsd null", usage?.costUsd === null);
  }

  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
