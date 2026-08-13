// Auth-table drift guard. The `user`/`session` tables are Better-Auth-owned and
// excluded from drizzle-kit's diff; the Drizzle definitions in src/db/schema/auth.ts
// are hand-maintained TYPE MIRRORS. If Better Auth's real schema ever drifts from
// the mirror (a renamed/removed column, an incompatible type), the query-builder
// reads compile fine but break at RUNTIME — tsc can't catch it. This test closes
// that gap: it derives the expected columns straight from the mirror (so it can't
// fall out of sync with it) and asserts each exists in the live DB with a
// compatible type. Run after `db:setup` / against any DB the app will talk to.
//
//   npm run test:schema-drift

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

// Compare by SQL type FAMILY. We use the column's getSQLType() (the Postgres-side
// type, e.g. "timestamp with time zone", "bigint") — NOT .dataType, which is the
// JS-side type ("string" even for a timestamp in mode:"string").
function family(sqlType: string): string {
  const t = sqlType.toLowerCase();
  if (/json/.test(t)) return "json";
  if (/bool/.test(t)) return "bool";
  if (/timestamp|date|\btime\b/.test(t)) return "datetime";
  if (/int|numeric|double|real|decimal|serial/.test(t)) return "number";
  if (/char|text|uuid|citext|name/.test(t)) return "text";
  return t;
}
function compatible(mirrorSqlType: string, dbType: string): boolean {
  return family(mirrorSqlType) === family(dbType);
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  // Dynamic import AFTER env is set (pgPool reads DATABASE_URL at import).
  const { getTableColumns, getTableName } = await import("drizzle-orm");
  const { user, session } = await import("../src/db/schema/auth.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  for (const table of [user, session]) {
    const name = getTableName(table);
    console.log(`\n"${name}" — mirror columns must exist in the live DB`);
    const cols = getTableColumns(table);
    const { rows } = await pgPool.query<{ column_name: string; data_type: string }>(
      "SELECT column_name, data_type FROM information_schema.columns WHERE table_name = $1",
      [name]
    );
    const dbType = new Map(rows.map((r) => [r.column_name, r.data_type]));
    // Values, not keys: indexing a union of two column maps by a `string` key is
    // an implicit `any`, and the lookup below then needed a `!` to undo it.
    for (const col of Object.values(cols)) {
      const actual = dbType.get(col.name);
      check(
        `${name}.${col.name} present`,
        actual !== undefined,
        actual !== undefined ? "" : "column missing in DB — Better Auth schema drifted from the mirror"
      );
      if (actual !== undefined) {
        const mirrorType = col.getSQLType();
        check(
          `${name}.${col.name} type compatible (${mirrorType} ~ ${actual})`,
          compatible(mirrorType, actual),
          `mirror says ${mirrorType}, DB has ${actual}`
        );
      }
    }
  }

  console.log(`\n${pass} passed, ${fail} failed\n`);
  await pgPool.end();
  if (fail > 0) process.exit(1);
}

main().then(() => process.exit(0));
