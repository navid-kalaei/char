// Integration test for the Phase 3 native vector memory (pgvector + local
// embedder). Unlike the other suites this is NOT pure-unit: it needs the
// pgvector-enabled Postgres up (DATABASE_URL) and downloads the embedding model
// (~23MB) on first run. Run it after swapping the Postgres image to
// pgvector/pgvector and `docker compose up -d postgres`:
//
//   npm run test:vectors
//
// Proves the real path: embed → store → cosine recall ranks the relevant
// message first → purge clears the collection. Uses a throwaway collection and
// cleans up on the way out.

// pgPool (lib/auth/db) reads process.env.DATABASE_URL AT IMPORT — load it from
// .env.local BEFORE importing the store (hence the dynamic import in main()).
import { readFileSync } from "fs";
if (!process.env.DATABASE_URL) {
  try {
    const m = readFileSync(".env.local", "utf8").match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1]?.trim().replace(/^["']|["']$/g, "");
  } catch {
    /* no .env.local */
  }
}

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

const USER = "vector-test-user";
const COLL = "vector-test-collection";

const MESSAGES = [
  "The ancient dragon Vyrmael guards the treasure beneath the northern keep.",
  "We spent the afternoon eating pasta and gelato in a little square in Rome.",
  "Her name is Seraphina and she works as a librarian in the old quarter.",
  "The codeword for the safehouse is 'marigold', do not forget it.",
];

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  // Dynamic import AFTER env is set so pgPool picks up DATABASE_URL.
  const { nativeInsert, nativeQuery, nativePurge } = await import("../src/lib/memory/vector-store.ts");
  const { stableHash } = await import("../src/lib/memory/vector-memory.ts");

  console.log("loading embedder (first run downloads ~23MB)…");
  await nativePurge(USER, COLL).catch(() => {});
  // nativeInsert writes only for a chat that EXISTS and is not private (the
  // make-private race guard), so the collection needs its chat row.
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const CARD = "vector-test-card";
  const LINEAGE = "vector-test-lineage";
  const at = Date.now();
  // chat → lineage → card are FK-chained, so the fixture is all three (and is
  // removed in reverse order below).
  const dropChat = async () => {
    await pgPool.query(`DELETE FROM chat WHERE id = $1 AND user_id = $2`, [COLL, USER]).catch(() => {});
    await pgPool.query(`DELETE FROM character_lineage WHERE id = $1 AND user_id = $2`, [LINEAGE, USER]).catch(() => {});
    await pgPool.query(`DELETE FROM character_card WHERE card_id = $1`, [CARD]).catch(() => {});
  };
  await dropChat();
  await pgPool.query(`INSERT INTO character_card (card_id, card, created_at) VALUES ($1, '{}'::jsonb, $2)`, [CARD, at]);
  await pgPool.query(
    `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, added_at) VALUES ($1, $1, $2, $3, 'created', $4)`,
    [LINEAGE, USER, CARD, at],
  );
  await pgPool.query(
    `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, created_at, updated_at) VALUES ($1, $1, $2, $3, $4, $5, $5)`,
    [COLL, USER, CARD, LINEAGE, at],
  );

  // --- the guard itself: no chat row → nothing is written -------------------
  await nativeInsert(USER, "vector-test-no-such-chat", [{ hash: 1, text: "orphan text", index: 0 }]);
  const orphan = await nativeQuery(USER, "vector-test-no-such-chat", "orphan text", 4, 0);
  check("insert: a collection with NO chat row writes nothing (the hard-delete race guard)", orphan.length === 0, `got ${orphan.length}`);

  // --- insert ---------------------------------------------------------------
  const ok = await nativeInsert(
    USER,
    COLL,
    MESSAGES.map((text, index) => ({ hash: stableHash(text), text, index }))
  );
  check("insert: returns true", ok === true);

  // --- recall ranks the topically-relevant message first --------------------
  const dragon = await nativeQuery(USER, COLL, "what is the dragon protecting?", 4, 0);
  check("recall: dragon query → dragon message ranks #1", dragon[0]?.index === 0, JSON.stringify(dragon[0]));

  const trip = await nativeQuery(USER, COLL, "where did we travel on holiday?", 4, 0);
  check("recall: travel query → Rome message ranks #1", trip[0]?.index === 1, JSON.stringify(trip[0]));

  const codeword = await nativeQuery(USER, COLL, "what was the secret password?", 4, 0);
  check("recall: password query → codeword message ranks #1", codeword[0]?.index === 3, JSON.stringify(codeword[0]));

  // --- topK + threshold -----------------------------------------------------
  const top2 = await nativeQuery(USER, COLL, "dragon", 2, 0);
  check("recall: topK caps result count", top2.length <= 2);
  const strict = await nativeQuery(USER, COLL, "completely unrelated quantum physics lecture", 4, 0.95);
  check("recall: high threshold filters out weak matches", strict.length === 0, `got ${strict.length}`);

  // --- idempotent insert (same hashes) → no duplicates ----------------------
  await nativeInsert(USER, COLL, MESSAGES.map((text, index) => ({ hash: stableHash(text), text, index })));
  const afterReinsert = await nativeQuery(USER, COLL, "dragon", 10, 0);
  check("insert: idempotent (no dupes on re-insert)", afterReinsert.length === MESSAGES.length, `got ${afterReinsert.length}`);

  // --- purge ----------------------------------------------------------------
  await nativePurge(USER, COLL);
  const afterPurge = await nativeQuery(USER, COLL, "dragon", 4, 0);
  check("purge: collection empty after purge", afterPurge.length === 0);

  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  // Best-effort cleanup + close the pool so the process exits.
  await nativePurge(USER, COLL).catch(() => {});
  await dropChat();
  await pgPool.end().catch(() => {});
  if (fail > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error("\nintegration test error (is the pgvector Postgres up?):\n", err?.message ?? err);
  process.exit(1);
});
