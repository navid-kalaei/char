#!/usr/bin/env node
// Test-residue guard (docs/operations/test-db-hygiene.md).
//
// Fails when the database holds rows referencing a user that is neither alive
// nor product-deleted. The discriminator: a real deletion always leaves a
// `deleted_account_audit` tombstone, and every retained-after-deletion row
// (billing records, tombstoned comments, published content, audit logs) is
// retention *policy* for a tombstoned user. A user id with rows but no user
// row AND no tombstone can only come from a raw-SQL delete — i.e. a test
// suite whose cleanup missed a table. That is exactly the leak class that put
// a phantom "8 new comments" notification in the admin's inbox.
//
// Column discovery is DYNAMIC (information_schema, any column ending in a
// user-id spelling), so a new table with a user column is guarded the day its
// migration lands — no list to maintain here. The cleanup side's list lives in
// scripts/lib/test-cleanup.mjs.
//
// Usage: node scripts/db-residue-tests.mjs             (exit 1 on residue)
//        node scripts/db-residue-tests.mjs --sweep     (DELETE the residue, then re-check)
//
// --sweep exists for the one-time cleanup of a database with historical
// residue (the dev DB had ~1,800 rows; the nightly runner's DB will have its
// own). It deletes ONLY rows matching the residue predicate above — nothing
// belonging to an alive or product-tombstoned user is ever touched.

import { readFileSync } from "node:fs";
import pg from "pg";

if (!process.env.DATABASE_URL) {
  try {
    const m = readFileSync(".env.local", "utf8").match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1].trim().replace(/^["']|["']$/g, "");
  } catch {
    /* no .env.local */
  }
}
if (!process.env.DATABASE_URL) {
  console.log("⊘ SKIP — DATABASE_URL not set");
  process.exit(0);
}

const SWEEP = process.argv.includes("--sweep");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });

// Auth-plugin tables cascade off `user` and cannot orphan; `verification` is
// token-keyed (no user column) and expiry-managed by Better Auth.
// provider_snapshot mirrors PROVIDER-side records: its user_id comes from
// charge metadata stamped years-to-days ago, so it legitimately references
// users that predate the residue discipline (old test-mode history re-pulled by
// the daily export). Real deletions are tombstoned (scrubbed by erasure + the
// retention re-scrub); suite-created rows still ride wipeTestFootprint.
const SKIP_TABLES = new Set(["account", "session", "twoFactor", "rateLimit", "provider_snapshot"]);

const findings = [];

// `NOT LIKE '%:%'` — some subject columns legitimately hold SYNTHETIC actors
// that reference no user by design: `ip:<hash>` in chat_rate_hit.user_id
// (logged-out rate limiting) and `system:prompt-sync` in
// llm_prompt_audit.actor_user_id (the boot seed-sync's own audit trail, written
// whenever a code-authored template changes). A real user id never contains a
// colon, so keying the exclusion on the colon covers both — and the next
// synthetic actor — instead of listing prefixes that drift.
const RESIDUE_PREDICATE = (col) => `
  x."${col}" IS NOT NULL
  AND x."${col}" NOT LIKE '%:%'
  AND NOT EXISTS (SELECT 1 FROM "user" u WHERE u.id = x."${col}")
  AND NOT EXISTS (SELECT 1 FROM deleted_account_audit d WHERE d.id = x."${col}")`;

try {
  const { rows: cols } = await pool.query(`
    SELECT table_name AS t, column_name AS c
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND (column_name ~ '(^|_)(user_id|userid)$' OR column_name = 'userId'
            OR column_name ~ '_user_id$')
     ORDER BY table_name, column_name
  `);

  const scanTargets = cols.filter(({ t }) => !SKIP_TABLES.has(t) && t !== "user");

  if (SWEEP) {
    // Dependents of character_lineage first (no user column of their own), so
    // the lineage delete below can't hit an FK violation.
    for (const child of ["character_lineage_history", "character_remix"]) {
      await pool.query(`
        DELETE FROM ${child} WHERE lineage_id IN
          (SELECT x.id FROM character_lineage x WHERE ${RESIDUE_PREDICATE("user_id")})`);
    }
    // Up to 3 passes so remaining FK orderings resolve themselves.
    for (let pass = 0; pass < 3; pass++) {
      let failed = 0;
      for (const { t, c } of scanTargets) {
        try {
          const r = await pool.query(
            `DELETE FROM "${t}" x WHERE ${RESIDUE_PREDICATE(c)}`,
          );
          if (r.rowCount > 0) console.log(`  swept ${t}.${c}: ${r.rowCount} row(s)`);
        } catch {
          failed++;
        }
      }
      if (failed === 0) break;
    }
    await pool.query(`
      DELETE FROM notification n WHERE n.kind = 'commented' AND NOT EXISTS (
        SELECT 1 FROM comment c
         WHERE c.target_kind = n.target_kind AND c.target_id = n.target_id)`);
  }

  for (const { t, c } of scanTargets) {
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n, count(DISTINCT x."${c}")::int AS users
         FROM "${t}" x WHERE ${RESIDUE_PREDICATE(c)}`,
    );
    const row = rows[0];
    if (row && row.n > 0) findings.push({ where: `${t}.${c}`, rows: row.n, users: row.users });
  }

  // The phantom-notification shape: a `commented` notification whose target no
  // longer has a single comment row. The app NEVER hard-deletes comments (they
  // tombstone), so zero rows — not even removed ones — means the comments were
  // raw-SQL deleted out from under the notification.
  const { rows: phantom } = await pool.query(`
    SELECT count(*)::int AS n FROM notification n
     WHERE n.kind = 'commented'
       AND NOT EXISTS (
         SELECT 1 FROM comment c
          WHERE c.target_kind = n.target_kind AND c.target_id = n.target_id)
  `);
  const ph = phantom[0];
  if (ph && ph.n > 0) {
    findings.push({ where: "notification (commented, comments gone)", rows: ph.n, users: null });
  }
} finally {
  await pool.end().catch(() => {});
}

if (findings.length === 0) {
  console.log("✓ no test residue — every user reference is alive or product-tombstoned");
  process.exit(0);
}

console.error("✗ test residue found (rows referencing users that never died through the product):\n");
for (const f of findings) {
  console.error(
    `  ${f.where.padEnd(44)} ${String(f.rows).padStart(6)} row(s)` +
      (f.users === null ? "" : ` across ${f.users} vanished user(s)`),
  );
}
console.error(
  "\n  A test suite's cleanup missed these. Fix its cleanup (scripts/lib/test-cleanup.mjs is",
  "\n  the shared sweep) — see docs/operations/test-db-hygiene.md.",
);
process.exit(1);
