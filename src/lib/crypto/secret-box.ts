// At-rest string encryption (AES-256-GCM) — the ONE seam every secret-bearing
// store encrypts through, so a DB dump never exposes a raw key. Extracted from
// lib/secrets.ts (BYOK keys) so the managed-catalog credentials (char-catalog.ts)
// can reuse the EXACT same format + key without a second crypto implementation.
//
// The wire format (`enc:v1:` prefix, scrypt salt, iv/tag/ct base64 order) is
// FROZEN — existing user_secret rows were written by the old inline copy and must
// keep decrypting. Do not change ENC_PREFIX, the salt, or the field order.
//
// Pure leaf (only node `crypto`) so any store can import it without a cycle.

import { randomBytes, scryptSync, createCipheriv, createDecipheriv } from "crypto";

const ENC_PREFIX = "enc:v1:";

/** True iff `stored` is one of our ciphertexts (vs. a plaintext legacy value). */
export function isEncrypted(stored: string): boolean {
  return stored.startsWith(ENC_PREFIX);
}

function encryptionKey(): Buffer {
  const secret = process.env.CHAR_SECRETS_KEY || process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error(
      "char secret store needs CHAR_SECRETS_KEY or BETTER_AUTH_SECRET to encrypt keys at rest"
    );
  }
  return scryptSync(secret, "char-secrets-v1", 32);
}

/** Encrypt a UTF-8 string → `enc:v1:<iv>:<tag>:<ct>` (all base64). */
export function encryptString(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ENC_PREFIX + [iv, tag, ct].map((b) => b.toString("base64")).join(":");
}

/** Decrypt a value produced by `encryptString`. A non-prefixed (plaintext legacy)
 *  value is returned unchanged, so a store can migrate lazily. */
export function decryptString(stored: string): string {
  if (!isEncrypted(stored)) return stored; // tolerate a plaintext legacy value
  const [ivB64, tagB64, ctB64] = stored.slice(ENC_PREFIX.length).split(":");
  if (ivB64 === undefined || tagB64 === undefined || ctB64 === undefined) {
    throw new Error("Malformed encrypted value (expected iv:tag:ct).");
  }
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(ctB64, "base64")),
    decipher.final(),
  ]).toString("utf8");
}
