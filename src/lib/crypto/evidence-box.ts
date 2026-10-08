// At-rest encryption for quarantined evidence (CSAM upload matches) — a
// DEDICATED key, never the secret-box key: the material must be unreadable to
// anyone holding a database dump or a backup, and to anyone who holds only the
// app's ordinary secrets (18 U.S.C. § 2258A(h): secure location, limited
// access, handled consistently with the NIST Cybersecurity Framework).
//
// Key: `CHAR_QUARANTINE_KEY`, 32 random bytes, base64 (`openssl rand -base64 32`).
// Required whenever CHAR_CSAM_SCREEN is on (moderation-config boot gate +
// check-env). It lives only in the SOPS-encrypted env files, which are its
// off-server backup — LOSING IT LOSES THE EVIDENCE.
//
// Format (frozen once a row exists): [version 0x01][iv 12][tag 16][ciphertext],
// AES-256-GCM. Each row also records `evidenceKeyId()` so a rotated or wrong
// key is detected by id instead of surfacing as a GCM auth failure.
// ponytail: one key, no rotation tooling — re-seal rows under a new key the day
// rotation is needed; the key id already tells you which rows need it.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const VERSION = 0x01;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_ID_HEX = 16;

export class EvidenceKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EvidenceKeyError";
  }
}

function evidenceKey(): Buffer {
  const raw = (process.env.CHAR_QUARANTINE_KEY ?? "").trim();
  if (raw === "") {
    throw new EvidenceKeyError(
      "CHAR_QUARANTINE_KEY is REQUIRED while CHAR_CSAM_SCREEN=on — 32 random bytes, base64 (openssl rand -base64 32)",
    );
  }
  const key = Buffer.from(raw, "base64");
  if (key.length !== KEY_BYTES || key.toString("base64") !== raw) {
    throw new EvidenceKeyError(
      `CHAR_QUARANTINE_KEY must be exactly ${KEY_BYTES} bytes of base64 (openssl rand -base64 32)`,
    );
  }
  return key;
}

/** Boot-gate helper: every reason the key is unusable (empty = fine). */
export function evidenceKeyProblems(): string[] {
  try {
    evidenceKey();
    return [];
  } catch (err) {
    return [err instanceof Error ? err.message : String(err)];
  }
}

/** A short, non-reversible id of the current key, stored on every sealed row. */
export function evidenceKeyId(): string {
  return createHash("sha256").update(evidenceKey()).digest("hex").slice(0, KEY_ID_HEX);
}

export function sealEvidence(plain: Uint8Array): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", evidenceKey(), iv);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ct]);
}

export function openEvidence(sealed: Uint8Array): Buffer {
  const buf = Buffer.from(sealed);
  if (buf.length < 1 + IV_BYTES + TAG_BYTES || buf[0] !== VERSION) {
    throw new EvidenceKeyError("not a sealed evidence blob (unknown version or truncated)");
  }
  const iv = buf.subarray(1, 1 + IV_BYTES);
  const tag = buf.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", evidenceKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(buf.subarray(1 + IV_BYTES + TAG_BYTES)), decipher.final()]);
}
