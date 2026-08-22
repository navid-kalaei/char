import { randomUUID } from "crypto";
import { and, eq } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): this module is also loaded by the
// strip-only script loader (scripts/ts-register.mjs), which honours neither the
// "@/" alias nor a bare directory import.
import { db, userSecret } from "@/db/index";
// The at-rest AES-256-GCM seam — shared with the managed-catalog credentials
// store (billing/char-catalog.ts) so both encrypt with the identical format+key.
import { encryptString, decryptString } from "@/lib/crypto/secret-box";

/**
 * Provider API-key storage — char-owned, encrypted, in Postgres.
 *
 * One row per (user, source) in `user_secret`; the value is encrypted at rest
 * (AES-256-GCM) so a DB dump never exposes a raw key. The encryption key derives
 * from CHAR_SECRETS_KEY (or BETTER_AUTH_SECRET). This module is the single seam
 * every secret operation funnels through; `readSecretValue` returns the raw key
 * for direct-to-provider inference.
 */

// Declared with the zod schema the client parses this projection with, so the
// masked-handle shape has exactly one definition (lib/validators.ts is a pure
// leaf — safe to import from this server-only module).
import type { SecretState } from "@/lib/validators";
export type { SecretState };

// ── At-rest encryption (AES-256-GCM) ─────────────────────────────────────────
// The encrypt/decrypt primitives moved to lib/crypto/secret-box.ts (shared with
// the managed-catalog credentials store). Local aliases keep the call sites below
// unchanged; the wire format + key are identical, so existing rows still decrypt.
const encrypt = encryptString;
const decrypt = decryptString;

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

/**
 * Drop EVERY stored credential for one user — the account-deletion purge.
 *
 * Runs immediately on delete rather than waiting out the content-retention
 * window, because the window's justification does not apply here: chats are
 * kept so an abuse report or chargeback that surfaces later can be answered,
 * and a provider API key is not evidence of anything. Holding a deleted
 * person's BYOK credential is pure liability — for them and for us.
 *
 * Returns the row count so the caller can log it, and is idempotent (a second
 * run deletes nothing), which is what makes the delete hook safe to retry.
 */
export async function deleteAllSecretsForUser(userId: string): Promise<number> {
  const rows = await db
    .delete(userSecret)
    .where(eq(userSecret.userId, userId))
    .returning({ secretKey: userSecret.secretKey });
  return rows.length;
}
