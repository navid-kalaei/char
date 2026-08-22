// Migration test for the chat_memory_entity duplicate merge (migrations/0021,
// fragility sweep 2026-07-19 #9). Creates its OWN throwaway scratch database
// (never touches the dev/CI working DB), bootstraps the full schema with
// db:setup, DROPS the new unique index, seeds duplicate (chat_id, name) groups
// — including a user-origin twin, a pinned twin, a salience spread, an alias
// union, and cross-chat/cross-user controls — then replays the 0021 statements
// and asserts the deterministic keeper choice, the folded fields, that the
// merge never crosses chats or users, and that the recreated index rejects a
// fresh duplicate.
//
//   npm run test:entity-merge-migration
//
// Skips cleanly when DATABASE_URL is unavailable (e.g. no .env.local in CI-static).

import { randomUUID } from "crypto";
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

const SCRATCH_DB = "char_entity_merge_mig_test";
const MIGRATION = "migrations/0021_marvelous_madelyne_pryor.sql";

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
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${SCRATCH_DB}`);
  } catch (err) {
    console.log(`  \x1b[33m⊘ SKIP\x1b[0m cannot create a scratch database (${(err as Error).message})`);
    await admin.end();
    return;
  }

  const url = scratchUrl(base);
  const setup = spawnSync("npm", ["run", "db:setup"], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: "inherit",
    shell: false,
  });
  if (setup.status !== 0) throw new Error(`db:setup failed on scratch DB (exit ${setup.status})`);

  const pool = new Pool({ connectionString: url });
  try {
    // db:setup applied 0021 (index exists, dupes impossible) — drop it to
    // recreate the pre-migration state, seed dupes, then replay the migration.
    await pool.query(`DROP INDEX "chat_memory_entity_chat_name_key"`);

    const userA = "merge-user-a";
    const userB = "merge-user-b";
    const chatA1 = randomUUID();
    const chatA2 = randomUUID();
    const chatB1 = randomUUID();
    for (const [id, uid] of [
      [chatA1, userA],
      [chatA2, userA],
      [chatB1, userB],
    ] as const) {
      await pool.query(
        // `lineage_id` is NOT NULL since 0061; no FK, so a synthetic id suffices.
        `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, created_at, updated_at) VALUES ($1,${shortIdSql()},$2,'card-x','lin-card-x',1000,1000)`,
        [id, uid]
      );
    }

    interface SeedRow {
      id: string;
      chatId: string;
      name: string;
      aliases?: string[];
      description?: string;
      origin?: string;
      pinned?: boolean;
      salience?: number;
      firstSeen?: number | null;
      lastSeen?: number | null;
      promotedTo?: string | null;
      createdAt: number;
    }
    const seed = async (r: SeedRow) =>
      pool.query(
        `INSERT INTO chat_memory_entity
           (id, short_id, chat_id, type, name, aliases, description, state, pinned, salience,
            origin, source_seq, first_seen_seq, last_seen_seq, promoted_to, created_at, updated_at)
         VALUES ($1, ${shortIdSql()},$2,'character',$3,$4,$5,'',$6,$7,$8,1,$9,$10,$11,$12,$12)`,
        [
          r.id,
          r.chatId,
          r.name,
          r.aliases ?? [],
          r.description ?? "",
          r.pinned ?? false,
          r.salience ?? 100,
          r.origin ?? "extracted",
          r.firstSeen ?? null,
          r.lastSeen ?? null,
          r.promotedTo ?? null,
          r.createdAt,
        ]
      );

    // Group "Alice" (chat A1, 3 rows): the USER-origin twin must win even though
    // it's the newest; salience/seq bounds/aliases/promoted_to fold from losers.
    await seed({ id: "alice-old", chatId: chatA1, name: "Alice", aliases: ["Al"], description: "old extracted", salience: 120, firstSeen: 2, lastSeen: 5, createdAt: 1000 });
    await seed({ id: "alice-twin", chatId: chatA1, name: "Alice", aliases: ["Ally"], description: "race twin", salience: 300, firstSeen: 1, lastSeen: 9, promotedTo: "lin-x", createdAt: 2000 });
    await seed({ id: "alice-user", chatId: chatA1, name: "Alice", description: "user canon", origin: "user", salience: 100, createdAt: 3000 });

    // Group "Bob" (chat A1, 2 extracted rows): the PINNED twin outranks the older row.
    await seed({ id: "bob-old", chatId: chatA1, name: "Bob", description: "old bob", salience: 100, createdAt: 1000 });
    await seed({ id: "bob-pinned", chatId: chatA1, name: "Bob", description: "pinned bob", pinned: true, salience: 90, createdAt: 2000 });

    // Group "Cara" (chat A1, 2 extracted rows, no user/pinned): oldest wins.
    await seed({ id: "cara-old", chatId: chatA1, name: "Cara", aliases: ["Car"], description: "old cara", salience: 110, createdAt: 1000 });
    await seed({ id: "cara-new", chatId: chatA1, name: "Cara", aliases: ["Ca"], description: "new cara", salience: 250, createdAt: 2000 });

    // Controls: same name in ANOTHER chat of user A, and in user B's chat —
    // NOT duplicates (different chat_id), must be completely untouched.
    await seed({ id: "alice-a2", chatId: chatA2, name: "Alice", description: "a2 control", salience: 100, createdAt: 1000 });
    await seed({ id: "alice-b1", chatId: chatB1, name: "Alice", aliases: ["Ali-B"], description: "b1 control", salience: 130, firstSeen: 3, lastSeen: 4, createdAt: 1000 });

    // ── Replay the migration (merge DML + CREATE UNIQUE INDEX) ───────────────
    for (const stmt of statements(MIGRATION)) await pool.query(stmt);

    const one = async (sql: string, params: unknown[]) => (await pool.query(sql, params)).rows[0];
    const byId = (id: string) => one(`SELECT * FROM chat_memory_entity WHERE id=$1`, [id]);

    // Alice: keeper = user-origin row; losers deleted; fields folded.
    const alice = await pool.query(`SELECT * FROM chat_memory_entity WHERE chat_id=$1 AND name='Alice'`, [chatA1]);
    check("Alice: exactly one row survives", alice.rowCount === 1, `got ${alice.rowCount}`);
    const a = alice.rows[0];
    check("Alice: keeper is the user-origin row (user canon wins)", a?.id === "alice-user");
    check("Alice: description stays the keeper's (never overwritten)", a?.description === "user canon");
    check("Alice: salience folded as MAX, not SUM", a?.salience === 300, `salience=${a?.salience}`);
    check("Alice: first_seen MIN / last_seen MAX folded", a?.first_seen_seq === 1 && a?.last_seen_seq === 9, `first=${a?.first_seen_seq} last=${a?.last_seen_seq}`);
    check("Alice: promoted_to folded from first non-null by rank", a?.promoted_to === "lin-x");
    check("Alice: aliases are the distinct union, sorted", JSON.stringify(a?.aliases) === JSON.stringify(["Al", "Ally"]), JSON.stringify(a?.aliases));

    // Bob: keeper = pinned twin (pinned outranks older).
    const bob = await pool.query(`SELECT * FROM chat_memory_entity WHERE chat_id=$1 AND name='Bob'`, [chatA1]);
    check("Bob: exactly one row survives", bob.rowCount === 1, `got ${bob.rowCount}`);
    check("Bob: keeper is the pinned twin", bob.rows[0]?.id === "bob-pinned");
    check("Bob: salience folded as MAX", bob.rows[0]?.salience === 100, `salience=${bob.rows[0]?.salience}`);
    check("Bob: stays pinned", bob.rows[0]?.pinned === true);

    // Cara: keeper = oldest (created_at, id) — the app's own tie-break.
    const cara = await pool.query(`SELECT * FROM chat_memory_entity WHERE chat_id=$1 AND name='Cara'`, [chatA1]);
    check("Cara: exactly one row survives", cara.rowCount === 1, `got ${cara.rowCount}`);
    check("Cara: keeper is the oldest row", cara.rows[0]?.id === "cara-old");
    check("Cara: description stays the keeper's", cara.rows[0]?.description === "old cara");
    check("Cara: salience folded as MAX", cara.rows[0]?.salience === 250, `salience=${cara.rows[0]?.salience}`);
    check("Cara: alias union", JSON.stringify(cara.rows[0]?.aliases) === JSON.stringify(["Ca", "Car"]), JSON.stringify(cara.rows[0]?.aliases));

    // Cross-chat + cross-user isolation: controls byte-identical.
    const a2 = await byId("alice-a2");
    check("cross-chat: user A's other chat untouched", a2?.description === "a2 control" && a2?.salience === 100);
    const b1 = await byId("alice-b1");
    check(
      "cross-user: user B's row completely untouched",
      b1?.description === "b1 control" && b1?.salience === 130 && b1?.first_seen_seq === 3 &&
        b1?.last_seen_seq === 4 && JSON.stringify(b1?.aliases) === JSON.stringify(["Ali-B"])
    );

    // Idempotency: re-running the merge DML alone changes nothing.
    const before = (await pool.query(`SELECT count(*)::int n FROM chat_memory_entity`)).rows[0].n;
    const mergeDml = statements(MIGRATION)[0];
    if (!mergeDml) throw new Error("migration file has no statements");
    await pool.query(mergeDml);
    const after = (await pool.query(`SELECT count(*)::int n FROM chat_memory_entity`)).rows[0].n;
    check("idempotent: re-running the merge DML is a no-op", before === after, `${before} → ${after}`);

    // The recreated unique index actually enforces: a fresh duplicate is refused.
    let refused = false;
    try {
      await seed({ id: "alice-dupe", chatId: chatA1, name: "Alice", createdAt: 9000 });
    } catch (err) {
      refused = (err as { code?: string }).code === "23505";
    }
    check("unique index refuses a fresh (chat_id, name) duplicate", refused);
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
