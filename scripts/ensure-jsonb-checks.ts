// Retrofit the DB-level JSONB CHECK constraints onto existing tables (validation
// plan Z5). Idempotent — safe to run on every deploy. Fresh tables already carry
// the same CHECK inline in their CREATE TABLE, so this only adds the ones that
// predate the constraints.
//
//   npm run db:jsonb-checks

import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  ⊘ DATABASE_URL not set / .env.local not found");
    return;
  }
  const { ensureJsonbConstraints, JSONB_CHECKS } = await import("../src/lib/db/jsonb-checks.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  await ensureJsonbConstraints();
  const { rows } = await pgPool.query<{ conname: string }>(
    `SELECT conname FROM pg_constraint WHERE conname = ANY($1) ORDER BY conname`,
    [JSONB_CHECKS.map((c) => c.constraint)]
  );
  console.log(`JSONB CHECK constraints present (${rows.length}/${JSONB_CHECKS.length}):`);
  for (const r of rows) console.log(`  ✓ ${r.conname}`);
  await pgPool.end().catch(() => {});
}

void main();
