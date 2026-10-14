import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PROMO_SOURCE,
  PROMO_FUNDED_KEY,
  costMicroSql,
  marginMicroSql,
  pricedDebitPredicateSql,
  promoFundedMicroSql,
  promoGrantedMicroSql,
  promoReversedMicroSql,
  revenueMicroSql,
  topupsMicroSql,
} from "@/lib/billing/margin-sql";

// These tests pin the fragility-guard-3 property, not just today's text: the
// revenue leg and the cost leg of every money aggregate in wallet-analytics.ts
// must sum over the IDENTICAL row subset, and that subset must be defined in ONE
// place. The regression they guard is real — the topModels/topCharacters
// breakdown used to sum revenue over ALL debits and cost over only the rows
// carrying meta.baseCostMicro, making per-model margin a subtraction across two
// different sets of rows.

const PRICED_DEBIT = "kind = 'debit' AND meta ? 'baseCostMicro'";

describe("fragment text (unaliased and joined forms)", () => {
  it("emits the priced-debit predicate at both aliases", () => {
    expect(pricedDebitPredicateSql()).toBe(PRICED_DEBIT);
    expect(pricedDebitPredicateSql("")).toBe(PRICED_DEBIT);
    expect(pricedDebitPredicateSql("l.")).toBe(
      "l.kind = 'debit' AND l.meta ? 'baseCostMicro'"
    );
  });

  it("emits revenue as the negated debit sum over the priced subset", () => {
    expect(revenueMicroSql()).toBe(
      `COALESCE(-SUM(amount_micro) FILTER (WHERE ${PRICED_DEBIT}), 0)`
    );
    expect(revenueMicroSql("l.")).toBe(
      "COALESCE(-SUM(l.amount_micro) FILTER (WHERE l.kind = 'debit' AND l.meta ? 'baseCostMicro'), 0)"
    );
  });

  it("emits cost as the recorded COGS sum over the priced subset", () => {
    expect(costMicroSql()).toBe(
      `COALESCE( SUM((meta->>'baseCostMicro')::bigint) FILTER (WHERE ${PRICED_DEBIT}), 0)`
    );
    expect(costMicroSql("l.")).toBe(
      "COALESCE( SUM((l.meta->>'baseCostMicro')::bigint) FILTER (WHERE l.kind = 'debit' AND l.meta ? 'baseCostMicro'), 0)"
    );
  });

  it("emits promo-funded as the stamped share over the priced subset", () => {
    expect(PROMO_FUNDED_KEY).toBe("promoFundedMicro"); // the wire key older rows carry
    expect(promoFundedMicroSql()).toBe(
      `COALESCE( SUM((meta->>'promoFundedMicro')::bigint) FILTER (WHERE ${PRICED_DEBIT}), 0)`
    );
  });

  it("emits margin as CASH margin: revenue − promo-funded − cost, from the same fragments", () => {
    expect(marginMicroSql()).toBe(`${revenueMicroSql()} - ${promoFundedMicroSql()} - ${costMicroSql()}`);
    expect(marginMicroSql("l.")).toBe(
      `${revenueMicroSql("l.")} - ${promoFundedMicroSql("l.")} - ${costMicroSql("l.")}`
    );
  });

  it("emits top-ups as the positive sum over the registry's provider sources", () => {
    expect(topupsMicroSql()).toBe(
      "COALESCE( SUM(amount_micro) FILTER (WHERE amount_micro > 0 AND source IN ('stripe','nowpayments')), 0)"
    );
    expect(topupsMicroSql("l.")).toBe(
      "COALESCE( SUM(l.amount_micro) FILTER (WHERE l.amount_micro > 0 AND l.source IN ('stripe','nowpayments')), 0)"
    );
  });

  it("emits promo granted/reversed as sign-split sums over the promo source", () => {
    expect(promoGrantedMicroSql()).toBe(
      "COALESCE( SUM(amount_micro) FILTER (WHERE amount_micro > 0 AND source = 'promo'), 0)"
    );
    expect(promoReversedMicroSql("l.")).toBe(
      "COALESCE(-SUM(l.amount_micro) FILTER (WHERE l.amount_micro < 0 AND l.source = 'promo'), 0)"
    );
  });

  it("keeps the promo source out of the provider registry (giveaways ≠ real money in)", () => {
    // If PROMO_SOURCE ever lands in PAYMENT_PROVIDER_IDS, promo grants inflate
    // topupsMicroSql "real money in" AND share a provider's (source, ref_id)
    // idempotency namespace — either alone is a money bug.
    expect(topupsMicroSql()).not.toContain(`'${PROMO_SOURCE}'`);
  });
});

describe("the subset invariant (the bug this module fixes)", () => {
  // Pull the FILTER clause out of each leg and compare. If a future edit narrows
  // (or drops) one leg's filter, margin starts subtracting cost-over-priced-rows
  // from revenue-over-some-other-rows — exactly the drift that shipped in the
  // breakdown query — and this fails.
  const filterOf = (fragment: string): string => {
    const m = /FILTER \(WHERE (.+?)\), 0\)$/.exec(fragment);
    if (!m?.[1]) throw new Error(`no FILTER clause in: ${fragment}`);
    return m[1];
  };

  // promo-funded is the third leg of cash margin: subtracting it over a different
  // subset than revenue would make cash revenue negative or overstated.
  it("filters revenue, promo-funded and cost on an IDENTICAL predicate (unaliased)", () => {
    expect(filterOf(revenueMicroSql())).toBe(filterOf(costMicroSql()));
    expect(filterOf(promoFundedMicroSql())).toBe(filterOf(revenueMicroSql()));
    expect(filterOf(revenueMicroSql())).toBe(pricedDebitPredicateSql());
  });

  it("filters revenue, promo-funded and cost on an IDENTICAL predicate (aliased)", () => {
    expect(filterOf(revenueMicroSql("l."))).toBe(filterOf(costMicroSql("l.")));
    expect(filterOf(promoFundedMicroSql("l."))).toBe(filterOf(revenueMicroSql("l.")));
    expect(filterOf(revenueMicroSql("l."))).toBe(pricedDebitPredicateSql("l."));
  });

  it("requires every leg to be an inference debit AND to carry a recorded base cost", () => {
    for (const leg of [revenueMicroSql(), costMicroSql(), promoFundedMicroSql()]) {
      expect(filterOf(leg)).toContain("kind = 'debit'");
      expect(filterOf(leg)).toContain("meta ? 'baseCostMicro'");
    }
  });
});

describe("single-source drift guard", () => {
  // Fragility guard 3: import, never copy. The four money aggregates in
  // wallet-analytics.ts (per-user leaderboard, platform totals, daily series,
  // top-models/top-characters) must splice these fragments, not re-type the
  // arithmetic — a hand-written copy is how the legs drifted apart last time.
  // Read from the repo root (vitest's cwd) — under the jsdom environment
  // import.meta.url is an http: URL, so it can't locate the file.
  const analyticsSrc = readFileSync(
    resolve(process.cwd(), "src/lib/billing/wallet-analytics.ts"),
    "utf8"
  );

  it("leaves no hand-written baseCostMicro / promoFundedMicro arithmetic in wallet-analytics.ts", () => {
    expect(analyticsSrc).not.toContain("meta->>'baseCostMicro')::bigint");
    expect(analyticsSrc).not.toContain("promoFundedMicro'");
  });

  it("never hand-subtracts margin in TS — every margin comes from marginMicroSql", () => {
    // The platform totals and breakdowns used to compute `revenue − cost` in
    // TS from two selected legs; with a third (promo-funded) leg that copy is
    // exactly where cash margin would silently drift back to blended.
    expect(analyticsSrc).not.toMatch(/revenue\w*\s*-\s*\w*cost/i);
  });

  it("leaves no hand-written top-up source list in wallet-analytics.ts", () => {
    // The provider IN-list derives from the payment-provider registry via
    // topupsMicroSql. A re-typed `source IN ('stripe', …)` literal is exactly the
    // parallel list fragility guard 5 bans — it silently misses the next rail
    // (and 'paypal', which was never integrated, sat in it for months).
    expect(analyticsSrc).not.toMatch(/source IN \(/);
    expect(analyticsSrc).not.toContain("'paypal'");
  });

  it("sources every money aggregate from margin-sql.ts", () => {
    expect(analyticsSrc).toContain('from "@/lib/billing/margin-sql"');
    // 4 × marginMicroSql (per-user leaderboard, platform totals, daily series,
    //   breakdowns)
    // + promoFundedMicroSql + costMicroSql (platform totals)
    // + revenueMicroSql + costMicroSql (breakdowns)
    // + 4 × topupsMicroSql (leaderboard select + its ORDER BY, platform totals,
    //   daily series)
    // + 3 × promo fragments (leaderboard promo, platform granted + reversed).
    const spliced = analyticsSrc.match(
      /sql\.raw\((?:marginMicroSql|revenueMicroSql|costMicroSql|promoFundedMicroSql|topupsMicroSql|promoGrantedMicroSql|promoReversedMicroSql)\(/g
    );
    expect(spliced?.length).toBe(15);
  });

  it("leaves no hand-written promo source literal in wallet-analytics.ts", () => {
    // The one allowed 'promo'-adjacent text is the promo_redemption outstanding
    // query (its own table, no ledger source literal).
    expect(analyticsSrc).not.toMatch(/source\s*=\s*'promo'/);
  });
});
