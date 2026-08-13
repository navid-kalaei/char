// Deferred content erasure for DELETED accounts (fragility sweep #3).
//
// The account-delete hook (account-cleanup.ts) purges `llm_task_run` immediately and
// leaves a tombstone. Everything else — the chats themselves — used to be retained
// FOREVER, which on an 18+ platform meant deleted users' intimate conversations sat
// in the database indefinitely while the far smaller `llm_task_run` copy of the same
// content was purged on legal/ToS grounds. That inconsistency is what this module
// closes: chat content survives a bounded window after deletion, then is erased.
//
// Why deferred rather than immediate: a window preserves the ability to investigate
// an abuse report that surfaces after the account is gone, and to answer a chargeback
// — without keeping the content forever.
//
// The tombstone IS the queue. `deleted_account_audit` already records every deleted
// account and when, so no new table is needed: this sweep reads tombstones past the
// window, erases their content, and stamps `contentErasedAt` on the doc. The doc
// itself is never deleted — it is the audit record that outlives the content.

import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { mutateDoc } from "@/lib/db/doc-store";
import { AUDIT_TABLE, DeletedAccountSchema } from "@/lib/auth/account-cleanup";
import { deleteCreatorDataForUser } from "@/lib/characters/creator-store";
import { reportError } from "@/lib/report-error";
import { MS_PER_DAY } from "@/lib/now";

/**
 * How long a deleted account's chat content survives before erasure, in days.
 *
 * DELIBERATELY SEPARATE from `RAW_BODY_RETENTION_DAYS` even though both are 30 today:
 * that one answers "how long do we keep raw task bodies", this one answers "how long
 * after account deletion do we keep everything". They are different policies about
 * different data and must be changeable independently — a single shared constant
 * would silently move both. The boundary is pinned by a drift-guard test.
 */
export const DELETED_ACCOUNT_RETENTION_DAYS = 30;

/** Accounts erased per sweep tick — bounded work, remainder next tick. */
const ERASE_ACCOUNTS_PER_RUN = 50;

/** Chats deleted per statement. Each one cascades to its messages, swipes, memory
 *  entities and scene snapshots, so a batch is far more than 500 rows. */
const CHAT_DELETE_BATCH = 500;

/** Spin backstop for the per-account batch loop (mirrors MAX_BATCHES_PER_RUN). */
const MAX_BATCHES_PER_ACCOUNT = 10_000;

/**
 * The erasure cutoff as an ISO timestamp: accounts deleted BEFORE this instant are
 * past the window. The one place this window's math lives.
 */
export function deletedAccountCutoffIso(retentionDays = DELETED_ACCOUNT_RETENTION_DAYS): string {
  return new Date(Date.now() - Math.max(0, retentionDays) * MS_PER_DAY).toISOString();
}

export interface AccountErasureResult {
  /** Tombstones found past the window and attempted this tick. */
  scanned: number;
  /** Accounts whose content was erased and tombstone stamped. */
  erased: number;
  /** Accounts whose erasure threw — tombstone left unstamped, retried next tick. */
  failed: number;
}

/**
 * Hard-delete one deleted account's chat content. Idempotent: every statement is a
 * DELETE keyed on `user_id`, so a second run finds nothing and changes nothing —
 * which is what makes a mid-way crash safe to retry.
 *
 * Scope is CONTENT ONLY. Deliberately NOT touched:
 *  - billing (`wallet*`, `payment_*`, `usage_event`) — financial records needed for
 *    accounting and the chargeback window; they hold no conversation text;
 *  - `analytics_event` — behavioral metadata, no content, and deleting it would
 *    punch holes in historical funnels;
 *  - characters / personas / lorebooks / avatars — library assets, not conversation.
 *    `character_card` and `character_avatar` are content-addressed and SHARED across
 *    users, so deleting them would corrupt other users' libraries and Discover.
 *    Whether user-authored cards, personas and lorebooks should also expire is a
 *    separate policy question (see docs/reviews/open-gaps-2026-07-19.md).
 */
export async function eraseAccountContent(userId: string): Promise<{ chats: number }> {
  let chats = 0;
  // Chats go in bounded batches so one prolific account can't hold a single
  // enormous transaction open. chat_message, message_swipe, chat_memory_entity,
  // chat_scene_state and chat_memory_job all CASCADE off chat.id, so they need no
  // statement of their own.
  for (let i = 0; i < MAX_BATCHES_PER_ACCOUNT; i++) {
    const { rowCount } = await db.execute(sql`
      WITH batch AS (
        SELECT id FROM chat WHERE user_id = ${userId} LIMIT ${CHAT_DELETE_BATCH}
      )
      DELETE FROM chat c USING batch WHERE c.id = batch.id
    `);
    const n = rowCount ?? 0;
    if (n === 0) break;
    chats += n;
  }

  // vector_memory holds raw message text as `content`, and its `collection_id` is a
  // chatId by CONVENTION ONLY — there is no FK, so the cascade above does not reach
  // it. Missing this would leave the conversation readable in the embedding store.
  await db.execute(sql`DELETE FROM vector_memory WHERE user_id = ${userId}`);

  // Registries keyed by chat id with no FK: they outlive their chats and leak which
  // chats existed (and how many) even once the content is gone.
  await db.execute(sql`DELETE FROM chat_active WHERE user_id = ${userId}`);
  await db.execute(sql`DELETE FROM chat_archive WHERE user_id = ${userId}`);
  await db.execute(sql`DELETE FROM chat_deleted WHERE user_id = ${userId}`);
  // Cascades off chat, but a job row can outlive its chat's deletion window; its
  // last_error is extractor text.
  await db.execute(sql`DELETE FROM chat_memory_job WHERE user_id = ${userId}`);

  // Creator v2: the idea sentence is prose the person typed and the suggestions
  // are prose written about it — conversation-grade content, not library
  // metadata, so it goes with the chats rather than surviving like the
  // characters do. (The characters themselves stay, per the scope note above;
  // they just lose the "which idea did this come from" stamp.)
  await deleteCreatorDataForUser(userId);

  // Payment archives KEEP their structured rows (billing records — see the scope
  // note above) but their raw provider payloads carry the person's email/name/
  // card-last4 — scrub those now instead of waiting out the retention window.
  // provider_snapshot may re-fill from the daily export while the object is
  // still inside the snapshot window; the retention sweep re-scrubs erased
  // users daily until it ages out.
  await db.execute(
    sql`UPDATE webhook_event SET raw_body = NULL, payload = NULL, user_id = NULL WHERE user_id = ${userId}`
  );
  await db.execute(sql`UPDATE provider_snapshot SET payload = '{}'::jsonb WHERE user_id = ${userId}`);

  return { chats };
}

/**
 * Erase content for every account deleted longer ago than the retention window.
 *
 * Driven from the daily retention sweep. Never throws — a per-account failure is
 * reported and leaves that tombstone UNSTAMPED, which is what causes the next tick
 * to retry it. Content erasure is only ever marked done after every delete for that
 * account succeeded, so "stamped" genuinely means "erased".
 */
export async function eraseExpiredDeletedAccounts(opts?: {
  retentionDays?: number;
  limit?: number;
  /** Test seam: the per-account eraser. Defaults to `eraseAccountContent`. Exists so
   *  a test can inject a FAILING erase and prove the tombstone is left unstamped —
   *  the contract that makes a crash mid-erase safe. No production caller passes it. */
  erase?: (userId: string) => Promise<unknown>;
}): Promise<AccountErasureResult> {
  const cutoff = deletedAccountCutoffIso(opts?.retentionDays);
  const limit = Math.max(1, opts?.limit ?? ERASE_ACCOUNTS_PER_RUN);

  // `deletedAt` / `contentErasedAt` are ISO-8601, for which a lexical compare IS a
  // chronological one — so the window is a plain string comparison on the jsonb doc.
  // The `contentErasedAt IS NULL` half is the idempotency predicate: a stamped doc
  // stops matching, so the sweep terminates and re-runs are no-ops.
  const { rows } = await db.execute<{ id: string }>(sql`
    SELECT id FROM ${sql.identifier(AUDIT_TABLE)}
     WHERE (data->>'deletedAt') < ${cutoff}
       AND (data->>'contentErasedAt') IS NULL
     ORDER BY (data->>'deletedAt') ASC
     LIMIT ${limit}
  `);

  const result: AccountErasureResult = { scanned: rows.length, erased: 0, failed: 0 };
  for (const row of rows) {
    try {
      await (opts?.erase ?? eraseAccountContent)(row.id);
      // Stamp only AFTER every delete succeeded. mutateDoc (not writeDoc) because
      // this is a read-modify-write of a doc that carries fields we must not lose.
      await mutateDoc(
        AUDIT_TABLE,
        row.id,
        (current) => ({
          userId: current?.userId ?? row.id,
          email: current?.email ?? null,
          name: current?.name ?? null,
          deletedAt: current?.deletedAt ?? new Date().toISOString(),
          contentErasedAt: new Date().toISOString(),
        }),
        DeletedAccountSchema
      );
      result.erased++;
    } catch (err) {
      result.failed++;
      // The account is already gone, so nobody can retry this by hand — it must
      // reach ops. The tombstone stays unstamped, so the next tick tries again.
      reportError("account.erase-content", err, { userId: row.id });
      console.error("[account-erasure] failed to erase content for", row.id, err);
    }
  }
  return result;
}
