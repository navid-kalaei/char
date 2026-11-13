// The server half of a user's private-chat key record
// (docs/roadmap/engineering/private-encrypted-chats.md §4, §5.1). It STORES
// what the browser hands it — a salt, KDF parameters and the master key wrapped
// twice — and can open none of it: there is no key here and no decrypt for
// `enc:v2:` anywhere on the server. The wire shapes are `user-crypto-schema.ts`.
//
// Every query is keyed by the caller's own `userId` (from the session); there
// is no other id to address a row by.

import { createHash, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, userCrypto } from "@/db/index";
import {
  UserCryptoRecordSchema,
  type UserCryptoEnrol,
  type UserCryptoRecord,
  type UserCryptoRewrap,
} from "@/lib/private-chat/user-crypto-schema";
import { recipientForUser } from "@/lib/billing/notify";
import { sendEmailBestEffort } from "@/lib/email/send";
import {
  privateChatPassphraseChangedEmail,
  privateChatsEnabledEmail,
} from "@/lib/email/templates";

type Row = typeof userCrypto.$inferSelect;

/** What is stored for a proof of knowledge: SHA-256 (hex) of its 32 decoded
 *  bytes. The proof itself is never stored, logged or returned. */
export function proofHash(proof: string): string {
  return createHash("sha256").update(Buffer.from(proof, "base64")).digest("hex");
}

/** Does `proof` match EITHER stored hash? Constant-time, and both comparisons
 *  always run (no short-circuit), so neither timing nor the answer says which
 *  secret — passphrase or recovery key — was expected or matched. */
export function proofMatches(proof: string, stored: { authProofHash: string; recoveryAuthProofHash: string }): boolean {
  const got = Buffer.from(proofHash(proof), "hex");
  const eq = (hex: string) => {
    const want = Buffer.from(hex, "hex");
    return want.length === got.length && timingSafeEqual(want, got);
  };
  const a = eq(stored.authProofHash);
  const b = eq(stored.recoveryAuthProofHash);
  return a || b;
}

/** A stored row as the wire record — zod-parsed (the JSONB `kdf_params` and the
 *  envelopes are external input as far as a read is concerned). A row that
 *  fails is corrupt, not absent: it throws (rule 7), never reads as "not
 *  enrolled", which would invite a second enrolment over a lost one. */
function toRecord(row: Row): UserCryptoRecord {
  const parsed = UserCryptoRecordSchema.safeParse({
    kdf: row.kdf,
    kdfParams: row.kdfParams,
    salt: row.salt,
    wrappedMasterKey: row.wrappedMasterKey,
    recoveryWrappedMasterKey: row.recoveryWrappedMasterKey,
    version: row.version,
  });
  if (!parsed.success) throw new Error("user_crypto row failed validation");
  return parsed.data;
}

/** The caller's own record, or null when they never enrolled. */
export async function readUserCrypto(userId: string): Promise<UserCryptoRecord | null> {
  const rows = await db.select().from(userCrypto).where(eq(userCrypto.userId, userId)).limit(1);
  const row = rows[0];
  return row ? toRecord(row) : null;
}

/**
 * Enrol: SET-ONCE, enforced by the database — an insert-if-absent on the
 * `user_id` primary key, not a read-then-write, so two concurrent enrolments
 * cannot both land. Null = already enrolled (the route's 409); the existing
 * record is left exactly as it was.
 */
export async function enrolUserCrypto(userId: string, input: UserCryptoEnrol): Promise<UserCryptoRecord | null> {
  const now = Date.now();
  const rows = await db
    .insert(userCrypto)
    .values({
      userId,
      kdf: input.kdf,
      kdfParams: input.kdfParams,
      salt: input.salt,
      wrappedMasterKey: input.wrappedMasterKey,
      recoveryWrappedMasterKey: input.recoveryWrappedMasterKey,
      authProofHash: proofHash(input.authProof),
      recoveryAuthProofHash: proofHash(input.recoveryAuthProof),
      version: 1,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: userCrypto.userId })
    .returning();
  const row = rows[0];
  return row ? toRecord(row) : null;
}

export type RewrapResult =
  | { kind: "rewrapped"; record: UserCryptoRecord }
  /** `currentProof` matched neither stored proof — nothing written, and no
   *  hint which one was expected. */
  | { kind: "proof_mismatch" }
  /** The record moved since the browser read it (another device re-wrapped). */
  | { kind: "stale" }
  | { kind: "not_enrolled" };

/**
 * A passphrase change: new salt + KDF params + passphrase wrap + its proof
 * (and, only when the browser re-issued a recovery key, a new recovery wrap +
 * proof). Without proof of the CURRENT passphrase or recovery key nothing is
 * written: a stolen SESSION alone must not be able to replace the wraps and
 * make every private chat unopenable (enrolment is set-once — no re-enrol).
 *
 * One transaction: the row is locked (`FOR UPDATE`), the proof is compared in
 * constant time in Node (Postgres has no constant-time compare), then ONE
 * `UPDATE … WHERE version = $n` bumps the version — the compare-and-set still
 * lives in the statement, and the lock makes the check and the write atomic.
 */
export async function rewrapUserCrypto(userId: string, input: UserCryptoRewrap): Promise<RewrapResult> {
  return db.transaction(async (tx): Promise<RewrapResult> => {
    const current = (
      await tx
        .select({
          version: userCrypto.version,
          authProofHash: userCrypto.authProofHash,
          recoveryAuthProofHash: userCrypto.recoveryAuthProofHash,
        })
        .from(userCrypto)
        .where(eq(userCrypto.userId, userId))
        .for("update")
    )[0];
    if (!current) return { kind: "not_enrolled" };
    // Proof before version: a caller who can't prove knowledge learns nothing more.
    if (!proofMatches(input.currentProof, current)) return { kind: "proof_mismatch" };
    const rows = await tx
      .update(userCrypto)
      .set({
        kdf: input.kdf,
        kdfParams: input.kdfParams,
        salt: input.salt,
        wrappedMasterKey: input.wrappedMasterKey,
        authProofHash: proofHash(input.authProof),
        ...(input.recoveryWrappedMasterKey !== undefined && input.recoveryAuthProof !== undefined
          ? {
              recoveryWrappedMasterKey: input.recoveryWrappedMasterKey,
              recoveryAuthProofHash: proofHash(input.recoveryAuthProof),
            }
          : {}),
        version: sql`${userCrypto.version} + 1`,
        updatedAt: Date.now(),
      })
      .where(and(eq(userCrypto.userId, userId), eq(userCrypto.version, input.version)))
      .returning();
    const row = rows[0];
    return row ? { kind: "rewrapped", record: toRecord(row) } : { kind: "stale" };
  });
}

/** Security mails — receipts of a key event, not user-switchable, best-effort
 *  (a send failure never changes the outcome). They name the account and the
 *  event only: no chat, no character, no text. */
export async function sendUserCryptoEmail(userId: string, event: "enrolled" | "rewrapped"): Promise<void> {
  const who = await recipientForUser(userId);
  if (!who) return;
  const message =
    event === "enrolled"
      ? privateChatsEnabledEmail(who.email, who)
      : privateChatPassphraseChangedEmail(who.email, who);
  await sendEmailBestEffort(message, `privacy.${event}`);
}
