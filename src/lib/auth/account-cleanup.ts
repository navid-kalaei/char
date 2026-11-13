import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, privacyPass } from "@/db/index";
import { writeDoc } from "@/lib/db/doc-store";
import { deleteUserTaskRuns } from "@/lib/prompts/run-lifecycle";
import { tombstoneAllUserContent } from "@/lib/community/removal";
import { deleteAllSecretsForUser } from "@/lib/connection/secrets";
import { deleteAchievementsForUser } from "@/lib/achievements/unlock";
import { deleteMomentsForUser } from "@/lib/moments/store";
import { RefundSplitSchema, type RefundSplit } from "@/lib/billing/refund-policy";
import { alertPaymentAnomaly, reportError } from "@/lib/report-error";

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
  /** B4 slice 1: did the user tick "refund to my original payment method" in
   *  the delete dialog, and what the wallet looked like at that moment. Refunds
   *  are MANUAL — the operator reads this (and the Discord alert) and refunds in
   *  the Stripe dashboard; `charge.refunded` then claws the surviving wallet
   *  back. Nullish so tombstones predating the field still validate. */
  refundRequested: z.boolean().nullish(),
  refund: RefundSplitSchema.nullish(),
});

export type DeletedAccount = z.infer<typeof DeletedAccountSchema>;

export async function retireDeletedUser(
  user: {
    id: string;
    email?: string | null;
    name?: string | null;
  },
  opts: { refundRequested?: boolean; refund?: RefundSplit | null } = {}
): Promise<void> {
  // Tombstone: who owned this id, deleted when — an audit record that survives
  // the auth-row deletion.
  const refundRequested = opts.refundRequested ?? false;
  const refund = opts.refund ?? null;
  try {
    await writeDoc(
      AUDIT_TABLE,
      user.id,
      {
        userId: user.id,
        email: user.email ?? null,
        name: user.name ?? null,
        deletedAt: new Date().toISOString(),
        refundRequested,
        refund,
      },
      DeletedAccountSchema
    );
  } catch (err) {
    console.error("[account] failed to write deletion tombstone for", user.id, err);
  }

  // The wallet survives the account (financial record), so a Privacy Pass on
  // auto-renew would keep debiting money the operator may owe back as a refund.
  // FIRST money step; the sweep's EXISTS-user guard is the second belt.
  try {
    await db.update(privacyPass).set({ autoRenew: false, updatedAt: Date.now() }).where(eq(privacyPass.userId, user.id));
  } catch (err) {
    console.error("[account] failed to stop Privacy Pass renewal for", user.id, err);
    reportError("account.stop-pass-renewal", err, { userId: user.id });
  }

  // A refund request is a money obligation on an account nobody can log into
  // any more, so it goes to the operator channel, not just the tombstone. Also
  // fires when the split could not be read (refund === null): the operator must
  // look. `refId` is REQUIRED — the alert throttle keys on it, and without it
  // two deletions ten minutes apart share one slot and the second is dropped.
  if (refundRequested && (refund === null || refund.refundableMicro > 0)) {
    alertPaymentAnomaly("account-deletion-refund-requested", {
      refId: user.id,
      userId: user.id,
      email: user.email ?? null,
      stripeCustomerRef: refund?.stripeCustomerRef ?? null,
      refundableMicro: refund?.refundableMicro ?? null,
      availableMicro: refund?.availableMicro ?? null,
      reason: refund?.reason ?? "split_unavailable",
    });
  }

  // Community §5: "account deletion → tombstone ALL the user's published
  // content", via the ONE cascade engine (slice 7a — removal.ts owns the
  // matrix; ban executes the same sweep). Needed here because Better Auth's DB
  // cascade removes the private rows, so no app-level delete path — and no
  // author tombstone — ever runs; without this the public pages would stay
  // LIVE, orphaned from any account. Characters take their §5 cascade with
  // them (published images + featuring chats, other users' included), images
  // purge the CDN and drop unreferenced R2 objects, and attribution flattens
  // to "deleted user" at read time. Each step inside is individually
  // best-effort and reports its own failures; this outer catch is the backstop
  // for the engine itself.
  try {
    const swept = await tombstoneAllUserContent(user.id);
    if (swept.removed.length > 0) {
      console.warn(
        `[account] tombstoned ${swept.removed.length} published item(s) for`,
        user.id,
      );
    }
  } catch (err) {
    // Orphaned public content after a deletion request is a privacy/ToS gap the
    // user can no longer fix themselves — alert, don't just log.
    console.error("[account] failed to tombstone published content for", user.id, err);
    reportError("account.tombstone-content", err, { userId: user.id });
  }

  // Credentials go IMMEDIATELY, not on the retention sweep: the window exists so
  // a late abuse report or chargeback can still be answered, and a provider API
  // key answers neither. Keeping a deleted person's BYOK secret is liability
  // with no upside, so it is purged here beside the task-run logs.
  try {
    const n = await deleteAllSecretsForUser(user.id);
    if (n > 0) console.warn(`[account] purged ${n} stored credential(s) for`, user.id);
  } catch (err) {
    // The account is already gone, so the user cannot retry this themselves —
    // a surviving credential is a security gap that needs ops, not a log line.
    console.error("[account] failed to purge stored credentials for", user.id, err);
    reportError("account.purge-secrets", err, { userId: user.id });
  }

  // Achievements go with the account (no FK onto the auth table, so no DB
  // cascade). This runs only past auth.ts's beforeDelete legal-hold gate.
  try {
    const n = await deleteAchievementsForUser(user.id);
    if (n > 0) console.warn(`[account] purged ${n} achievement row(s) for`, user.id);
  } catch (err) {
    console.error("[account] failed to purge achievements for", user.id, err);
    reportError("account.purge-achievements", err, { userId: user.id });
  }

  // Server-owned moments (the Discord ask's show/dismiss memory): same shape.
  try {
    const n = await deleteMomentsForUser(user.id);
    if (n > 0) console.warn(`[account] purged ${n} user_moment row(s) for`, user.id);
  } catch (err) {
    console.error("[account] failed to purge moments for", user.id, err);
    reportError("account.purge-moments", err, { userId: user.id });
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
