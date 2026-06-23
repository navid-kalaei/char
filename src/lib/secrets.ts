import { promises as fs } from "fs";
import { randomBytes, randomUUID, scryptSync, createCipheriv, createDecipheriv } from "crypto";
import { userDataDir, userDataPath } from "./user-paths";
import { nativeSecrets, nativeInference } from "./decouple-flags";
import { stForCurrentUser } from "./auth/st-provision";

/**
 * Provider API-key storage — Phase 1 of the SillyTavern decoupling
 * (`docs/ST-DECOUPLING-AND-CHARACTER-STORAGE.md` §5c).
 *
 * Today keys live in each user's ST secret store; ST reads them back only
 * MASKED, and ST's own `/generate` consumes the raw key internally. This module
 * is the single seam every secret operation now funnels through, so the routes
 * no longer call `st.fetch("/api/secrets/*")` directly.
 *
 * Routing (by the §5c capability flags, both default off):
 *
 *   write/delete:  char store  iff CHAR_NATIVE_SECRETS
 *                  ST          iff !CHAR_NATIVE_INFERENCE
 *   read (masked / has / raw): char store iff CHAR_NATIVE_SECRETS, else ST
 *
 * Why dual-write while CHAR_NATIVE_SECRETS is on but CHAR_NATIVE_INFERENCE is
 * off (the Phase-1 window): inference still routes through ST, and ST's
 * `/generate` can only use a key that lives in ST's own store. So we keep
 * writing the key to ST until Phase 2 points inference at the provider directly;
 * the char store becomes authoritative immediately (it's the only place that
 * holds the RAW key — ST never gives it back), and Phase 2 reads raw keys from
 * here. When CHAR_NATIVE_INFERENCE flips on, the ST passthrough simply stops.
 *
 * Data note: flipping CHAR_NATIVE_SECRETS on starts the char store EMPTY (old
 * keys are unreadable from ST — masked only), so users re-enter their keys once.
 * That transient loss is accepted per §5b Option A.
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

// ── ST passthrough (legacy + Phase-1 dual-write target) ──────────────────────
async function stWrite(userId: string, key: string, value: string, label: string): Promise<boolean> {
  const st = await stForCurrentUser(userId);
  const res = await st.fetch("/api/secrets/write", { method: "POST", body: { key, value, label } });
  return res.ok;
}

async function stReadState(userId: string): Promise<Record<string, SecretState[] | null>> {
  const st = await stForCurrentUser(userId);
  const res = await st.fetch("/api/secrets/read", { method: "POST", body: {} });
  if (!res.ok) return {};
  return (await res.json().catch(() => ({}))) as Record<string, SecretState[] | null>;
}

async function stDelete(userId: string, key: string, id: string | null): Promise<boolean> {
  // Match the route's prior all-entries delete to avoid ST resurrecting an older key.
  let ids: (string | null)[] = [id];
  if (!id) {
    const state = await stReadState(userId);
    const entries = state[key];
    if (Array.isArray(entries) && entries.length > 0) ids = entries.map((s) => s.id);
  }
  let ok = true;
  for (const eid of ids) {
    const st = await stForCurrentUser(userId);
    const res = await st.fetch("/api/secrets/delete", { method: "POST", body: { key, id: eid } });
    if (!res.ok && res.status !== 204) ok = false;
  }
  return ok;
}

// ── Public API (what the connection routes call) ─────────────────────────────

/** Masked view of every saved secret, keyed by ST secret id. Shape matches ST. */
export async function readMaskedSecrets(userId: string): Promise<Record<string, SecretState[]>> {
  if (!nativeSecrets()) {
    const state = await stReadState(userId);
    const out: Record<string, SecretState[]> = {};
    for (const [k, v] of Object.entries(state)) if (Array.isArray(v)) out[k] = v;
    return out;
  }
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
  if (!nativeSecrets()) {
    const state = await stReadState(userId).catch(
      () => ({}) as Record<string, SecretState[] | null>
    );
    const entries = state[secretKey];
    return Array.isArray(entries) && entries.length > 0;
  }
  const { secrets } = await readFile(userId);
  return Boolean(secrets[secretKey]);
}

/**
 * The RAW key for a source — for direct provider calls (Phase 2 inference).
 * Only available char-native: ST never returns the unmasked key. Returns null
 * when not stored, or when still ST-only (caller must keep using ST inference).
 */
export async function readSecretValue(userId: string, secretKey: string): Promise<string | null> {
  if (!secretKey || !nativeSecrets()) return null;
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
  let id = randomUUID();
  if (nativeSecrets()) {
    const file = await readFile(userId);
    file.secrets[secretKey] = { id, value: encrypt(value), label, updatedAt: Date.now() };
    await writeFile(userId, file);
  }
  if (!nativeInference()) {
    // ST still serves inference → keep its store in sync so /generate resolves the key.
    const ok = await stWrite(userId, secretKey, value, label);
    if (!ok && !nativeSecrets()) throw new Error("secret write to ST failed");
  }
  return { id };
}

/** Remove a saved key. With no id, removes every stored entry for the source. */
export async function deleteSecret(userId: string, secretKey: string, id?: string): Promise<void> {
  if (nativeSecrets()) {
    const file = await readFile(userId);
    if (file.secrets[secretKey] && (!id || file.secrets[secretKey].id === id)) {
      delete file.secrets[secretKey];
      await writeFile(userId, file);
    }
  }
  if (!nativeInference()) {
    await stDelete(userId, secretKey, id ?? null);
  }
}
