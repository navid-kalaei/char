import { pgTable, text, integer, bigint, jsonb } from "drizzle-orm/pg-core";

// user-crypto.ts — one row per user who enrolled in private chats
// (docs/roadmap/engineering/private-encrypted-chats.md §4, §5.1). Everything
// here is safe for the server to hold and useless to it: a salt, public KDF
// parameters, and the master key WRAPPED twice (by the passphrase-derived key
// and by the recovery-key-derived key) as `enc:v2:` envelopes. No column can
// ever hold a passphrase, a derived key or an unwrapped key.
//
// Set once (an insert-if-absent enrol); a passphrase change rewrites the wraps
// under a compare-and-set on `version` (lib/privacy/user-crypto.ts). No FK onto
// the Better-Auth `user` table (no app table has one); account erasure deletes
// the row (ERASURE_COVERAGE).

export const userCrypto = pgTable("user_crypto", {
  userId: text("user_id").primaryKey().notNull(),
  kdf: text().notNull(),
  /** zod-parsed on read (`KdfSchema` in lib/private-chat/user-crypto-schema.ts). */
  kdfParams: jsonb("kdf_params").notNull(),
  salt: text().notNull(),
  wrappedMasterKey: text("wrapped_master_key").notNull(),
  recoveryWrappedMasterKey: text("recovery_wrapped_master_key").notNull(),
  // SHA-256 (hex) of the browser's proof of knowledge of the passphrase / the
  // recovery key (`AuthProofSchema`). Never the proof itself, never returned.
  // A re-wrap must present a proof matching one of them (lib/privacy/user-crypto.ts).
  authProofHash: text("auth_proof_hash").notNull(),
  recoveryAuthProofHash: text("recovery_auth_proof_hash").notNull(),
  version: integer().default(1).notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});
