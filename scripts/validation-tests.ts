// Proves the zod validation layer's guarantees (docs/architecture/zod-validation.md):
//  - doc-store writes validate + THROW on malformed; reads of a malformed row
//    fail safe to null.
//  - character_card validates (throws on non-object) but PASSES THROUGH unknown
//    / extension fields (lossless round-trip).
//  - telemetry (analytics props) is LENIENT — recordEvent never throws.
//  - the DB-level CHECK constraint rejects a structurally-wrong JSONB write.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/validation-tests.ts

import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();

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
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { z } = await import("zod");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { writeDoc, readDoc } = await import("../src/lib/db/doc-store.ts");
  const cstore = await import("../src/lib/characters/character-store.ts");
  const { recordEvent } = await import("../src/lib/analytics/analytics-events.ts");

  console.log("\nValidation — doc-store schema");
  const S = z.object({ n: z.number() });
  const TABLE = "validation_test_doc";
  // ensureDocTable no longer self-creates (tables are owned by migrations now).
  // This is a throwaway scratch table for the test, so create it here with the
  // exact doc-table shape + named CHECK the doc-store assumes (dropped below).
  await pgPool.query(
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
       id         TEXT   PRIMARY KEY,
       data       JSONB  NOT NULL CONSTRAINT ${TABLE}_data_obj CHECK (jsonb_typeof(data) = 'object'),
       updated_at BIGINT NOT NULL
     )`
  );
  await writeDoc(TABLE, "ok", { n: 1 }, S);
  check("valid write + read round-trips", (await readDoc(TABLE, "ok", S))?.n === 1);

  let threw = false;
  try {
    await writeDoc(TABLE, "bad", { n: "not-a-number" } as unknown as { n: number }, S);
  } catch {
    threw = true;
  }
  check("malformed write throws (consistency guard)", threw);

  // A structurally-valid object (passes the DB CHECK) but wrong per-schema:
  // reading it back with the schema fails safe to null.
  await pgPool.query(
    `INSERT INTO ${TABLE} (id, data, updated_at) VALUES ('legacy', '{"n":"bad"}'::jsonb, 0)
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`
  );
  check("malformed stored row reads as null (fail-safe)", (await readDoc(TABLE, "legacy", S)) === null);

  console.log("\nValidation — DB CHECK backstop");
  let ckThrew = false;
  try {
    await pgPool.query(`INSERT INTO ${TABLE} (id, data, updated_at) VALUES ('scalar', '"a-string"'::jsonb, 0)`);
  } catch {
    ckThrew = true;
  }
  check("DB CHECK rejects a non-object data write", ckThrew);
  await pgPool.query(`DROP TABLE IF EXISTS ${TABLE}`);

  console.log("\nValidation — character card (passthrough + reject non-object)");
  const card = {
    name: "ValTest",
    description: "d",
    extensions: { vendor: { x: 1 } }, // unknown to the schema — must survive
    weird_custom_field: "keep me",
  };
  const cardId = await cstore.putCard(card, null, 1);
  const got = await cstore.getCard(cardId);
  check("card known field kept", got?.card.name === "ValTest");
  check(
    "card extension + unknown fields round-trip (passthrough)",
    JSON.stringify(got?.card.extensions) === JSON.stringify({ vendor: { x: 1 } }) &&
      got?.card.weird_custom_field === "keep me"
  );
  let cardThrew = false;
  try {
    await cstore.putCard("not-an-object" as unknown as Record<string, unknown>, null, 1);
  } catch {
    cardThrew = true;
  }
  check("non-object card throws", cardThrew);
  await pgPool.query(`DELETE FROM character_card WHERE card_id = $1`, [cardId]);

  console.log("\nValidation — telemetry is lenient (never throws)");
  let evThrew = false;
  try {
    // character_id should be a string; pass a number — must NOT throw, just log + store.
    await recordEvent({ userId: "val-test-user", name: "character_opened", props: { character_id: 123 } as unknown as Record<string, unknown> });
  } catch {
    evThrew = true;
  }
  check("recordEvent never throws on bad props", !evThrew);
  await pgPool.query(`DELETE FROM analytics_event WHERE user_id = $1`, ["val-test-user"]);

  await pgPool.end().catch(() => {});
  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
