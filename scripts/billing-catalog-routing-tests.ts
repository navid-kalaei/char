// Integration test for the Char catalog ROUTING + BILLING money path, exercised
// through the fake-inference seam against the REAL wallet ledger (dev Postgres).
// It reproduces exactly what src/app/api/chat/route.ts does for a managed turn —
// reserve at the branded max, try backends in priority order with the route's
// failover taxonomy, then settle ONCE at the branded all-in price — but with the
// provider HTTP response faked (fakeChatStreamResponse) so it costs nothing.
//
// Proves the invariants that matter for money:
//   • a fallback backend bills the EXACT SAME branded amount as the primary;
//   • exactly one reserve + one settle per turn (no double-charge under failover);
//   • all-backends-fail releases the hold (no debit);
//   • a 400-class error is terminal (fail-fast — no extra paid attempts);
//   • the cached balance == SUM(ledger) invariant holds throughout.
//
//   node scripts/billing-catalog-routing-tests.ts   (needs DATABASE_URL + DB up)
// Skips LOUDLY (exit 0) when the DB isn't reachable, like the wallet suite.

import os from "node:os";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// pgPool (lib/auth/db) and char-catalog both read env AT IMPORT — set them
// BEFORE the dynamic imports below.
if (!process.env.DATABASE_URL) {
  try {
    const raw = readFileSync(".env.local", "utf8");
    const m = raw.match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1]?.trim().replace(/^["']|["']$/g, "");
  } catch {
    /* ignore */
  }
}
const cfgPath = path.join(os.tmpdir(), `char-routing-test-${process.pid}.yaml`);
process.env.CHAR_MODELS_CONFIG = cfgPath;
// Pin the catalog to the YAML fixture below, not the dev DB's char_catalog doc.
// Since the catalog→Postgres migration (#17) loadCharConfig() prefers the DB doc
// when present, so without this a seeded dev DB silently shadows the fixture and
// resolveCatalogModel("char-fast") returns null. Same discipline as
// billing-catalog-tests.ts. (CHAR_SECRETS_KEY is only needed on the DB path, but
// default it too so the test never depends on an ambient key.)
process.env.CHAR_CATALOG_SOURCE = "file";
process.env.CHAR_SECRETS_KEY ??= "routing-tests-key";
process.env.CHAR_FAKE_INFERENCE = "1"; // the seam; NODE_ENV stays non-production

const USER = "audit-catalog-routing-user";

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

// Mirror the chat route's SSE parsing so we consume the EXACT bytes it would.
async function parseStream(res: Response) {
  const raw = await res.text();
  let usage: { promptTokens: number; completionTokens: number; costUsd: number | null } | null = null;
  let text = "";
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
      const costUsd = typeof u.cost === "number" && u.cost >= 0 ? u.cost : null;
      usage = { promptTokens: u.prompt_tokens, completionTokens: u.completion_tokens, costUsd };
    }
    const delta = json.choices?.[0]?.delta?.content ?? "";
    if (delta) text += delta;
  }
  return { text, usage };
}

const FIXTURE = `
credentials:
  or-primary: { provider: openrouter, apiKey: sk-or-AAA }
  or-secondary: { provider: openrouter, apiKey: sk-or-BBB }
  openai-main: { provider: openai, apiKey: sk-CCC }
catalog:
  - id: char-fast
    name: Char Fast
    price: { inputPerMillion: 0.5, outputPerMillion: 1.5 }
    backends:
      - { credential: or-primary, model: openai/gpt-4o-mini, priority: 1 }
      - { credential: or-secondary, model: openai/gpt-4o-mini, priority: 2 }
      - { credential: openai-main, model: gpt-4o-mini, priority: 3 }
`;

async function main() {
  console.log("\nCatalog routing + billing (fake-inference seam → real ledger)");
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    process.exit(0);
  }
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query("SELECT 1");
  } catch {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m Postgres not reachable (start the dev DB to run these)");
    await pool.end().catch(() => {});
    rmSync(cfgPath, { force: true });
    process.exit(0);
  }

  writeFileSync(cfgPath, FIXTURE, "utf-8");

  const { reserveForTurn, settleTurn, releaseReserve, getBalance, adjust, verifyBalanceInvariant } =
    await import("../src/lib/billing/wallet.ts");
  // Routing/idempotency mechanics — no provider spend behind these debits.
  const NO_COGS = { kind: "none", reason: "routing test settle" } as const;
  const { quoteMaxFromPriceMicro, quoteFromTokensPriceMicro } = await import("../src/lib/billing/usage-pricing.ts");
  const { managedChargeMicro, managedReserveMicro, reserveCeilingMicro } = await import("../src/lib/billing/cost-plus.ts");
  const { MARGIN_TARGET, PRICE_CEILING_FACTOR } = await import("../src/lib/billing/margin-policy.ts");
  const { resolveCatalogModel } = await import("../src/lib/billing/char-catalog.ts");
  const { isFakeInferenceEnabled, resolveFakeConfig, fakeChatStreamResponse } = await import(
    "../src/lib/billing/fake-inference.ts"
  );
  // Import the REAL failover taxonomy from the route's inference module so this
  // test can never drift from production (no hand-maintained copy). The loop
  // below stays local only because it counts attempts / served index, which
  // resolveUpstream deliberately doesn't expose.
  const { isFailoverWorthy } = await import("../src/lib/inference/chat-inference.ts");

  check("fake-inference seam is enabled (non-prod + flag)", isFakeInferenceEnabled() === true);

  const charModel = await resolveCatalogModel("char-fast");
  check("fixture catalog resolves char-fast with 3 backends", charModel?.backends.length === 3);
  if (!charModel) {
    process.exit(1);
  }

  const cleanup = async () => {
    await pool.query("DELETE FROM wallet_ledger WHERE user_id=$1", [USER]);
    await pool.query("DELETE FROM wallet_reserve WHERE user_id=$1", [USER]);
    await pool.query("DELETE FROM wallet WHERE user_id=$1", [USER]);
  };
  const bal = async () => (await getBalance(USER)).balanceMicro;
  const held = async () =>
    Number(
      (
        await pool.query<{ s: string }>(
          `SELECT COALESCE(SUM(amount_micro),0) s FROM wallet_reserve WHERE user_id=$1 AND status='held'`,
          [USER]
        )
      ).rows[0]?.s ?? 0
    );
  const settledCount = async () =>
    Number(
      (
        await pool.query<{ n: string }>(
          `SELECT COUNT(*) n FROM wallet_reserve WHERE user_id=$1 AND status='settled'`,
          [USER]
        )
      ).rows[0]?.n ?? 0
    );

  // Faithful reproduction of route.ts's managed money path with the provider HTTP
  // response faked per attempt. Returns what was charged + which backend served.
  async function runManagedTurn(override: { failFirst?: number; failStatus?: number; costUsd?: number | null }, viaMode = false) {
    const cfg = resolveFakeConfig({
      promptTokens: 1200,
      completionTokens: 350,
      costUsd: 0.02,
      reply: "synthetic",
      ...override,
    });
    // 1) reserve the branded MAX (prompt estimate + completion cap) — or, when
    // exercising the billing-mode seam, whatever the mode says the hold is.
    const maxQuote = quoteMaxFromPriceMicro(charModel!.price, 2000, 2000);
    const reservation = await reserveForTurn({
      userId: USER,
      maxCostMicro: viaMode ? managedReserveMicro(charModel!.price, 2000, 2000) : maxQuote.costMicro,
      priceKnown: maxQuote.priceKnown,
      model: charModel!.id,
      chatId: "c",
    });
    if (!reservation.ok) return { ok: false as const, attempts: 0, chargedMicro: 0, served: -1 };
    const reserveId = reservation.reserveId;

    // 2) backend fallover loop (same taxonomy as the route).
    let attempts = 0;
    let served = -1;
    let usage: { promptTokens: number; completionTokens: number; costUsd: number | null } | null = null;
    for (let i = 0; i < charModel!.backends.length; i++) {
      attempts++;
      const hasNext = i < charModel!.backends.length - 1;
      const resp = fakeChatStreamResponse(cfg, i);
      if (!resp.ok || !resp.body) {
        if (isFailoverWorthy(resp.status) && hasNext) continue;
        break; // terminal (e.g. 400) or exhausted
      }
      const parsed = await parseStream(resp);
      usage = parsed.usage;
      served = i;
      break;
    }

    // 3) settle ONCE at the branded price, or release if nothing served.
    if (served < 0 || !usage) {
      await releaseReserve(USER, reserveId);
      return { ok: true as const, attempts, chargedMicro: 0, served };
    }
    const charge = viaMode
      ? managedChargeMicro({ providerCostUsd: usage.costUsd, price: charModel!.price, promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, model: charModel!.id, scope: "test" })
      : { costMicro: quoteFromTokensPriceMicro(charModel!.price, usage.promptTokens, usage.completionTokens).costMicro, basis: "fixed" as const };
    const actualMicro = charge.costMicro;
    await settleTurn({ userId: USER, reserveId, actualCostMicro: actualMicro, cogs: NO_COGS, meta: { model: charModel!.id } });
    // Replay settle — must be idempotent (no double-charge).
    await settleTurn({ userId: USER, reserveId, actualCostMicro: actualMicro, cogs: NO_COGS, meta: { model: charModel!.id } });
    return { ok: true as const, attempts, chargedMicro: actualMicro, served, reserveId, basis: charge.basis };
  }

  try {
    await cleanup();
    await adjust({ userId: USER, amountMicro: 1_000_000, kind: "adjustment", source: "test", refId: "seed" });

    // Expected branded charge: 0.5/M × 1200 + 1.5/M × 350 = 0.0006 + 0.000525 = $0.001125 = 1125 µUSD.
    const expected = quoteFromTokensPriceMicro(charModel.price, 1200, 350).costMicro;
    check("branded charge math = 1125 µUSD", expected === 1125, String(expected));

    console.log("\nTEST 1 — primary serves; debit == branded price × tokens");
    {
      const before = await bal();
      const r = await runManagedTurn({ failFirst: 0 });
      check("served by primary (#0)", r.served === 0);
      check("exactly 1 attempt", r.attempts === 1);
      check("charged the branded amount", r.chargedMicro === expected, `${r.chargedMicro}`);
      check("balance dropped by exactly the branded amount", before - (await bal()) === expected);
      check("no held remaining", (await held()) === 0);
      check("invariant holds", (await verifyBalanceInvariant(USER)).ok);
    }

    console.log("\nTEST 2 — fallback to #2 bills the SAME branded amount, settles once");
    {
      const before = await bal();
      const settledBefore = await settledCount();
      const r = await runManagedTurn({ failFirst: 2, failStatus: 503 });
      check("primary+secondary failed over to #2", r.served === 2);
      check("3 attempts made", r.attempts === 3);
      check("charged the SAME branded amount as the primary", r.chargedMicro === expected, `${r.chargedMicro}`);
      check("balance dropped by exactly the branded amount", before - (await bal()) === expected);
      check("exactly ONE new settled reserve (no double-charge)", (await settledCount()) - settledBefore === 1);
      check("no held remaining", (await held()) === 0);
      check("invariant holds", (await verifyBalanceInvariant(USER)).ok);
    }

    console.log("\nTEST 3 — all backends fail → release, NO debit");
    {
      const before = await bal();
      const r = await runManagedTurn({ failFirst: 99, failStatus: 503 });
      check("nothing served", r.served === -1);
      check("all 3 attempts tried", r.attempts === 3);
      check("nothing charged", r.chargedMicro === 0);
      check("balance unchanged", (await bal()) === before);
      check("no held remaining (hold released)", (await held()) === 0);
      check("invariant holds", (await verifyBalanceInvariant(USER)).ok);
    }

    console.log("\nTEST 4 — 400 is terminal: fail fast, no extra paid attempts, no debit");
    {
      const before = await bal();
      const r = await runManagedTurn({ failFirst: 1, failStatus: 400 });
      check("only ONE attempt (no failover on 400)", r.attempts === 1);
      check("nothing served", r.served === -1);
      check("nothing charged", r.chargedMicro === 0);
      check("balance unchanged", (await bal()) === before);
      check("no held remaining", (await held()) === 0);
      check("invariant holds", (await verifyBalanceInvariant(USER)).ok);
    }

    console.log("\nTEST 6 — COST-PLUS (2026-09-06): a fallback bills ITS OWN provider cost × MARGIN_TARGET, hold covers the ceiling");
    {
      // Realistic synthetic cost: $0.0003 for 1550 tokens → × 3 = 900 µUSD, under
      // the ceiling (1.5 × 1125 = 1688). Under cost-plus the fallback backend
      // does NOT bill "the same branded amount" — it bills what it cost × 3.
      const prev = process.env.CHAR_BILLING_MODE;
      process.env.CHAR_BILLING_MODE = "cost_plus";
      try {
        const before = await bal();
        const r = await runManagedTurn({ failFirst: 2, failStatus: 503, costUsd: 0.0003 }, true);
        check("failed over to #2", r.served === 2);
        check("charged provider cost × MARGIN_TARGET (900 µUSD), basis provider_cost", r.chargedMicro === Math.round(0.0003 * MARGIN_TARGET * 1e6) && r.basis === "provider_cost", `${r.chargedMicro} ${r.basis}`);
        check("balance dropped by exactly that", before - (await bal()) === r.chargedMicro);
        check("no held remaining", (await held()) === 0);
        check("invariant holds", (await verifyBalanceInvariant(USER)).ok);

        // A host WAY over the estimate (the fake's default $0.02) is clamped at
        // the ceiling — the user never pays more than 1.5× the estimate.
        const ceiling = Math.ceil(quoteMaxFromPriceMicro(charModel.price, 1200, 350).costMicro * PRICE_CEILING_FACTOR);
        const before2 = await bal();
        const r2 = await runManagedTurn({ costUsd: 0.02 }, true);
        check("a dear host is clamped at 1.5× the estimate, basis ceiling", r2.chargedMicro === ceiling && r2.basis === "ceiling", `${r2.chargedMicro} vs ${ceiling} ${r2.basis}`);
        check("the clamped charge fits the ceiling hold", r2.chargedMicro <= reserveCeilingMicro(charModel.price, 2000, 2000));
        check("balance dropped by the clamped charge", before2 - (await bal()) === r2.chargedMicro);
        check("invariant holds", (await verifyBalanceInvariant(USER)).ok);

        // cost=none → the estimate (today's branded arithmetic), never a free turn.
        const r3 = await runManagedTurn({ costUsd: null }, true);
        check("no provider cost → the estimate, basis estimate", r3.chargedMicro === expected && r3.basis === "estimate", `${r3.chargedMicro} ${r3.basis}`);
      } finally {
        if (prev === undefined) delete process.env.CHAR_BILLING_MODE;
        else process.env.CHAR_BILLING_MODE = prev;
      }
    }

    console.log("\nTEST 5 — unpriced-model reserve gate rejects BEFORE any backend attempt");
    {
      const before = await bal();
      const ledgerRows = async () =>
        Number((await pool.query<{ n: string }>(`SELECT COUNT(*) n FROM wallet_ledger WHERE user_id=$1`, [USER])).rows[0]?.n ?? 0);
      const ledgerBefore = await ledgerRows();
      // The gate the route relies on for a model whose price can't be known: an
      // unpriced reserve must refuse up front, so the failover loop never runs and
      // no provider call is ever made. Mirror the route order: gate, THEN loop.
      const maxQuote = quoteMaxFromPriceMicro(charModel.price, 2000, 2000);
      let attempts = 0;
      const reservation = await reserveForTurn({
        userId: USER,
        maxCostMicro: maxQuote.costMicro,
        priceKnown: false,
        unpriced: true,
        model: charModel.id,
        chatId: "c",
      });
      // Only enter the backend loop if the gate granted — it must not.
      if (reservation.ok) {
        const cfg = resolveFakeConfig({ promptTokens: 1200, completionTokens: 350, costUsd: 0.02 });
        for (let i = 0; i < charModel.backends.length; i++) {
          attempts++;
          fakeChatStreamResponse(cfg, i);
        }
      }
      check(
        "gate refuses with {ok:false, reason:'unpriced_model'}",
        reservation.ok === false && reservation.reason === "unpriced_model",
        JSON.stringify(reservation)
      );
      check(
        "block carries requiredMicro / availableMicro",
        !reservation.ok && typeof reservation.requiredMicro === "number" && typeof reservation.availableMicro === "number"
      );
      check("ZERO backend attempts (no provider call)", attempts === 0, `attempts=${attempts}`);
      check("no held reserve created", (await held()) === 0);
      check("balance unchanged (nothing charged)", (await bal()) === before);
      check("no ledger rows written", (await ledgerRows()) === ledgerBefore);
      check("invariant holds", (await verifyBalanceInvariant(USER)).ok);
    }

    await cleanup();
  } finally {
    await pool.end().catch(() => {});
    rmSync(cfgPath, { force: true });
  }

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  rmSync(cfgPath, { force: true });
  console.error("harness error:", e);
  process.exit(2);
});
