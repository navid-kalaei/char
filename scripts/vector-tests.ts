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
process.env.CHAR_NATIVE_VECTORS = "1";
if (!process.env.DATABASE_URL) {
  try {
    const m = readFileSync(".env.local", "utf8").match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1].trim().replace(/^["']|["']$/g, "");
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
  const { nativeInsert, nativeQuery, nativePurge } = await import("../src/lib/vector-store.ts");
  const { stableHash } = await import("../src/lib/vector-memory.ts");

  console.log("loading embedder (first run downloads ~23MB)…");
  await nativePurge(USER, COLL).catch(() => {});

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
  const { pgPool } = await import("../src/lib/auth/db.ts");
  await pgPool.end().catch(() => {});
  if (fail > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error("\nintegration test error (is the pgvector Postgres up?):\n", err?.message ?? err);
  process.exit(1);
});
