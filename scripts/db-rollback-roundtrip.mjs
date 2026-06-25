// Deterministic rollback round-trip check for CI: proves the down migrations +
// db:rollback + re-apply cycle keeps the migration tracking consistent. It rolls
// the latest migration back and re-applies it, asserting the tracked count goes
// N → N-1 (with 1 pending) → N. DESTRUCTIVE on the latest migration's schema, so
// it is gated behind ALLOW_ROLLBACK_TEST=1 and refuses in production — only run
// it against a throwaway/CI database.
//
//   ALLOW_ROLLBACK_TEST=1 npm run test:rollback

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import pg from "pg";

function loadEnv() {
  if (process.env.DATABASE_URL) return;
  for (const f of [".env.local", ".env"]) {
    try {
      const m = readFileSync(f, "utf8").match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
      if (m) { process.env.DATABASE_URL = m[1].trim().replace(/^["']|["']$/g, ""); return; }
    } catch { /* next */ }
  }
}

const tracked = async (pool) => {
  const { rows } = await pool.query("SELECT count(*)::int n FROM drizzle.__drizzle_migrations");
  return rows[0].n;
};
const run = (cmd, args, extraEnv = {}) =>
  spawnSync(cmd, args, { stdio: "inherit", env: { ...process.env, ...extraEnv } }).status ?? 1;

let failed = 0;
const assert = (name, cond) => {
  console.log(`  ${cond ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✗\x1b[0m"} ${name}`);
  if (!cond) failed++;
};

async function main() {
  loadEnv();
  if (!process.env.DATABASE_URL) { console.error("DATABASE_URL not set"); process.exit(2); }
  if (process.env.ALLOW_ROLLBACK_TEST !== "1") {
    console.error("Refusing: set ALLOW_ROLLBACK_TEST=1 (destructive — throwaway/CI DB only).");
    process.exit(2);
  }
  if (process.env.NODE_ENV === "production") { console.error("Refusing in production."); process.exit(2); }

  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const before = await tracked(pool);
    console.log(`\nrollback round-trip (tracked migrations: ${before})`);
    if (before < 1) { console.error("Nothing applied to roll back."); process.exit(2); }

    if (run("node", ["scripts/db-rollback.mjs", "--yes"]) !== 0) { console.error("rollback failed"); process.exit(1); }
    const afterRollback = await tracked(pool);
    assert(`tracked count dropped by 1 (${before} → ${afterRollback})`, afterRollback === before - 1);

    // status must report exactly 1 pending now (exit code 1)
    const statusCode = run("node", ["scripts/db-migrate-status.mjs"]);
    assert("db:migrate:status reports pending (exit 1)", statusCode === 1);

    if (run("npm", ["run", "db:migrate"]) !== 0) { console.error("re-migrate failed"); process.exit(1); }
    const afterReapply = await tracked(pool);
    assert(`re-apply restored the count (${afterReapply} === ${before})`, afterReapply === before);

    const finalStatus = run("node", ["scripts/db-migrate-status.mjs"]);
    assert("db:migrate:status clean after re-apply (exit 0)", finalStatus === 0);

    console.log(`\n${failed === 0 ? "round-trip OK" : `${failed} assertion(s) failed`}\n`);
  } finally {
    await pool.end();
  }
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(2); });
