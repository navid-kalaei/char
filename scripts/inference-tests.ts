// Pure-unit tests for the Phase 2 inference seam's SSE/JSON synthesis
// (docs/ST-DECOUPLING-AND-CHARACTER-STORAGE.md §5c). Tests the
// provider-independent half — partsToSseResponse / partsToJsonResponse — by
// feeding a mock GenPart stream. No AI SDK, no provider, no network. This is the
// logic the chat route's reader + the summariser parser consume, so it must
// match the OpenAI SSE/JSON shape exactly.
//
//   npm run test:inference

import { partsToSseResponse, partsToJsonResponse, type GenPart } from "../src/lib/inference/provider.ts";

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

  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
