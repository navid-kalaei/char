import { promises as fs } from "fs";
import { randomBytes, randomUUID, scryptSync, createCipheriv, createDecipheriv } from "crypto";
import { userDataDir, userDataPath } from "./user-paths";

/**
 * Provider API-key storage — char-owned, encrypted, per-user.
 *
 * Keys live encrypted (AES-256-GCM) at `data/users/<id>/secrets.json`, one entry
 * per source. The encryption key derives from CHAR_SECRETS_KEY (or
 * BETTER_AUTH_SECRET). This is the single seam every secret operation funnels
 * through; `readSecretValue` returns the raw key for direct-to-provider inference.
 */

export interface SecretState {
  id: string;
  value: string; // masked — never the raw key
  label: string;
  active: boolean;
}

interface StoredSecret {
  id: string;
  value: string; // encrypted at rest (enc:v1:…)
  label: string;
  updatedAt: number;
}

interface SecretFile {
  version: 1;
  secrets: Record<string, StoredSecret>;
}

// ── At-rest encryption (AES-256-GCM) ─────────────────────────────────────────
// The key is derived from a char-owned secret that OUTLIVES ST: a dedicated
// CHAR_SECRETS_KEY if set, else BETTER_AUTH_SECRET (always present wherever auth
// works). Deterministic derivation → the same value decrypts across restarts.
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

// ── char-side store (per-user encrypted JSON) ────────────────────────────────
function secretsPath(userId: string): string {
  return userDataPath(userId, "secrets.json");
}

async function readFile(userId: string): Promise<SecretFile> {
  try {
    const raw = await fs.readFile(secretsPath(userId), "utf-8");
    const parsed = JSON.parse(raw) as Partial<SecretFile>;
    return { version: 1, secrets: parsed.secrets ?? {} };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, secrets: {} };
    throw err;
  }
}

async function writeFile(userId: string, file: SecretFile): Promise<void> {
  await fs.mkdir(userDataDir(userId), { recursive: true });
  const target = secretsPath(userId);
  const tmp = `${target}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(file, null, 2), "utf-8");
  await fs.rename(tmp, target);
}

// ── Public API (what the connection routes call) ─────────────────────────────

/** Masked view of every saved secret, keyed by source's secret id. */
export async function readMaskedSecrets(userId: string): Promise<Record<string, SecretState[]>> {
  const { secrets } = await readFile(userId);
  const out: Record<string, SecretState[]> = {};
  for (const [key, s] of Object.entries(secrets)) {
    out[key] = [{ id: s.id, value: maskKey(decrypt(s.value)), label: s.label, active: true }];
  }
  return out;
}

/** Whether the user has a key saved for `secretKey`. */
export async function hasSecret(userId: string, secretKey: string): Promise<boolean> {
  if (!secretKey) return false;
  const { secrets } = await readFile(userId);
  return Boolean(secrets[secretKey]);
}

/** The RAW key for a source — for direct provider calls. Null when not stored. */
export async function readSecretValue(userId: string, secretKey: string): Promise<string | null> {
  if (!secretKey) return null;
  const { secrets } = await readFile(userId);
  const s = secrets[secretKey];
  return s ? decrypt(s.value) : null;
}

/** Save a key for a source. Returns the stored entry id. */
export async function writeSecret(
  userId: string,
  secretKey: string,
  value: string,
  label: string
): Promise<{ id: string }> {
  const id = randomUUID();
  const file = await readFile(userId);
  file.secrets[secretKey] = { id, value: encrypt(value), label, updatedAt: Date.now() };
  await writeFile(userId, file);
  return { id };
}

/** Remove a saved key. With no id, removes every stored entry for the source. */
export async function deleteSecret(userId: string, secretKey: string, id?: string): Promise<void> {
  const file = await readFile(userId);
  if (file.secrets[secretKey] && (!id || file.secrets[secretKey].id === id)) {
    delete file.secrets[secretKey];
    await writeFile(userId, file);
  }
}
