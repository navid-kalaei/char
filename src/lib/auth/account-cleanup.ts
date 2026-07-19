import { z } from "zod";
import { writeDoc } from "@/lib/db/doc-store";
import { deleteUserTaskRuns } from "@/lib/prompts/run-lifecycle";
import { reportError } from "@/lib/report-error";

/**
 * What happens OUTSIDE the auth DB when a user deletes their account. Better
 * Auth has already removed the user/session/account rows (this runs as the
 * deleteUser afterDelete hook), so the login identity is gone and the email is
 * free to register again — a re-signup mints a NEW user id, which keys a new
 * (empty) data set, i.e. a genuinely fresh account.
 *
 * The old content is deliberately RETAINED for admin/audit purposes:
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
const AUDIT_TABLE = "deleted_account_audit";

const DeletedAccountSchema = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  deletedAt: z.string(),
});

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
