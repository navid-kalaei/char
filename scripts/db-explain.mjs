// EXPLAIN a query at REALISTIC SCALE, not against 29 dev rows.
//
// This exists because of a specific failure: a new query on `user` was reviewed by
// reading it, then EXPLAINed against the dev database, which has ~29 rows. Postgres
// seq-scans anything that small, so the plan proved nothing either way — and it hid
// both that the functional index was load-bearing (`handle = $1` instead of
// `lower(handle) = $1` degrades to a full scan) and that the index was 4x larger
// than it needed to be. Writing the scale fixture by hand took 20 minutes, which is
// exactly why it got skipped. Now it's one command.
//
//   npm run db:explain -- --table user --rows 200000 \
//     --sql 'SELECT id FROM {{t}} WHERE lower({{t}}.handle) = ANY($1::text[])' \
//     --params '[["a","b"]]'
//
// HOW: clones the real table's columns + indexes into a TEMP table, fills it with
// `--rows` synthetic rows, ANALYZEs, and runs EXPLAIN (ANALYZE, BUFFERS) with
// `{{t}}` replaced by the clone. Everything happens in one session on a TEMP table,
// so the real table is never read, written, locked, or vacuumed.
//
// ponytail: uniform synthetic data, one query per invocation. Enough to answer
// "index or seq scan"; it will NOT reproduce a skew-dependent plan. Upgrade path is
// seeding from a real dump (`pg_dump --data-only` a sample) when a plan turns out to
// hinge on distribution rather than on index shape.
//
// HONEST LIMITS — read before trusting a verdict:
//  • Synthetic data has uniform distribution and no correlation. This answers "does
//    the planner reach for the index" and "does cost grow with n"; it does NOT
//    predict production timings, and it will not reproduce a skew-dependent plan.
//  • `--nulls <frac>` matters: a column that is mostly NULL in production changes
//    both index size and selectivity, which is precisely what a partial-index
//    decision turns on.
//  • Row counts and times come from YOUR machine, unloaded. Compare shapes
//    (Index Scan vs Seq Scan, plan cost growth), not absolute milliseconds.

import { readFileSync } from "node:fs";
import pg from "pg";

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const table = arg("table");
const sqlText = arg("sql");
const rows = Number(arg("rows", "200000"));
const nullFrac = Number(arg("nulls", "0"));
const rawParams = arg("params", "[]");

if (!table || !sqlText) {
  console.error(`Usage: npm run db:explain -- --table <name> --sql '<sql with {{t}}>' [options]

  --table  <name>     real table to clone the shape of (columns + indexes)
  --sql    <sql>      the query; write {{t}} where the table name goes
  --rows   <n>        synthetic rows to generate (default 200000)
  --nulls  <0..1>     fraction of NULLs in every nullable column (default 0)
  --params <json>     JSON array of bind parameters, e.g. '[["a","b"]]' for one text[]

Example:
  npm run db:explain -- --table user --rows 200000 --nulls 0.8 \\
    --sql 'SELECT id FROM {{t}} WHERE lower({{t}}.handle) = ANY($1::text[])' \\
    --params '[["yukidraws"]]'`);
  process.exit(2);
}

let params;
try {
  params = JSON.parse(rawParams);
  if (!Array.isArray(params)) throw new Error("params must be a JSON array");
} catch (e) {
  console.error(`--params is not a JSON array: ${e.message}`);
  process.exit(2);
}

if (!process.env.DATABASE_URL) {
  try {
    const m = readFileSync(".env.local", "utf8").match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1].trim().replace(/^["']|["']$/g, "");
  } catch {
    /* no .env.local */
  }
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL not set and no .env.local found.");
  process.exit(2);
}

/** A synthetic value expression for one column, by Postgres type. */
function valueExpr(col) {
  const t = col.data_type.toLowerCase();
  const g = "g";
  let expr;
  // uuid FIRST: a uuid column can't take the text expression below (billing's
  // wallet_ledger / wallet_reserve are uuid-keyed and used to fail the clone).
  if (/uuid/.test(t)) expr = "gen_random_uuid()";
  else if (/char|text|citext|name/.test(t)) expr = `('${col.column_name}'||${g})`;
  else if (/bool/.test(t)) expr = `(${g} % 2 = 0)`;
  else if (/timestamp|date|time/.test(t)) expr = "now()";
  else if (/json/.test(t)) expr = `'{}'::${t}`;
  else if (/bytea/.test(t)) expr = `'\\x00'::bytea`;
  else if (/int|numeric|double|real|decimal|serial/.test(t)) expr = g;
  else expr = "NULL";
  // The primary key must stay unique; never null it, never randomize it
  // (gen_random_uuid() for a uuid PK is unique by construction). The expression
  // must also TYPECHECK against the column: the text-concat default is only
  // valid for a text-ish PK — a date/timestamp or numeric PK column rejects it
  // ("is of type date but expression is of type text"), which used to make the
  // whole table un-EXPLAINable. provider_price_history keys on (date, text).
  if (col.is_pk) {
    if (/uuid/.test(t)) return "gen_random_uuid()";
    // Walk BACKWARDS from today so a retention/prune query sees a realistic
    // spread of old and new rows instead of 200k rows all dated now().
    if (/timestamp|time/.test(t)) return `(now() - (${g} || ' seconds')::interval)`;
    if (/date/.test(t)) return `(current_date - ${g})`;
    if (/int|numeric|double|real|decimal|serial/.test(t)) return g;
    return `('${col.column_name}'||${g})`;
  }
  if (col.is_nullable === "YES" && nullFrac > 0) {
    const every = Math.max(2, Math.round(1 / Math.min(nullFrac, 0.99)));
    return `CASE WHEN ${g} % ${every} = 0 THEN NULL ELSE ${expr} END`;
  }
  return expr;
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const c = await pool.connect();
const CLONE = "explain_scale_clone";

try {
  const cols = (
    await c.query(
      `SELECT c.column_name, c.data_type, c.is_nullable,
              (c.column_name = ANY(COALESCE(pk.cols, '{}'))) AS is_pk
         FROM information_schema.columns c
         LEFT JOIN (
           SELECT array_agg(a.attname) AS cols
             FROM pg_index i
             JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
            WHERE i.indrelid = $1::regclass AND i.indisprimary
         ) pk ON true
        WHERE c.table_name = $2 AND c.table_schema = 'public'
        ORDER BY c.ordinal_position`,
      [`"${table}"`, table]
    )
  ).rows;
  if (cols.length === 0) throw new Error(`table "${table}" not found in schema public`);

  const indexes = (
    await c.query(`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = $1 AND schemaname = 'public'`, [table])
  ).rows;

  // Clone the shape with no data, no constraints beyond the column types.
  await c.query(`CREATE TEMP TABLE ${CLONE} (LIKE "${table}" INCLUDING DEFAULTS)`);
  const colList = cols.map((x) => `"${x.column_name}"`).join(", ");
  const valList = cols.map(valueExpr).join(", ");
  await c.query(
    `INSERT INTO ${CLONE} (${colList})
     SELECT ${valList} FROM generate_series(1, ${rows}) g`
  );

  // Recreate every index, rewritten onto the clone (names must be unique).
  let made = 0;
  for (const { indexname, indexdef } of indexes) {
    const def = indexdef
      .replace(/ ON public\.("?)[^ ]+\1 /, ` ON ${CLONE} `)
      .replace(new RegExp(`INDEX (CONCURRENTLY )?"?${indexname}"?`), `INDEX "clone_${indexname}"`);
    try {
      await c.query(def);
      made++;
    } catch (e) {
      console.log(`  (skipped index ${indexname}: ${String(e.message).slice(0, 70)})`);
    }
  }
  await c.query(`ANALYZE ${CLONE}`);

  console.log(
    `\nClone of "${table}": ${rows.toLocaleString()} rows, ${cols.length} columns, ` +
      `${made}/${indexes.length} indexes${nullFrac > 0 ? `, ~${Math.round(nullFrac * 100)}% NULLs in nullable columns` : ""}`
  );

  const query = sqlText.replaceAll("{{t}}", CLONE);
  const r = await c.query(`EXPLAIN (ANALYZE, BUFFERS) ${query}`, params);
  const plan = r.rows.map((x) => x["QUERY PLAN"]).join("\n");
  console.log(`\n${plan}\n`);

  const seq = /Seq Scan/.test(plan);
  const idx = [...plan.matchAll(/using (\S+)/g)].map((m) => m[1]);
  console.log(
    seq
      ? `\x1b[31mVERDICT: SEQ SCAN\x1b[0m at ${rows.toLocaleString()} rows — this query does not use an index.\n` +
          `  If that's a surprise: a functional index (e.g. ON lower(col)) is only used when the\n` +
          `  query says lower(col) too, and a partial index needs its predicate to be implied.`
      : `\x1b[32mVERDICT: index scan\x1b[0m${idx.length ? ` (${[...new Set(idx)].join(", ")})` : ""} at ${rows.toLocaleString()} rows.`
  );
  const times = plan.match(/Planning Time: ([\d.]+) ms[\s\S]*?Execution Time: ([\d.]+) ms/);
  if (times) console.log(`  planning ${times[1]} ms · execution ${times[2]} ms (this machine, synthetic data)`);
} catch (e) {
  console.error(`\n${e.message}`);
  process.exitCode = 1;
} finally {
  c.release();
  await pool.end().catch(() => {});
}
