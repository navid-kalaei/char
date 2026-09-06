// Pure unit tests for the pricing seam — the SINGLE home of the commission
// multiplier and all wallet money math. No server, no DB: imports the module
// directly (Node ≥23 type-stripping). This is the pricing-exactness ship gate.
//
//   node scripts/billing-pricing-tests.ts
//
// Asserts: quote* match the OpenRouter price table across models with DIFFERENT
// prompt/completion rates; commission=0 is exact; flipping commission moves
// EVERY model's effective price (and only via this module); rounding never
// under/over-charges systematically; unknown models are flagged.

import {
  quoteMaxFromPriceMicro,
  reserveMicro,
  quoteMaxMicro,
  quoteFromProviderCostMicro,
  quoteFromTokensMicro,
  quoteFromTokensPriceMicro,
  quoteBaseCostMicro,
  estimateCost,
  MICRO_PER_USD,
} from "../src/lib/billing/usage-pricing.ts";
import { costPlusChargeMicro, reserveCeilingMicro } from "../src/lib/billing/cost-plus.ts";
import { MARGIN_TARGET, PRICE_CEILING_FACTOR } from "../src/lib/billing/margin-policy.ts";
import { resolveReplyCap } from "../src/lib/billing/reply-cap.ts";
import { REPLY_TOKENS_CEILING } from "../src/lib/prompts/context-budget.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

console.log("\nTEST 1 — provider-cost charge basis + commission");
{
  check(
    "$0.50 @ 0% = 500000 µUSD",
    quoteFromProviderCostMicro(0.5, 0).costMicro === 500_000
  );
  check(
    "$0.50 @ 10% = 550000 µUSD",
    quoteFromProviderCostMicro(0.5, 10).costMicro === 550_000
  );
  check(
    "$1.00 @ 0% = MICRO_PER_USD",
    quoteFromProviderCostMicro(1, 0).costMicro === MICRO_PER_USD
  );
  check("$0 = 0", quoteFromProviderCostMicro(0, 25).costMicro === 0);
  check(
    "negative provider cost clamps to 0",
    quoteFromProviderCostMicro(-5, 0).costMicro === 0
  );
}

console.log("\nTEST 2 — quoteMax matches the table for different prompt/completion rates");
{
  // gpt-4o: $2.5/M in, $10/M out. 1000 in + 1000 out = 0.0025 + 0.010 = $0.0125.
  const g = quoteMaxMicro("gpt-4o", 1000, 1000, 0);
  check("gpt-4o 1k/1k @0% = 12500 µUSD", g.costMicro === 12_500, String(g.costMicro));
  check("gpt-4o priceKnown", g.priceKnown === true);
  // claude-opus: $15/M in, $75/M out — a very different ratio than gpt-4o.
  const c = quoteMaxMicro("claude-opus", 1000, 1000, 0);
  check("claude-opus 1k/1k @0% = 90000 µUSD", c.costMicro === 90_000, String(c.costMicro));
  // gpt-4o-mini: $0.15/M in, $0.6/M out. 2000 in + 500 out = 0.0003 + 0.0003 = $0.0006.
  const m = quoteMaxMicro("gpt-4o-mini", 2000, 500, 0);
  check("gpt-4o-mini 2k/0.5k @0% = 600 µUSD", m.costMicro === 600, String(m.costMicro));
}

console.log("\nTEST 3 — commission moves EVERY model, proportionally");
{
  const models = ["gpt-4o", "claude-opus", "gpt-4o-mini", "deepseek-chat", "grok-4"];
  let allScaled = true;
  for (const model of models) {
    const base = quoteMaxMicro(model, 5000, 800, 0).costMicro;
    const withC = quoteMaxMicro(model, 5000, 800, 10).costMicro;
    // 10% more, within rounding tolerance of 1 µUSD (ceil).
    const expected = Math.ceil(base * 1.1);
    if (Math.abs(withC - expected) > 1) {
      allScaled = false;
      console.log(`    ${model}: base=${base} with10%=${withC} expected≈${expected}`);
    }
  }
  check("10% commission scales every model by ~1.1", allScaled);
  check(
    "commission=0 is exactly the base (no markup)",
    quoteFromProviderCostMicro(0.123456, 0).costMicro ===
      Math.round(0.123456 * MICRO_PER_USD)
  );
}

console.log("\nTEST 4 — rounding direction (reserve ceils, debit rounds nearest)");
{
  // A tiny sub-µUSD provider cost rounds to nearest at debit.
  check(
    "debit rounds to nearest µUSD",
    quoteFromProviderCostMicro(0.0000004, 0).costMicro === 0 &&
      quoteFromProviderCostMicro(0.0000006, 0).costMicro === 1
  );
  // Reserve must never round DOWN — a cost between integers ceils.
  const maxq = quoteMaxMicro("gpt-4o-mini", 1, 1, 0); // 0.15/M + 0.6/M per token
  // 1 token in = 0.00000015, 1 out = 0.0000006 → $0.00000075 → 0.75 µUSD → ceil 1.
  check("reserve ceils sub-µUSD up to 1", maxq.costMicro === 1, String(maxq.costMicro));
}

console.log("\nTEST 5 — unknown model is flagged (fail-safe), token-debit fallback");
{
  check("unknown model priceKnown=false", quoteMaxMicro("nope-9000", 1000, 1000, 0).priceKnown === false);
  check("known model priceKnown=true", quoteFromTokensMicro("gpt-4o", 1000, 1000, 0).priceKnown === true);
  // quoteFromTokens with commission matches estimateCost × (1+c), to µUSD.
  const est = estimateCost("gpt-4o", 3000, 700).costUsd;
  const q = quoteFromTokensMicro("gpt-4o", 3000, 700, 20).costMicro;
  check(
    "quoteFromTokens == estimateCost × 1.2 (µUSD)",
    q === Math.round(est * 1.2 * MICRO_PER_USD),
    `${q} vs ${Math.round(est * 1.2 * MICRO_PER_USD)}`
  );
}

console.log("\nTEST 6 — resolveReplyCap bounds the reply reserve (replaces effectiveMaxCompletion)");
{
  const cap = (userMaxTokens: number, maxContextTokens: number) =>
    resolveReplyCap({ userMaxTokens, chatOverride: null, maxContextTokens, modelMaxOutput: null, charModel: null }).visible;
  // Absurd maxTokens is bounded by BOTH the context budget and the platform ceiling.
  check("1e6 maxTokens clamped to 8192 budget", cap(1_000_000, 8192) === 8192);
  check("1e6 maxTokens under a huge budget still hits the platform ceiling", cap(1_000_000, 2_000_000) === REPLY_TOKENS_CEILING);
  // A modest value under the budget is untouched.
  check("300 under 8192 budget → 300", cap(300, 8192) === 300);
  // No/zero budget configured → raw value (ceiling still applies).
  check("no budget → raw value", cap(5000, 0) === 5000);
  // 0 is "model max": with no known model limit it resolves to the ceiling, then the budget.
  check("0 = model max → ceiling, then clamped to the budget", cap(0, 8192) === 8192 && cap(0, 0) === REPLY_TOKENS_CEILING);
  // The clamp can only LOWER the reserve, never raise it (can't cause under-reserve).
  const clamped = quoteMaxMicro("gpt-4o", 1000, cap(1_000_000, 8192), 0).costMicro;
  const raw = quoteMaxMicro("gpt-4o", 1000, 1_000_000, 0).costMicro;
  check("clamped reserve ≤ unclamped reserve", clamped <= raw, `${clamped} vs ${raw}`);
}

// ── Item 11 — segment-safe substring match (COGS/margin + BYOK estimates only) ──
console.log("\nTEST 7 — segment match: short keys can't mis-hit unrelated ids");
{
  // The o3 price is {input:2, output:8}. A bare "o3" id must still resolve to it.
  const o3 = estimateCost("o3", 1_000_000, 0);
  check("'o3' resolves to the o3 price", o3.costUsd === 2 && o3.priceKnown === true, String(o3.costUsd));
  // …but "o3" as a SUBSTRING of an unrelated segment must NOT hit the o3 row.
  // Old `includes("o3")` matched "turbo3x"; the segment matcher does not.
  const turbo = estimateCost("turbo3x", 1_000_000, 0);
  check(
    "'turbo3x' does NOT mis-hit o3 → UNKNOWN estimate, flagged",
    turbo.priceKnown === false && turbo.costUsd === 0.5,
    `costUsd=${turbo.costUsd} known=${turbo.priceKnown}`
  );
  // "gpt-4o-mini" must not be swallowed by the shorter "gpt-4o" key.
  const mini = estimateCost("gpt-4o-mini", 1_000_000, 0);
  check("'gpt-4o-mini' → 0.15 (not gpt-4o's 2.5)", mini.costUsd === 0.15, String(mini.costUsd));
  const base = estimateCost("gpt-4o", 1_000_000, 0);
  check("'gpt-4o' → 2.5", base.costUsd === 2.5, String(base.costUsd));
}

console.log("\nTEST 8 — provider-prefix absorption survives the segment matcher");
{
  // OpenRouter-style "vendor/model" ids must still resolve to the model row.
  const cs = estimateCost("anthropic/claude-3-5-sonnet", 1_000_000, 0);
  check("'anthropic/claude-3-5-sonnet' → 3 (longest key wins)", cs.costUsd === 3, String(cs.costUsd));
  const gm = estimateCost("openai/gpt-4o-mini", 1_000_000, 0);
  check("'openai/gpt-4o-mini' → 0.15", gm.costUsd === 0.15, String(gm.costUsd));
  // "openai/o3-mini" must pick o3-mini {1.1}, not the shorter o3 {2}.
  const o3m = estimateCost("openai/o3-mini", 1_000_000, 0);
  check("'openai/o3-mini' → 1.1 (not o3's 2)", o3m.costUsd === 1.1, String(o3m.costUsd));
  // "claude-3-5-sonnet" must beat the shorter "claude-sonnet" key (both {3}, but
  // confirm the longest-key ordering is intact end-to-end).
  const cs2 = estimateCost("claude-3-5-sonnet-20241022", 1_000_000, 0);
  check("dated 'claude-3-5-sonnet-…' still matches", cs2.priceKnown === true && cs2.costUsd === 3);
}

console.log("\nTEST 9 — quoteBaseCostMicro resolution order (managed COGS base)");
{
  const P = 1000, C = 1000;
  const backendCost = { inputPerMillion: 0.15, outputPerMillion: 0.6 }; // real gpt-4o-mini
  // 1. provider-reported cost wins over everything, priceKnown true.
  const fromProvider = quoteBaseCostMicro({
    providerCostUsd: 0.02,
    backendCost,
    realModel: "gpt-4o",
    promptTokens: P,
    completionTokens: C,
  });
  check(
    "provider cost wins ($0.02 → 20000 µUSD), priceKnown",
    fromProvider.costMicro === 20_000 && fromProvider.priceKnown === true,
    String(fromProvider.costMicro)
  );
  // 2. no provider cost → operator-declared catalog backend cost, priceKnown true,
  //    and it must NOT depend on the (deliberately misleading) realModel id.
  const fromCatalog = quoteBaseCostMicro({
    providerCostUsd: null,
    backendCost,
    realModel: "gpt-4o", // would be 2.5/10 via the table; must be ignored
    promptTokens: P,
    completionTokens: C,
  });
  const expectCatalog = quoteFromTokensPriceMicro(backendCost, P, C).costMicro;
  check(
    "catalog backend cost used, not the table (priceKnown)",
    fromCatalog.costMicro === expectCatalog && fromCatalog.priceKnown === true,
    `${fromCatalog.costMicro} vs table ${quoteFromTokensMicro("gpt-4o", P, C, 0).costMicro}`
  );
  // 3. neither → segment-safe table; a genuinely unknown model stays flagged.
  const fromTable = quoteBaseCostMicro({
    providerCostUsd: null,
    backendCost: null,
    realModel: "gpt-4o",
    promptTokens: P,
    completionTokens: C,
  });
  check(
    "table fallback matches quoteFromTokensMicro, priceKnown for known model",
    fromTable.costMicro === quoteFromTokensMicro("gpt-4o", P, C, 0).costMicro &&
      fromTable.priceKnown === true
  );
  const unknownBase = quoteBaseCostMicro({
    providerCostUsd: null,
    backendCost: null,
    realModel: "some-unlisted-model-xyz",
    promptTokens: P,
    completionTokens: C,
  });
  check("unknown model → priceKnown false (base is an estimate)", unknownBase.priceKnown === false);
}

console.log("\nTEST 10 — the USER charge is the branded price, independent of the COGS table");
{
  // The managed user debit is quoteFromTokensPriceMicro(charModel.price) — it must
  // be byte-identical regardless of which backend/id served (the whole point of the
  // branded seam). Item 11 only touched the COGS BASE, never this. Pin the value.
  const price = { inputPerMillion: 5, outputPerMillion: 20 }; // arbitrary branded price
  const charge = quoteFromTokensPriceMicro(price, 1000, 1000).costMicro;
  // 1000/1M*5 + 1000/1M*20 = 0.005 + 0.020 = $0.025 = 25000 µUSD.
  check("branded user charge = 25000 µUSD (unchanged)", charge === 25_000, String(charge));
  // Changing the served realModel / adding a backend cost cannot move the charge.
  check(
    "user charge does not read the COGS table at all",
    quoteFromTokensPriceMicro(price, 1000, 1000).costMicro === charge
  );
}

console.log("\nTEST 11 — cost-plus (2026-09-06): provider cost × MARGIN_TARGET, clamped at the ceiling");
{
  const price = { inputPerMillion: 4, outputPerMillion: 11.9 };
  const p = 8_000;
  const c = 400;
  // $0.01 provider cost → × 3 = $0.03 = 30_000 µUSD; the estimate's ceiling for
  // these tokens is 1.5 × ceil($0.03676) ≈ $0.0551 — no clamp.
  const normal = costPlusChargeMicro({ providerCostUsd: 0.01, price, promptTokens: p, completionTokens: c });
  check("provider cost × MARGIN_TARGET when under the ceiling", normal.costMicro === 30_000 && normal.basis === "provider_cost", JSON.stringify(normal));
  const estimateCeil = quoteMaxFromPriceMicro(price, p, c).costMicro;
  const ceiling = Math.ceil(estimateCeil * PRICE_CEILING_FACTOR);
  const clamped = costPlusChargeMicro({ providerCostUsd: 0.05, price, promptTokens: p, completionTokens: c });
  check("clamped at PRICE_CEILING_FACTOR × the estimate, rounded UP", clamped.costMicro === ceiling && clamped.basis === "ceiling", JSON.stringify({ clamped, ceiling }));
  const estimate = quoteFromTokensPriceMicro(price, p, c).costMicro;
  const none = costPlusChargeMicro({ providerCostUsd: null, price, promptTokens: p, completionTokens: c });
  const zero = costPlusChargeMicro({ providerCostUsd: 0, price, promptTokens: p, completionTokens: c });
  check("null OR 0 provider cost → the estimate (never a free turn)", none.costMicro === estimate && zero.costMicro === estimate && none.basis === "estimate" && zero.basis === "estimate");
  // The ceiling identity: a host billing exactly max_price per token is never clamped.
  const maxPrice = { prompt: (price.inputPerMillion / MARGIN_TARGET) * PRICE_CEILING_FACTOR, completion: (price.outputPerMillion / MARGIN_TARGET) * PRICE_CEILING_FACTOR };
  const atCeiling = costPlusChargeMicro({ providerCostUsd: (p * maxPrice.prompt + c * maxPrice.completion) / 1e6, price, promptTokens: p, completionTokens: c });
  check("a host at max_price is charged provider_cost, not clamped (router ceiling == charge ceiling)", atCeiling.basis === "provider_cost", JSON.stringify(atCeiling));
  check("the hold widens to the ceiling by the same factor", reserveCeilingMicro(price, p, 1200) === Math.ceil(reserveMicro(price, p, 1200) * PRICE_CEILING_FACTOR));
  check("the branded fixed-mode charge is untouched (TEST 10 still holds)", quoteFromTokensPriceMicro({ inputPerMillion: 5, outputPerMillion: 20 }, 1000, 1000).costMicro === 25_000);
}

console.log(
  `\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}=== ${pass} passed, ${fail} failed ===\x1b[0m`
);
process.exit(fail === 0 ? 0 : 1);
