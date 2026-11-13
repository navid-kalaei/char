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
import { heldUserIdsSubquery } from "@/lib/community/legal-hold";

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

/**
 * WHAT HAPPENS TO EVERY USER-KEYED TABLE WHEN AN ACCOUNT IS DELETED.
 *
 * This exists because the erasure sweep below is a hand-written list of DELETEs,
 * and nothing about adding a new user-keyed table forces anyone to think about
 * it. The retention *window* has a drift guard; the *coverage* had none, so a
 * new table holding conversation-grade content would simply never be erased —
 * silently, forever, on an 18+ platform. That is a privacy liability that grows
 * with the codebase rather than a bug that shows up once.
 *
 * `test:account-erasure` asserts this classification is EXHAUSTIVE against
 * `information_schema`: every table with a `user_id` column must appear in
 * exactly one bucket, and every name here must still exist. Add a table and the
 * suite fails until you say what happens to it — the schema equivalent of
 * `assertNever`.
 *
 * It is a POLICY DECLARATION, not a description of the code. Deciding a table
 * survives is a legitimate answer; leaving it unlisted is not. Where a `survives`
 * reason reads as a question rather than a decision, that is deliberate: those
 * are the open items in `docs/archive/reviews/open-gaps-2026-07-19.md`, now visible
 * instead of implicit.
 *
 * Better Auth's own tables (`user`, `session`, `account`, `verification`,
 * `twoFactor`, `rateLimit`) are absent on purpose — they key on `userId`/`id`,
 * they are owned by its migrator, and its own FK cascade removes them.
 */
export const ERASURE_COVERAGE = {
  /** Rows DELETED outright once the retention window closes. */
  erased: [
    "chat", // batched below; cascades messages, swipes, memory entities, scenes
    "chat_active",
    "chat_archive",
    "chat_deleted",
    "chat_memory_job",
    "vector_memory", // raw message text; no FK to chat, so no cascade reaches it
    "creator_idea", // + creator_suggestion / _deal / _cast_member / _portrait_batch by FK
    "creator_suggestion",
    "creator_deal",
    "creator_cast_member",
    "creator_portrait_batch",
    "llm_task_run", // purged IMMEDIATELY by retireDeletedUser, not on this sweep
    "user_secret", // ditto: a BYOK credential is liability, never evidence
    "user_crypto", // the WRAPPED private-chat master key; goes with the chats it opens
  ],
  /** Rows KEPT (they are records), with their content-bearing columns cleared. */
  scrubbed: [
    "webhook_event", // raw_body/payload carry email/name/card-last4
    "provider_snapshot", // payload re-fills from the daily export until it ages out
  ],
  /** Rows kept in full. Each needs a REASON — "we didn't think about it" is not one. */
  survives: {
    wallet: "financial record — accounting + the chargeback window; holds no content",
    wallet_ledger: "financial record; append-only audit of every credit/debit",
    wallet_reserve: "financial record; the reserve/settle audit trail",
    privacy_pass: "financial record — what each Privacy Pass period bought (its debit is in wallet_ledger); holds no content",
    character_unlock: "financial record — which paid character each unlock debit bought, and who sold it; holds no content",
    payment_customer: "financial record — the provider-side customer link",
    payment_topup: "financial record — the PI-vs-Checkout double-credit gate",
    promo_redemption: "financial record — proves a grant was issued once",
    usage_event: "billing + Discover ranking input; denormalized, holds no prose",
    analytics_event: "behavioral metadata, no content; deleting it holes historical funnels",
    chat_rate_hit: "abuse-control counter, no content",
    pending_trace_erasure: "the erasure QUEUE itself — deleting it would strand the work",
    character_lineage: "library asset, not conversation (open policy question)",
    character_pointer: "library asset — the entitlement to a shared, deduped card",
    character_archive: "library asset — an id-set registry over the above",
    character_imported: "library asset — the trust flag over the above",
    persona: "library asset, not conversation (open policy question)",
    persona_pref: "library asset — the active/default pointer",
    lorebook: "library asset, not conversation (open policy question)",
    generated_image: "library asset; bytes are content-addressed and may be shared",
    studio_session: "library asset — the studio's own history; rides the studio_turn decision",
    studio_turn:
      "OPEN — holds user-typed image prompts, which are conversation-grade. " +
      "Options + cost in docs/archive/reviews/open-gaps-2026-07-19.md (library-assets entry)",
    studio_active: "pointer only, no content",
    comment: "public prose; tombstoned by the §5 cascade rather than deleted",
    reaction: "public social signal, no prose",
    favorite: "public social signal, no prose",
    notification: "public social signal; tombstoned with its target",
    legal_hold:
      "the HOLD itself — it is what stops this sweep (and every other destructive path) for a held account; " +
      "release is a write, the row is the audit (lib/community/legal-hold.ts)",
    upload_quarantine:
      "EVIDENCE — a CSAM-hash-matched upload under 18 U.S.C. § 2258A preservation (one year); " +
      "never served, never erased with the account (lib/images/csam-quarantine.ts; L1 legal hold attaches here)",
  },
} as const;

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
 *    `character_card` and the avatar blobs are content-addressed and SHARED across
 *    users, so deleting them would corrupt other users' libraries and Discover.
 *    Whether user-authored cards, personas and lorebooks should also expire is a
 *    separate policy question (see docs/archive/reviews/open-gaps-2026-07-19.md).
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

  // The private-chat key record: wrapped keys only (the server can open none of
  // it), but it is what opens the ciphertext chats erased above — it goes with
  // them, on the same window.
  await db.execute(sql`DELETE FROM user_crypto WHERE user_id = ${userId}`);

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
       -- L1: a held account is never erased; it stays unstamped and is picked
       -- up again by the first sweep after the hold is released or expires.
       AND id NOT IN (${heldUserIdsSubquery()})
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
