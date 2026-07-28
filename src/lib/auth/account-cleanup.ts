import { z } from "zod";
import { writeDoc } from "@/lib/db/doc-store";
import { deleteUserTaskRuns } from "@/lib/prompts/run-lifecycle";
import { tombstoneUserPersonas } from "@/lib/community/published-personas";
import { tombstoneUserChats } from "@/lib/community/published-chats";
import { tombstoneUserComments } from "@/lib/community/comments";
import {
  tombstoneImagesForCharacter,
  tombstoneUserImages,
} from "@/lib/community/published-images";
import { tombstoneUserCharacters } from "@/lib/characters/published-catalog";
import { PUBLIC_LIBRARY_TAG } from "@/lib/characters/public-library-tag";
import { revalidateTag } from "next/cache";
import { reportError } from "@/lib/report-error";

/**
 * What happens OUTSIDE the auth DB when a user deletes their account. Better
 * Auth has already removed the user/session/account rows (this runs as the
 * deleteUser afterDelete hook), so the login identity is gone and the email is
 * free to register again — a re-signup mints a NEW user id, which keys a new
 * (empty) data set, i.e. a genuinely fresh account.
 *
 * Chat content is retained only for a BOUNDED window: `account-erasure.ts` erases
 * chats (and their messages, swipes, memory entities, scene snapshots, embeddings
 * and registries) once the tombstone is older than DELETED_ACCOUNT_RETENTION_DAYS,
 * driven from the daily retention sweep. The window exists so an abuse report or
 * chargeback that surfaces after deletion can still be investigated; it is NOT
 * indefinite retention (sweep #3). Billing and analytics rows survive — financial
 * records and content-free metadata respectively.
 *
 * What remains RETAINED for admin/audit purposes:
 *  - a deleted_account_audit tombstone (a Postgres doc keyed by the old user
 *    id) so an auditor can still map the opaque id to who owned it and when it
 *    was deleted (the auth rows that held that mapping are gone).
 *
 * Retained data can never re-attach to a future account: ids are never
 * reused, and nothing scans by old id — every lookup is by the verified
 * session's own id. Each step is best-effort: a failure is logged, never
 * surfaced as a half-deleted account the user can still log into.
 *
 * ONE exception to the retain-for-audit posture: `llm_task_run` rows CASCADE-
 * DELETE with the account (R15b). Task run logs store raw user-authored content
 * on an intimate-content platform and are a legal/ToS hard requirement to purge
 * — Postgres is the authoritative delete; the platform trace is cleared best-
 * effort inside deleteUserTaskRuns. This is deliberately NOT retained.
 *
 * "Best-effort" for the DERIVED copy does not mean "at most once": deleteUserTaskRuns
 * records the erasure obligation in `pending_trace_erasure` BEFORE attempting it, and
 * the daily retention sweep re-drives it until a pass verifies the copy is empty
 * (sweep #11). So a crash here, a budget overrun, or a dead platform defers the
 * erasure — it never drops it.
 */
export const AUDIT_TABLE = "deleted_account_audit";

export const DeletedAccountSchema = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  deletedAt: z.string(),
  /** Set by the deferred content erasure (account-erasure.ts) once this account's
   *  chats are gone. Absent/null = content still within its retention window, or
   *  erasure hasn't succeeded yet — the sweep's idempotency predicate keys on this,
   *  so it must only ever be written AFTER a fully successful erase. Optional so
   *  tombstones written before the sweep existed still validate on read. */
  contentErasedAt: z.string().nullish(),
});

export type DeletedAccount = z.infer<typeof DeletedAccountSchema>;

export async function retireDeletedUser(user: {
  id: string;
  email?: string | null;
  name?: string | null;
}): Promise<void> {
  // Tombstone: who owned this id, deleted when — an audit record that survives
  // the auth-row deletion.
  try {
    await writeDoc(
      AUDIT_TABLE,
      user.id,
      {
        userId: user.id,
        email: user.email ?? null,
        name: user.name ?? null,
        deletedAt: new Date().toISOString(),
      },
      DeletedAccountSchema
    );
  } catch (err) {
    console.error("[account] failed to write deletion tombstone for", user.id, err);
  }

  // Community §5: tombstone every published persona this account owned. The
  // private `persona` rows are already gone (DB cascade with the auth row), so
  // the app-level delete path — and its author tombstone — never ran; without
  // this, the public pages would stay LIVE, orphaned from any account. The
  // `account` tombstone keeps the chain intact (published chats that pinned a
  // version keep rendering) while the content itself stops being public.
  try {
    const n = await tombstoneUserPersonas(user.id);
    if (n > 0) console.warn(`[account] tombstoned ${n} published persona(s) for`, user.id);
  } catch (err) {
    // Orphaned public content after a deletion request is a privacy/ToS gap the
    // user can no longer fix themselves — alert, don't just log.
    console.error("[account] failed to tombstone published personas for", user.id, err);
    reportError("account.tombstone-personas", err, { userId: user.id });
  }

  // Community §5, same treatment for published chats (slice 4a): the private
  // chat rows carry no FK to the auth row, so no cascade ever reaches the
  // app-level delete path — without this the stories would stay live, orphaned.
  try {
    const n = await tombstoneUserChats(user.id);
    if (n > 0) console.warn(`[account] tombstoned ${n} published chat(s) for`, user.id);
  } catch (err) {
    console.error("[account] failed to tombstone published chats for", user.id, err);
    reportError("account.tombstone-chats", err, { userId: user.id });
  }

  // Community §5, same treatment for published characters (slice 5a). Note this
  // is the one content type that was public BEFORE the tombstone contract
  // existed — admin-curated catalog rows are owned by an admin account, so a
  // deleted admin's curated characters tombstone here too. That is §5's rule as
  // written ("account deletion → tombstone ALL the user's published content");
  // the catalog's account-independence (published-catalog.ts) is about a row
  // surviving deletion, not about staying LIVE after it.
  try {
    const removed = await tombstoneUserCharacters(user.id);
    if (removed.length > 0) {
      console.warn(`[account] tombstoned ${removed.length} published character(s) for`, user.id);
      // §5 cascade: a removed character takes its published images with it —
      // including images OTHER users published on its page, whose only context
      // was that page (their private copies are untouched).
      for (const publicId of removed) await tombstoneImagesForCharacter(publicId, "account");
      revalidateTag(PUBLIC_LIBRARY_TAG, "max");
    }
  } catch (err) {
    console.error("[account] failed to tombstone published characters for", user.id, err);
    reportError("account.tombstone-characters", err, { userId: user.id });
  }

  // Community §5, same treatment for published images (slice 5c). This one also
  // purges the CDN and drops the R2 objects that nothing else references — a
  // deletion request has to stop the bytes being served, not just the page.
  try {
    const n = await tombstoneUserImages(user.id);
    if (n > 0) console.warn(`[account] tombstoned ${n} published image(s) for`, user.id);
  } catch (err) {
    console.error("[account] failed to tombstone published images for", user.id, err);
    reportError("account.tombstone-images", err, { userId: user.id });
  }

  // Community §5, same treatment for comments (slice 4b): a comment is public
  // UGC the deleted user wrote, so it goes with the rest of their content — the
  // placeholder holds the slot so replies underneath it keep their anchor, and
  // the body is never served again.
  try {
    const n = await tombstoneUserComments(user.id);
    if (n > 0) console.warn(`[account] tombstoned ${n} comment(s) for`, user.id);
  } catch (err) {
    console.error("[account] failed to tombstone comments for", user.id, err);
    reportError("account.tombstone-comments", err, { userId: user.id });
  }

  // R15b cascade-delete: purge the user's LLM task run logs (raw intimate content).
  // Best-effort like every other step — a failure is logged, never re-thrown into
  // the delete flow (the auth rows are already gone).
  try {
    const n = await deleteUserTaskRuns(user.id);
    if (n > 0) console.warn(`[account] purged ${n} llm_task_run row(s) for`, user.id);
  } catch (err) {
    // A failed purge = raw intimate content persists after the account is gone (a
    // legal/ToS gap, R15b), so this must ALERT ops, not just log — the account is
    // already deleted, so the user can't retry it themselves.
    console.error("[account] failed to purge llm_task_run rows for", user.id, err);
    reportError("account.purge-task-runs", err, { userId: user.id });
  }
}
