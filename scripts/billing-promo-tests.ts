// DB-level tests for the promo engine: code redemption (races, caps, uniform
// failures), expiring-grant accounting (FIFO spend, expiry clawback), top-up
// bonuses (idempotency, caps, budget, refund clawback), the backstop sweep,
// and the admin ops' security policy. Runs against the dev Postgres with
// throwaway ids and cleans up after itself.
//
//   node scripts/billing-promo-tests.ts        (needs DATABASE_URL / .env.local + DB up)
//
// Skips LOUDLY (exit 0) if the DB isn't reachable, so `npm run test:billing`
// stays green on a machine without the local Postgres running.

import { randomUUID } from "node:crypto";
import pg from "pg";
import { ensureDatabaseUrl, setTestModerationConfig } from "./test-support.ts";

// pgPool in lib/auth/db reads process.env.DATABASE_URL AT IMPORT — set it from
// .env.local BEFORE importing the wallet/promo modules (hence dynamic imports).
// BETTER_AUTH_SECRET too: the once-per-person promo identity is keyed on it.
ensureDatabaseUrl();
// The studio free grant prices an image row, which reads the image-screen posture.
setTestModerationConfig();

const ADMIN = "promo-test-admin";
const RED1 = "promo-test-redeem-1";
const RED2 = "promo-test-redeem-2";
const RACERS = ["promo-test-race-1", "promo-test-race-2", "promo-test-race-3", "promo-test-race-4", "promo-test-race-5"];
const FIFO_USER = "promo-test-fifo";
const EXP_USER = "promo-test-expiry";
const NEG_USER = "promo-test-negexpiry";
const BONUS_USER = "promo-test-bonus";
const BONUS_USER2 = "promo-test-bonus-2";
const SWEEP_USER = "promo-test-sweep";
/** Owns the R1 promo-funded-stamp cases: they spend a grant to exhaustion, which
 *  would break FIFO_USER's own later grant assertions. */
const STAMP_USER = "promo-test-stamp";
/** Cash-margin analytics: one wholly promo-funded spender, one cash spender. */
const MARGIN_PROMO_USER = "promo-test-margin-promo";
const MARGIN_CASH_USER = "promo-test-margin-cash";
const ALL_USERS = [ADMIN, RED1, RED2, ...RACERS, FIFO_USER, EXP_USER, NEG_USER, BONUS_USER, BONUS_USER2, SWEEP_USER, STAMP_USER, MARGIN_PROMO_USER, MARGIN_CASH_USER];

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
  console.log("\nPromo DB tests");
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

  const { credit, debit, adjust, getBalance, clawbackPromoGrant, verifyBalanceInvariant } =
    await import("../src/lib/billing/wallet.ts");
  // Promo-accounting mechanics — no provider spend behind these debits.
  const NO_COGS = { kind: "none", reason: "promo accounting test debit" } as const;
  const { redeemCode, applyTopupBonus, bonusRedemptionsForProviderTx, sweepPromoGrants, activePromoGrants, activeBonusOffers } =
    await import("../src/lib/billing/promo/promo.ts");
  const { createCampaign, updateCampaign, generateCodes, setCodeDisabled, campaignStats, listCodes, listRedemptions } =
    await import("../src/lib/billing/promo/promo-admin.ts");
  const { getPlatformStats, getUserBreakdown } = await import("../src/lib/billing/wallet-analytics.ts");
  const { PROMO_FUNDED_KEY } = await import("../src/lib/billing/margin-sql.ts");

  const cleanup = async () => {
    await pool.query(
      "DELETE FROM promo_redemption WHERE campaign_id IN (SELECT id FROM promo_campaign WHERE created_by=$1)",
      [ADMIN]
    );
    await pool.query(
      "DELETE FROM promo_code WHERE campaign_id IN (SELECT id FROM promo_campaign WHERE created_by=$1)",
      [ADMIN]
    );
    await pool.query(
      "DELETE FROM promo_audit WHERE campaign_id IN (SELECT id FROM promo_campaign WHERE created_by=$1)",
      [ADMIN]
    );
    await pool.query("DELETE FROM promo_campaign WHERE created_by=$1", [ADMIN]);
    for (const u of ALL_USERS) {
      await pool.query("DELETE FROM wallet_ledger WHERE user_id=$1", [u]);
      await pool.query("DELETE FROM wallet_reserve WHERE user_id=$1", [u]);
      await pool.query("DELETE FROM wallet WHERE user_id=$1", [u]);
    }
  };
  const bal = async (u: string) => (await getBalance(u)).balanceMicro;
  const remaining = async (redemptionId: string) =>
    Number(
      (await pool.query<{ r: string }>("SELECT remaining_micro AS r FROM promo_redemption WHERE id=$1", [redemptionId]))
        .rows[0]?.r ?? -1
    );
  // The promo-funded stamp on a test debit row (null = no stamp = all cash).
  const promoFunded = async (refId: string): Promise<number | null> => {
    const r = await pool.query<{ v: string | null }>(
      "SELECT meta->>$2 AS v FROM wallet_ledger WHERE source='test' AND ref_id=$1",
      [refId, PROMO_FUNDED_KEY]
    );
    const v = r.rows[0]?.v;
    return v == null ? null : Number(v);
  };
  const ledgerCount = async (refId: string) =>
    Number(
      (await pool.query<{ n: string }>("SELECT COUNT(*) AS n FROM wallet_ledger WHERE source='promo' AND ref_id=$1", [refId]))
        .rows[0]?.n ?? 0
    );

  // Campaign factory: created draft → activated (exercises the status machine).
  const makeCampaign = async (
    kind: "redemption_code" | "topup_bonus",
    config: Record<string, unknown>,
    opts: { budgetMicro?: number; name?: string } = {}
  ): Promise<string> => {
    const created = await createCampaign(ADMIN, {
      name: opts.name ?? `test ${kind}`,
      kind,
      config,
      budgetMicro: opts.budgetMicro ?? null,
    });
    if (!created.ok) throw new Error(`createCampaign failed: ${created.error}`);
    const activated = await updateCampaign(ADMIN, created.id, { status: "active" });
    if (!activated.ok) throw new Error(`activate failed: ${activated.error}`);
    return created.id;
  };
  const makeCode = async (
    campaignId: string,
    opts: { maxRedemptions?: number | null; expiresAt?: string | null } = {}
  ): Promise<string> => {
    const res = await generateCodes(ADMIN, campaignId, {
      count: 1,
      maxRedemptions: opts.maxRedemptions ?? null,
      expiresAt: opts.expiresAt ?? null,
    });
    if (!res.ok || !res.codes[0]) throw new Error("generateCodes failed");
    return res.codes[0];
  };

  try {
    await cleanup();
    // Platform-stats baseline: assertions later use DELTAS (the dev DB may hold
    // unrelated promo history; a concurrently running dev server could even add
    // to it, hence >= not ===).
    const p0 = await getPlatformStats(0);

    // ── Redemption: happy path ───────────────────────────────────────────────
    console.log("\nCode redemption");
    const campA = await makeCampaign("redemption_code", { amountMicro: 2_000_000 });
    const codeA = await makeCode(campA);
    const r1 = await redeemCode(RED1, ` ${codeA.toLowerCase()} `); // normalizer round-trip
    check("redeem succeeds through the normalizer", r1.ok === true);
    check("balance credited exactly", (await bal(RED1)) === 2_000_000, `${await bal(RED1)}µ`);
    const redRow = await pool.query<{ id: string; amount_micro: string; remaining_micro: string }>(
      "SELECT id, amount_micro, remaining_micro FROM promo_redemption WHERE campaign_id=$1 AND user_id=$2",
      [campA, RED1]
    );
    check("redemption row snapshots amount + remaining", redRow.rows[0]?.amount_micro === "2000000" && redRow.rows[0]?.remaining_micro === "2000000");
    const redemptionId = redRow.rows[0]?.id ?? "";
    check("ledger row keyed (promo, redemptionId)", (await ledgerCount(redemptionId)) === 1);
    const counters = await pool.query<{ redeemed_count: number; granted_micro: string }>(
      "SELECT c.redeemed_count, camp.granted_micro FROM promo_code c JOIN promo_campaign camp ON camp.id=c.campaign_id WHERE camp.id=$1",
      [campA]
    );
    check("counters bumped once", counters.rows[0]?.redeemed_count === 1 && counters.rows[0]?.granted_micro === "2000000");

    // ── Double redeem ────────────────────────────────────────────────────────
    const r2 = await redeemCode(RED1, codeA);
    check("second redeem → already_redeemed", !r2.ok && r2.reason === "already_redeemed");
    check("no second ledger row", (await ledgerCount(redemptionId)) === 1);
    check("balance unchanged", (await bal(RED1)) === 2_000_000);
    const counters2 = await pool.query<{ redeemed_count: number }>(
      "SELECT redeemed_count FROM promo_code WHERE campaign_id=$1", [campA]
    );
    check("counter NOT bumped by the rolled-back attempt", counters2.rows[0]?.redeemed_count === 1);

    // Anti-enumeration: guessing a DIFFERENT valid code of a campaign the user
    // already redeemed must NOT answer "already redeemed" — that would be an
    // existence oracle for sibling codes. Uniform invalid_code, counters clean.
    const codeA2 = await makeCode(campA);
    const rSibling = await redeemCode(RED1, codeA2);
    check(
      "sibling-code guess → uniform invalid_code (no existence oracle)",
      !rSibling.ok && rSibling.reason === "invalid_code"
    );
    const siblingRow = await pool.query<{ redeemed_count: number }>(
      "SELECT redeemed_count FROM promo_code WHERE code=$1", [codeA2]
    );
    const campAfterSibling = await pool.query<{ granted_micro: string }>(
      "SELECT granted_micro FROM promo_campaign WHERE id=$1", [campA]
    );
    check(
      "sibling guess rolled back cleanly (code count 0, granted unchanged)",
      siblingRow.rows[0]?.redeemed_count === 0 && campAfterSibling.rows[0]?.granted_micro === "2000000"
    );

    // ── Concurrent exhaustion ────────────────────────────────────────────────
    console.log("\nConcurrency");
    const campRace = await makeCampaign("redemption_code", { amountMicro: 1_000_000 });
    const codeRace = await makeCode(campRace, { maxRedemptions: 2 });
    const raceResults = await Promise.all(RACERS.map((u) => redeemCode(u, codeRace)));
    const okCount = raceResults.filter((r) => r.ok).length;
    check("exactly 2 of 5 racers win the last slots", okCount === 2, `ok=${okCount}`);
    const raceCounters = await pool.query<{ redeemed_count: number; granted_micro: string }>(
      "SELECT c.redeemed_count, camp.granted_micro FROM promo_code c JOIN promo_campaign camp ON camp.id=c.campaign_id WHERE camp.id=$1",
      [campRace]
    );
    check("redeemed_count exactly 2", raceCounters.rows[0]?.redeemed_count === 2);
    check("granted_micro exactly 2 grants", raceCounters.rows[0]?.granted_micro === "2000000");

    // ── Uniform invalid_code for every unredeemable cause ────────────────────
    console.log("\nUniform failures (anti-enumeration)");
    const rUnknown = await redeemCode(RED2, "NOSUCHCODE99");
    check("unknown code → invalid_code", !rUnknown.ok && rUnknown.reason === "invalid_code");

    const campPaused = await makeCampaign("redemption_code", { amountMicro: 1_000_000 });
    const codePaused = await makeCode(campPaused);
    await updateCampaign(ADMIN, campPaused, { status: "paused" });
    const rPaused = await redeemCode(RED2, codePaused);
    check("paused campaign → invalid_code", !rPaused.ok && rPaused.reason === "invalid_code");

    const campEnded = await makeCampaign("redemption_code", { amountMicro: 1_000_000 });
    const codeEnded = await makeCode(campEnded);
    await updateCampaign(ADMIN, campEnded, { status: "ended" });
    const rEnded = await redeemCode(RED2, codeEnded);
    check("ended campaign → invalid_code", !rEnded.ok && rEnded.reason === "invalid_code");

    const campFuture = await makeCampaign("redemption_code", { amountMicro: 1_000_000 });
    await updateCampaign(ADMIN, campFuture, { startsAt: new Date(Date.now() + 86_400_000).toISOString() });
    const codeFuture = await makeCode(campFuture);
    const rFuture = await redeemCode(RED2, codeFuture);
    check("not-yet-started window → invalid_code", !rFuture.ok && rFuture.reason === "invalid_code");

    const campDis = await makeCampaign("redemption_code", { amountMicro: 1_000_000 });
    const codeDis = await makeCode(campDis);
    const disCodes = await listCodes(campDis);
    await setCodeDisabled(ADMIN, campDis, disCodes[0]?.id ?? "", true);
    const rDis = await redeemCode(RED2, codeDis);
    check("disabled code → invalid_code", !rDis.ok && rDis.reason === "invalid_code");

    const campExpCode = await makeCampaign("redemption_code", { amountMicro: 1_000_000 });
    const codeExp = await makeCode(campExpCode, { expiresAt: new Date(Date.now() - 60_000).toISOString() });
    const rExp = await redeemCode(RED2, codeExp);
    check("expired code → invalid_code", !rExp.ok && rExp.reason === "invalid_code");
    check("no failure credited anything", (await bal(RED2)) === 0);

    // ── Budget cap ───────────────────────────────────────────────────────────
    console.log("\nBudget cap");
    const campBudget = await makeCampaign("redemption_code", { amountMicro: 1_000_000 }, { budgetMicro: 2_000_000 });
    const codeBudget = await makeCode(campBudget);
    const b1 = await redeemCode(RACERS[0] ?? "", codeBudget);
    const b2 = await redeemCode(RACERS[1] ?? "", codeBudget);
    const b3 = await redeemCode(RACERS[2] ?? "", codeBudget);
    check("two grants fit the budget", b1.ok && b2.ok);
    check("third is refused as invalid_code", !b3.ok && b3.reason === "invalid_code");
    const budgetRow = await pool.query<{ granted_micro: string }>(
      "SELECT granted_micro FROM promo_campaign WHERE id=$1", [campBudget]
    );
    check("granted_micro == budget exactly", budgetRow.rows[0]?.granted_micro === "2000000");

    // ── FIFO promo-first spend + chargeback isolation ────────────────────────
    console.log("\nExpiring-grant accounting (FIFO)");
    const campSoon = await makeCampaign("redemption_code", { amountMicro: 500_000, expiresDays: 1 });
    const campLater = await makeCampaign("redemption_code", { amountMicro: 500_000, expiresDays: 30 });
    await redeemCode(FIFO_USER, await makeCode(campSoon));
    await redeemCode(FIFO_USER, await makeCode(campLater));
    const grantRows = await pool.query<{ id: string; campaign_id: string }>(
      "SELECT id, campaign_id FROM promo_redemption WHERE user_id=$1", [FIFO_USER]
    );
    const soonGrant = grantRows.rows.find((r) => r.campaign_id === campSoon)?.id ?? "";
    const laterGrant = grantRows.rows.find((r) => r.campaign_id === campLater)?.id ?? "";
    await debit({ userId: FIFO_USER, amountMicro: 300_000, source: "test", refId: "fifo-spend-1", cogs: NO_COGS });
    check("debit eats the SOONEST-expiring grant first", (await remaining(soonGrant)) === 200_000, `${await remaining(soonGrant)}µ`);
    check("later grant untouched", (await remaining(laterGrant)) === 500_000);
    await debit({ userId: FIFO_USER, amountMicro: 400_000, source: "test", refId: "fifo-spend-2", cogs: NO_COGS });
    check("overflow rolls into the next grant", (await remaining(soonGrant)) === 0 && (await remaining(laterGrant)) === 300_000);
    // The stamp = what consumePromoRemaining took = min(grant remaining, debit).
    check("stamp: a fully promo-funded debit stamps its whole amount", (await promoFunded("fifo-spend-1")) === 300_000, String(await promoFunded("fifo-spend-1")));
    check("stamp: a debit spanning TWO grants stamps the total taken from both", (await promoFunded("fifo-spend-2")) === 400_000, String(await promoFunded("fifo-spend-2")));
    // Debits alone preserve remaining ≤ balance (promo-first spend order)…
    const fifoBal = await bal(FIFO_USER);
    check("after debits: unexpired remaining ≤ balance", 300_000 <= Math.max(0, fifoBal), `bal=${fifoBal}`);
    // …but a chargeback reverses PURCHASED money without touching remaining, so
    // remaining MAY exceed balance afterwards — the expiry claw's min(remaining,
    // balance) cap (tested below) is what absorbs that, by design.
    await adjust({ userId: FIFO_USER, amountMicro: -100_000, kind: "chargeback", source: "test", refId: "fifo-cb" });
    check("chargeback does NOT decrement remaining", (await remaining(laterGrant)) === 300_000);

    // ── Partial consumption + replay idempotency ─────────────────────────────
    // These cases run on their OWN user: FIFO_USER's grant state is asserted
    // again further down (activePromoGrants), so spending it out here would
    // break a test that has nothing to do with consumption mechanics.
    console.log("\nPartial consumption");
    const campStamp = await makeCampaign("redemption_code", { amountMicro: 300_000, expiresDays: 30 });
    await redeemCode(STAMP_USER, await makeCode(campStamp));
    const stampGrant = (
      await pool.query<{ id: string }>("SELECT id FROM promo_redemption WHERE user_id=$1", [STAMP_USER])
    ).rows[0]?.id ?? "";
    await credit({ userId: STAMP_USER, amountMicro: 1_000_000, source: "test", refId: "stamp-topup" });
    await debit({ userId: STAMP_USER, amountMicro: 500_000, source: "test", refId: "stamp-partial", cogs: NO_COGS });
    check("a partly-cash debit consumes only up to the grant (now exhausted)", (await remaining(stampGrant)) === 0);
    check("stamp: a partly-cash debit stamps only the promo part", (await promoFunded("stamp-partial")) === 300_000, String(await promoFunded("stamp-partial")));
    await debit({ userId: STAMP_USER, amountMicro: 200_000, source: "test", refId: "stamp-cash", cogs: NO_COGS });
    check("stamp: an all-cash debit carries NO stamp (absent reads as 0)", (await promoFunded("stamp-cash")) === null, String(await promoFunded("stamp-cash")));

    // The ordering trap: applyLedger inserts FIRST and only consumes promo
    // when the insert applied, which is what makes a replayed (source, refId)
    // debit a no-op. Consuming before the insert — the "obvious" way to pass the
    // value in via opts.meta — would double-spend the grant on every replay.
    const campReplay = await makeCampaign("redemption_code", { amountMicro: 400_000, expiresDays: 30 });
    await redeemCode(STAMP_USER, await makeCode(campReplay));
    const replayGrant = (
      await pool.query<{ id: string }>(
        "SELECT id FROM promo_redemption WHERE user_id=$1 AND remaining_micro > 0", [STAMP_USER]
      )
    ).rows[0]?.id ?? "";
    await debit({ userId: STAMP_USER, amountMicro: 100_000, source: "test", refId: "replay-1", cogs: NO_COGS });
    const afterFirst = await remaining(replayGrant);
    const balAfterFirst = await bal(STAMP_USER);
    await debit({ userId: STAMP_USER, amountMicro: 100_000, source: "test", refId: "replay-1", cogs: NO_COGS });
    check("a replayed debit does NOT re-consume promo", (await remaining(replayGrant)) === afterFirst, `${afterFirst} → ${await remaining(replayGrant)}`);
    check("a replayed debit does NOT move the balance", (await bal(STAMP_USER)) === balAfterFirst);
    const replayRows = await pool.query<{ n: string }>(
      "SELECT COUNT(*) AS n FROM wallet_ledger WHERE source='test' AND ref_id='replay-1'"
    );
    check("the replay leaves exactly one ledger row", replayRows.rows[0]?.n === "1", String(replayRows.rows[0]?.n));
    check("stamp: the replay stamps nothing new (first debit's 100000 only)", (await promoFunded("replay-1")) === 100_000, String(await promoFunded("replay-1")));

    // ── Cash margin in the admin analytics (wallet-analytics) ────────────────
    // A promo-funded turn has real provider cost and zero cash: the dashboard
    // must show it as NEGATIVE margin, not as a healthy 3× turn.
    console.log("\nCash margin (admin analytics)");
    const sumDailyMargin = (p: Awaited<ReturnType<typeof getPlatformStats>>) =>
      p.daily.reduce((a, d) => a + d.marginMicro, 0);
    const pm0 = await getPlatformStats(0);
    const campMargin = await makeCampaign("redemption_code", { amountMicro: 300_000, expiresDays: 30 });
    await redeemCode(MARGIN_PROMO_USER, await makeCode(campMargin));
    const priced = { kind: "measured", baseCostMicro: 100_000 } as const;
    await debit({ userId: MARGIN_PROMO_USER, amountMicro: 300_000, source: "test", refId: "margin-promo", cogs: priced });
    await credit({ userId: MARGIN_CASH_USER, amountMicro: 300_000, source: "test", refId: "margin-cash-topup" });
    await debit({ userId: MARGIN_CASH_USER, amountMicro: 300_000, source: "test", refId: "margin-cash", cogs: priced });
    const pm1 = await getPlatformStats(0);
    const users = await getUserBreakdown(0);
    const uPromo = users.find((u) => u.userId === MARGIN_PROMO_USER);
    const uCash = users.find((u) => u.userId === MARGIN_CASH_USER);
    check("leaderboard: promo user spent $0.30 gross", uPromo?.spentMicro === 300_000, JSON.stringify(uPromo));
    check("leaderboard: promo user's margin is −$0.10 (cash $0 − cost $0.10)", uPromo?.marginMicro === -100_000, JSON.stringify(uPromo));
    check("leaderboard: cash user's margin is +$0.20", uCash?.marginMicro === 200_000, JSON.stringify(uCash));
    // Platform totals: exact deltas (a dev server debiting concurrently would
    // perturb these — rerun on an idle dev DB).
    check("platform: gross spent grew by both debits ($0.60)", pm1.spentMicro - pm0.spentMicro === 600_000, `Δ=${pm1.spentMicro - pm0.spentMicro}`);
    check("platform: promo-funded grew by the promo debit only ($0.30)", pm1.promoFundedMicro - pm0.promoFundedMicro === 300_000, `Δ=${pm1.promoFundedMicro - pm0.promoFundedMicro}`);
    check("platform: provider cost grew by $0.20", pm1.providerCostMicro - pm0.providerCostMicro === 200_000, `Δ=${pm1.providerCostMicro - pm0.providerCostMicro}`);
    check("platform: cash margin grew by −$0.10 + $0.20 = $0.10", pm1.marginMicro - pm0.marginMicro === 100_000, `Δ=${pm1.marginMicro - pm0.marginMicro}`);
    check("daily series: Σ margin moved by the same cash $0.10", sumDailyMargin(pm1) - sumDailyMargin(pm0) === 100_000, `Δ=${sumDailyMargin(pm1) - sumDailyMargin(pm0)}`);

    // ── Expiry clawback ──────────────────────────────────────────────────────
    console.log("\nExpiry clawback");
    const campExpiry = await makeCampaign("redemption_code", { amountMicro: 500_000, expiresDays: 1 });
    await redeemCode(EXP_USER, await makeCode(campExpiry));
    const expGrant = (
      await pool.query<{ id: string }>("SELECT id FROM promo_redemption WHERE user_id=$1", [EXP_USER])
    ).rows[0]?.id ?? "";
    await pool.query("UPDATE promo_redemption SET expires_at = now() - interval '1 hour' WHERE id=$1", [expGrant]);
    const sweep1 = await sweepPromoGrants();
    check("sweep expires the lapsed grant", sweep1.expired >= 1);
    check("unspent remainder clawed back", (await bal(EXP_USER)) === 0, `${await bal(EXP_USER)}µ`);
    check("remaining zeroed", (await remaining(expGrant)) === 0);
    check("expiry ledger row exists once", (await ledgerCount(`expire:${expGrant}`)) === 1);
    const sweep2 = await sweepPromoGrants();
    check("second sweep is a no-op", (await ledgerCount(`expire:${expGrant}`)) === 1 && sweep2.expired === 0);

    // Capped at balance: a chargeback already emptied the wallet → expiry claws
    // nothing (never CREATES negative), but still zeroes remaining.
    const campNeg = await makeCampaign("redemption_code", { amountMicro: 500_000, expiresDays: 1 });
    await redeemCode(NEG_USER, await makeCode(campNeg));
    const negGrant = (
      await pool.query<{ id: string }>("SELECT id FROM promo_redemption WHERE user_id=$1", [NEG_USER])
    ).rows[0]?.id ?? "";
    await adjust({ userId: NEG_USER, amountMicro: -800_000, kind: "chargeback", source: "test", refId: "neg-cb" });
    check("chargeback took the wallet negative", (await bal(NEG_USER)) === -300_000);
    await pool.query("UPDATE promo_redemption SET expires_at = now() - interval '1 hour' WHERE id=$1", [negGrant]);
    await sweepPromoGrants();
    check("expiry claw is capped — balance unchanged", (await bal(NEG_USER)) === -300_000);
    check("remaining still zeroed", (await remaining(negGrant)) === 0);
    check("no expiry ledger row (nothing to claw)", (await ledgerCount(`expire:${negGrant}`)) === 0);

    // Refund/dispute claw-back AFTER expiry (audit F7): what expiry already
    // took back is not clawed a second time (was: the whole grant again → −$0.50).
    const expClaw = await clawbackPromoGrant({ userId: EXP_USER, redemptionId: expGrant, reason: "refund" });
    check("claw-back of a fully-expired grant takes nothing more", !expClaw.applied && (await bal(EXP_USER)) === 0, `${await bal(EXP_USER)}µ`);

    // ── Top-up bonuses ───────────────────────────────────────────────────────
    console.log("\nTop-up bonuses");
    const campBonus = await makeCampaign("topup_bonus", {
      minTopupMicro: 10_000_000,
      bonusPercent: 20,
      maxBonusMicro: 3_000_000,
      everyTopup: false,
    });
    const below = await applyTopupBonus({ userId: BONUS_USER, provider: "stripe", topupKey: "cs_below", topupMicro: 5_000_000 });
    check("below minTopup grants nothing", below.grantedMicro === 0);
    const first = await applyTopupBonus({
      userId: BONUS_USER, provider: "stripe", topupKey: "cs_first", topupMicro: 10_000_000, providerTxRef: "pi_promo_1",
    });
    check("20% bonus on a $10 top-up", first.grantedMicro === 2_000_000);
    const replay = await applyTopupBonus({
      userId: BONUS_USER, provider: "stripe", topupKey: "cs_first", topupMicro: 10_000_000, providerTxRef: "pi_promo_1",
    });
    check("same topupKey replays grant nothing", replay.grantedMicro === 0);
    const second = await applyTopupBonus({ userId: BONUS_USER, provider: "stripe", topupKey: "cs_second", topupMicro: 10_000_000 });
    check("first-topup-only refuses a second top-up", second.grantedMicro === 0);
    // End it BEFORE the next campaigns: active bonus campaigns STACK (each
    // evaluates independently), so leaving it live would add its 20% to every
    // later assertion's expected number.
    await updateCampaign(ADMIN, campBonus, { status: "ended" });
    const clampCamp = await makeCampaign("topup_bonus", { bonusPercent: 50, maxBonusMicro: 1_000_000, everyTopup: true });
    const clamped = await applyTopupBonus({ userId: BONUS_USER2, provider: "nowpayments", topupKey: "np_clamp", topupMicro: 10_000_000 });
    check("maxBonusMicro clamps the percent bonus", clamped.grantedMicro === 1_000_000, `${clamped.grantedMicro}µ`);
    await updateCampaign(ADMIN, clampCamp, { status: "ended" });

    // Per-user cap: every-topup campaign, cap = 3M, bonus 2M → second refused whole.
    const capCamp = await makeCampaign("topup_bonus", { bonusMicro: 2_000_000, everyTopup: true, perUserCapMicro: 3_000_000 });
    const cap1 = await applyTopupBonus({ userId: SWEEP_USER, provider: "stripe", topupKey: "cs_cap1", topupMicro: 10_000_000 });
    const cap2 = await applyTopupBonus({ userId: SWEEP_USER, provider: "stripe", topupKey: "cs_cap2", topupMicro: 10_000_000 });
    check("per-user cap admits the first bonus", cap1.grantedMicro === 2_000_000);
    check("over-cap refuses the WHOLE second bonus (no partial)", cap2.grantedMicro === 0);
    await updateCampaign(ADMIN, capCamp, { status: "ended" });

    // Budget refusal: remaining budget 1M < bonus 2M → refused whole.
    const bonusBudget = await makeCampaign("topup_bonus", { bonusMicro: 2_000_000, everyTopup: true }, { budgetMicro: 3_000_000 });
    const bb1 = await applyTopupBonus({ userId: BONUS_USER2, provider: "stripe", topupKey: "cs_bb1", topupMicro: 10_000_000 });
    const bb2 = await applyTopupBonus({ userId: BONUS_USER2, provider: "stripe", topupKey: "cs_bb2", topupMicro: 10_000_000 });
    check("bonus budget admits first", bb1.grantedMicro === 2_000_000);
    check("insufficient remaining budget refuses whole bonus", bb2.grantedMicro === 0);
    await updateCampaign(ADMIN, bonusBudget, { status: "ended" });

    // ── Bonus clawback on refund/dispute ─────────────────────────────────────
    console.log("\nBonus clawback (refund/dispute)");
    const balBefore = await bal(BONUS_USER);
    const found = await bonusRedemptionsForProviderTx("stripe", "pi_promo_1");
    check("bonus found by provider tx ref", found.length === 1 && found[0]?.userId === BONUS_USER);
    const foundOne = found[0];
    if (foundOne) {
      const claw1 = await clawbackPromoGrant({
        userId: foundOne.userId, redemptionId: foundOne.redemptionId, reason: "refund", meta: { chargeId: "ch_promo_1" },
      });
      check("full bonus clawed back", claw1.applied && claw1.clawedMicro === 2_000_000);
      check("balance reduced by the full bonus", (await bal(BONUS_USER)) === balBefore - 2_000_000);
      const claw2 = await clawbackPromoGrant({
        userId: foundOne.userId, redemptionId: foundOne.redemptionId, reason: "dispute",
      });
      check("second clawback (dispute after refund) is a no-op", !claw2.applied);
      check("remaining zeroed by clawback", (await remaining(foundOne.redemptionId)) === 0);
    }

    // Stacked campaigns: ONE top-up funds a bonus per active campaign, and a
    // refund must claw back EVERY one. Regression for the LIMIT 1 lookup that
    // let a refunded user keep all stacked bonuses but the first.
    const stackA = await makeCampaign("topup_bonus", { bonusPercent: 20, everyTopup: true });
    const stackB = await makeCampaign("topup_bonus", { bonusMicro: 1_000_000, everyTopup: true });
    const stacked = await applyTopupBonus({
      userId: BONUS_USER2, provider: "stripe", topupKey: "cs_stack", topupMicro: 10_000_000, providerTxRef: "pi_stack_1",
    });
    check("stacked campaigns both grant on one top-up (20% + $1)", stacked.grantedMicro === 3_000_000, `${stacked.grantedMicro}µ`);
    const stackedFound = await bonusRedemptionsForProviderTx("stripe", "pi_stack_1");
    check("lookup returns EVERY stacked bonus for the tx", stackedFound.length === 2);
    const stackBalBefore = await bal(BONUS_USER2);
    let stackClawed = 0;
    for (const b of stackedFound) {
      const c = await clawbackPromoGrant({ userId: b.userId, redemptionId: b.redemptionId, reason: "refund" });
      if (c.applied) stackClawed += c.clawedMicro;
    }
    check("refund claws back BOTH stacked bonuses", stackClawed === 3_000_000, `${stackClawed}µ`);
    check("balance reduced by both", (await bal(BONUS_USER2)) === stackBalBefore - 3_000_000);
    await updateCampaign(ADMIN, stackA, { status: "ended" });
    await updateCampaign(ADMIN, stackB, { status: "ended" });

    // ── Backstop sweep: missing ledger credit ────────────────────────────────
    console.log("\nBackstop sweep (crash in the tx→credit gap)");
    const campSweep = await makeCampaign("redemption_code", { amountMicro: 1_500_000 });
    // Simulate the crash state: redemption row committed, credit() never ran.
    const orphanId = randomUUID();
    await pool.query(
      `INSERT INTO promo_redemption (id, campaign_id, code_id, user_id, amount_micro, remaining_micro, expires_at, dedupe_key)
       VALUES ($1::uuid, $2, NULL, $3, 1500000, 1500000, NULL, $3)`,
      [orphanId, campSweep, SWEEP_USER]
    );
    await pool.query("UPDATE promo_redemption SET created_at = now() - interval '10 minutes' WHERE id=$1::uuid", [orphanId]);
    const sweepBalBefore = await bal(SWEEP_USER);
    const s1 = await sweepPromoGrants();
    check("sweep lands the missing credit", s1.recredited === 1);
    check("credited the SNAPSHOTTED amount", (await bal(SWEEP_USER)) === sweepBalBefore + 1_500_000);
    const s2 = await sweepPromoGrants();
    check("re-sweep applies nothing", s2.recredited === 0 && (await ledgerCount(orphanId)) === 1);
    await updateCampaign(ADMIN, campSweep, { status: "ended" });

    // ── Sweep part (b): no RETROACTIVE bonuses ───────────────────────────────
    // A provider credit that PREDATES a bonus campaign was never "missed" — the
    // sweep must not grant for it (activating a campaign used to bonus up to
    // 48 h of past top-ups). A credit made AFTER the campaign exists still
    // heals normally.
    console.log("\nBackstop sweep (b): campaign age vs top-up age");
    await credit({
      userId: SWEEP_USER, amountMicro: 10_000_000, source: "stripe",
      refId: `cs_retro_${randomUUID().slice(0, 8)}`, meta: { sessionId: `cs_retro_${orphanId.slice(0, 8)}` },
    });
    const retroCamp = await makeCampaign("topup_bonus", { bonusPercent: 20, everyTopup: true });
    const balBeforeRetro = await bal(SWEEP_USER);
    await sweepPromoGrants();
    check("pre-campaign top-up earns NO retroactive bonus", (await bal(SWEEP_USER)) === balBeforeRetro, `Δ=${(await bal(SWEEP_USER)) - balBeforeRetro}µ`);
    await credit({
      userId: SWEEP_USER, amountMicro: 10_000_000, source: "stripe",
      refId: `cs_heal_${randomUUID().slice(0, 8)}`, meta: { sessionId: `cs_heal_${orphanId.slice(0, 8)}` },
    });
    const balBeforeHeal = await bal(SWEEP_USER);
    await sweepPromoGrants();
    check("post-campaign top-up with no bonus row IS healed by the sweep", (await bal(SWEEP_USER)) === balBeforeHeal + 2_000_000, `Δ=${(await bal(SWEEP_USER)) - balBeforeHeal}µ`);
    await updateCampaign(ADMIN, retroCamp, { status: "ended" });

    // ── Admin security policy ────────────────────────────────────────────────
    console.log("\nAdmin code policy");
    const richCamp = await makeCampaign("redemption_code", { amountMicro: 10_000_000 });
    const custom = await generateCodes(ADMIN, richCamp, { code: "SUMMERDEAL" });
    check("custom code on a >$5 grant is refused", !custom.ok && custom.error === "custom_code_too_valuable");
    const cheapCamp = await makeCampaign("redemption_code", { amountMicro: 1_000_000 });
    const short = await generateCodes(ADMIN, cheapCamp, { code: "abcd" });
    check("short custom code refused", !short.ok && short.error === "code_invalid");
    const okCustom = await generateCodes(ADMIN, cheapCamp, { code: "sum-mer 25x" });
    check("custom code stored normalized", okCustom.ok && okCustom.codes[0] === "SUMMER25X");
    const dup = await generateCodes(ADMIN, cheapCamp, { code: "SUMMER25X" });
    check("duplicate custom code → code_taken", !dup.ok && dup.error === "code_taken");
    const badPatch = await updateCampaign(ADMIN, cheapCamp, { config: { amountMicro: -5 } });
    check("invalid config patch refused", !badPatch.ok && badPatch.error === "invalid_config");
    const badTransition = await updateCampaign(ADMIN, campSweep, { status: "active" });
    check("ended → active transition refused", !badTransition.ok && badTransition.error === "invalid_transition");
    // campBudget granted exactly 2M (budget section above) — lowering the cap
    // below what's already out must be refused with the typed error.
    const badBudget = await updateCampaign(ADMIN, campBudget, { budgetMicro: 1_000_000 });
    check("budget below granted refused", !badBudget.ok && badBudget.error === "budget_below_granted");
    const okBudget = await updateCampaign(ADMIN, campBudget, { budgetMicro: 5_000_000 });
    check("raising the budget is fine", okBudget.ok);

    // ── Stats ────────────────────────────────────────────────────────────────
    console.log("\nStats");
    const stats = await campaignStats(campA);
    check("stats: one redemption, correct µUSD, one user", stats.redemptions === 1 && stats.grantedMicro === 2_000_000 && stats.uniqueUsers === 1);
    const audit = await pool.query<{ n: string }>(
      "SELECT COUNT(*) AS n FROM promo_audit WHERE campaign_id=$1", [campA]
    );
    check("audit trail written (create + activate + codes)", Number(audit.rows[0]?.n) >= 3);

    // reversedMicro regression (was structurally 0): reversal ledger rows carry
    // meta.redemptionId but NOT campaignId — stats must recover the campaign
    // through promo_redemption, for expiry AND clawback rows alike.
    const statsExpiry = await campaignStats(campExpiry);
    check("stats: expiry reversal attributed to its campaign", statsExpiry.reversedMicro === 500_000, `${statsExpiry.reversedMicro}µ`);
    const statsClaw = await campaignStats(campBonus);
    check("stats: bonus clawback attributed to its campaign", statsClaw.reversedMicro === 2_000_000, `${statsClaw.reversedMicro}µ`);
    const statsNeg = await campaignStats(campNeg);
    check("stats: capped-to-zero expiry reverses nothing", statsNeg.reversedMicro === 0, `${statsNeg.reversedMicro}µ`);

    // Promo-source rows (grants, expiry, clawback) never consume promo, so they
    // never carry a funding stamp — only spend debits do.
    const promoRows = await pool.query<{ n: string; stamped: string; reversals: string }>(
      `SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE meta ? $2) AS stamped,
              COUNT(*) FILTER (WHERE amount_micro < 0) AS reversals
         FROM wallet_ledger WHERE source='promo' AND user_id = ANY($1::text[])`,
      [ALL_USERS, PROMO_FUNDED_KEY]
    );
    const pr = promoRows.rows[0];
    check(
      "stamp: no promo-source row (grant/expiry/clawback) carries one",
      Number(pr?.reversals) > 0 && pr?.stamped === "0",
      JSON.stringify(pr)
    );

    // Platform stats carry the promo aggregates end-to-end (deltas vs baseline).
    const p1 = await getPlatformStats(0);
    check(
      "platform stats: promo granted grew by ≥ this run's grants",
      p1.promoGrantedMicro - p0.promoGrantedMicro >= 2_000_000,
      `Δ=${p1.promoGrantedMicro - p0.promoGrantedMicro}µ`
    );
    check(
      "platform stats: promo reversed grew by ≥ expiry + clawback",
      p1.promoReversedMicro - p0.promoReversedMicro >= 2_500_000,
      `Δ=${p1.promoReversedMicro - p0.promoReversedMicro}µ`
    );

    // ── Reads backing the UI (promo/mine, offers, admin redemptions) ─────────
    console.log("\nReads (UI backend)");
    const redA = await listRedemptions(campA, { limit: 50, offset: 0 });
    const redARow = redA.redemptions[0];
    check(
      "listRedemptions: the one redemption, snapshot amounts, code resolved",
      redA.total === 1 && redARow?.userId === RED1 && redARow?.code === codeA &&
        redARow?.amountMicro === 2_000_000 && redARow?.remainingMicro === 2_000_000
    );
    check("listRedemptions: synthetic user has no email (LEFT JOIN survives)", redARow?.email === null);
    const page1 = await listRedemptions(campBudget, { limit: 1, offset: 0 });
    const page2 = await listRedemptions(campBudget, { limit: 1, offset: 1 });
    check(
      "listRedemptions: pagination pages the set (total on every page)",
      page1.total === 2 && page2.total === 2 &&
        page1.redemptions.length === 1 && page2.redemptions.length === 1 &&
        page1.redemptions[0]?.id !== page2.redemptions[0]?.id
    );
    const redBonus = await listRedemptions(capCamp, { limit: 10, offset: 0 });
    check("listRedemptions: top-up bonus rows have code = null", redBonus.redemptions[0]?.code === null);
    // Regression: a NaN limit/offset (a value crossing the server/client module
    // boundary came back undefined) must clamp to defaults, never reach SQL.
    const redNaN = await listRedemptions(campA, { limit: Number.NaN, offset: Number.NaN });
    check("listRedemptions: non-finite limit/offset clamp instead of failing SQL", redNaN.total === 1 && redNaN.redemptions.length === 1);

    // Redeem a second (expiring) code for RED1 so ordering is observable.
    const rLater = await redeemCode(RED1, await makeCode(campLater));
    check("second-campaign redeem for the grants read", rLater.ok);
    const grantsRed1 = await activePromoGrants(RED1);
    check(
      "activePromoGrants: soonest expiry first, never-expiring last",
      grantsRed1.length === 2 && grantsRed1[0]?.expiresAt !== null && grantsRed1[1]?.expiresAt === null &&
        grantsRed1[0]?.remainingMicro === 500_000 && grantsRed1[1]?.remainingMicro === 2_000_000
    );
    check("activePromoGrants: kind derived from code_id", grantsRed1[0]?.kind === "promo_code");
    const grantsFifo = await activePromoGrants(FIFO_USER);
    check(
      "activePromoGrants: zero-remaining grants excluded",
      grantsFifo.length === 1 && grantsFifo[0]?.remainingMicro === 300_000
    );
    check("activePromoGrants: expired grants excluded", (await activePromoGrants(EXP_USER)).length === 0);
    check("activePromoGrants: cross-user isolation (no grants leak to RED2)", (await activePromoGrants(RED2)).length === 0);

    // Bonus offers: display-safe projection of LIVE campaigns only.
    const offerName = `promo-test-offer-${randomUUID().slice(0, 8)}`;
    const offerCamp = await makeCampaign(
      "topup_bonus",
      { minTopupMicro: 10_000_000, bonusPercent: 20, everyTopup: false, expiresDays: 30 },
      { budgetMicro: 50_000_000, name: offerName }
    );
    const draftOffer = await createCampaign(ADMIN, {
      name: `${offerName}-draft`, kind: "topup_bonus", config: { bonusPercent: 10, everyTopup: false },
    });
    check("draft offer campaign created", draftOffer.ok);
    // Malformed stored config (violates the percent-XOR-flat refine): the offers
    // read must SKIP it, not throw and not surface it.
    await pool.query(
      `INSERT INTO promo_campaign (id, name, kind, status, config, created_by)
       VALUES ($1, $2, 'topup_bonus', 'active', '{}'::jsonb, $3)`,
      [`promo-test-bad-${randomUUID().slice(0, 8)}`, `${offerName}-bad`, ADMIN]
    );
    const offers = await activeBonusOffers();
    const offer = offers.find((o) => o.name === offerName);
    check(
      "activeBonusOffers: live campaign projected with display fields",
      offer !== undefined && offer.bonusPercent === 20 && offer.minTopupMicro === 10_000_000 &&
        offer.everyTopup === false && offer.expiresDays === 30 && offer.endsAt === null
    );
    check(
      "activeBonusOffers: internals never leave the lib (no id/budget/granted keys)",
      offer !== undefined && !("id" in offer) && !("budgetMicro" in offer) &&
        !("grantedMicro" in offer) && !("perUserCapMicro" in offer)
    );
    check("activeBonusOffers: draft campaign absent", offers.every((o) => o.name !== `${offerName}-draft`));
    check("activeBonusOffers: malformed config skipped, not thrown", offers.every((o) => o.name !== `${offerName}-bad`));
    await updateCampaign(ADMIN, offerCamp, { status: "paused" });
    const offersPaused = await activeBonusOffers();
    check("activeBonusOffers: paused campaign absent", offersPaused.every((o) => o.name !== offerName));
    await updateCampaign(ADMIN, offerCamp, { status: "ended" });

    // ── Once per PERSON, not per account (audit F7, Part B) ──────────────────
    // Each grant: a verified person claims, their account is deleted (the user
    // row goes; promo_redemption survives, as in product), the same person
    // signs up again under an alias of the same mailbox → refused. A different
    // person is unaffected; an unverified sign-up falls back to its userId.
    console.log("\nOnce per person (F7)");
    const { ensureStudioFreeGrant } = await import("../src/lib/billing/promo/studio-free-grant.ts");
    const { wipeTestFootprint } = await import("./lib/test-cleanup.mjs");
    const { testShortId } = await import("./lib/test-ids.mjs");
    const run = randomUUID().slice(0, 8);
    const personIds: string[] = [];
    const person = async (email: string, verified = true) => {
      const id = `promo-test-person-${run}-${personIds.length}`;
      personIds.push(id);
      await pool.query(
        `INSERT INTO "user" (id, name, email, "emailVerified", short_id, "createdAt", "updatedAt")
         VALUES ($1, $1, $2, $3, $4, now(), now())`,
        [id, email, verified, testShortId()]
      );
      return id;
    };
    const deleteAccount = (id: string) => pool.query(`DELETE FROM "user" WHERE id = $1`, [id]);
    try {
      // Codes.
      const campPerson = await makeCampaign("redemption_code", { amountMicro: 700_000 });
      const personCode = await makeCode(campPerson);
      const a1 = await person(`code.person-${run}+one@gmail.com`);
      check("person redeems once", (await redeemCode(a1, personCode)).ok);
      await deleteAccount(a1);
      const a2 = await person(`codeperson-${run}@googlemail.com`);
      const again = await redeemCode(a2, personCode);
      check("same mailbox, new account → refused (was: granted again)", !again.ok && again.reason === "already_redeemed", JSON.stringify(again));
      check("…and no credit landed", (await bal(a2)) === 0);
      const sibling = await redeemCode(a2, await makeCode(campPerson));
      check("…a sibling code of the campaign stays the uniform invalid_code (no oracle)", !sibling.ok && sibling.reason === "invalid_code");
      const other = await person(`someone-else-${run}@gmail.com`);
      check("a different person is not refused", (await redeemCode(other, personCode)).ok);
      const unverified = await person(`codeperson-${run}@gmail.com`, false);
      check("an unverified sign-up keys on its userId, not the address", (await redeemCode(unverified, personCode)).ok);
      const legacyUser = await person(`legacy-${run}@gmail.com`);
      await pool.query(
        `INSERT INTO promo_redemption (id, campaign_id, code_id, user_id, amount_micro, remaining_micro, expires_at, dedupe_key)
         VALUES ($1::uuid, $2, NULL, $3, 0, 0, NULL, $3)`,
        [randomUUID(), campPerson, legacyUser]
      );
      const legacyTry = await redeemCode(legacyUser, personCode);
      check("a pre-F7 row keyed on the userId still blocks that account", !legacyTry.ok, JSON.stringify(legacyTry));
      await updateCampaign(ADMIN, campPerson, { status: "ended" });

      // First-top-up bonus.
      const firstOnly = await makeCampaign("topup_bonus", { bonusMicro: 1_000_000, everyTopup: false });
      const b1 = await person(`bonus.person-${run}@gmail.com`);
      check("first top-up bonus granted", (await applyTopupBonus({ userId: b1, provider: "stripe", topupKey: `cs_${run}_b1`, topupMicro: 10_000_000 })).grantedMicro === 1_000_000);
      check("…a redelivered top-up stays idempotent", (await applyTopupBonus({ userId: b1, provider: "stripe", topupKey: `cs_${run}_b1`, topupMicro: 10_000_000 })).grantedMicro === 0);
      await deleteAccount(b1);
      const b2 = await person(`bonusperson-${run}+again@gmail.com`);
      check("same mailbox, new account → no second first-top-up bonus", (await applyTopupBonus({ userId: b2, provider: "stripe", topupKey: `cs_${run}_b2`, topupMicro: 10_000_000 })).grantedMicro === 0);
      const b3 = await person(`bonus-other-${run}@gmail.com`);
      check("a different person still earns it", (await applyTopupBonus({ userId: b3, provider: "stripe", topupKey: `cs_${run}_b3`, topupMicro: 10_000_000 })).grantedMicro === 1_000_000);
      await updateCampaign(ADMIN, firstOnly, { status: "ended" });
      const everyCamp = await makeCampaign("topup_bonus", { bonusMicro: 500_000, everyTopup: true });
      const e1 = await applyTopupBonus({ userId: b2, provider: "stripe", topupKey: `cs_${run}_e1`, topupMicro: 10_000_000 });
      const e2 = await applyTopupBonus({ userId: b2, provider: "stripe", topupKey: `cs_${run}_e2`, topupMicro: 10_000_000 });
      check("every-top-up campaigns are unchanged (one bonus per top-up)", e1.grantedMicro === 500_000 && e2.grantedMicro === 500_000);
      await updateCampaign(ADMIN, everyCamp, { status: "ended" });

      // Studio free-first grant (needs a priced standard-tier image row).
      const s1 = await person(`studio.person-${run}@gmail.com`);
      const g1 = await ensureStudioFreeGrant(s1);
      if (!g1.eligible) {
        console.log("  \x1b[33m⊘ SKIP\x1b[0m studio grant: no priced standard-tier image model in this DB");
      } else {
        await deleteAccount(s1);
        const s2 = await person(`studioperson-${run}+2@gmail.com`);
        const g2 = await ensureStudioFreeGrant(s2);
        check("studio grant: same mailbox, new account → not eligible, nothing credited", !g2.eligible && (await bal(s2)) === 0, JSON.stringify(g2));
        const s3 = await person(`studio-other-${run}@gmail.com`);
        check("studio grant: a different person still gets it", (await ensureStudioFreeGrant(s3)).eligible && (await bal(s3)) > 0);
      }
    } finally {
      await wipeTestFootprint(pool, { ids: personIds });
    }

    // ── Welcome credit (signup_grant) ────────────────────────────────────────
    // The singleton row is shared with the dev DB, so its state is snapshotted
    // and restored exactly; every grant here goes to a throwaway person.
    console.log("\nWelcome credit (signup_grant)");
    const { ensureSignupGrant, SIGNUP_GRANT_CAMPAIGN_ID, SIGNUP_GRANT_SEED_CONFIG, SIGNUP_GRANT_SEED_BUDGET_MICRO } =
      await import("../src/lib/billing/promo/signup-grant.ts");
    const { ledgerEntryLabel } = await import("../src/lib/billing/ledger-labels.ts");
    const { getRefundableSplit } = await import("../src/lib/billing/refund-on-delete.ts");
    const SG = SIGNUP_GRANT_CAMPAIGN_ID;
    const snap = (
      await pool.query<{ status: string; config: unknown; budget_micro: string | null; granted_micro: string; starts_at: string | null; ends_at: string | null }>(
        "SELECT status, config, budget_micro, granted_micro, starts_at, ends_at FROM promo_campaign WHERE id=$1", [SG]
      )
    ).rows[0];
    const sgIds: string[] = [];
    const sgStart = new Date();
    const DAY = 24 * 60 * 60 * 1000;
    /** A real "user" row; onboarded = birthdate + gender + handle (needsOnboarding false). */
    const signup = async (email: string, opts: { verified?: boolean; onboarded?: boolean; birthdate?: string } = {}) => {
      const id = `promo-test-signup-${run}-${sgIds.length}`;
      sgIds.push(id);
      const onboarded = opts.onboarded ?? true;
      await pool.query(
        `INSERT INTO "user" (id, name, email, "emailVerified", short_id, birthdate, gender, handle, "createdAt", "updatedAt")
         VALUES ($1, $1, $2, $3, $4, $5, $6, $7, now(), now())`,
        [id, email, opts.verified ?? true, testShortId(),
         onboarded ? (opts.birthdate ?? "1990-01-01") : null, onboarded ? "undisclosed" : null,
         onboarded ? `pt${run}s${sgIds.length}` : null]
      );
      return id;
    };
    const sgRows = async (u: string) =>
      (await pool.query<{ id: string; amount_micro: string; remaining_micro: string; expires_at: Date }>(
        "SELECT id, amount_micro, remaining_micro, expires_at FROM promo_redemption WHERE campaign_id=$1 AND user_id=$2", [SG, u]
      )).rows;
    try {
      check("no user row → not granted, no throw", !(await ensureSignupGrant(`promo-test-signup-nobody-${run}`)).granted);
      // Known starting state. Absent → the first grant seeds it (checked below);
      // present → forced to seed config, active, uncapped (budget tested below).
      if (snap) {
        await pool.query(
          "UPDATE promo_campaign SET status='active', config=$2::jsonb, budget_micro=NULL, starts_at=NULL, ends_at=NULL WHERE id=$1",
          [SG, JSON.stringify(SIGNUP_GRANT_SEED_CONFIG)]
        );
      }

      const w1 = await signup(`welcome.one-${run}@gmail.com`);
      const t0 = Date.now();
      const g1 = await ensureSignupGrant(w1);
      const rows1 = await sgRows(w1);
      check("verified + onboarded → granted", g1.granted && rows1.length === 1, JSON.stringify(g1));
      if (!snap) {
        const seededRow = (await pool.query<{ status: string; config: unknown; budget_micro: string; created_by: string }>(
          "SELECT status, config, budget_micro, created_by FROM promo_campaign WHERE id=$1", [SG]
        )).rows[0];
        check("…first grant seeded the singleton: active, $1/14 d, $200 budget, created_by system",
          seededRow?.status === "active" && seededRow.created_by === "system" && Number(seededRow.budget_micro) === SIGNUP_GRANT_SEED_BUDGET_MICRO &&
            JSON.stringify(seededRow.config) === JSON.stringify(SIGNUP_GRANT_SEED_CONFIG), JSON.stringify(seededRow));
      }
      check("…balance is exactly $1.00", (await bal(w1)) === 1_000_000, `${await bal(w1)}`);
      const exp = rows1[0]?.expires_at.getTime() ?? 0;
      check("…expires_at ≈ now + 14 d", Math.abs(exp - (t0 + 14 * DAY)) < 60_000, rows1[0]?.expires_at.toISOString());
      const led = (await pool.query<{ kind: string; source: string; meta: Record<string, unknown> }>(
        "SELECT kind, source, meta FROM wallet_ledger WHERE ref_id=$1", [rows1[0]?.id ?? ""]
      )).rows[0];
      check("…ledger row is a promo credit labelled “Welcome credit”", led !== undefined && led.source === "promo" && led.meta.kind === "signup_grant" && ledgerEntryLabel(led) === "Welcome credit", JSON.stringify(led));
      check("…activePromoGrants reports kind signup_grant", (await activePromoGrants(w1)).some((g) => g.kind === "signup_grant" && g.remainingMicro === 1_000_000));
      check("second call → not granted, still one row, balance unchanged",
        !(await ensureSignupGrant(w1)).granted && (await sgRows(w1)).length === 1 && (await bal(w1)) === 1_000_000);

      const w2 = await signup(`welcome-race-${run}@gmail.com`);
      const race = await Promise.all(Array.from({ length: 5 }, () => ensureSignupGrant(w2)));
      check("5 concurrent calls → exactly one grant, one row, $1.00",
        race.filter((r) => r.granted).length === 1 && (await sgRows(w2)).length === 1 && (await bal(w2)) === 1_000_000);

      const unv = await signup(`welcome-unverified-${run}@gmail.com`, { verified: false });
      check("unverified (onboarded) → refused, balance 0", !(await ensureSignupGrant(unv)).granted && (await bal(unv)) === 0);
      await pool.query(`UPDATE "user" SET "emailVerified"=true WHERE id=$1`, [unv]);
      check("…verifying LATER grants it (either order)", (await ensureSignupGrant(unv)).granted && (await bal(unv)) === 1_000_000);

      const notOnb = await signup(`welcome-notonboarded-${run}@gmail.com`, { onboarded: false });
      check("verified but not onboarded → refused", !(await ensureSignupGrant(notOnb)).granted && (await bal(notOnb)) === 0);
      await pool.query(`UPDATE "user" SET birthdate='1990-01-01', gender='undisclosed' WHERE id=$1`, [notOnb]);
      check("…demographics without a handle → still refused", !(await ensureSignupGrant(notOnb)).granted);
      await pool.query(`UPDATE "user" SET handle=$2 WHERE id=$1`, [notOnb, `pt${run}late`]);
      check("…handle claimed → granted", (await ensureSignupGrant(notOnb)).granted && (await bal(notOnb)) === 1_000_000);

      const minorDob = new Date(Date.now() - 10 * 365 * DAY).toISOString().slice(0, 10);
      const minor = await signup(`welcome-minor-${run}@gmail.com`, { birthdate: minorDob });
      check("stored minor → refused, balance 0", !(await ensureSignupGrant(minor)).granted && (await bal(minor)) === 0);

      await deleteAccount(w1);
      const w1again = await signup(`welcomeone-${run}+again@googlemail.com`);
      check("same mailbox, deleted + re-signed-up → refused, balance 0",
        !(await ensureSignupGrant(w1again)).granted && (await bal(w1again)) === 0);
      await pool.query(`UPDATE "user" SET email=$2 WHERE id=$1`, [w2, `welcome-changed-${run}@gmail.com`]);
      check("change-email to a fresh verified address → refused (no second grant)",
        !(await ensureSignupGrant(w2)).granted && (await sgRows(w2)).length === 1);

      // FIFO spend + the cash-margin stamp, then the expiry sweep on the rest.
      const spendRef = `signup-spend-${run}`;
      await debit({ userId: w2, amountMicro: 300_000, source: "test", refId: spendRef, cogs: NO_COGS });
      const w2Row = (await sgRows(w2))[0];
      check("a debit consumes the welcome credit first (FIFO)", w2Row !== undefined && Number(w2Row.remaining_micro) === 700_000, w2Row?.remaining_micro);
      check("…and stamps the debit promo-funded", (await promoFunded(spendRef)) === 300_000, `${await promoFunded(spendRef)}`);
      await pool.query("UPDATE promo_redemption SET expires_at = now() - interval '1 hour' WHERE id=$1", [w2Row?.id ?? ""]);
      await sweepPromoGrants();
      check("expiry sweep claws back the unspent $0.70", (await bal(w2)) === 0 && (await remaining(w2Row?.id ?? "")) === 0, `${await bal(w2)}`);

      // Account deletion: the welcome credit is promo, never refundable money.
      const r1 = await signup(`welcome-refund-${run}@gmail.com`);
      await ensureSignupGrant(r1);
      const split = await getRefundableSplit(r1);
      check("refund-on-delete: welcome credit only → bonus_only, $0 refundable",
        split.reason === "bonus_only" && split.refundableMicro === 0 && split.promoMicro === 1_000_000, JSON.stringify(split));

      // Kill switch: the same admin PATCH every campaign uses.
      check("admin pauses the campaign", (await updateCampaign(ADMIN, SG, { status: "paused" })).ok);
      const paused = await signup(`welcome-paused-${run}@gmail.com`);
      check("paused → refused, balance 0", !(await ensureSignupGrant(paused)).granted && (await bal(paused)) === 0);
      check("admin re-activates", (await updateCampaign(ADMIN, SG, { status: "active" })).ok);
      check("…and the same person is then granted", (await ensureSignupGrant(paused)).granted);

      // ── Budget exhausted → ONE billing-Discord alert per budget value ──────
      // Discord is captured by pointing the webhook at a dummy URL and swapping
      // globalThis.fetch for a recorder; the alert is fire-and-forget, so each
      // check waits for the POST (or for silence) before asserting.
      const HOOK = "https://discord.invalid/api/webhooks/promo-test";
      const realFetch = globalThis.fetch;
      const realHook = process.env.DISCORD_BILLING_WEBHOOK_URL;
      const posts: string[] = [];
      let hookMode: "ok" | "reject" | "500" = "ok";
      globalThis.fetch = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (String(input) !== HOOK) return realFetch(input, init);
        posts.push(String(init?.body));
        if (hookMode === "reject") throw new Error("network down (test)");
        return new Response(null, { status: hookMode === "500" ? 500 : 204 });
      };
      process.env.DISCORD_BILLING_WEBHOOK_URL = HOOK;
      const quiet = () => new Promise((r) => setTimeout(r, 400));
      const waitPosts = async (n: number) => {
        for (let i = 0; i < 50 && posts.length < n; i++) await new Promise((r) => setTimeout(r, 50));
        await quiet(); // and nothing more arrives after it
      };
      const markers = async (budget?: number) =>
        Number((await pool.query<{ n: string }>(
          `SELECT COUNT(*) AS n FROM promo_audit WHERE campaign_id=$1 AND action='budget_exhausted' AND actor='system'
             AND ($2::bigint IS NULL OR (detail->>'budgetMicro')::bigint = $2)`, [SG, budget ?? null]
        )).rows[0]?.n ?? 0);
      const granted = async () =>
        Number((await pool.query<{ g: string }>("SELECT granted_micro AS g FROM promo_campaign WHERE id=$1", [SG])).rows[0]?.g ?? 0);
      const people = async () =>
        Number((await pool.query<{ n: string }>("SELECT COUNT(*) AS n FROM promo_redemption WHERE campaign_id=$1", [SG])).rows[0]?.n ?? 0);
      const { resetAlertThrottle } = await import("../src/lib/report-error.ts");
      const { resolveAppUrl } = await import("../src/lib/billing/app-url.ts");
      const { adminPromoCampaignUrl } = await import("../src/lib/app-urls.ts");
      const usd = (m: number) => `$${(m / 1_000_000).toFixed(2)}`;
      const envTag = `[${process.env.CHAR_ENV || "dev"}]`;
      const link = `${resolveAppUrl()}${adminPromoCampaignUrl(SG)}`;
      try {
        // $0.50 of headroom with a $1 grant: NOT at the cap, already unable to grant.
        const g0 = await granted();
        const budget1 = g0 + 500_000;
        await pool.query("UPDATE promo_campaign SET budget_micro=$2 WHERE id=$1", [SG, budget1]);
        const broke = await signup(`welcome-budget-${run}@gmail.com`);
        check("budget can't fit one more grant ($0.50 left, $1 grant) → refused, balance 0",
          !(await ensureSignupGrant(broke)).granted && (await bal(broke)) === 0);
        await waitPosts(1);
        const body = posts[0] ?? "";
        check("…exactly one Discord POST", posts.length === 1, `${posts.length}`);
        check("…headline leads with the env tag", body.includes(`💸 **${envTag} Welcome credit budget used up**`), body);
        check("…facts line in dollars: granted of budget · people · grant",
          body.includes(`${usd(g0)} of ${usd(budget1)} granted · ${await people()} people · grant $1.00`), body);
        check("…absolute link to the campaign page", body.includes(link), body);
        check("…exactly one 'budget_exhausted' audit row for this budget, actor system", (await markers(budget1)) === 1);
        const det = (await pool.query<{ detail: Record<string, unknown> }>(
          "SELECT detail FROM promo_audit WHERE campaign_id=$1 AND action='budget_exhausted' AND (detail->>'budgetMicro')::bigint=$2", [SG, budget1]
        )).rows[0]?.detail;
        check("…marker detail = { budgetMicro, grantedMicro, amountMicro }",
          det?.budgetMicro === budget1 && det.grantedMicro === g0 && det.amountMicro === 1_000_000, JSON.stringify(det));

        const crowd = await Promise.all(Array.from({ length: 5 }, (_, i) => signup(`welcome-crowd${i}-${run}@gmail.com`)));
        const crowdRes = await Promise.all(crowd.map((u) => ensureSignupGrant(u)));
        await quiet();
        check("5 concurrent refused calls → still one POST, one marker",
          crowdRes.every((r) => !r.granted) && posts.length === 1 && (await markers(budget1)) === 1, `${posts.length}`);

        resetAlertThrottle();
        const again = await signup(`welcome-again-${run}@gmail.com`);
        check("throttle reset, refused again → still no new POST (the DB marker is the guard)",
          !(await ensureSignupGrant(again)).granted && (await quiet(), posts.length === 1), `${posts.length}`);

        // Raise the budget to fit exactly one more grant: it resumes, silently.
        const budget2 = g0 + 1_000_000;
        check("admin raises the budget via updateCampaign", (await updateCampaign(ADMIN, SG, { budgetMicro: budget2 })).ok);
        check("…grants resume", (await ensureSignupGrant(again)).granted && (await bal(again)) === 1_000_000);
        await quiet();
        check("…and a grant posts nothing", posts.length === 1, `${posts.length}`);
        const late = await signup(`welcome-late-${run}@gmail.com`);
        check("new budget exhausted → refused", !(await ensureSignupGrant(late)).granted);
        await waitPosts(2);
        check("…a second POST, naming the new budget",
          posts.length === 2 && (posts[1] ?? "").includes(`${usd(budget2)} of ${usd(budget2)} granted`), posts[1]);
        check("…one marker per budget value", (await markers(budget1)) === 1 && (await markers(budget2)) === 1);

        // Paused is not a budget event — budget fine, AND budget exhausted.
        await pool.query("UPDATE promo_campaign SET budget_micro=NULL WHERE id=$1", [SG]);
        check("admin pauses (budget unlimited)", (await updateCampaign(ADMIN, SG, { status: "paused" })).ok);
        const p1 = await signup(`welcome-p1-${run}@gmail.com`);
        check("paused, budget fine → refused, zero POSTs", !(await ensureSignupGrant(p1)).granted && (await quiet(), posts.length === 2));
        const budget3 = (await granted()) + 500_000;
        await pool.query("UPDATE promo_campaign SET budget_micro=$2 WHERE id=$1", [SG, budget3]);
        check("paused AND over budget → refused, zero POSTs, no marker",
          !(await ensureSignupGrant(p1)).granted && (await quiet(), posts.length === 2) && (await markers(budget3)) === 0);
        check("admin re-activates", (await updateCampaign(ADMIN, SG, { status: "active" })).ok);

        // A broken webhook never breaks the grant path.
        hookMode = "reject";
        const r1u = await signup(`welcome-reject-${run}@gmail.com`);
        let threw = false;
        let res = { granted: true };
        try { res = await ensureSignupGrant(r1u); } catch { threw = true; }
        await waitPosts(3);
        check("webhook POST rejects → { granted: false }, no throw, marker written",
          !threw && !res.granted && posts.length === 3 && (await markers(budget3)) === 1, `${posts.length}`);
        hookMode = "500";
        const budget4 = budget3 + 1;
        await pool.query("UPDATE promo_campaign SET budget_micro=$2 WHERE id=$1", [SG, budget4]);
        threw = false;
        try { res = await ensureSignupGrant(r1u); } catch { threw = true; }
        await waitPosts(4);
        check("webhook returns 500 → { granted: false }, no throw, marker written",
          !threw && !res.granted && posts.length === 4 && (await markers(budget4)) === 1, `${posts.length}`);
        hookMode = "ok";

        // No webhook configured: no POST, no throw, marker still claimed — so
        // configuring the webhook later doesn't fire a stale alert.
        delete process.env.DISCORD_BILLING_WEBHOOK_URL;
        const budget5 = budget4 + 1;
        await pool.query("UPDATE promo_campaign SET budget_micro=$2 WHERE id=$1", [SG, budget5]);
        threw = false;
        try { res = await ensureSignupGrant(r1u); } catch { threw = true; }
        await quiet();
        check("webhook unset → refused, no POST, no throw, marker written",
          !threw && !res.granted && posts.length === 4 && (await markers(budget5)) === 1, `${posts.length}`);
        process.env.DISCORD_BILLING_WEBHOOK_URL = HOOK;
        check("…webhook configured later, refused again → no stale alert",
          !(await ensureSignupGrant(r1u)).granted && (await quiet(), posts.length === 4), `${posts.length}`);
      } finally {
        globalThis.fetch = realFetch;
        if (realHook === undefined) delete process.env.DISCORD_BILLING_WEBHOOK_URL;
        else process.env.DISCORD_BILLING_WEBHOOK_URL = realHook;
        await pool.query("DELETE FROM promo_audit WHERE campaign_id=$1 AND action='budget_exhausted' AND created_at >= $2", [SG, sgStart]);
        await pool.query("UPDATE promo_campaign SET budget_micro = NULL, status='active' WHERE id=$1", [SG]);
      }

      // Config edits: capped like a guessable code; apply to the NEXT grant only.
      const over = await updateCampaign(ADMIN, SG, { config: { amountMicro: 5_000_001, expiresDays: 14 } });
      check("admin edit above $5 → invalid_config", !over.ok && over.error === "invalid_config");
      const noExp = await updateCampaign(ADMIN, SG, { config: { amountMicro: 1_000_000 } });
      check("admin edit without expiresDays → invalid_config", !noExp.ok && noExp.error === "invalid_config");
      check("admin raises the amount to $2", (await updateCampaign(ADMIN, SG, { config: { amountMicro: 2_000_000, expiresDays: 14 } })).ok);
      const next = await signup(`welcome-next-${run}@gmail.com`);
      check("…the next person gets $2.00", (await ensureSignupGrant(next)).granted && (await bal(next)) === 2_000_000);
      check("…a past grant keeps its $1.00", Number((await sgRows(r1))[0]?.amount_micro) === 1_000_000 && (await bal(r1)) === 1_000_000);

      await pool.query("UPDATE promo_campaign SET config = '{}'::jsonb WHERE id=$1", [SG]);
      const tamper = await signup(`welcome-tamper-${run}@gmail.com`);
      check("a stored config that no longer parses → not granted, no throw",
        !(await ensureSignupGrant(tamper)).granted && (await bal(tamper)) === 0);

      // Admins never create a system singleton (the route's zod refuses first).
      for (const kind of ["signup_grant", "studio_first_free"] as const) {
        const made = await createCampaign(ADMIN, { name: `nope ${kind}`, kind, config: {} });
        check(`createCampaign refuses system kind ${kind}`, !made.ok && made.error === "wrong_kind");
      }
    } finally {
      await wipeTestFootprint(pool, { ids: sgIds });
      await pool.query("DELETE FROM promo_audit WHERE campaign_id=$1 AND actor=$2", [SG, ADMIN]);
      if (snap) {
        await pool.query(
          `UPDATE promo_campaign SET status=$2, config=$3::jsonb, budget_micro=$4, granted_micro=$5, starts_at=$6, ends_at=$7 WHERE id=$1`,
          [SG, snap.status, JSON.stringify(snap.config), snap.budget_micro, snap.granted_micro, snap.starts_at, snap.ends_at]
        );
      } else {
        await pool.query("DELETE FROM promo_campaign WHERE id=$1", [SG]);
      }
    }

    // ── Balance invariant for every touched user ─────────────────────────────
    console.log("\nLedger invariant");
    for (const u of ALL_USERS) {
      const v = await verifyBalanceInvariant(u);
      check(`balance == SUM(ledger) for ${u}`, v.ok, `cached=${v.cached} summed=${v.summed}`);
    }
  } finally {
    await cleanup();
    await pool.end().catch(() => {});
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail === 0 ? 0 : 1;
}

void main();
