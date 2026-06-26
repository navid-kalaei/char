import { randomBytes, randomUUID, scryptSync, createCipheriv, createDecipheriv } from "crypto";
import { and, eq } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): this module is also loaded by the
// strip-only script loader (scripts/ts-register.mjs), which honours neither the
// "@/" alias nor a bare directory import.
import { db, userSecret } from "../db/index";

/**
 * Provider API-key storage — char-owned, encrypted, in Postgres.
 *
 * One row per (user, source) in `user_secret`; the value is encrypted at rest
 * (AES-256-GCM) so a DB dump never exposes a raw key. The encryption key derives
 * from CHAR_SECRETS_KEY (or BETTER_AUTH_SECRET). This module is the single seam
 * every secret operation funnels through; `readSecretValue` returns the raw key
 * for direct-to-provider inference.
 */

export interface SecretState {
  id: string;
  value: string; // masked — never the raw key
  label: string;
  active: boolean;
}

// ── At-rest encryption (AES-256-GCM) ─────────────────────────────────────────
const ENC_PREFIX = "enc:v1:";

function encryptionKey(): Buffer {
  const secret = process.env.CHAR_SECRETS_KEY || process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error(
      "char secret store needs CHAR_SECRETS_KEY or BETTER_AUTH_SECRET to encrypt keys at rest"
    );
  }
  return scryptSync(secret, "char-secrets-v1", 32);
}

function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ENC_PREFIX + [iv, tag, ct].map((b) => b.toString("base64")).join(":");
}

function decrypt(stored: string): string {
  if (!stored.startsWith(ENC_PREFIX)) return stored; // tolerate a plaintext legacy value
  const [ivB64, tagB64, ctB64] = stored.slice(ENC_PREFIX.length).split(":");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(ctB64, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

function maskKey(raw: string): string {
  const tail = raw.length > 4 ? raw.slice(-4) : "";
  return `••••••${tail}`;
}

// ── Schema ───────────────────────────────────────────────────────────────────
// user_secret is owned by drizzle migrations (migrations/0000_baseline.sql); the
// table is guaranteed to exist by the boot-time migrator. Row types come from
// the schema (userSecret.$inferSelect) — no hand-maintained row interface.

// ── Public API (what the connection routes call) ─────────────────────────────

/** Masked view of every saved secret, keyed by source's secret id. */
export async function readMaskedSecrets(userId: string): Promise<Record<string, SecretState[]>> {
  const rows = await db
    .select({
      secretKey: userSecret.secretKey,
      entryId: userSecret.entryId,
      valueEnc: userSecret.valueEnc,
      label: userSecret.label,
    })
    .from(userSecret)
    .where(eq(userSecret.userId, userId));
  const out: Record<string, SecretState[]> = {};
  for (const r of rows) {
    out[r.secretKey] = [
      { id: r.entryId, value: maskKey(decrypt(r.valueEnc)), label: r.label, active: true },
    ];
  }
  return out;
}

/** Whether the user has ANY provider key saved (i.e. is a configured BYOK user). */
export async function hasAnySecret(userId: string): Promise<boolean> {
  const rows = await db
    .select({ entryId: userSecret.entryId })
    .from(userSecret)
    .where(eq(userSecret.userId, userId))
    .limit(1);
  return rows.length > 0;
}

/** Whether the user has a key saved for `secretKey`. */
export async function hasSecret(userId: string, secretKey: string): Promise<boolean> {
  if (!secretKey) return false;
  const rows = await db
    .select({ entryId: userSecret.entryId })
    .from(userSecret)
    .where(and(eq(userSecret.userId, userId), eq(userSecret.secretKey, secretKey)))
    .limit(1);
  return rows.length > 0;
}

/** The RAW key for a source — for direct provider calls. Null when not stored. */
export async function readSecretValue(userId: string, secretKey: string): Promise<string | null> {
  if (!secretKey) return null;
  const rows = await db
    .select({ valueEnc: userSecret.valueEnc })
    .from(userSecret)
    .where(and(eq(userSecret.userId, userId), eq(userSecret.secretKey, secretKey)))
    .limit(1);
  return rows[0] ? decrypt(rows[0].valueEnc) : null;
}

/** Save a key for a source (one row per source — upsert). Returns the entry id. */
export async function writeSecret(
  userId: string,
  secretKey: string,
  value: string,
  label: string
): Promise<{ id: string }> {
  const id = randomUUID();
  const valueEnc = encrypt(value);
  const updatedAt = Date.now();
  await db
    .insert(userSecret)
    .values({ userId, secretKey, entryId: id, valueEnc, label, updatedAt })
    .onConflictDoUpdate({
      target: [userSecret.userId, userSecret.secretKey],
      set: { entryId: id, valueEnc, label, updatedAt },
    });
  return { id };
}

/** Remove a saved key. With an id, only deletes when it matches the stored entry. */
export async function deleteSecret(userId: string, secretKey: string, id?: string): Promise<void> {
  const where = id
    ? and(
        eq(userSecret.userId, userId),
        eq(userSecret.secretKey, secretKey),
        eq(userSecret.entryId, id)
      )
    : and(eq(userSecret.userId, userId), eq(userSecret.secretKey, secretKey));
  await db.delete(userSecret).where(where);
}
