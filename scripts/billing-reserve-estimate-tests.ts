// Regression test for the reserve-vs-settle token-estimate bug (F1).
//
// The pre-flight RESERVE used to estimate prompt tokens from the BRANDED catalog
// id (e.g. "char-prime"), which has no real tokenizer → the char/4 heuristic.
// SETTLE uses the provider's REAL token count. On token-dense prompts (CJK, code,
// emoji) char/4 under-counts, so settle > reserve and the wallet over-spent the
// hold. The fix (chat-billing.ts reserveTurn) estimates with the REAL backend
// model's tokenizer + a safety pad. This test proves: (a) the OLD char/4 estimate
// under-reserves a dense prompt, and (b) the NEW real-tokenizer+pad estimate
// covers the settle. Pure pricing + tokenizer math — no DB, no server.
//
//   node --import ./scripts/ts-register.mjs scripts/billing-reserve-estimate-tests.ts

export {}; // module, not a global script (else top-level consts collide across suites)
import { RESERVE_PAD, reserveMicro } from "../src/lib/billing/usage-pricing.ts";
import { reserveCeilingMicro } from "../src/lib/billing/cost-plus.ts";
import { PRICE_CEILING_FACTOR } from "../src/lib/billing/margin-policy.ts";

const REAL_MODEL = "openai/gpt-4o-mini"; // a real backend model → o200k_base tokenizer
const BRANDED_ID = "char-prime"; // no tokenizer → char/4 heuristic
const PRICE = { inputPerMillion: 1.2, outputPerMillion: 2.4 };
const EFF_MAX = 400; // completion cap (reserve holds this; settle ≤ this)
const PAD = RESERVE_PAD; // ONE constant (usage-pricing.ts) — a hand-typed 1.3 here drifted once already

// A token-dense prompt: CJK + code + emoji, where chars/token ≪ 4.
const DENSE = [
  { content: "请用中文详细描述这个角色的背景故事和性格特点。".repeat(20) },
  { content: "```ts\nconst x = arr.map((y)=>y*2).filter(Boolean);\n```".repeat(15) },
  { content: "🎭🔥✨🗡️🌙 ".repeat(40) },
];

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

async function main() {
  console.log("\nReserve token-estimate regression (F1: real tokenizer ≥ char/4)");
  const { estimateMessagesTokens } = await import("../src/lib/prompts/tokens.ts");
  const { preloadTokenizer } = await import("../src/lib/prompts/tokenizer.ts");
  const { quoteMaxFromPriceMicro, quoteFromTokensPriceMicro } = await import("../src/lib/billing/usage-pricing.ts");

  await preloadTokenizer(REAL_MODEL); // REQUIRED — countTokens falls back to char/4 until loaded

  const charEstimate = estimateMessagesTokens(DENSE, BRANDED_ID); // OLD: char/4
  const realCount = estimateMessagesTokens(DENSE, REAL_MODEL); // settle basis (provider real count)
  check("real tokenizer counts MORE than char/4 on a dense prompt (the bug)", realCount > charEstimate, `char/4=${charEstimate} real=${realCount}`);

  // Worst case for the reserve: completion fully used (no cushion to absorb the
  // prompt under-estimate), so the gap shows on the prompt side alone.
  const actualComp = EFF_MAX;
  const settle = quoteFromTokensPriceMicro(PRICE, realCount, actualComp).costMicro;

  // OLD behavior: reserve from the char/4 estimate, no pad.
  const oldReserve = quoteMaxFromPriceMicro(PRICE, charEstimate, EFF_MAX).costMicro;
  check("OLD char/4 reserve UNDER-covers the settle (documents the bug)", oldReserve < settle, `oldReserve=${oldReserve}µ settle=${settle}µ`);

  // NEW behavior: reserve = the real-tokenizer quote × pad applied to the WHOLE
  // estimate (prompt + completion), so it also covers a provider that bills MORE
  // completion than the cap (observed on a real turn: 298 billed for a 256 cap).
  const newReserve = Math.ceil(quoteMaxFromPriceMicro(PRICE, realCount, EFF_MAX).costMicro * PAD);
  check("NEW real-tokenizer+pad reserve COVERS the settle (fix)", newReserve >= settle, `newReserve=${newReserve}µ settle=${settle}µ`);

  // Completion-overage: the provider can bill beyond the cap. The total pad must
  // cover an overage up to PAD× the cap.
  const overComp = Math.ceil(EFF_MAX * PAD);
  const settleOver = quoteFromTokensPriceMicro(PRICE, realCount, overComp).costMicro;
  check("reserve covers a completion that exceeds the cap (within pad)", newReserve >= settleOver, `reserve=${newReserve}µ settleOver=${settleOver}µ (comp ${EFF_MAX}→${overComp})`);

  // REASONING model: a completion-reserve multiplier widens the held completion so
  // a reasoning blow-up (billed as completion beyond max_tokens) is covered. Mirror
  // reserveTurn: reserve completion = effMax × mult, then × PAD.
  const MULT = 3;
  const reasoningReserve = Math.ceil(quoteMaxFromPriceMicro(PRICE, realCount, EFF_MAX * MULT).costMicro * PAD);
  const reasoningSettle = quoteFromTokensPriceMicro(PRICE, realCount, EFF_MAX * 2).costMicro; // 2× completion (observed on aion-2.0)
  check("reasoningReserveMultiplier covers a 2× completion blow-up", reasoningReserve >= reasoningSettle, `reserve=${reasoningReserve}µ settle=${reasoningSettle}µ`);

  // Same-backend guarantee across a range of completion sizes (served by backends[0],
  // so estimate and settle share the tokenizer): padded reserve ≥ settle.
  let allHold = true;
  for (const comp of [0, 1, 50, 200, EFF_MAX]) {
    const s = quoteFromTokensPriceMicro(PRICE, realCount, comp).costMicro;
    if (!(newReserve >= s)) { allHold = false; check(`reserve ≥ settle @comp=${comp}`, false, `reserve=${newReserve} settle=${s}`); }
  }
  check("same-backend: reserve ≥ settle for all completion sizes ≤ cap", allHold);

  // Cross-tokenizer sanity: how far can a FAILOVER backend's count drift from the
  // estimate? Report the ratio for a couple of real model families so the pad can
  // be tuned. Informational + a loose bound (pad assumed to cover ≤ ~1.5×).
  const { preloadTokenizer: pre2 } = await import("../src/lib/prompts/tokenizer.ts");
  await pre2("meta-llama/llama-3.1-70b-instruct").catch(() => null);
  const llamaCount = estimateMessagesTokens(DENSE, "meta-llama/llama-3.1-70b-instruct");
  console.log(`  ℹ cross-tokenizer counts: o200k=${realCount} llama3=${llamaCount}`);
  // The pad must cover a FAILOVER where the reserve was estimated with the lighter
  // tokenizer but the served backend uses the heavier one. Estimate with the min,
  // settle with the max: padded reserve must still cover.
  const lo = Math.min(realCount, llamaCount);
  const hi = Math.max(realCount, llamaCount);
  check("reserve pad covers cross-tokenizer failover divergence", Math.ceil(lo * PAD) >= hi, `ceil(${lo}×${PAD})=${Math.ceil(lo * PAD)} vs heaviest=${hi}`);

  // Item 13 SITE B — an explicit catalog `tokenizer` is honored over name-sniffing.
  // reserveTurn passes `charModel.tokenizer` as the explicit hint; even if the real
  // backend id were unknown/renamed (→ char/4), the field pins the true tokenizer so
  // the estimate matches settle. Here: force o200k via the explicit arg on a name
  // that name-sniffs to NOTHING, and prove it equals the real-model count.
  const UNKNOWN_BACKEND = "acme/some-renamed-model"; // no name-sniffer match → char/4
  const sniffed = estimateMessagesTokens(DENSE, UNKNOWN_BACKEND); // char/4 (degraded)
  const pinned = estimateMessagesTokens(DENSE, UNKNOWN_BACKEND, "o200k_base"); // explicit
  check("explicit tokenizer overrides a name that would sniff to char/4", pinned === realCount && pinned !== sniffed, `sniffed=${sniffed} pinned=${pinned} real=${realCount}`);

  console.log("\nTEST — cost-plus hold covers the ceiling charge (2026-09-06)");
  {
    // The cost-plus hold is the padded estimate × PRICE_CEILING_FACTOR — the
    // most a turn can be charged — so the same pad that covers token drift
    // covers it at the ceiling price too.
    const hold = reserveCeilingMicro(PRICE, 1000, EFF_MAX);
    check("ceiling hold = ceil(padded reserve × factor)", hold === Math.ceil(reserveMicro(PRICE, 1000, EFF_MAX) * PRICE_CEILING_FACTOR), String(hold));
    check("ceiling hold ≥ fixed hold × factor", hold >= reserveMicro(PRICE, 1000, EFF_MAX) * PRICE_CEILING_FACTOR);
  }

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("reserve-estimate test harness error:", e);
  process.exit(2);
});
