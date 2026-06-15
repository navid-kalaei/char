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
  quoteMaxMicro,
  quoteFromProviderCostMicro,
  quoteFromTokensMicro,
  estimateCost,
  effectiveMaxCompletion,
  MICRO_PER_USD,
} from "../src/lib/usage-pricing.ts";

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

console.log("\nTEST 6 — effectiveMaxCompletion clamps maxTokens to the context budget");
{
  // Absurd maxTokens is bounded by the context budget (the abuse case).
  check("1e6 maxTokens clamped to 8192 budget", effectiveMaxCompletion(1_000_000, 8192) === 8192);
  // A modest value under the budget is untouched.
  check("300 under 8192 budget → 300", effectiveMaxCompletion(300, 8192) === 300);
  // High-context model: operator raised the budget → larger completions allowed.
  check("64000 under 200000 budget → 64000", effectiveMaxCompletion(64000, 200000) === 64000);
  // No/zero budget configured → raw value (lower-clamped to ≥1).
  check("no budget → raw value", effectiveMaxCompletion(5000, 0) === 5000);
  check("zero/garbage maxTokens floored to 1", effectiveMaxCompletion(0, 8192) === 1);
  // The clamp can only LOWER the reserve, never raise it (can't cause under-reserve).
  const clamped = quoteMaxMicro("gpt-4o", 1000, effectiveMaxCompletion(1_000_000, 8192), 0).costMicro;
  const raw = quoteMaxMicro("gpt-4o", 1000, 1_000_000, 0).costMicro;
  check("clamped reserve ≤ unclamped reserve", clamped <= raw, `${clamped} vs ${raw}`);
}

console.log(
  `\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}=== ${pass} passed, ${fail} failed ===\x1b[0m`
);
process.exit(fail === 0 ? 0 : 1);
