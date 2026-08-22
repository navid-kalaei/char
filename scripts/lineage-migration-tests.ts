// Migration test for the character-lineage backfill (migrations/0005). Creates
// its OWN throwaway scratch database (never touches the dev/CI working DB),
// bootstraps the full schema with db:setup, inserts legacy (cardId-keyed) data,
// runs the 0005 backfill DML over it, and asserts the lineage layer + side-table
// re-keys + chat pinning are correct AND idempotent.
//
//   npm run test:lineage-migration
//
// Skips cleanly when DATABASE_URL is unavailable (e.g. no .env.local in CI-static).

import { createHash, randomUUID } from "crypto";
import { readFileSync } from "fs";
import { spawnSync } from "child_process";
import { Pool } from "pg";
import { ensureDatabaseUrl } from "./test-support.ts";
import { shortIdSql } from "./lib/test-ids.mjs";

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

const SCRATCH_DB = "char_lineage_mig_test";
/** Deterministic lineage id — MUST match migrations/0005 md5(user || ':' || card). */
const lineageId = (userId: string, cardId: string) =>
  createHash("md5").update(`${userId}:${cardId}`).digest("hex");

function scratchUrl(base: string): string {
  const u = new URL(base);
  u.pathname = `/${SCRATCH_DB}`;
  return u.toString();
}

/** Split a migration .sql into individual statements on drizzle's breakpoint. */
function statements(file: string): string[] {
  return readFileSync(file, "utf8")
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => s && !/^(--.*\n?)*$/.test(s));
}

async function main() {
  const base = process.env.DATABASE_URL;
  if (!base) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }

  const admin = new Pool({ connectionString: base });
  // Recreate a clean scratch DB (FORCE drops any lingering connections, PG13+).
  // Needs CREATEDB; skip cleanly where the role can't create databases.
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${SCRATCH_DB}`);
  } catch (err) {
    console.log(`  \x1b[33m⊘ SKIP\x1b[0m cannot create a scratch database (${(err as Error).message})`);
    await admin.end();
    return;
  }

  const url = scratchUrl(base);
  // Bootstrap the FULL schema (Better Auth → the entire drizzle chain) on the scratch DB.
  const setup = spawnSync("npm", ["run", "db:setup"], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: "inherit",
    shell: false,
  });
  if (setup.status !== 0) throw new Error(`db:setup failed on scratch DB (exit ${setup.status})`);

  const pool = new Pool({ connectionString: url });
  try {
    // This suite REPLAYS a pre-lineage migration, so it has to recreate the
    // schema of that era. `chat.lineage_id` became NOT NULL in 0061 (which also
    // deleted the orphan rows this test seeds) and FK-backed in 0065 — and in
    // the legacy state the column held a CARD id, which by definition is not in
    // `character_lineage`. Drop both on the SCRATCH database so that state is
    // representable again. No restore needed — the finally drops the whole
    // database. Same shape as the `short_id DEFAULT` toggle in `runBackfill`.
    await pool.query(`ALTER TABLE chat ALTER COLUMN lineage_id DROP NOT NULL`);
    await pool.query(`ALTER TABLE chat DROP CONSTRAINT IF EXISTS chat_lineage_fkey`);
    await pool.query(`ALTER TABLE chat_active DROP CONSTRAINT IF EXISTS chat_active_character_fkey`);
    await pool.query(`ALTER TABLE lorebook_character DROP CONSTRAINT IF EXISTS lorebook_character_character_fkey`);

    // ── Insert legacy (pre-lineage) data, keyed by cardId ────────────────────
    const U = "mig-user";
    const cardCreated = "a".repeat(32);
    const cardImported = "b".repeat(32);
    const cardOrphan = "c".repeat(32); // a chat pinned to a card the user no longer owns
    const now = 1000;
    const obj = (name: string) => JSON.stringify({ name, description: "x" });

    for (const [id, name] of [
      [cardCreated, "Created"],
      [cardImported, "Imported"],
      [cardOrphan, "Orphan"],
    ] as const) {
      await pool.query(
        `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1, $2::jsonb, NULL, $3)`,
        [id, obj(name), now]
      );
    }
    // Pointers: the user owns the created + imported cards (NOT the orphan).
    await pool.query(
      `INSERT INTO character_pointer (user_id, card_id, source, tags_override, added_at) VALUES
         ($1,$2,'created',$4::jsonb,$5), ($1,$3,'imported',NULL,$5)`,
      [U, cardCreated, cardImported, JSON.stringify(["Fantasy"]), now]
    );
    // Two chats: one resolvable (pinned to owned card), one orphan (no pointer).
    const chatResolvable = randomUUID();
    const chatOrphan = randomUUID();
    await pool.query(
      `INSERT INTO chat (id, short_id, user_id, character_id, created_at, updated_at) VALUES ($1,${shortIdSql()},$3,$4,$6,$6), ($2,${shortIdSql('$2')},$3,$5,$6,$6)`,
      [chatResolvable, chatOrphan, U, cardCreated, cardOrphan, now]
    );
    await pool.query(`INSERT INTO chat_active (user_id, character_id, chat_id) VALUES ($1,$2,$3)`, [
      U,
      cardCreated,
      chatResolvable,
    ]);
    await pool.query(`INSERT INTO character_archive (user_id, item_id, added_at) VALUES ($1,$2,$3)`, [
      U,
      cardCreated,
      now,
    ]);
    await pool.query(`INSERT INTO character_imported (user_id, item_id, added_at) VALUES ($1,$2,$3)`, [
      U,
      cardImported,
      now,
    ]);
    const lbId = randomUUID();
    await pool.query(
      `INSERT INTO lorebook (id, short_id, user_id, name, created_at, updated_at) VALUES ($1,${shortIdSql()},$2,'Book',$3,$3)`,
      [lbId, U, now]
    );
    await pool.query(`INSERT INTO lorebook_character (lorebook_id, character_id) VALUES ($1,$2)`, [
      lbId,
      cardCreated,
    ]);
    // NOTE: published_character is NOT seeded here. Migration 0019 (discover
    // catalog decouple) DROPs + recreates that table with a new shape (keyed by
    // source_lineage_id, no source_character_id), so on any current chain the
    // legacy shape this backfill targeted can never exist — 0005's
    // published_character UPDATE is unreachable history, skipped below.

    // ── Run the 0005 backfill DML over the legacy data ───────────────────────
    // 0005 predates 0041's `short_id NOT NULL` (in real history 0041's own
    // backfill covered every 0005-minted row). Replaying it against the current
    // schema needs a stand-in: a TEMPORARY default for the replay window, then
    // dropped — the seeded rows are wiped at the end regardless.
    const runBackfill = async () => {
      await pool.query(
        `ALTER TABLE character_lineage ALTER COLUMN short_id SET DEFAULT substr(md5(random()::text),1,12)`,
      );
      try {
        for (const stmt of statements("migrations/0005_lineage_backfill.sql")) {
          if (/published_character/i.test(stmt)) continue; // pre-0019 shape only — see NOTE above
          await pool.query(stmt);
        }
      } finally {
        await pool.query(`ALTER TABLE character_lineage ALTER COLUMN short_id DROP DEFAULT`);
      }
    };
    await runBackfill();

    const linCreated = lineageId(U, cardCreated);
    const linImported = lineageId(U, cardImported);

    // ── Assertions: lineage + history ────────────────────────────────────────
    const lin = await pool.query(
      `SELECT id, current_card_id, source, tags_override FROM character_lineage WHERE user_id=$1 ORDER BY source`,
      [U]
    );
    check("lineage: one per pointer (2)", lin.rowCount === 2, `got ${lin.rowCount}`);
    const created = lin.rows.find((r) => r.id === linCreated);
    const imported = lin.rows.find((r) => r.id === linImported);
    check("lineage: deterministic id + current snapshot", created?.current_card_id === cardCreated);
    check("lineage: source preserved", created?.source === "created" && imported?.source === "imported");
    check(
      "lineage: tags_override carried from pointer",
      JSON.stringify(created?.tags_override) === JSON.stringify(["Fantasy"])
    );
    const hist = await pool.query(
      `SELECT lineage_id, card_id, seq FROM character_lineage_history WHERE lineage_id=$1`,
      [linCreated]
    );
    check("history: seq-0 row at the seed snapshot", hist.rowCount === 1 && hist.rows[0].card_id === cardCreated && hist.rows[0].seq === 0);

    // ── Assertions: side tables re-keyed to lineageId ────────────────────────
    const one = async (sql: string, params: unknown[]) => (await pool.query(sql, params)).rows[0];
    check(
      "chat_active re-keyed to lineageId",
      (await one(`SELECT character_id FROM chat_active WHERE user_id=$1`, [U]))?.character_id === linCreated
    );
    check(
      "character_archive re-keyed",
      (await one(`SELECT item_id FROM character_archive WHERE user_id=$1`, [U]))?.item_id === linCreated
    );
    check(
      "character_imported re-keyed",
      (await one(`SELECT item_id FROM character_imported WHERE user_id=$1`, [U]))?.item_id === linImported
    );
    check(
      "lorebook_character re-keyed",
      (await one(`SELECT character_id FROM lorebook_character WHERE lorebook_id=$1`, [lbId]))?.character_id === linCreated
    );
    // (published_character re-key assertion removed with the seed — see NOTE.)

    // ── Assertions: chat.lineage_id (best-effort) ────────────────────────────
    check(
      "chat: resolvable chat gets lineage_id",
      (await one(`SELECT lineage_id FROM chat WHERE id=$1`, [chatResolvable]))?.lineage_id === linCreated
    );
    // The 0005 backfill left an unresolvable chat NULL. Migration 0061 later
    // made that state illegal and deleted such rows, so this asserts what 0005
    // did on the schema of its day — the constraint above is dropped precisely
    // to keep this observable.
    check(
      "chat: orphan chat stays NULL (0005's behaviour; 0061 later deletes these)",
      (await one(`SELECT lineage_id FROM chat WHERE id=$1`, [chatOrphan]))?.lineage_id === null
    );
    check(
      "chat: pinned snapshot (character_id) untouched",
      (await one(`SELECT character_id FROM chat WHERE id=$1`, [chatResolvable]))?.character_id === cardCreated
    );

    // ── Idempotency: re-run the backfill → no change ─────────────────────────
    await runBackfill();
    const linAfter = await pool.query(`SELECT count(*)::int n FROM character_lineage WHERE user_id=$1`, [U]);
    const histAfter = await pool.query(`SELECT count(*)::int n FROM character_lineage_history WHERE lineage_id=$1`, [linCreated]);
    check("idempotent: lineage count unchanged (2)", linAfter.rows[0].n === 2);
    check("idempotent: history count unchanged (1)", histAfter.rows[0].n === 1);
    check(
      "idempotent: re-keyed values stable",
      (await one(`SELECT character_id FROM chat_active WHERE user_id=$1`, [U]))?.character_id === linCreated
    );
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`).catch(() => {});
    await admin.end();
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
