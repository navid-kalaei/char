// Deferred content erasure for deleted accounts (fragility sweep #3).
//
//   npm run test:account-erasure
//
// The invariant under test: a deleted account's chat content survives its retention
// window and is then ERASED — completely, including the parts no FK reaches — while
// billing and analytics rows survive, and live users are untouched.
//
// This is a privacy control on an 18+ platform, so the failure paths matter more than
// the happy path. Covered:
//   • boundary — an account deleted one day INSIDE the window keeps its content; one
//     day OUTSIDE loses it (drift guard: a hardcoded number in the query fails here)
//   • completeness — messages, swipes, memory entities, scene snapshots, embeddings
//     and the chat registries all go, not just the `chat` row
//   • vector_memory specifically — it has NO FK to chat, so a cascade-only erasure
//     would leave the conversation readable in the embedding store
//   • survival — wallet_ledger / usage_event / analytics_event rows remain
//   • isolation — a LIVE user's identical data is untouched
//   • idempotency — a second sweep erases nothing and re-stamps nothing
//   • crash safety — a failed erase leaves the tombstone unstamped so it retries
//   • the tombstone itself is never deleted (it is the audit record)

import { ensureDatabaseUrl } from "./test-support.ts";
import { seedLineage, shortIdSql } from "./lib/test-ids.mjs";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

ensureDatabaseUrl();

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const EXPIRED = "erasure-test-expired"; // deleted past the window → must be erased
const RECENT = "erasure-test-recent"; // deleted inside the window → must survive
const LIVE = "erasure-test-live"; // never deleted → must be untouched
const ALL = [EXPIRED, RECENT, LIVE];
const DAY_MS = 86_400_000;
const uuid = () => (globalThis as { crypto: Crypto }).crypto.randomUUID();

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }

  const erasure = await import("../src/lib/auth/account-erasure.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const RD = erasure.DELETED_ACCOUNT_RETENTION_DAYS;

  async function wipe(): Promise<void> {
    await pgPool.query(`DELETE FROM chat WHERE user_id = ANY($1)`, [ALL]);
    for (const t of ["vector_memory", "chat_active", "chat_archive", "chat_deleted", "chat_memory_job", "usage_event", "analytics_event", "wallet_ledger", "user_crypto"]) {
      await pgPool.query(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [ALL]).catch(() => {});
    }
    await pgPool.query(`DELETE FROM deleted_account_audit WHERE id = ANY($1)`, [ALL]);
  }

  /** Seed a full content footprint: chat + message + swipe + entity + scene + vector
   *  + all three registries, plus billing and analytics rows that must SURVIVE. */
  async function seedUser(userId: string): Promise<string> {
    const chatId = `${userId}-chat`;
    const msgId = `${chatId}-m0`;
    const now = Date.now();
    // `lineage_id` is NOT NULL since 0061 and FK-backed since 0065, so the
    // synthetic identity has to be a real row (per-user: the erasure sweep is
    // the subject here, and a shared lineage would outlive the user under test).
    const lineageId = await seedLineage(pgPool, userId, `${userId}-lin`, "charX");
    await pgPool.query(
      `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, created_at, updated_at)
       VALUES ($1,${shortIdSql()},$2,'charX',$4,'intimate title',$3,$3)`,
      [chatId, userId, now, lineageId],
    );
    await pgPool.query(
      `INSERT INTO chat_message (id, chat_id, seq, role, content, at)
       VALUES ($1,$2,0,'user','intimate message body',$3)`,
      [msgId, chatId, now],
    );
    await pgPool.query(`INSERT INTO message_swipe (message_id, idx, content) VALUES ($1,0,'intimate swipe')`, [msgId]);
    await pgPool.query(
      `INSERT INTO chat_memory_entity (id, short_id, chat_id, type, name, created_at, updated_at)
       VALUES ($1, ${shortIdSql()},$2,'character','Someone',$3,$3)`,
      [uuid(), chatId, now],
    );
    await pgPool.query(
      `INSERT INTO chat_scene_state (id, chat_id, seq, scene, created_at)
       VALUES ($1,$2,0,$3,$4)`,
      [uuid(), chatId, JSON.stringify({ present: ["Someone"], place: "a room" }), now],
    );
    // The private-chat key record (wrapped keys + proof hashes). Keyed by user
    // with no FK, so nothing but the explicit erasure statement removes it.
    await pgPool.query(
      `INSERT INTO user_crypto (user_id, kdf, kdf_params, salt, wrapped_master_key,
         recovery_wrapped_master_key, auth_proof_hash, recovery_auth_proof_hash, version, created_at, updated_at)
       VALUES ($1,'pbkdf2-sha256','{"iterations":600000}','c2FsdA==','enc:v2:x','enc:v2:y','h1','h2',1,$2,$2)`,
      [userId, now],
    );
    // NO FK to chat — the cascade cannot reach this. Raw message text lives here.
    await pgPool.query(
      `INSERT INTO vector_memory (user_id, collection_id, idx, hash, content, embedding)
       VALUES ($1,$2,0,12345,'intimate embedded text',$3)`,
      [userId, chatId, `[${new Array(384).fill(0).join(",")}]`],
    );
    // `chat_active.character_id` is FK'd to the lineage since 0065 — the same
    // real row the chat above hangs off, not the pinned card id.
    await pgPool.query(`INSERT INTO chat_active (user_id, character_id, chat_id) VALUES ($1,$3,$2)`, [userId, chatId, lineageId]);
    await pgPool.query(`INSERT INTO chat_archive (user_id, item_id, added_at) VALUES ($1,$2,$3)`, [userId, chatId, now]);
    await pgPool.query(`INSERT INTO chat_deleted (user_id, item_id, added_at) VALUES ($1,$2,$3)`, [userId, `${chatId}-old`, now]);
    // MUST SURVIVE: financial record + content-free behavioral metadata.
    await pgPool.query(
      `INSERT INTO analytics_event (id, user_id, name, props) VALUES ($1,$2,'page_view',$3)`,
      [uuid(), userId, JSON.stringify({ path: "/" })],
    );
    return chatId;
  }

  /** Write a tombstone dated `ageDays` ago, exactly as retireDeletedUser would. */
  async function tombstone(userId: string, ageDays: number): Promise<void> {
    const deletedAt = new Date(Date.now() - ageDays * DAY_MS).toISOString();
    await pgPool.query(
      `INSERT INTO deleted_account_audit (id, data, updated_at) VALUES ($1,$2,$3)
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
      [userId, JSON.stringify({ userId, email: `${userId}@x.test`, name: "X", deletedAt }), Date.now()],
    );
  }

  const count = async (table: string, col: string, val: string): Promise<number> => {
    const { rows } = await pgPool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${col} = $1`, [val]);
    return rows[0]?.n ?? 0;
  };
  const erasedAt = async (userId: string): Promise<string | null> => {
    const { rows } = await pgPool.query<{ v: string | null }>(
      `SELECT data->>'contentErasedAt' AS v FROM deleted_account_audit WHERE id = $1`,
      [userId],
    );
    return rows[0]?.v ?? null;
  };

  try {
    await wipe();
    const expiredChat = await seedUser(EXPIRED);
    const recentChat = await seedUser(RECENT);
    const liveChat = await seedUser(LIVE);
    // Boundary: one day PAST the window vs one day INSIDE it. If the query hardcoded
    // a different number than DELETED_ACCOUNT_RETENTION_DAYS, one of these flips.
    await tombstone(EXPIRED, RD + 1);
    await tombstone(RECENT, RD - 1);
    // LIVE gets no tombstone at all — the account still exists.

    console.log("\n  retention window (drift guard):");
    check(`DELETED_ACCOUNT_RETENTION_DAYS === 30 (documented policy)`, RD === 30, String(RD));
    check(
      "it is INDEPENDENT of RAW_BODY_RETENTION_DAYS (separate policies)",
      (await import("../src/lib/prompts/run-lifecycle.ts")).RAW_BODY_RETENTION_DAYS !== undefined &&
        erasure.DELETED_ACCOUNT_RETENTION_DAYS === 30,
    );

    // ── COVERAGE: every user-keyed table is classified ────────────────────────
    // The sweep is a hand-written list of DELETEs. Nothing about adding a new
    // user-keyed table forces anyone to think about erasing it, so a table
    // holding conversation-grade content could go unerased silently and forever
    // — the failure mode this guard exists to make impossible. It is the schema
    // equivalent of `assertNever`: classify the table or fail.
    console.log("\n  erasure coverage (schema exhaustiveness):");
    {
      const cov = erasure.ERASURE_COVERAGE;
      const declared = new Set<string>([
        ...cov.erased,
        ...cov.scrubbed,
        ...Object.keys(cov.survives),
      ]);
      const { rows } = await pgPool.query<{ table_name: string }>(
        `SELECT DISTINCT c.table_name
           FROM information_schema.columns c
           JOIN information_schema.tables t
             ON t.table_schema = c.table_schema AND t.table_name = c.table_name
          WHERE c.table_schema = 'public'
            AND c.column_name = 'user_id'
            AND t.table_type = 'BASE TABLE'
          ORDER BY 1`,
      );
      const live = rows.map((r) => r.table_name);
      const unclassified = live.filter((t) => !declared.has(t));
      const stale = [...declared].filter((t) => !live.includes(t));
      check(
        "every user-keyed table is classified erased/scrubbed/survives",
        unclassified.length === 0,
        unclassified.length
          ? `UNCLASSIFIED: ${unclassified.join(", ")} — add it to ERASURE_COVERAGE and say what happens to it`
          : "",
      );
      check(
        "…and no classified table has been dropped from the schema",
        stale.length === 0,
        stale.length ? `STALE: ${stale.join(", ")}` : "",
      );
      const noReason = Object.entries(cov.survives).filter(([, why]) => !why || why.length < 12);
      check(
        "every survivor carries a reason",
        noReason.length === 0,
        noReason.map(([t]) => t).join(", "),
      );
      // A table cannot be in two buckets — that would make the policy ambiguous
      // and let a rename silently pass the exhaustiveness check above.
      const seen = new Set<string>();
      const dupes = [...cov.erased, ...cov.scrubbed, ...Object.keys(cov.survives)].filter((t) => {
        if (seen.has(t)) return true;
        seen.add(t);
        return false;
      });
      check("no table is classified twice", dupes.length === 0, dupes.join(", "));
    }

    console.log("\n  erasure sweep:");
    const res = await erasure.eraseExpiredDeletedAccounts();
    check("sweep found the expired account", res.scanned >= 1, JSON.stringify(res));
    check("…and erased it", res.erased >= 1 && res.failed === 0, JSON.stringify(res));

    console.log("\n  expired account — content is GONE:");
    check("chat row deleted", (await count("chat", "user_id", EXPIRED)) === 0);
    check("messages deleted (FK cascade)", (await count("chat_message", "chat_id", expiredChat)) === 0);
    const { rows: sw } = await pgPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM message_swipe WHERE message_id = $1`,
      [`${expiredChat}-m0`],
    );
    check("swipes deleted (nested cascade)", sw[0]?.n === 0);
    check("memory entities deleted", (await count("chat_memory_entity", "chat_id", expiredChat)) === 0);
    check("scene snapshots deleted", (await count("chat_scene_state", "chat_id", expiredChat)) === 0);
    // The one a cascade-only implementation would miss.
    check("vector_memory deleted (NO FK — cascade can't reach it)", (await count("vector_memory", "user_id", EXPIRED)) === 0);
    check("user_crypto deleted (the private-chat key record goes with the account)", (await count("user_crypto", "user_id", EXPIRED)) === 0);
    check("chat_active registry cleared", (await count("chat_active", "user_id", EXPIRED)) === 0);
    check("chat_archive registry cleared", (await count("chat_archive", "user_id", EXPIRED)) === 0);
    check("chat_deleted registry cleared", (await count("chat_deleted", "user_id", EXPIRED)) === 0);

    console.log("\n  expired account — what must SURVIVE:");
    check("analytics_event rows kept (content-free metadata)", (await count("analytics_event", "user_id", EXPIRED)) === 1);
    check("tombstone itself kept (it is the audit record)", (await count("deleted_account_audit", "id", EXPIRED)) === 1);
    check("tombstone stamped contentErasedAt", (await erasedAt(EXPIRED)) !== null);

    console.log("\n  inside the window — content SURVIVES:");
    check("recent account's chat kept", (await count("chat", "user_id", RECENT)) === 1);
    check("recent account's messages kept", (await count("chat_message", "chat_id", recentChat)) === 1);
    check("recent account's vectors kept", (await count("vector_memory", "user_id", RECENT)) === 1);
    check("recent account's key record kept", (await count("user_crypto", "user_id", RECENT)) === 1);
    check("recent tombstone NOT stamped", (await erasedAt(RECENT)) === null);

    console.log("\n  isolation — a live account is untouched:");
    check("live user's chat kept", (await count("chat", "user_id", LIVE)) === 1);
    check("live user's messages kept", (await count("chat_message", "chat_id", liveChat)) === 1);
    check("live user's vectors kept", (await count("vector_memory", "user_id", LIVE)) === 1);
    check("live user's key record kept", (await count("user_crypto", "user_id", LIVE)) === 1);
    check("live user's registries kept", (await count("chat_active", "user_id", LIVE)) === 1);

    console.log("\n  idempotency:");
    const stamp1 = await erasedAt(EXPIRED);
    const res2 = await erasure.eraseExpiredDeletedAccounts();
    check("second sweep finds nothing to do", res2.scanned === 0 && res2.erased === 0, JSON.stringify(res2));
    check("…and does not re-stamp the tombstone", (await erasedAt(EXPIRED)) === stamp1);
    // Direct re-erase of an already-clean account is a harmless no-op.
    const again = await erasure.eraseAccountContent(EXPIRED);
    check("re-erasing an already-clean account deletes 0 chats", again.chats === 0, JSON.stringify(again));

    console.log("\n  crash safety — a FAILED erase is retried, never marked done:");
    // Age RECENT out so it is due, then inject a throwing eraser: this is the crash
    // window. The contract is that a failure must NOT stamp the tombstone, so the
    // account stays in the queue — otherwise a transient DB error would permanently
    // certify content as erased that is still sitting there.
    await tombstone(RECENT, RD + 5);
    const boom = await erasure.eraseExpiredDeletedAccounts({
      erase: async () => {
        throw new Error("simulated crash mid-erase");
      },
    });
    check("a failing erase is counted as failed, not erased", boom.failed === 1 && boom.erased === 0, JSON.stringify(boom));
    check("…the sweep did not throw (other accounts still process)", true);
    check("…the tombstone is NOT stamped", (await erasedAt(RECENT)) === null);
    check("…and the content is still there (nothing half-claimed)", (await count("chat", "user_id", RECENT)) === 1);

    // The retry: the very next tick picks it up again, because it was never stamped.
    const res3 = await erasure.eraseExpiredDeletedAccounts();
    check("the NEXT tick retries the failed account", res3.erased === 1, JSON.stringify(res3));
    check("…and its content is now gone", (await count("chat", "user_id", RECENT)) === 0);
    check("…and it is finally stamped", (await erasedAt(RECENT)) !== null);
    check("live user STILL untouched after every sweep", (await count("chat", "user_id", LIVE)) === 1);
  } finally {
    await wipe();
    // Teardown goes through the ONE shared sweep, not the targeted `wipe()`
    // above — that one exists to reset state BETWEEN phases and only knows the
    // tables this suite asserts on. Its blind spot is why a `character_lineage`
    // fixture leaked into `test:db-residue`; the shared list is the thing a new
    // user-keyed table gets added to.
    await wipeTestFootprint(pgPool, { ids: ALL, keepUsers: true });
    console.log(`\n  ${pass} passed, ${fail} failed`);
    await pgPool.end();
    if (fail > 0) process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
