// Deterministic tests for the dev/test fake-inference billing seam
// (src/lib/billing/fake-inference.ts). No server, no money, no LLM call.
//
// These prove the two things that matter for the money path:
//   1. CONTAINMENT — the seam refuses to activate under NODE_ENV=production,
//      even with the flag set.
//   2. CORRECTNESS — the synthetic provider response carries exactly the usage
//      we configured, and feeding that usage through the REAL pricing functions
//      (usage-pricing.ts) yields the expected debit. Nothing here mocks pricing.
//
// Run: node scripts/billing-fake-inference-tests.ts   (or: npm run test:billing)

import {
  isFakeInferenceEnabled,
  resolveFakeConfig,
  fakeChatStreamResponse,
  fakeSummaryResponse,
} from "../src/lib/billing/fake-inference.ts";
import {
  quoteFromTokensPriceMicro,
  quoteFromProviderCostMicro,
  quoteFromTokensMicro,
} from "../src/lib/billing/usage-pricing.ts";
import { managedChargeMicro } from "../src/lib/billing/cost-plus.ts";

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

// Mirror the chat route's SSE parsing (route.ts) so we test the exact bytes the
// real code will consume — not a convenient re-encoding.
async function parseStream(res: Response): Promise<{
  text: string;
  usage: { promptTokens: number; completionTokens: number; costUsd: number | null } | null;
}> {
  const raw = await res.text();
  let text = "";
  let usage: { promptTokens: number; completionTokens: number; costUsd: number | null } | null =
    null;
  for (const rawEvent of raw.split("\n\n")) {
    const data = rawEvent
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    if (!data || data === "[DONE]") continue;
    const json = JSON.parse(data);
    const u = json.usage;
    if (u && typeof u.prompt_tokens === "number" && typeof u.completion_tokens === "number") {
      const costUsd =
        typeof u.cost === "number" && Number.isFinite(u.cost) && u.cost >= 0 ? u.cost : null;
      usage = { promptTokens: u.prompt_tokens, completionTokens: u.completion_tokens, costUsd };
    }
    const delta = json.choices?.[0]?.delta?.content ?? "";
    if (delta) text += delta;
  }
  return { text, usage };
}

function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function main() {
  console.log("\nFake-inference seam tests");

  // TEST 1 — containment: NODE_ENV=production refuses the flag.
  console.log("\nTEST 1 — production containment (the safety property)");
  withEnv({ NODE_ENV: "production", CHAR_FAKE_INFERENCE: "1" }, () => {
    check("flag set + NODE_ENV=production → DISABLED", isFakeInferenceEnabled() === false);
  });
  withEnv({ NODE_ENV: "development", CHAR_FAKE_INFERENCE: "1" }, () => {
    check("flag set + NODE_ENV=development → enabled", isFakeInferenceEnabled() === true);
  });
  withEnv({ NODE_ENV: "development", CHAR_FAKE_INFERENCE: undefined }, () => {
    check("flag unset → disabled", isFakeInferenceEnabled() === false);
  });

  // TEST 2 — config parsing, precedence, and clamping.
  console.log("\nTEST 2 — config parsing / precedence / clamping");
  withEnv({ CHAR_FAKE_INFERENCE: "1" }, () => {
    const c = resolveFakeConfig();
    check("bare '1' → defaults ($0.01)", c.costUsd === 0.01 && c.promptTokens === 1000);
  });
  withEnv({ CHAR_FAKE_INFERENCE: "cost=0.05;prompt=2000;completion=500;reply=Hi there" }, () => {
    const c = resolveFakeConfig();
    check(
      "env string parsed",
      c.costUsd === 0.05 && c.promptTokens === 2000 && c.completionTokens === 500 && c.reply === "Hi there"
    );
  });
  withEnv({ CHAR_FAKE_INFERENCE: "cost=0.05" }, () => {
    const c = resolveFakeConfig({ costUsd: 0.02, promptTokens: 123 });
    check("request override beats env", c.costUsd === 0.02 && c.promptTokens === 123);
  });
  withEnv({ CHAR_FAKE_INFERENCE: "cost=999" }, () => {
    check("cost above $5 ceiling → null (fallback)", resolveFakeConfig().costUsd === null);
  });
  withEnv({ CHAR_FAKE_INFERENCE: "cost=-1" }, () => {
    check("negative cost → null (fallback)", resolveFakeConfig().costUsd === null);
  });
  withEnv({ CHAR_FAKE_INFERENCE: "cost=none" }, () => {
    check("cost=none → null (fallback)", resolveFakeConfig().costUsd === null);
  });
  withEnv({ CHAR_FAKE_INFERENCE: "prompt=0;completion=9999999999" }, () => {
    const c = resolveFakeConfig();
    check("tokens clamped to [1, 1e6]", c.promptTokens === 1 && c.completionTokens === 1_000_000);
  });

  // TEST 3 — synthetic stream → exact usage → REAL debit computation.
  console.log("\nTEST 3 — stream usage feeds the real pricing fn");
  {
    const cfg = resolveFakeConfig({ costUsd: 0.05, promptTokens: 1500, completionTokens: 400, reply: "Hello world" });
    const { text, usage } = await parseStream(fakeChatStreamResponse(cfg));
    check("assembled reply matches config", text === "Hello world", `got "${text}"`);
    check("usage cost round-trips", usage?.costUsd === 0.05);
    check("usage token counts round-trip", usage?.promptTokens === 1500 && usage?.completionTokens === 400);
    // Provider-cost debit @ 10% commission: $0.05 × 1.1 = $0.055 = 55000 µUSD.
    const debit = quoteFromProviderCostMicro(usage!.costUsd!, 10).costMicro;
    check("debit == quoteFromProviderCostMicro(0.05, 10%) == 55000 µUSD", debit === 55000, `got ${debit}`);
  }

  // TEST 4 — null cost omits usage.cost → token-estimate fallback path.
  console.log("\nTEST 4 — null cost → token fallback");
  {
    const cfg = resolveFakeConfig({ costUsd: null, promptTokens: 1000, completionTokens: 1000 });
    const { usage } = await parseStream(fakeChatStreamResponse(cfg));
    check("usage.cost omitted → costUsd null", usage?.costUsd === null);
    // Route would fall back to quoteFromTokensMicro for a known model.
    const expected = quoteFromTokensMicro("gpt-4o", 1000, 1000, 0).costMicro;
    check("token fallback debit is computable & non-zero", expected > 0, `got ${expected}`);
  }

  // TEST 5 — summariser JSON response shape.
  console.log("\nTEST 5 — fake summary response shape");
  {
    const cfg = resolveFakeConfig({ costUsd: 0.002, promptTokens: 800, completionTokens: 120, reply: "Summary." });
    const json = await fakeSummaryResponse(cfg).json();
    check("choices[0].message.content set", json.choices?.[0]?.message?.content === "Summary.");
    check("usage carries cost + tokens", json.usage?.cost === 0.002 && json.usage?.prompt_tokens === 800);
    const debit = quoteFromProviderCostMicro(json.usage.cost, 0).costMicro;
    check("summary debit == 2000 µUSD @ 0%", debit === 2000, `got ${debit}`);
  }

  // TEST 6 — the SAME fake usage through the billing-mode seam every charge site
  // calls (cost-plus.ts): fixed keeps the branded arithmetic, cost_plus bills the
  // synthetic provider cost × MARGIN_TARGET, and a cost=none stream falls back to
  // the estimate under BOTH modes.
  console.log("\nTEST 6 — managedChargeMicro under fixed vs cost_plus");
  {
    const price = { inputPerMillion: 2, outputPerMillion: 6 };
    const cfg = resolveFakeConfig({ costUsd: 0.001, promptTokens: 1500, completionTokens: 400 });
    const { usage } = await parseStream(fakeChatStreamResponse(cfg));
    const branded = quoteFromTokensPriceMicro(price, 1500, 400).costMicro; // $0.003 + $0.0024 = 5400 µUSD
    withEnv({ CHAR_BILLING_MODE: undefined }, () => {
      const c = managedChargeMicro({ providerCostUsd: usage!.costUsd, price, promptTokens: 1500, completionTokens: 400, model: "m", scope: "test" });
      check("fixed: branded price × tokens, basis fixed", c.costMicro === branded && c.basis === "fixed", JSON.stringify(c));
    });
    withEnv({ CHAR_BILLING_MODE: "cost_plus" }, () => {
      const c = managedChargeMicro({ providerCostUsd: usage!.costUsd, price, promptTokens: 1500, completionTokens: 400, model: "m", scope: "test" });
      // $0.001 × 3 = 3000 µUSD, under the ceiling (1.5 × 5400 = 8100).
      check("cost_plus: provider cost × MARGIN_TARGET", c.costMicro === 3000 && c.basis === "provider_cost", JSON.stringify(c));
      const none = managedChargeMicro({ providerCostUsd: null, price, promptTokens: 1500, completionTokens: 400, model: "m", scope: "test" });
      check("cost_plus + cost=none: the estimate, basis estimate", none.costMicro === branded && none.basis === "estimate", JSON.stringify(none));
    });
  }

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
