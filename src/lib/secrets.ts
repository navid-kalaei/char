import { randomBytes, randomUUID, scryptSync, createCipheriv, createDecipheriv } from "crypto";
import { pgPool } from "./auth/db";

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

// ── Schema (lazy, idempotent — mirrors analytics-events / billing/db) ────────
const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS user_secret (
    user_id     TEXT   NOT NULL,
    secret_key  TEXT   NOT NULL,
    entry_id    TEXT   NOT NULL,
    value_enc   TEXT   NOT NULL,
    label       TEXT   NOT NULL DEFAULT '',
    updated_at  BIGINT NOT NULL,
    PRIMARY KEY (user_id, secret_key)
  )`;

let ensurePromise: Promise<void> | null = null;
function ensureTable(): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = pgPool.query(CREATE_TABLE).then(() => undefined).catch((err) => {
      ensurePromise = null; // allow a retry on a transient failure
      throw err;
    });
  }
  return ensurePromise;
}

interface SecretRow {
  secret_key: string;
  entry_id: string;
  value_enc: string;
  label: string;
}

// ── Public API (what the connection routes call) ─────────────────────────────

/** Masked view of every saved secret, keyed by source's secret id. */
export async function readMaskedSecrets(userId: string): Promise<Record<string, SecretState[]>> {
  await ensureTable();
  const { rows } = await pgPool.query<SecretRow>(
    `SELECT secret_key, entry_id, value_enc, label FROM user_secret WHERE user_id = $1`,
    [userId]
  );
  const out: Record<string, SecretState[]> = {};
  for (const r of rows) {
    out[r.secret_key] = [
      { id: r.entry_id, value: maskKey(decrypt(r.value_enc)), label: r.label, active: true },
    ];
  }
  return out;
}

/** Whether the user has a key saved for `secretKey`. */
export async function hasSecret(userId: string, secretKey: string): Promise<boolean> {
  if (!secretKey) return false;
  await ensureTable();
  const { rowCount } = await pgPool.query(
    `SELECT 1 FROM user_secret WHERE user_id = $1 AND secret_key = $2`,
    [userId, secretKey]
  );
  return (rowCount ?? 0) > 0;
}

/** The RAW key for a source — for direct provider calls. Null when not stored. */
export async function readSecretValue(userId: string, secretKey: string): Promise<string | null> {
  if (!secretKey) return null;
  await ensureTable();
  const { rows } = await pgPool.query<{ value_enc: string }>(
    `SELECT value_enc FROM user_secret WHERE user_id = $1 AND secret_key = $2`,
    [userId, secretKey]
  );
  return rows[0] ? decrypt(rows[0].value_enc) : null;
}

/** Save a key for a source (one row per source — upsert). Returns the entry id. */
export async function writeSecret(
  userId: string,
  secretKey: string,
  value: string,
  label: string
): Promise<{ id: string }> {
  await ensureTable();
  const id = randomUUID();
  await pgPool.query(
    `INSERT INTO user_secret (user_id, secret_key, entry_id, value_enc, label, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id, secret_key)
     DO UPDATE SET entry_id = EXCLUDED.entry_id, value_enc = EXCLUDED.value_enc,
                   label = EXCLUDED.label, updated_at = EXCLUDED.updated_at`,
    [userId, secretKey, id, encrypt(value), label, Date.now()]
  );
  return { id };
}

/** Remove a saved key. With an id, only deletes when it matches the stored entry. */
export async function deleteSecret(userId: string, secretKey: string, id?: string): Promise<void> {
  await ensureTable();
  if (id) {
    await pgPool.query(
      `DELETE FROM user_secret WHERE user_id = $1 AND secret_key = $2 AND entry_id = $3`,
      [userId, secretKey, id]
    );
  } else {
    await pgPool.query(
      `DELETE FROM user_secret WHERE user_id = $1 AND secret_key = $2`,
      [userId, secretKey]
    );
  }
}
