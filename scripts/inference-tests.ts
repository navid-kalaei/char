// Pure-unit tests for the Phase 2 inference seam's SSE/JSON synthesis
// (docs/archive/sillytavern-decoupling/st-decoupling-and-character-storage.md §5c). Tests the
// provider-independent half — partsToSseResponse / partsToJsonResponse — by
// feeding a mock GenPart stream. No AI SDK, no provider, no network. This is the
// logic the chat route's reader + the summariser parser consume, so it must
// match the OpenAI SSE/JSON shape exactly.
//
//   npm run test:inference

import {
  partsToSseResponse,
  partsToJsonResponse,
  fullStreamToParts,
  structuredGenerateWithModel,
  markedTextGenerateWithModel,
  resolveBaseUrl,
  buildModel,
  nativeListModels,
  type GenPart,
} from "../src/lib/inference/provider.ts";
import {
  normalizeFinishReason,
  __setFinishReasonUnknownLogger,
} from "../src/lib/inference/finish-reason.ts";
import { structuredExtractionCapability } from "../src/lib/connection/model-capabilities.ts";
import { PROVIDERS, getProvider, isManagedSource, MANAGED_SOURCE } from "../src/lib/connection/providers.ts";
import { SsrfError } from "../src/lib/ssrf.ts";
import { DEFAULT_CONNECTION } from "../src/lib/settings/settings-schema.ts";
import { streamText } from "ai";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import { z } from "zod";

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
        { type: "usage", promptTokens: 12, completionTokens: 3, reasoningTokens: 0, cachedTokens: 8, costUsd: 0.0004, servedHost: "deepinfra" },
      ])
    );
    check("stream: status 200", res.status === 200);
    check("stream: content-type is event-stream", (res.headers.get("content-type") || "").includes("text/event-stream"));
    const { deltas, usage, done } = await readSse(res);
    check("stream: deltas assemble to full text", deltas.join("") === "Hello, world", deltas.join(""));
    check("stream: usage chunk present", usage?.prompt_tokens === 12 && usage?.completion_tokens === 3);
    check("stream: total_tokens summed", usage?.total_tokens === 15);
    check("stream: openrouter cost passed through", usage?.cost === 0.0004);
    // C1: cached prompt tokens survive the synthesize→parse round trip.
    check(
      "stream: cached tokens passed through",
      (usage as unknown as { prompt_tokens_details?: { cached_tokens?: number } })?.prompt_tokens_details?.cached_tokens === 8
    );
    // P5: the SERVING host rides the same usage chunk as the cost, so the settle
    // meta can attribute margin/latency per host and a silent `provider.order`
    // fallback stops being invisible.
    check("stream: served host passed through", (usage as unknown as { provider?: string })?.provider === "deepinfra");
    check("stream: terminated with [DONE]", done === true);
  }

  // --- streaming: usage without cost omits the cost field ------------------
  {
    const res = await partsToSseResponse(
      mock([
        { type: "text", text: "hi" },
        { type: "usage", promptTokens: 5, completionTokens: 1, reasoningTokens: 0, cachedTokens: 0, costUsd: null, servedHost: null },
      ])
    );
    const { usage } = await readSse(res);
    check("stream: null cost omitted (route falls back to estimate)", usage !== null && !("cost" in (usage as object)));
    // Same rule for the host: absent means "the source never told us", which must
    // stay distinguishable from "it told us, and it was the fallback".
    check("stream: null served host omitted", usage !== null && !("provider" in (usage as object)));
    check("stream: zero cached tokens omitted", usage !== null && !("prompt_tokens_details" in (usage as object)));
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
        { type: "usage", promptTokens: 100, completionTokens: 20, reasoningTokens: 0, cachedTokens: 0, costUsd: null, servedHost: null },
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

  {
    // BILLING boundary (Item 21): OpenRouter cost + reasoning tokens ride nested in
    // providerMetadata. A valid, fully-nested payload must pass BOTH through.
    const result = streamText({
      model: mockModel([
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "0" },
        { type: "text-delta", id: "0", delta: "hm" },
        { type: "text-end", id: "0" },
        {
          type: "finish",
          finishReason: "stop",
          usage: {
            inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 6, text: 6, reasoning: 4 },
          },
          providerMetadata: { openrouter: { usage: { cost: 0.0012, completion_tokens_details: { reasoning_tokens: 4 } } } },
        },
      ]),
      prompt: "hi",
    });
    const usage = (await drain(result.fullStream)).find((p) => p.type === "usage") as
      | { costUsd: number | null; reasoningTokens: number }
      | undefined;
    check("sdk: nested openrouter cost extracted (safeParse happy path)", usage?.costUsd === 0.0012);
    check("sdk: nested openrouter reasoning_tokens extracted", usage?.reasoningTokens === 4);
  }

  {
    // Shape drift (Item 21): OpenRouter changes the nesting / leaf types. The
    // safeParse must FAIL CLOSED — costUsd → null so the route falls back to the
    // token-estimate table, never a wrong value read off a bad cast. Two drifts:
    //  (a) `openrouter` is no longer an object; (b) `cost` is a string.
    for (const [label, meta] of [
      ["openrouter not an object", { openrouter: "gone" }],
      ["cost wrong type (string)", { openrouter: { usage: { cost: "0.05" } } }],
    ] as const) {
      const result = streamText({
        model: mockModel([
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "0" },
          { type: "text-delta", id: "0", delta: "x" },
          { type: "text-end", id: "0" },
          {
            type: "finish",
            finishReason: "stop",
            usage: {
              inputTokens: { total: 8, noCache: 8, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 2, text: 2, reasoning: 0 },
            },
            providerMetadata: meta as Record<string, unknown>,
          },
        ]),
        prompt: "hi",
      });
      const usage = (await drain(result.fullStream)).find((p) => p.type === "usage") as
        | { promptTokens: number; costUsd: number | null }
        | undefined;
      check(`sdk: drift (${label}) → costUsd null (fail closed to estimate)`, usage?.costUsd === null, String(usage?.costUsd));
      // Token counts still come through — degrade is scoped to the cost read only.
      check(`sdk: drift (${label}) → token usage still reported`, usage?.promptTokens === 8);
    }
  }

  // --- structuredGenerateWithModel: generateObject mapping (mock model) ------
  // Guards the memory extractor's STRUCTURED-output path (Concern 1). Drives real
  // generateObject through a mock LanguageModelV3 doGenerate and asserts the
  // normalization: finishReason vocabulary (content-filter→content_filter), usage
  // mapping (inputTokens.total→promptTokens), OpenRouter cost passthrough, and the
  // NoObjectGeneratedError → { object: null, finishReason } unwrap that lets a
  // JSON-mode content_filter be classified as a failed (held) extraction.
  const schema = z.object({
    status: z.enum(["ok", "nothing_new"]),
    entities: z.array(z.object({ type: z.string(), name: z.string() })),
  });
  const usage = (input: number | undefined, output: number | undefined) => ({
    inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: output, text: output, reasoning: 0 },
    totalTokens: (input ?? 0) + (output ?? 0),
  });
  // NOTE the finishReason SHAPE: the AI SDK v6 provider spec (LanguageModelV3)
  // carries it as a structured `{ unified, raw }` object, NOT a bare string —
  // generateObject reads `.unified`. Passing a plain string (the old V2 shape)
  // makes `.unified` undefined, which silently drops finishReason. Real providers
  // return the object, so this is what we must mock to exercise the real path.
  const genModel = (result: {
    content?: { type: "text"; text: string }[];
    finishReason?: string;
    usage?: ReturnType<typeof usage>;
    providerMetadata?: Record<string, unknown>;
  }) =>
    new MockLanguageModelV3({
      doGenerate: async () =>
        ({
          content: result.content ?? [],
          finishReason: { unified: result.finishReason ?? "stop", raw: result.finishReason ?? "stop" },
          usage: result.usage ?? usage(undefined, undefined),
          warnings: [],
          ...(result.providerMetadata ? { providerMetadata: result.providerMetadata } : {}),
        }) as never,
    });

  {
    // Success: valid JSON object, real usage, OpenRouter cost.
    const sg = await structuredGenerateWithModel(
      genModel({
        content: [{ type: "text", text: '{"status":"ok","entities":[{"type":"character","name":"Borin"}]}' }],
        finishReason: "stop",
        usage: usage(30, 8),
        providerMetadata: { openrouter: { usage: { cost: 0.0002 } } },
      }),
      { messages: [{ role: "user", content: "extract" }], schema }
    );
    check("structured: object parsed + validated against schema", sg.object?.entities?.[0]?.name === "Borin");
    check("structured: finishReason stop (end-to-end through generateObject)", sg.finishReason === "stop");
    check("structured: usage inputTokens.total→promptTokens", sg.promptTokens === 30 && sg.completionTokens === 8);
    check("structured: hasProviderUsage true", sg.hasProviderUsage === true);
    check("structured: OpenRouter cost passed through", sg.costUsd === 0.0002);
  }

  {
    // Shape drift (Item 21) on the STRUCTURED billing path: a mis-typed cost must
    // degrade to costUsd null (→ estimate fallback) while the object still parses.
    const sg = await structuredGenerateWithModel(
      genModel({
        content: [{ type: "text", text: '{"status":"ok","entities":[{"type":"character","name":"Borin"}]}' }],
        finishReason: "stop",
        usage: usage(30, 8),
        providerMetadata: { openrouter: { usage: { cost: "cheap" } } },
      }),
      { messages: [{ role: "user", content: "extract" }], schema }
    );
    check("structured: drift (cost wrong type) → costUsd null", sg.costUsd === null);
    check("structured: drift → object still parsed (degrade scoped to cost)", sg.object?.entities?.[0]?.name === "Borin");
  }

  {
    // content-filter: no parseable object → NoObjectGeneratedError → object null,
    // finishReason normalized to content_filter (the load-bearing NSFW signal).
    const sg = await structuredGenerateWithModel(
      genModel({ content: [], finishReason: "content-filter", usage: usage(20, 0) }),
      { messages: [{ role: "user", content: "extract" }], schema }
    );
    check("structured: content-filter → object null (classified as failed upstream)", sg.object === null);
    check("structured: content-filter normalized to content_filter (via NoObjectGeneratedError)", sg.finishReason === "content_filter");
    check("structured: content-filter still reports the burned input tokens", sg.promptTokens === 20);
  }

  {
    // length truncation: partial JSON that fails to validate → object null,
    // finishReason length (classified as failed(truncation) upstream).
    const sg = await structuredGenerateWithModel(
      genModel({ content: [{ type: "text", text: '{"status":"ok","entities":[{"type":"char' }], finishReason: "length" }),
      { messages: [{ role: "user", content: "extract" }], schema }
    );
    check("structured: length truncation → object null", sg.object === null);
    check("structured: length finishReason preserved", sg.finishReason === "length");
  }

  {
    // The marker-text twin (creator openers, 2026-10-04): text full of `"`
    // parses into the object, and `text` is that object's JSON — the contract
    // every consumer of the structured result already relies on.
    const openerSchema = z.object({ story: z.string().min(1), firstMessage: z.string().min(1) });
    const parse = (t: string): unknown => {
      const m = /^=== STORY ===\n([\s\S]*?)\n=== FIRST MESSAGE ===\n([\s\S]*)$/.exec(t);
      return m && { story: m[1], firstMessage: m[2] };
    };
    const call = { messages: [{ role: "user" as const, content: "write" }], schema: openerSchema, parse };
    const ok = await markedTextGenerateWithModel(
      genModel({
        content: [{ type: "text", text: '=== STORY ===\nShe waits.\n=== FIRST MESSAGE ===\n*She looks up.* "You came back."' }],
        usage: usage(40, 12),
        providerMetadata: { openrouter: { provider: "Friendli", usage: { cost: 0.0003 } } },
      }),
      call,
    );
    check("marked text: object parsed with its double quotes intact", ok.object?.firstMessage === '*She looks up.* "You came back."');
    check("marked text: text is the object's JSON", ok.text === JSON.stringify(ok.object));
    check("marked text: usage, cost and served host pass through", ok.promptTokens === 40 && ok.completionTokens === 12 && ok.costUsd === 0.0003 && ok.servedHost === "Friendli");

    const half = await markedTextGenerateWithModel(
      genModel({ content: [{ type: "text", text: "=== STORY ===\nShe waits.\n=== FIRST MESSAGE ===\n" }], finishReason: "length" }),
      call,
    );
    check("marked text: schema miss → object null, finishReason kept", half.object === null && half.finishReason === "length");
    check("marked text: schema miss → text is the REJECTED candidate's JSON (the failure code can name the field)", half.text === '{"story":"She waits.","firstMessage":""}');

    const none = await markedTextGenerateWithModel(genModel({ content: [{ type: "text", text: "I cannot help with that." }] }), call);
    check("marked text: no markers → object null, raw text kept for the trace", none.object === null && none.text === "I cannot help with that.");
  }

  // normalizeFinishReason directly — the ONE canonical normalizer (Tier-1 #3).
  // Pins every provider/SDK spelling → canonical, incl. the snake_case raw-provider
  // reasons that used to fall through untyped and silently drop a held memory. The
  // mock cases above prove it end-to-end; these pin the full table.
  console.log("\n— finish-reason normalizer (Tier-1 #3) —");
  // Vercel AI SDK dash-style.
  check("finishReason: content-filter → content_filter", normalizeFinishReason("content-filter") === "content_filter");
  check("finishReason: tool-calls → tool_calls", normalizeFinishReason("tool-calls") === "tool_calls");
  check("finishReason: length preserved", normalizeFinishReason("length") === "length");
  check("finishReason: stop preserved", normalizeFinishReason("stop") === "stop");
  check("finishReason: error → other", normalizeFinishReason("error") === "other");
  check("finishReason: unknown → other", normalizeFinishReason("unknown") === "other");
  // Raw provider snake_case (OpenAI / OpenAI-compat proxies) — the regression: these
  // spellings were NOT recognized before and fell through to "parsed cleanly".
  check("finishReason: content_filter → content_filter", normalizeFinishReason("content_filter") === "content_filter");
  check("finishReason: content_filtered → content_filter", normalizeFinishReason("content_filtered") === "content_filter");
  check("finishReason: tool_calls → tool_calls", normalizeFinishReason("tool_calls") === "tool_calls");
  // Anthropic-native stop reasons.
  check("finishReason: max_tokens → length", normalizeFinishReason("max_tokens") === "length");
  check("finishReason: end_turn → stop", normalizeFinishReason("end_turn") === "stop");
  check("finishReason: refusal → content_filter", normalizeFinishReason("refusal") === "content_filter");
  check("finishReason: tool_use → tool_calls", normalizeFinishReason("tool_use") === "tool_calls");
  // Case / whitespace tolerance.
  check("finishReason: MAX_TOKENS (upper) → length", normalizeFinishReason("MAX_TOKENS") === "length");
  check("finishReason: '  content-filter  ' (padded) → content_filter", normalizeFinishReason("  content-filter  ") === "content_filter");
  // Absent / empty is a NORMAL "other" and is NOT logged as unknown.
  {
    let logged = 0;
    __setFinishReasonUnknownLogger(() => logged++);
    check("finishReason: undefined → other", normalizeFinishReason(undefined) === "other");
    check("finishReason: null → other", normalizeFinishReason(null) === "other");
    check("finishReason: '' → other", normalizeFinishReason("") === "other");
    check("finishReason: absent/empty are NOT logged as unknown", logged === 0);
    // A genuinely unrecognized, non-empty spelling → safe "other" AND logged, so a
    // NEW provider vocabulary surfaces instead of silently dropping a held memory.
    const unknown = normalizeFinishReason("some_new_provider_reason");
    check("finishReason: unrecognized spelling → other (safe default)", unknown === "other");
    check("finishReason: unrecognized spelling IS logged", logged === 1);
    __setFinishReasonUnknownLogger(null);
  }

  // --- structuredExtractionCapability: the BYOK reverse-proxy gate (gap-5) -----
  // Structured output is forced only where strict json_schema can be assumed. A
  // BYOK `openai` connection qualifies ONLY when it points at the real OpenAI API;
  // a custom reverse-proxy / base-URL override might be an arbitrary OpenAI-
  // compatible proxy that hard-400s on json_schema, so it stays on the free-text
  // parser (the runtime fall-back in entity-extraction is the safety net).
  check(
    "cap: BYOK openai, no override → structured supported (native strict json_schema)",
    structuredExtractionCapability({ managed: false, source: "openai" }).supported === true
  );
  check(
    "cap: BYOK openai + reverse-proxy override → NOT supported (may 400 on json_schema)",
    structuredExtractionCapability({ managed: false, source: "openai", hasCustomEndpoint: true }).supported === false &&
      structuredExtractionCapability({ managed: false, source: "openai", hasCustomEndpoint: true }).reason ===
        "byok-custom-endpoint"
  );
  check(
    "cap: BYOK non-openai source → NOT supported regardless of endpoint",
    structuredExtractionCapability({ managed: false, source: "openrouter", hasCustomEndpoint: false }).supported === false
  );
  check(
    "cap: managed flag ON is unaffected by the BYOK endpoint gate",
    structuredExtractionCapability({ managed: true, catalogStructuredOutput: true, source: "char", hasCustomEndpoint: true })
      .supported === true
  );
  // Item 11 — the BYOK allowlist is now the `byokStructuredOutput` ProviderDef flag,
  // not a hardcoded Set. azure_openai (native json_schema) is included by flag, no
  // longer excluded by omission; a capable source flips one flag.
  check(
    "cap: openai carries the byokStructuredOutput ProviderDef flag",
    getProvider("openai")?.byokStructuredOutput === true
  );
  check(
    "cap: azure_openai now flagged → structured supported (was excluded by omission)",
    getProvider("azure_openai")?.byokStructuredOutput === true &&
      structuredExtractionCapability({ managed: false, source: "azure_openai", hasCustomEndpoint: false }).supported === true
  );
  check(
    "cap: an UNFLAGGED BYOK source (mistralai) stays free-text, not silently on",
    getProvider("mistralai")?.byokStructuredOutput !== true &&
      structuredExtractionCapability({ managed: false, source: "mistralai" }).supported === false
  );
  check(
    "cap: unknown source id → NOT supported (getProvider undefined, no throw)",
    structuredExtractionCapability({ managed: false, source: "not-a-provider" }).supported === false
  );

  // ── Provider routing table (Tier 1 #1) ──────────────────────────────────────
  // The regression that would have caught moonshot/azure silently hitting
  // api.openai.com. Pure — no live provider, no network (buildModel only
  // CONSTRUCTS the SDK client; createOpenAI/Anthropic/OpenRouter don't fetch).
  console.log("\n— provider routing table —");

  // The intended sdk taxonomy, asserted per provider so a mis-tag is caught.
  const EXPECTED_SDK: Record<string, string> = {
    claude: "anthropic",
    openrouter: "openrouter",
    azure_openai: "azure",
  };
  for (const p of PROVIDERS) {
    const expected = EXPECTED_SDK[p.id] ?? "openai-compat";
    check(`sdk: ${p.id} → ${expected}`, p.sdk === expected, `got ${p.sdk}`);
  }

  // Every openai-compat provider with a STATIC base resolves to exactly it.
  for (const p of PROVIDERS) {
    if (p.sdk !== "openai-compat" || !p.baseUrl) continue; // custom/workers/char have no static base
    check(`base: ${p.id} → ${p.baseUrl}`, resolveBaseUrl(p.id, {}) === p.baseUrl, `got ${resolveBaseUrl(p.id, {})}`);
  }

  // THE assertion: no provider silently resolves to OpenAI's host unless it IS
  // openai. This is what moonshot/fireworks/…/azure_openai violated before the fix.
  for (const p of PROVIDERS) {
    const b = resolveBaseUrl(p.id, {});
    const hitsOpenAi = !!b && b.includes("api.openai.com");
    check(`no-misroute: ${p.id} does not resolve to api.openai.com (unless it is openai)`, hitsOpenAi === (p.id === "openai"));
  }

  // Dynamic bases + override precedence.
  check(
    "base: custom → user customUrl",
    resolveBaseUrl("custom", { customUrl: "http://localhost:11434/v1" }) === "http://localhost:11434/v1"
  );
  check("base: custom with no url → null", resolveBaseUrl("custom", {}) === null);
  check(
    "base: workers_ai → built from account id",
    resolveBaseUrl("workers_ai", { workersAiAccountId: "acct123" }) ===
      "https://api.cloudflare.com/client/v4/accounts/acct123/ai/v1"
  );
  check("base: workers_ai with no account → null", resolveBaseUrl("workers_ai", {}) === null);
  check(
    "base: reverse-proxy override wins over the static base",
    resolveBaseUrl("openai", { reverseProxy: "https://my-proxy.example/v1" }) === "https://my-proxy.example/v1"
  );
  check("base: unknown source → null", resolveBaseUrl("not-a-provider", {}) === null);
  check("base: claude (anthropic, no static base) → null", resolveBaseUrl("claude", {}) === null);
  check("base: azure_openai (fail-loud sdk, no base) → null", resolveBaseUrl("azure_openai", {}) === null);

  // buildModel handles every sdk branch: constructs for all but azure (fail loud)
  // and unknown (loud). Proves the exhaustive switch has no silent fall-through.
  for (const p of PROVIDERS) {
    if (p.id === "azure_openai") {
      let threw = false;
      try {
        buildModel(p.id, "m", "sk-test", {});
      } catch {
        threw = true;
      }
      check(`buildModel: ${p.id} (azure) fails LOUD`, threw);
      continue;
    }
    let ok = true;
    try {
      buildModel(p.id, "some-model", "sk-test", { custom_url: "http://x/v1", workers_ai_account_id: "a" });
    } catch (e) {
      ok = false;
      console.error(`    buildModel(${p.id}) threw:`, e);
    }
    check(`buildModel: ${p.id} constructs a client`, ok);
  }
  {
    let threw = false;
    try {
      buildModel("not-a-provider", "m", "sk-test", {});
    } catch {
      threw = true;
    }
    check("buildModel: unknown source fails LOUD", threw);
  }

  // BYOK SSRF gate (2026-10-07): a USER-typed base URL on a private host is refused
  // unless the call is MANAGED (operator credential) — `managed` is the one
  // discriminator buildModel has, so it is what the gate keys off.
  {
    process.env.CHAR_ALLOW_PRIVATE_BYOK = "0"; // a dev .env.local may have it on
    let threw = false;
    try {
      buildModel("openai", "m", "sk-test", { reverse_proxy: "http://127.0.0.1:8080/v1" });
    } catch (e) {
      threw = e instanceof SsrfError;
    }
    check("ssrf: BYOK reverse proxy on loopback fails LOUD with SsrfError", threw);
    threw = false;
    try {
      buildModel("custom", "m", "sk-test", { custom_url: "http://169.254.169.254/latest" });
    } catch (e) {
      threw = e instanceof SsrfError;
    }
    check("ssrf: custom source on cloud metadata fails LOUD with SsrfError", threw);
    let ok = true;
    try {
      buildModel("openai", "m", "sk-test", { reverse_proxy: "http://127.0.0.1:8080/v1" }, { managed: true });
    } catch {
      ok = false;
    }
    check("ssrf: MANAGED credential on a private proxy is allowed (operator-trusted)", ok);
    const listed = await nativeListModels(
      { ...DEFAULT_CONNECTION, source: "custom", customUrl: "http://169.254.169.254/latest" },
      null,
    );
    check(
      "ssrf: nativeListModels refuses a private custom URL with 400 before any fetch",
      !listed.ok && listed.status === 400,
      JSON.stringify(listed),
    );
  }

  // The billing seam: isManagedSource is true IFF the provider is managed — and
  // today `char` is the ONLY managed provider. Both directions, across the catalog.
  for (const p of PROVIDERS) {
    check(`managed: isManagedSource(${p.id}) === (${p.id} is char)`, isManagedSource(p.id) === (p.id === MANAGED_SOURCE));
  }
  check("managed: exactly one managed provider in the catalog", PROVIDERS.filter((p) => p.managed).length === 1);
  check("managed: unknown source is not managed", isManagedSource("not-a-provider") === false);
  check("managed: MANAGED_SOURCE resolves to a managed provider", getProvider(MANAGED_SOURCE)?.managed === true);

  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
