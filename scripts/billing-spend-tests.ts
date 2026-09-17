// DB tests for the user billing dashboard reads (spend-summary.ts) and the
// typed spend attribution:
//
//  1. Write-time stamp: one fixture debit per PRODUCER SHAPE, written through
//     the REAL wallet seam (debit → applyLedger) — asserts the stored
//     `spend_category` column equals debitCategory per shape, the CHECK
//     constraint rejects out-of-set values, and the column-based rollups match
//     hand sums.
//  2. Cross-user isolation (fragility rule 6): user A's summary/events/
//     payments/ledger-count never include user B's rows.
//  3. Payments history: non-debit rows only; unfinished topup attempts in the
//     strip; receipt_url joined from payment_topup.
//  4. queryUsage `metered` filter: platform-paid rows hidden from user mode,
//     user-metered rows visible — INCLUDING a creator_build_* reroll (the
//     row-level fact the old task-name heuristic could not express).
//  5. Producer-tagging source guards: the chat + image settle sites keep their
//     category meta (cheap source-text pins, same idiom as app-shell-mounts).
//
//   node scripts/billing-spend-tests.ts   (needs DATABASE_URL / .env.local + DB up)
//
// Skips LOUDLY (exit 0) if the DB isn't reachable, matching the billing suite.

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import {
  debitCategory,
  SPEND_CATEGORIES,
  type SpendCategory,
} from "../src/lib/billing/spend-categories.ts";

if (!process.env.DATABASE_URL) {
  try {
    const raw = readFileSync(".env.local", "utf8");
    const m = raw.match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1]?.trim().replace(/^["']|["']$/g, "");
  } catch {
    /* ignore */
  }
}

const USER_A = "audit-spend-test-user-a";
const USER_B = "audit-spend-test-user-b";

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

/** One producer shape: the (source, meta) its settle writes + where it belongs.
 *  costMicro is the POSITIVE charge (wallet.debit takes a cost, not a delta). */
interface Fixture {
  name: string;
  source: string;
  meta: Record<string, unknown> | null;
  costMicro: number;
  expected: SpendCategory;
}

const FIXTURES: Fixture[] = [
  { name: "legacy chat (no meta.kind)", source: "inference", meta: { model: "m" }, costMicro: 1_000, expected: "chat" },
  { name: "tagged chat", source: "inference", meta: { kind: "chat", model: "m", chatId: "c1" }, costMicro: 2_000, expected: "chat" },
  { name: "summary", source: "summary", meta: { kind: "summary", model: "m" }, costMicro: 300, expected: "chat" },
  { name: "extraction", source: "extraction", meta: { kind: "extraction", model: "m" }, costMicro: 400, expected: "chat" },
  { name: "image (no session)", source: "inference", meta: { kind: "image_generation", imageId: "i1", modelId: "x" }, costMicro: 50_000, expected: "images" },
  { name: "studio image (sessionId)", source: "inference", meta: { kind: "image_generation", imageId: "i2", modelId: "x", sessionId: "s1" }, costMicro: 60_000, expected: "studio_images" },
  { name: "creator_suggestion", source: "inference", meta: { kind: "creator_suggestion", dealId: "d1" }, costMicro: 10_000, expected: "character" },
  { name: "creator_build", source: "inference", meta: { kind: "creator_build", memberId: "mb1" }, costMicro: 90_000, expected: "character" },
  { name: "llm_task studio_turn", source: "inference", meta: { kind: "llm_task", task: "studio_turn" }, costMicro: 700, expected: "studio_chat" },
  { name: "llm_task wand (enhance_description)", source: "inference", meta: { kind: "llm_task", task: "enhance_description" }, costMicro: 800, expected: "character" },
  { name: "llm_task image prompt", source: "inference", meta: { kind: "llm_task", task: "image_prompt_from_scene" }, costMicro: 900, expected: "images" },
  { name: "llm_task unknown task", source: "inference", meta: { kind: "llm_task", task: "not_a_registered_task" }, costMicro: 110, expected: "chat" },
];

async function main() {
  console.log("\nSpend dashboard DB tests");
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
    process.exit(0);
  }

  const {
    getSpendSummary,
    getSpendEvents,
    getPaymentsHistory,
    receiptUrlsFor,
    spendSummaryToWire,
    paymentsHistoryToWire,
  } = await import("../src/lib/billing/spend-summary.ts");
  const { debit, credit, getLedger, getLedgerCount } = await import("../src/lib/billing/wallet.ts");
  const { queryUsage } = await import("../src/lib/billing/usage-log.ts");
  const NO_COGS = { kind: "none", reason: "spend-dashboard test debit" } as const;

  const cleanup = async () => {
    for (const u of [USER_A, USER_B]) {
      await pool.query("DELETE FROM wallet_ledger WHERE user_id=$1", [u]);
      await pool.query("DELETE FROM wallet WHERE user_id=$1", [u]);
      await pool.query("DELETE FROM payment_topup WHERE user_id=$1", [u]);
      await pool.query("DELETE FROM usage_event WHERE user_id=$1", [u]);
    }
  };
  await cleanup();

  try {
    // ── 1. Write-time stamp: real wallet seam, per producer shape ──
    for (const [i, f] of FIXTURES.entries()) {
      await debit({
        userId: USER_A,
        amountMicro: f.costMicro,
        source: f.source,
        refId: `spend-fixture-${i}`,
        meta: f.meta,
        cogs: NO_COGS,
      });
    }
    const stored = await pool.query<{ ref_id: string; spend_category: string | null }>(
      `SELECT ref_id, spend_category FROM wallet_ledger WHERE user_id=$1 AND kind='debit'`,
      [USER_A]
    );
    const byRef = new Map(stored.rows.map((r) => [r.ref_id, r.spend_category]));
    for (const [i, f] of FIXTURES.entries()) {
      const got = byRef.get(`spend-fixture-${i}`);
      const ts = debitCategory({ source: f.source, meta: f.meta });
      check(`stamp: ${f.name} → ${f.expected}`, got === f.expected && ts === f.expected, `column=${got} ts=${ts}`);
    }

    // CHECK constraint: the closed set is DB-enforced, and every declared
    // category is accepted (list drift in either direction fails here).
    let rejected = false;
    try {
      await pool.query(
        `INSERT INTO wallet_ledger (id,user_id,kind,amount_micro,balance_after_micro,source,ref_id,spend_category)
         VALUES ($1,$2,'debit',-1,0,'inference',$3,'bogus_category')`,
        [randomUUID(), USER_A, `spend-bogus-${Date.now()}`]
      );
    } catch {
      rejected = true;
    }
    check("CHECK: out-of-set spend_category is rejected by the DB", rejected);
    for (const cat of SPEND_CATEGORIES) {
      const ref = `spend-chk-${cat}`;
      await pool.query(
        `INSERT INTO wallet_ledger (id,user_id,kind,amount_micro,balance_after_micro,source,ref_id,spend_category)
         VALUES ($1,$2,'debit',-1,0,'inference',$3,$4)`,
        [randomUUID(), USER_A, ref, cat]
      );
      await pool.query(`DELETE FROM wallet_ledger WHERE user_id=$1 AND ref_id=$2`, [USER_A, ref]);
    }
    check("CHECK: every SPEND_CATEGORIES value is accepted by the DB", true);

    // ── rollups read the COLUMN ──
    const metaByCat = new Map<string, number>();
    for (const f of FIXTURES) metaByCat.set(f.expected, (metaByCat.get(f.expected) ?? 0) + f.costMicro);
    const summary = await getSpendSummary(USER_A, 30);
    for (const [cat, expectedMicro] of metaByCat) {
      const got = summary.categories.find((c) => c.category === cat);
      check(`rollup ${cat} = ${expectedMicro}µ`, got?.spentMicro === expectedMicro, `got ${got?.spentMicro ?? "absent"}`);
    }
    check("rollup has no extra categories", summary.categories.length === metaByCat.size);
    const totalMicro = FIXTURES.reduce((s, f) => s + f.costMicro, 0);
    check("daily total = sum of all fixtures", summary.daily.reduce((s, d) => s + d.spentMicro, 0) === totalMicro);
    check("cells cover the same total", summary.cells.reduce((s, c) => s + c.spentMicro, 0) === totalMicro);
    // A pre-column row (NULL category) is excluded from categorized views but
    // still counted in the daily "spent" leg (it reconciles with the balance).
    await pool.query(
      `INSERT INTO wallet_ledger (id,user_id,kind,amount_micro,balance_after_micro,source,ref_id)
       VALUES ($1,$2,'debit',-5000,0,'inference','spend-precolumn')`,
      [randomUUID(), USER_A]
    );
    const withLegacy = await getSpendSummary(USER_A, 30);
    check(
      "pre-column row: excluded from categories, included in daily spent",
      withLegacy.categories.reduce((s, c) => s + c.spentMicro, 0) === totalMicro &&
        withLegacy.daily.reduce((s, d) => s + d.spentMicro, 0) === totalMicro + 5000
    );

    // ── drill-down: one cell's events, via the column ──
    const today = new Date().toISOString().slice(0, 10);
    const events = await getSpendEvents(USER_A, { day: today, category: "studio_images" });
    check("spend events: studio_images cell has exactly its row", events.total === 1 && events.entries.length === 1);
    check("spend events row is the studio image debit", events.entries[0]?.meta?.imageId === "i2");

    // ── 2. Cross-user isolation ──
    await debit({ userId: USER_B, amountMicro: 5_000_000, source: "inference", refId: "spend-b-1", meta: { kind: "chat" }, cogs: NO_COGS });
    await credit({ userId: USER_B, amountMicro: 10_000_000, source: "stripe", refId: "spend-b-2", meta: { sessionId: "cs_b", kind: "topup" } });
    const aSummary = await getSpendSummary(USER_A, 30);
    check(
      "isolation: B's debit not in A's rollup",
      aSummary.categories.reduce((s, c) => s + c.spentMicro, 0) === totalMicro
    );
    const aEvents = await getSpendEvents(USER_A, { day: today, category: "chat" });
    check("isolation: B's chat debit not in A's events", aEvents.entries.every((e) => e.userId === USER_A));
    const aPayments = await getPaymentsHistory(USER_A);
    check("isolation: B's credit not in A's payments", aPayments.entries.every((e) => e.userId === USER_A));
    check(
      "isolation: ledger count is A's rows only",
      (await getLedgerCount(USER_A)) === FIXTURES.length + 1 // +1 pre-column row
    );

    // ── 3. Payments history ──
    await credit({ userId: USER_A, amountMicro: 25_000_000, source: "stripe", refId: "spend-a-c1", meta: { sessionId: "cs_a1", kind: "topup" } });
    await pool.query(
      `INSERT INTO wallet_ledger (id,user_id,kind,amount_micro,balance_after_micro,source,ref_id,meta)
       VALUES ($1,$2,'refund',-5000000,0,'stripe','spend-a-r1','{"kind":"refund","chargeId":"ch_1"}')`,
      [randomUUID(), USER_A]
    );
    const now = Date.now();
    const insertTopup = async (ref: string, status: string, receiptUrl: string | null) => {
      await pool.query(
        `INSERT INTO payment_topup (id, user_id, provider, provider_ref, amount_micro, status, receipt_url)
         VALUES ($1, $2, 'stripe', $3, 25000000, $4, $5)`,
        [randomUUID(), USER_A, ref, status, receiptUrl]
      );
    };
    await insertTopup("cs_a1", "succeeded", `https://pay.stripe.com/receipts/${now}`);
    await insertTopup("cs_a2", "created", null);
    await insertTopup("cs_a3", "failed", null);
    // NOWPayments rows keep the PROVIDER's status vocabulary: settled is
    // 'finished' (never 'succeeded') — it must NOT read as a stuck attempt.
    const insertCrypto = async (ref: string, status: string) => {
      await pool.query(
        `INSERT INTO payment_topup (id, user_id, provider, provider_ref, amount_micro, status)
         VALUES ($1, $2, 'nowpayments', $3, 25000000, $4)`,
        [randomUUID(), USER_A, ref, status]
      );
    };
    await insertCrypto("pay:np1", "finished"); // settled → excluded
    await insertCrypto("pay:np2", "refunded"); // terminal, settled-then-returned → excluded
    await insertCrypto("pay:np3", "waiting"); // in-flight → pending
    await insertCrypto("pay:np4", "partially_paid"); // in-flight → pending
    const payments = await getPaymentsHistory(USER_A);
    check(
      "payments: only non-debit rows",
      payments.entries.length === 2 && payments.entries.every((e) => e.kind !== "debit")
    );
    check("payments: total matches", payments.total === 2);
    const statuses = payments.attempts.map((a) => a.status).sort();
    check(
      "attempts: created/waiting/partially_paid→pending + failed; succeeded AND finished/refunded excluded",
      payments.attempts.length === 4 && statuses.join(",") === "failed,pending,pending,pending",
      statuses.join(",")
    );
    check(
      "attempts: a finished crypto top-up never reads as a stuck attempt",
      !payments.attempts.some((a) => ["pay:np1", "pay:np2"].includes(a.id))
    );
    const topup = payments.entries.find((e) => e.meta?.kind === "topup");
    check(
      "receipt: joined from payment_topup via meta.sessionId",
      topup?.receiptUrl === `https://pay.stripe.com/receipts/${now}`,
      String(topup?.receiptUrl)
    );
    const refund = payments.entries.find((e) => e.kind === "refund");
    check("receipt: absent on non-topup rows", refund?.receiptUrl === null);

    // ── 3b. Admin parity: the admin billing payload's receipt join + the
    //        shared wire mappers the admin twin routes serve ──
    // The admin ledger (getLedger — debits included) resolves receipts through
    // the SAME receiptUrlsFor join the payments page uses.
    const adminLedger = await getLedger(USER_A, { limit: 200 });
    const adminReceipts = await receiptUrlsFor(USER_A, adminLedger);
    check(
      "admin ledger: seeded topup row carries its receiptUrl",
      adminReceipts.get(topup?.id ?? "") === `https://pay.stripe.com/receipts/${now}`
    );
    check(
      "admin ledger: ONLY the topup row has a receipt (debits/refunds never do)",
      adminReceipts.size === 1
    );
    // Isolation (rule 6): the join is scoped by the TARGET user — another
    // user's id resolves nothing even when handed the same ledger rows.
    check(
      "receipt join: scoped by userId (B resolves none of A's receipts)",
      (await receiptUrlsFor(USER_B, adminLedger)).size === 0
    );
    // The wire mappers (served verbatim by /api/billing/* and the admin twins)
    // convert µUSD→USD and carry the receipt through.
    const wirePayments = paymentsHistoryToWire(payments);
    check(
      "paymentsHistoryToWire: USD at the edge + receiptUrl preserved",
      wirePayments.entries.find((e) => e.id === topup?.id)?.receiptUrl ===
        `https://pay.stripe.com/receipts/${now}` &&
        wirePayments.entries.find((e) => e.id === topup?.id)?.amountUsd === 25 &&
        wirePayments.attempts.every((a) => a.amountUsd === 25)
    );
    const wireSummary = spendSummaryToWire(await getSpendSummary(USER_A, 30));
    check(
      "spendSummaryToWire: category totals in USD match the µUSD rollup",
      wireSummary.categories.reduce((s2, c) => s2 + c.spentUsd, 0) * 1_000_000 === totalMicro
    );

    // ── 4. queryUsage `metered` filter ──
    const insertUsage = async (kind: string, task: string | null, metered: boolean, costUsd: number) => {
      await pool.query(
        `INSERT INTO usage_event (id, user_id, kind, provider, model, task, metered,
           prompt_tokens, completion_tokens, total_tokens, token_source, cost_usd, price_known)
         VALUES ($1, $2, $3, 'char', 'test-model', $4, $5, 10, 10, 20, 'provider', $6, true)`,
        [randomUUID(), USER_A, kind, task, metered, costUsd]
      );
    };
    await insertUsage("chat", null, true, 0.01);
    await insertUsage("task", "studio_turn", true, 0.02); // runTask → visible
    await insertUsage("task", "creator_build_identity", true, 0.03); // REROLL via runTask → visible (the gap this closes)
    await insertUsage("screen", "image_screen", false, 0.04); // platform → hidden
    await insertUsage("task", "creator_build_identity", false, 0.05); // flat-build stage → hidden
    await insertUsage("task", "prompt_playground", false, 0.06); // admin test → hidden
    const userView = await queryUsage({ userId: USER_A });
    const adminView = await queryUsage({ userId: USER_A, includeInternal: true });
    check("usage user mode: only metered rows", userView.total === 3 && userView.rows.every(() => true), `total=${userView.total}`);
    check(
      "usage user mode: creator_build REROLL is visible (row-level fact beats the task list)",
      userView.rows.some((r) => r.task === "creator_build_identity")
    );
    check(
      "usage user mode: the platform-paid build stage of the SAME task stays hidden",
      userView.rows.filter((r) => r.task === "creator_build_identity").length === 1
    );
    check("usage admin mode: everything visible", adminView.total === 6, `total=${adminView.total}`);

    // ── 5. Producer-tagging source pins ──
    const chatBilling = readFileSync("src/lib/billing/chat-billing.ts", "utf8");
    check(
      'chat settle meta carries kind:"chat"',
      /const settleMeta = \{[^}]*kind: "chat"/s.test(chatBilling)
    );
    // The settle lives in deliver.ts (the ONE delivery tail both the inline and
    // the durable render paths run through) — this pin still read generate.ts
    // after the move and failed on clean main.
    const imgDeliver = readFileSync("src/lib/images/deliver.ts", "utf8");
    check(
      "image settle meta carries sessionId + characterId",
      /kind: IMAGE_LEDGER_META_KIND[\s\S]{0,600}?sessionId: ctx\.sessionId[\s\S]{0,300}?characterId: ctx\.characterLineageId/.test(
        imgDeliver
      )
    );
  } finally {
    await cleanup();
    await pool.end().catch(() => {});
  }

  console.log(`\n  ${pass} passed, ${fail} failed\n`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
