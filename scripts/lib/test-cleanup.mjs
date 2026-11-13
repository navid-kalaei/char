// The ONE test-footprint cleanup (docs/operations/test-db-hygiene.md).
//
// Every DB-backed suite used to hand-roll its own DELETE list, and the lists
// drifted 12 ways (dead table names, wrong predicate columns, missing tables,
// notifications keyed by a RECIPIENT the run-user sweep can never reach). This
// module is the single list. A suite passes what it knows — run-user ids/email
// pattern, the public ids it published, its card/avatar prefixes — and the
// helper deletes everything that footprint can have produced, side-effect rows
// included, in FK-safe order.
//
// Rules that keep this correct:
//  1. Collect user ids DURING the run (`ids`), not only by email at cleanup
//     time — a suite that deletes an account mid-test (the "doomed" pattern)
//     otherwise strands everything that account owned.
//  2. Failures are LOGGED, never swallowed: `.catch(() => {})` is how six
//     tables leaked for months. Cleanup still never throws (a broken wipe must
//     not mask the suite's own result).
//  3. A new user-keyed table gets added HERE, nowhere else. The residue guard
//     (scripts/db-residue-tests.mjs) fails when this list falls behind.

import { removeAvatarBlobsWithPrefix } from "./test-avatars.mjs";

/** Tables keyed by `user_id`, deleted in this order (children with an FK or a
 *  subquery dependency are handled explicitly before this loop runs). */
const USER_ID_TABLES = [
  "user_secret",
  "user_crypto", // private-chat key records (wrapped keys only)
  // The CSAM upload screen's sealed quarantine (survives erasure in PRODUCT
  // code; a test footprint is wiped like any other row).
  "upload_quarantine",
  // L1 legal holds (no FK by design — a hold outlives the user in product).
  "legal_hold",
  "character_pointer",
  // image_render_task references generated_image.id (no FK) and the subject
  // tables (FK cascade) — wipe it before the image rows it points at.
  "image_render_task",
  "generated_image",
  "chat_memory_job",
  // studio_turn cascades off studio_session.id, but both carry user_id — wipe
  // turns first so the session delete never races the FK.
  "studio_turn",
  "studio_session",
  "studio_active",
  // chat_message / message_swipe / chat_memory_entity / chat_scene_state
  // cascade off chat.id.
  "chat",
  "chat_active",
  "character_archive",
  "chat_archive",
  "chat_deleted",
  "character_imported",
  // Creator: creator_cast_member FKs into BOTH creator_idea and
  // character_lineage, so it must go before either of them. Portrait batches
  // FK the member only.
  "creator_portrait_batch",
  "creator_cast_member",
  "creator_suggestion",
  "creator_deal",
  "creator_idea",
  "character_lineage", // after character_lineage_history / character_remix below
  "persona_pref",
  "persona",
  "lorebook", // cascades lorebook_entry / lorebook_character
  "vector_memory",
  "usage_event",
  "analytics_event",
  "chat_rate_hit",
  "promo_redemption", // before wallet_* — promo grants reference the ledger by ref_id
  "webhook_event", // archived payloads carry best-effort user attribution
  "provider_snapshot", // ditto (daily provider export)
  "privacy_pass",
  "wallet_ledger",
  "wallet_reserve",
  "wallet",
  "payment_topup",
  "payment_customer",
  "llm_task_run",
  "pending_trace_erasure",
  "user_achievement",
  "user_moment",
];

/** Doc-store tables keyed by `id` = userId. */
const ID_TABLES = ["user_settings"];

/**
 * Delete everything a test run left behind.
 *
 * @param {{query(sql: string, params?: unknown[]): Promise<any>}} pool
 * @param {{
 *   emailLike?: string,        // e.g. `charnotif-${RUN}%@local.dev`
 *   ids?: string[],            // user ids collected DURING the run (rule 1)
 *   publicIds?: string[],      // public ids of published_* rows the run created
 *   cardIdLike?: string,       // character_card.card_id prefix, e.g. `charnotif${RUN}%`
 *   lineageIdLike?: string,    // character_lineage.id prefix for fixture rows
 *                              // owned by fake user ids (e.g. 'chatfork-admin')
 *   avatarHashPrefix?: string, // avatar blobs `<prefix>*.avatar` + `.avatar<width>` derivatives
 *   keepUsers?: boolean,       // leave the `user` rows (reusable accounts)
 * }} opts
 * @returns {Promise<{failures: string[]}>}
 */
export async function wipeTestFootprint(pool, opts) {
  const {
    emailLike,
    ids: passedIds = [],
    publicIds = [],
    cardIdLike,
    lineageIdLike,
    avatarHashPrefix,
    keepUsers = false,
  } = opts;

  const failures = [];
  const del = async (label, sql, params) => {
    try {
      await pool.query(sql, params);
    } catch (err) {
      failures.push(label);
      console.error(`[test-cleanup] ${label} failed:`, err?.message ?? err);
    }
  };

  // Rule 1: union the tracked ids with whatever the email pattern still matches.
  const ids = new Set(passedIds);
  if (emailLike) {
    try {
      const r = await pool.query(`SELECT id FROM "user" WHERE email LIKE $1`, [emailLike]);
      for (const row of r.rows) ids.add(row.id);
    } catch (err) {
      failures.push("resolve-ids");
      console.error("[test-cleanup] resolving run users failed:", err?.message ?? err);
    }
  }
  const idArr = [...ids];
  // `pubIds` also matches `<publicId>:<seq>` targets (chat_message reactions).
  const pubIds = publicIds;

  // ── Cross-user side-effect tables: keyed by recipient/target, so the run-user
  //    sweep alone can never fully reach them. This is the class that produced
  //    the phantom "8 new comments" notification.
  if (idArr.length || pubIds.length) {
    const both = [idArr, pubIds];
    await del(
      "notification",
      `DELETE FROM notification
        WHERE user_id = ANY($1) OR last_actor_user_id = ANY($1)
           OR target_id = ANY($2) OR split_part(target_id, ':', 1) = ANY($2)`,
      both,
    );
    await del(
      "entity_view",
      `DELETE FROM entity_view
        WHERE viewer_hash = ANY(SELECT 'u:' || unnest($1::text[])) OR target_id = ANY($2)`,
      both,
    );
    await del(
      "reaction",
      `DELETE FROM reaction
        WHERE user_id = ANY($1)
           OR target_id = ANY($2) OR split_part(target_id, ':', 1) = ANY($2)`,
      both,
    );
    await del(
      "comment",
      `DELETE FROM comment WHERE user_id = ANY($1) OR target_id = ANY($2)`,
      both,
    );
    await del(
      "favorite",
      `DELETE FROM favorite WHERE user_id = ANY($1) OR target_id = ANY($2)`,
      both,
    );
    await del(
      "content_report",
      `DELETE FROM content_report
        WHERE reporter_user_id = ANY($1)
           OR target_id = ANY($2) OR split_part(target_id, ':', 1) = ANY($2)`,
      both,
    );
    await del(
      "moderation_action",
      `DELETE FROM moderation_action
        WHERE admin_user_id = ANY($1)
           OR target_id = ANY($2) OR split_part(target_id, ':', 1) = ANY($2)`,
      both,
    );
  }

  if (idArr.length || pubIds.length) {
    // ── Published children before their parents (FKs).
    await del(
      "published_chat_message",
      `DELETE FROM published_chat_message WHERE published_chat_id IN
         (SELECT public_id FROM published_chat
           WHERE publisher_user_id = ANY($1) OR public_id = ANY($2))`,
      [idArr, pubIds],
    );
    await del(
      "published_character_version",
      `DELETE FROM published_character_version WHERE public_id IN
         (SELECT public_id FROM published_character
           WHERE source_user_id = ANY($1) OR public_id = ANY($2)
              OR (${lineageIdLike ? "source_lineage_id LIKE $3" : "false"}))`,
      lineageIdLike ? [idArr, pubIds, lineageIdLike] : [idArr, pubIds],
    );
    await del(
      "published_persona_version",
      `DELETE FROM published_persona_version WHERE public_id IN
         (SELECT public_id FROM published_persona
           WHERE source_user_id = ANY($1) OR public_id = ANY($2))`,
      [idArr, pubIds],
    );
    await del(
      "character_remix",
      `DELETE FROM character_remix
        WHERE source_public_id = ANY($2)
           OR lineage_id IN (SELECT id FROM character_lineage WHERE user_id = ANY($1))
           OR (${lineageIdLike ? "lineage_id LIKE $3" : "false"})`,
      lineageIdLike ? [idArr, pubIds, lineageIdLike] : [idArr, pubIds],
    );

    // ── The materialised Discover rankings (keyed by catalog public id, no
    // user column): rows for a publication about to be deleted. The refresh
    // would drop them on its next pass; the residue check would not see them.
    await del(
      "discover_ranking",
      `DELETE FROM discover_ranking
        WHERE public_id = ANY($2)
           OR public_id IN (SELECT public_id FROM published_character
                             WHERE source_user_id = ANY($1) OR public_id = ANY($2)
                                OR (${lineageIdLike ? "source_lineage_id LIKE $3" : "false"}))`,
      lineageIdLike ? [idArr, pubIds, lineageIdLike] : [idArr, pubIds],
    );

    // ── Paid characters. Both tables FK published_character, so they go before
    // it; character_lineage.unlock_id FKs character_unlock and lineages are
    // only deleted in the loop below, so the stamp is cleared first. An unlock
    // is in the footprint when the BUYER, the SELLER or the PUBLICATION is.
    const paidScope = `user_id = ANY($1) OR seller_user_id = ANY($1) OR public_id = ANY($2)
           OR public_id IN (SELECT public_id FROM published_character
                             WHERE source_user_id = ANY($1)
                                OR (${lineageIdLike ? "source_lineage_id LIKE $3" : "false"}))`;
    const paidParams = lineageIdLike ? [idArr, pubIds, lineageIdLike] : [idArr, pubIds];
    await del(
      "character_lineage.unlock_id",
      `UPDATE character_lineage SET unlock_id = NULL
        WHERE unlock_id IN (SELECT id FROM character_unlock WHERE ${paidScope})`,
      paidParams,
    );
    await del("character_unlock", `DELETE FROM character_unlock WHERE ${paidScope}`, paidParams);
    await del(
      "character_price_change",
      `DELETE FROM character_price_change
        WHERE actor_user_id = ANY($1) OR public_id = ANY($2)
           OR public_id IN (SELECT public_id FROM published_character
                             WHERE source_user_id = ANY($1)
                                OR (${lineageIdLike ? "source_lineage_id LIKE $3" : "false"}))`,
      paidParams,
    );

    // ── Published parents.
    await del(
      "published_image",
      `DELETE FROM published_image
        WHERE publisher_user_id = ANY($1) OR public_id = ANY($2)
           OR character_public_id = ANY($2)`,
      [idArr, pubIds],
    );
    await del(
      "published_chat",
      `DELETE FROM published_chat
        WHERE publisher_user_id = ANY($1) OR public_id = ANY($2)`,
      [idArr, pubIds],
    );
    await del(
      "published_persona",
      `DELETE FROM published_persona
        WHERE source_user_id = ANY($1) OR public_id = ANY($2)`,
      [idArr, pubIds],
    );
    await del(
      "published_character",
      `DELETE FROM published_character
        WHERE source_user_id = ANY($1) OR public_id = ANY($2)
           OR (${lineageIdLike ? "source_lineage_id LIKE $3" : "false"})`,
      lineageIdLike ? [idArr, pubIds, lineageIdLike] : [idArr, pubIds],
    );

    // ── Lineage children before character_lineage in the loop below.
    await del(
      "character_lineage_history",
      `DELETE FROM character_lineage_history
        WHERE lineage_id IN (SELECT id FROM character_lineage WHERE user_id = ANY($1))
           OR (${lineageIdLike ? "lineage_id LIKE $2" : "false"})`,
      lineageIdLike ? [idArr, lineageIdLike] : [idArr],
    );
    if (lineageIdLike) {
      // Fixture lineages owned by fake user ids ('chatpub-admin' etc.).
      await del(
        "character_lineage (fixture)",
        `DELETE FROM character_lineage WHERE id LIKE $1`,
        [lineageIdLike],
      );
    }
  }

  // ── Actor-keyed audit trails: the column is `actor_user_id`, not `user_id`,
  //    so the loop below cannot reach them — but the residue guard scans every
  //    `%_user_id` column, so a row left here fails `test:db-residue`. Written
  //    by any suite that touches an admin prompt door (a `view_runs` access
  //    record is logged even for a read that returns nothing).
  if (idArr.length) {
    await del(
      "llm_prompt_audit",
      `DELETE FROM llm_prompt_audit WHERE actor_user_id = ANY($1)`,
      [idArr],
    );
    // Playground test runs are keyed by the ADMIN who ran them (created_by).
    await del(
      "llm_prompt_test_run",
      `DELETE FROM llm_prompt_test_run WHERE created_by = ANY($1)`,
      [idArr],
    );
    await del(
      "llm_flow_run",
      `DELETE FROM llm_flow_run WHERE created_by = ANY($1)`,
      [idArr],
    );
  }

  // ── The plain user-keyed tables.
  if (idArr.length) {
    for (const t of ID_TABLES) {
      await del(t, `DELETE FROM ${t} WHERE id = ANY($1)`, [idArr]);
    }
    for (const t of USER_ID_TABLES) {
      await del(t, `DELETE FROM ${t} WHERE user_id = ANY($1)`, [idArr]);
    }
    await del(
      "deleted_account_audit",
      `DELETE FROM deleted_account_audit WHERE id = ANY($1)`,
      [idArr],
    );
  }

  // ── Content-addressed stores, reachable only by the run's prefix. Cards the
  //    APP minted (rename/edit → 32-hex ids) stay behind by design: they are
  //    deduped, shared, user-free bytes — the store's accepted cost.
  if (cardIdLike) {
    // Pointer rows for fixture cards owned by fake user ids ('chatpub-admin'
    // etc.) — keyed (card_id, user_id), so the run-user loop can't reach them.
    await del(
      "character_pointer (fixture)",
      `DELETE FROM character_pointer WHERE card_id LIKE $1`,
      [cardIdLike],
    );
    await del("character_card_label", `DELETE FROM character_card_label WHERE card_id LIKE $1`, [
      cardIdLike,
    ]);
    await del("character_card", `DELETE FROM character_card WHERE card_id LIKE $1`, [cardIdLike]);
  }
  // Fixture avatars are blob-store files, not rows (test-avatars.mjs).
  if (avatarHashPrefix) {
    try {
      removeAvatarBlobsWithPrefix(avatarHashPrefix);
    } catch (err) {
      failures.push("avatar blobs");
      console.error("[test-cleanup] avatar blobs failed:", err?.message ?? err);
    }
  }

  // ── Last: the accounts themselves. account/session/twoFactor cascade off
  //    user; `verification` does NOT (token-keyed, Better Auth expires it).
  if (!keepUsers && (idArr.length || emailLike)) {
    await del(
      "user",
      `DELETE FROM "user" WHERE id = ANY($1)${emailLike ? " OR email LIKE $2" : ""}`,
      emailLike ? [idArr, emailLike] : [idArr],
    );
  }

  if (failures.length) {
    console.error(`[test-cleanup] ${failures.length} statement(s) failed: ${failures.join(", ")}`);
  }
  return { failures };
}
