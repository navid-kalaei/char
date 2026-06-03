import fs from "fs/promises";
import { stAdmin } from "../st";
import { stHandle } from "./st-provision";
import { userDataDir, userDataPath } from "../user-paths";

/**
 * What happens OUTSIDE the auth DB when a user deletes their account. Better
 * Auth has already removed the user/session/account rows (this runs as the
 * deleteUser afterDelete hook), so the login identity is gone and the email is
 * free to register again — a re-signup mints a NEW user id, which keys a new
 * (empty) data dir and a new ST handle, i.e. a genuinely fresh account.
 *
 * The old content is deliberately RETAINED for admin/audit purposes:
 *  - data/users/<id> stays on disk, plus a deleted-account.json tombstone so
 *    an auditor can still map the opaque dir name to who owned it and when it
 *    was deleted (the auth rows that held that mapping are gone).
 *  - the mirrored SillyTavern account is disabled (not purged), keeping the
 *    characters/chats inspectable while closing any login path.
 *
 * Retained data can never re-attach to a future account: ids are never
 * reused, and nothing scans data/users — every lookup is by the verified
 * session's own id. Each step is best-effort: a failure is logged, never
 * surfaced as a half-deleted account the user can still log into.
 */
export async function retireDeletedUser(user: {
  id: string;
  email?: string | null;
  name?: string | null;
}): Promise<void> {
  // Tombstone: who owned this dir, deleted when. mkdir covers the user who
  // never wrote anything — the tombstone alone is still an audit record.
  try {
    await fs.mkdir(userDataDir(user.id), { recursive: true });
    await fs.writeFile(
      userDataPath(user.id, "deleted-account.json"),
      JSON.stringify(
        {
          userId: user.id,
          email: user.email ?? null,
          name: user.name ?? null,
          deletedAt: new Date().toISOString(),
        },
        null,
        2
      )
    );
  } catch (err) {
    console.error("[account] failed to write deletion tombstone for", user.id, err);
  }

  // Close the ST login path but keep its data dir. Same best-effort mirroring
  // as admin disable — a user who never touched ST has no account to disable.
  await stAdmin()
    .postJson("/api/users/disable", { handle: stHandle(user.id) })
    .catch((err) => console.warn("[account] ST disable mirror failed for", user.id, err));
}
