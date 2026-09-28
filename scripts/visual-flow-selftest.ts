// Exercises scripts/lib/visual-flow.ts for real, on the visual server + char_visual:
//   • createFlowUser("selftest", onboarded) → a gated page renders (no /onboarding bounce);
//   • fundUser $5 through EACH rail → two wallet_ledger credits of exactly $5,
//     balance $10 (the stripe rail only when an sk_test_ key + the CLI exist;
//     it SKIPS loudly otherwise, which fails the "both rails" bar by design);
//   • createFlowUser("selftestb", not onboarded) → bounced to /onboarding;
//   • fundUser refuses a persistent fixture and a bad tag;
//   • deleteFlowUser leaves no user row.
// Stripe test mode only: $5 moves per run. Then run `npm run test:db-residue`.
//
//   npm run test:visual-flow

import assert from "node:assert/strict";
import pg from "pg";

import { createFlowUser, defaultFundRail, deleteFlowUser, flowIdentity, fundUser, visualStripeWebhookSecret } from "./lib/visual-flow.ts";
import { ensureVisualDatabase, startVisualServer } from "./lib/visual-server.ts";

const USD = 5;
const MICRO = 5_000_000;
let n = 0;
const ok = (name: string): void => {
  n++;
  console.log(`  ✓ ${name}`);
};

const dbUrl = await ensureVisualDatabase();
const stripeRail = defaultFundRail() === "stripe";
const server = await startVisualServer({ stripeWebhookSecret: visualStripeWebhookSecret() });
const pool = new pg.Pool({ connectionString: dbUrl, max: 2 });
const TAGS = ["selftest", "selftestb"];

try {
  const u = await createFlowUser("selftest", { onboarded: true, base: server.base });
  assert.equal(u.email, "visual-flow-selftest@local.dev");
  assert.equal(u.handle, "visualflowselftest");
  assert.equal(u.name, "Flow Selftest");
  const chats = await u.fetch("/chats");
  assert.equal(chats.status, 200, `onboarded /chats → ${chats.status} ${chats.headers.get("location")}`);
  ok("onboarded flow user renders a gated page");

  // Recreate: the previous copy is deleted first, so the id changes.
  const again = await createFlowUser("selftest", { onboarded: true, base: server.base });
  assert.notEqual(again.userId, u.userId);
  ok("createFlowUser replaces the previous copy");

  if (stripeRail) {
    const s = await fundUser(again.userId, USD, { rail: "stripe", base: server.base });
    assert.equal(s.amountMicro, MICRO);
    ok("stripe rail: webhook credit landed");
  } else {
    console.log("  ⊘ SKIP stripe rail — no sk_test_ key or no stripe CLI");
  }
  const d = await fundUser(again.userId, USD, { rail: "direct", base: server.base });
  assert.equal(d.amountMicro, MICRO);
  ok("direct rail: credit() landed");

  const credits = await pool.query<{ amount_micro: string; meta: { rail?: string } | null }>(
    `SELECT amount_micro, meta FROM wallet_ledger WHERE user_id = $1 AND source = 'stripe' AND kind = 'credit'`,
    [again.userId],
  );
  assert.equal(credits.rowCount, stripeRail ? 2 : 1);
  assert.ok(credits.rows.every((r) => Number(r.amount_micro) === MICRO), "every credit is exactly $5");
  const bal = (await (await again.fetch("/api/billing/balance")).json()) as { availableUsd: number };
  assert.equal(Math.round(bal.availableUsd * 100), (stripeRail ? 2 : 1) * USD * 100);
  ok(`${credits.rowCount} ledger credits of $5, balance $${bal.availableUsd.toFixed(2)}`);

  const b = await createFlowUser("selftestb", { onboarded: false, base: server.base });
  assert.equal(b.handle, null);
  const gated = await b.fetch("/chats");
  assert.ok(gated.status >= 300 && gated.status < 400 && gated.headers.get("location")?.includes("/onboarding"));
  ok("not-onboarded flow user is bounced to /onboarding");

  const fixture = await pool.query<{ id: string }>(`SELECT id FROM "user" WHERE email = 'visual-rich@local.dev'`);
  const fixtureId = fixture.rows[0]?.id ?? "no-such-user";
  await assert.rejects(fundUser(fixtureId, USD, { rail: "direct" }), /only visual-flow-\* users/);
  ok("fundUser refuses a persistent fixture");
  assert.throws(() => flowIdentity("Bad_Tag"), /tag must match/);
  ok("a bad tag is refused");
} finally {
  for (const tag of TAGS) await deleteFlowUser(tag);
  await server.stop();
}

const left = await pool.query(`SELECT 1 FROM "user" WHERE email LIKE 'visual-flow-selftest%'`);
await pool.end();
assert.equal(left.rowCount, 0);
ok("deleteFlowUser left no user row");
console.log(`\n=== ${n} passed ===`);
// The direct rail imported the app's wallet module, whose pool keeps the loop alive.
process.exit(0);
