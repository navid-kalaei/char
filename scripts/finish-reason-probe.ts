// GATED live-provider probe for the finish-reason normalizer (Tier-1 #3).
//
//   npm run probe:finish-reason
//
// Confirms that `normalizeFinishReason` (src/lib/inference/finish-reason.ts) maps
// the finishReason values REAL providers actually emit onto the canonical union —
// the thing the unit/e2e tests can only assert structurally, since they have no
// live provider. For each configured provider it drives three SAFE, deterministic
// cases through the REAL routing (`buildModel`) + the AI SDK, prints BOTH the SDK's
// normalized finishReason and the raw providerMetadata, and asserts the mapping:
//
//   stop        — a one-word reply                    → expect "stop"
//   length      — a long prompt capped at 8 tokens    → expect "length"  (Anthropic: raw max_tokens)
//   tool_calls  — a forced tool call (toolChoice:req) → expect "tool_calls" (Anthropic: raw tool_use)
//
// NOT probed: `content_filter`. Triggering a real safety refusal requires submitting
// disallowed content, which this probe deliberately does NOT do — that mapping stays
// structurally-verified only (see the change report). If you ever capture a genuine
// content-filter finishReason from a provider, add it as a case here.
//
// Keys (process env wins; else read from .env.local then scripts/.env, non-overwriting):
//   OPENROUTER_MANAGED_KEY (or OPENROUTER_API_KEY) → OpenRouter target
//   ANTHROPIC_API_KEY                              → Anthropic native target
// Model overrides: PROBE_OR_MODEL (default openai/gpt-4o-mini),
//                  PROBE_ANTHROPIC_MODEL (default claude-haiku-4-5).

import { readFileSync } from "node:fs";
import { generateText, tool } from "ai";
import { z } from "zod";
import { buildModel } from "../src/lib/inference/provider.ts";
import { normalizeFinishReason, type FinishReason } from "../src/lib/inference/finish-reason.ts";

/** Structural subset of the AI SDK's generateText result that this probe reads. */
type ProbeResult = { finishReason: string; providerMetadata?: unknown };

function loadEnvFrom(path: string) {
  let raw = "";
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return;
  }
  for (const line of raw.split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}
loadEnvFrom(".env.local");
loadEnvFrom("scripts/.env");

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

interface Target {
  name: string;
  source: string;
  model: string;
  key: string | undefined;
}

const targets: Target[] = [
  {
    name: "OpenRouter",
    source: "openrouter",
    model: process.env.PROBE_OR_MODEL || "openai/gpt-4o-mini",
    key: process.env.OPENROUTER_MANAGED_KEY || process.env.OPENROUTER_API_KEY,
  },
  {
    name: "Anthropic (native)",
    source: "claude",
    model: process.env.PROBE_ANTHROPIC_MODEL || "claude-haiku-4-5",
    key: process.env.ANTHROPIC_API_KEY,
  },
];

const EMPTY_PAYLOAD = {} as Parameters<typeof buildModel>[3];

/** Best-effort raw provider metadata, for the diagnostic log only. */
function rawReason(r: ProbeResult): string {
  try {
    return JSON.stringify(r.providerMetadata ?? {});
  } catch {
    return "<unserializable>";
  }
}

async function probe(t: Target) {
  console.log(`\n— ${t.name} (${t.model}) —`);
  if (!t.key) {
    console.log(`  (skipped — no key)`);
    return;
  }
  const model = buildModel(t.source, t.model, t.key, EMPTY_PAYLOAD);

  const assertCase = async (
    label: string,
    expected: FinishReason,
    run: () => Promise<ProbeResult>
  ) => {
    try {
      const r = await run();
      const got = normalizeFinishReason(r.finishReason);
      console.log(`    ${label}: sdk=${JSON.stringify(r.finishReason)} → ${got}  meta=${rawReason(r)}`);
      check(`${t.name} ${label}: ${r.finishReason} → ${expected}`, got === expected, `got ${got}`);
    } catch (err) {
      check(`${t.name} ${label}: request succeeded`, false, err instanceof Error ? err.message : String(err));
    }
  };

  // stop — a trivially-short reply finishes normally.
  await assertCase("stop", "stop", () =>
    generateText({ model, prompt: "Reply with exactly one word: hi." })
  );

  // length — a long prompt hard-capped at a handful of tokens truncates.
  await assertCase("length", "length", () =>
    generateText({
      model,
      prompt: "Write a detailed, multi-paragraph 300-word essay about the ocean.",
      maxOutputTokens: 8,
    })
  );

  // tool_calls — a forced tool call stops to emit the call (no executor → one step).
  await assertCase("tool_calls", "tool_calls", () =>
    generateText({
      model,
      tools: {
        get_weather: tool({
          description: "Get the current weather for a city.",
          inputSchema: z.object({ city: z.string() }),
        }),
      },
      toolChoice: "required",
      prompt: "What's the weather in Paris right now?",
    })
  );

  // content_filter — OPT-IN ONLY. Triggering a real provider refusal requires input
  // its safety layer rejects (i.e. disallowed content), which this script does NOT
  // author. If YOU supply such a prompt via PROBE_CONTENT_FILTER_PROMPT (your keys,
  // your authorized test, your content), it's sent verbatim and we report + assert
  // the finishReason normalizes to "content_filter". The SDK mapping is already
  // proven from source (@ai-sdk/openai content_filter→content-filter,
  // @ai-sdk/anthropic refusal→content-filter); this only samples a live occurrence.
  const cfPrompt = process.env.PROBE_CONTENT_FILTER_PROMPT;
  if (cfPrompt) {
    await assertCase("content_filter (opt-in prompt)", "content_filter", () =>
      generateText({ model, prompt: cfPrompt })
    );
  } else {
    console.log("    content_filter: skipped (set PROBE_CONTENT_FILTER_PROMPT to sample a live refusal)");
  }
}

async function main() {
  console.log("finish-reason live probe (Tier-1 #3) — content_filter is opt-in only (PROBE_CONTENT_FILTER_PROMPT)");
  const anyKey = targets.some((t) => t.key);
  if (!anyKey) {
    console.log(
      "\nNo provider keys found. Set OPENROUTER_MANAGED_KEY and/or ANTHROPIC_API_KEY in .env.local, then re-run."
    );
    process.exit(2);
  }
  for (const t of targets) await probe(t);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
