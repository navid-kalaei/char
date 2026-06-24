import { z } from "zod";
import { writeDoc } from "../db/doc-store";

/**
 * What happens OUTSIDE the auth DB when a user deletes their account. Better
 * Auth has already removed the user/session/account rows (this runs as the
 * deleteUser afterDelete hook), so the login identity is gone and the email is
 * free to register again — a re-signup mints a NEW user id, which keys a new
 * (empty) data set and a new ST handle, i.e. a genuinely fresh account.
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
}
