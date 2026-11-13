// The wire shape of a user's private-chat key record — the ONE declaration the
// browser (which creates and opens it, `crypto.ts`) and the server (which
// stores it and can never open it, `lib/privacy/user-crypto.ts`) both import.
// Pure and client-safe.
//
// Everything here is safe for the server to hold: a salt, public KDF
// parameters, and the master key WRAPPED twice — once by a key derived from the
// passphrase, once by a key derived from the recovery key. The passphrase, the
// recovery key, the derived keys and the unwrapped master key never leave the
// browser, and no request schema may name a field for them
// (`npm run test:private-crypto-guard`).

import { z } from "zod";
import { EnvelopeSchema } from "@/lib/private-chat/envelope";

/** OWASP's floor for PBKDF2-HMAC-SHA256 (owner decision). Stored per row, so a
 *  later raise — or a move to Argon2id — is a re-wrap, not a migration. */
export const PBKDF2_MIN_ITERATIONS = 600_000;
export const KDF_SALT_BYTES = 16;

export const KdfSchema = z.object({
  kdf: z.literal("pbkdf2-sha256"),
  kdfParams: z.object({
    iterations: z.number().int().min(PBKDF2_MIN_ITERATIONS).max(10_000_000),
  }),
  /** base64 of at least `KDF_SALT_BYTES` random bytes. */
  salt: z
    .string()
    .regex(/^[A-Za-z0-9+/]+={0,2}$/)
    .min(Math.ceil(KDF_SALT_BYTES / 3) * 4)
    .max(128),
});

/** A wrapped 256-bit key: the envelope of exactly 32 bytes. Bounded far below
 *  the message ceiling — a "wrapped key" field is not a place to park data. */
export const WRAPPED_KEY_MAX_CHARS = 128;
export const WrappedKeySchema = EnvelopeSchema.max(WRAPPED_KEY_MAX_CHARS);

/**
 * A PROOF OF KNOWLEDGE, not a key. The browser derives it with HKDF from the
 * same stretched secret as the wrapping key but under its own label
 * (`char/auth/v1` for the passphrase, `char/recovery-auth/v1` for the recovery
 * key), so it opens nothing and cannot be turned back into the wrapping key.
 * The server stores only its SHA-256 and demands the proof before it lets the
 * wraps be replaced — without it a stolen SESSION (no passphrase) could
 * overwrite both wraps and make every private chat permanently unopenable.
 * It gives the server nothing it did not already have: the wrapped master key
 * is already an offline test for a passphrase guess.
 * base64 of 32 bytes.
 */
export const AUTH_PROOF_BYTES = 32;
export const AuthProofSchema = z
  .string()
  .regex(/^[A-Za-z0-9+/]{43}=$/, "Expected a 32-byte proof.");

/** What the browser holds to unlock: the KDF inputs and the two wraps. This is
 *  what `GET` returns (with `version`) — never the proofs or their hashes. */
export const UserCryptoSchema = KdfSchema.extend({
  /** The master key sealed by the passphrase-derived key. */
  wrappedMasterKey: WrappedKeySchema,
  /** The same master key sealed by the recovery-key-derived key. */
  recoveryWrappedMasterKey: WrappedKeySchema,
}).strict();
export type UserCrypto = z.infer<typeof UserCryptoSchema>;

/** The stored record as the browser reads it: the above plus the
 *  optimistic-concurrency version a re-wrap (passphrase change) must present. */
export const UserCryptoRecordSchema = UserCryptoSchema.extend({
  version: z.number().int().min(1),
}).strict();
export type UserCryptoRecord = z.infer<typeof UserCryptoRecordSchema>;

/** Enrolment (`PUT`): the record plus the two proofs the server will ask for
 *  later. Strict — an unknown field (a stray secret) is refused, not dropped. */
export const UserCryptoEnrolSchema = UserCryptoSchema.extend({
  authProof: AuthProofSchema,
  recoveryAuthProof: AuthProofSchema,
}).strict();
export type UserCryptoEnrol = z.infer<typeof UserCryptoEnrolSchema>;

/** A passphrase change (`PATCH`): a new salt + KDF params + passphrase wrap and
 *  its proof. The recovery wrap is untouched unless the browser re-issues a
 *  recovery key with it (then both recovery fields travel together). */
export const UserCryptoRewrapSchema = KdfSchema.extend({
  wrappedMasterKey: WrappedKeySchema,
  /** The proof for the NEW passphrase. */
  authProof: AuthProofSchema,
  recoveryWrappedMasterKey: WrappedKeySchema.optional(),
  recoveryAuthProof: AuthProofSchema.optional(),
  /** Proof of the CURRENT passphrase or the CURRENT recovery key — whichever
   *  the user unlocked this change with. */
  currentProof: AuthProofSchema,
  /** The version this re-wrap was computed against (CAS). */
  version: z.number().int().min(1),
})
  .strict()
  .refine(
    (v) => (v.recoveryWrappedMasterKey === undefined) === (v.recoveryAuthProof === undefined),
    "A new recovery wrap and its proof travel together.",
  );
export type UserCryptoRewrap = z.infer<typeof UserCryptoRewrapSchema>;
