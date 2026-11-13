// Private (zero-access) chats — ALL of the browser-side cryptography.
//
// The promise this file carries: "Your private chats are stored encrypted with
// a key only you hold. We cannot read them, recover them, or hand them over."
// That is true only because nothing below ever hands a secret to anything but
// WebCrypto in this browser. This module does no I/O — no fetch, no storage —
// and a static guard forbids any server module from importing it
// (`npm run test:private-crypto-guard`). Its outputs that may leave the browser
// are exactly: the `UserCryptoEnrol` body / `UserCryptoRewrap` (a salt, public
// KDF parameters, wrapped keys and proofs of knowledge) and `enc:v2:` envelopes.
//
// Key hierarchy (docs/roadmap/engineering/private-encrypted-chats.md §2.1, §3):
//
//   passphrase ─PBKDF2-SHA256(salt, 600k)─▶ stretched ─┬─HKDF "char/kek/v1"──▶ KEK
//                                                       └─HKDF "char/auth/v1"─▶ authProof
//   recovery key (128 random bits) ─┬─HKDF "char/recovery-kek/v1"──▶ RKEK
//                                   └─HKDF "char/recovery-auth/v1"─▶ recoveryAuthProof
//   KEK  ─AES-256-GCM wrap─▶ master key (random 256-bit, one per user)
//   RKEK ─AES-256-GCM wrap─▶ the same master key
//   master key ─AES-256-GCM wrap─▶ chat key / DEK (random 256-bit, one per chat)
//   DEK ─AES-256-GCM─▶ message text, swipes, title, note
//
// PROOFS (`authProof`, `recoveryAuthProof`, `currentProof`): 32 bytes, base64,
// sent so the server can refuse to replace the wraps for anyone who cannot
// prove the current secret (a stolen session alone could otherwise overwrite
// them and make every private chat unopenable). A proof is a SEPARATE HKDF
// output under its own label: HKDF outputs under distinct `info` are
// independent, so knowing the proof does not yield the KEK, and the KEK never
// leaves WebCrypto. Proofs are returned to the caller for one request and never
// stored client-side. They give the server nothing new: the wrapped master key
// it already holds is itself an offline test for a passphrase guess.
//
// Every ciphertext is an `enc:v2:` envelope (`envelope.ts`):
//   "enc:v2:" + base64( [0x02][iv 12][tag 16][ciphertext] )
// with a fresh random 96-bit IV each time. WebCrypto returns ciphertext‖tag;
// `toEnvelope` / `fromEnvelope` move the tag in front and back.
//
// AAD — what each ciphertext is bound to, never stored, always recomputed by
// the opener. Every AAD is a TUPLE OF STRINGS, each part UTF-8 encoded and
// prefixed by its byte length as a 4-byte big-endian integer (`encodeParts`).
// A length-prefixed encoding is prefix-free, so two different tuples can never
// encode to the same bytes ("ab"+"c" ≠ "a"+"bc"), whatever the parts contain.
//   master-key wraps : ("char/wrap/master-key/v1")
//   chat-key wraps   : ("char/wrap/chat-key/v1")  — a chat's id does not exist
//                      yet when its key is made, so the label is the binding
//   message / swipe  : ("char/text/v1", "message", chatRef, messageId)
//   title            : ("char/text/v1", "title", chatRef)
//   note             : ("char/text/v1", "note", chatRef)
// The leading label carries the schema version; bump it (v2) to change a shape.
// A message and every one of its swipes share ONE binding, because the server
// copies the chosen swipe's envelope into the message's `content`.
// `chatRef` and `messageId` must be identifiers that never change for the life
// of the row (the chat's primary id, not a renamable alias).
//
// WHERE RAW KEY MATERIAL EXISTS IN JS MEMORY (everything else lives only inside
// WebCrypto as `CryptoKey` handles):
//   - the passphrase: the caller's JS string (immutable — cannot be zeroed);
//     its UTF-8 copy `pw` in `passphraseSecrets`, zeroed once imported.
//   - the PBKDF2 output `stretched` in `passphraseSecrets`, zeroed once
//     imported into HKDF — it lives for one `importKey` call.
//   - recovery-key bytes in `newRecoveryKey` / `recoverySecrets` callers,
//     zeroed once imported into HKDF; the dashed display string returned by
//     `enrol` / `rewrapMasterKey` (immutable, shown once by the caller).
//   - proof bytes in `hkdfSecrets`, zeroed once base64'd (the base64 string is
//     returned for the one request that carries it).
//   - the master key and DEKs are never put into JS memory BY THIS MODULE: they
//     are generated and unwrapped inside WebCrypto and wrapped with `wrapKey`.
//     An EXTRACTABLE handle exists only inside `enrol`, `rewrapMasterKey` and
//     `createChatKey`, between `generateKey`/`unwrapKey` and the last
//     `wrapKey`; it is never returned or stored. Every key handed to a caller
//     is non-extractable.
//
// WHAT "NON-EXTRACTABLE" DOES NOT BUY. It stops a script from exporting THAT
// handle; it does not stop a script from using it. The master key has
// `unwrapKey` usage, so ANY script running in this origin while the session is
// unlocked can call `unwrapKey` on a chat's wrapped DEK with
// `extractable: true` and export the chat key's bytes — or simply decrypt every
// message. The defence is keeping hostile script out of the origin (a strict
// CSP, no third-party runtime script, SRI on what we ship), not WebCrypto's
// extractable flag. That flag only keeps keys out of things that serialise
// memory (IndexedDB, devtools snapshots of our own state, logs).
//
// Pure and isomorphic: `globalThis.crypto`, `TextEncoder`, `btoa`/`atob` only,
// so a Node script can stand in for the browser.

import {
  ENVELOPE_IV_BYTES,
  ENVELOPE_PREFIX,
  ENVELOPE_TAG_BYTES,
  ENVELOPE_VERSION,
  isEnvelope,
} from "@/lib/private-chat/envelope";
import {
  RECOVERY_KEY_BYTES,
  formatRecoveryKey,
  parseRecoveryKey,
} from "@/lib/private-chat/recovery-key";
import {
  AUTH_PROOF_BYTES,
  KDF_SALT_BYTES,
  PBKDF2_MIN_ITERATIONS,
  type UserCrypto,
  type UserCryptoEnrol,
  type UserCryptoRecord,
  type UserCryptoRewrap,
} from "@/lib/private-chat/user-crypto-schema";
import { assertNever } from "@/lib/utils";

/** PBKDF2 iterations for every new wrap (enrol, passphrase change). Unlock
 *  uses whatever the record says, so raising this re-wraps on the next change. */
export const KDF_ITERATIONS = PBKDF2_MIN_ITERATIONS;
const KDF = "pbkdf2-sha256";
const KEY_BITS = 256;
const AES = "AES-GCM";
/** Each secret yields a KEK and a proof under distinct labels. */
const HKDF_INFO = {
  passphrase: { kek: "char/kek/v1", proof: "char/auth/v1" },
  recovery: { kek: "char/recovery-kek/v1", proof: "char/recovery-auth/v1" },
} as const;
const AAD_LABEL = {
  masterKey: "char/wrap/master-key/v1",
  chatKey: "char/wrap/chat-key/v1",
  text: "char/text/v1",
} as const;
const WRAPPING_USAGES: KeyUsage[] = ["wrapKey", "unwrapKey"];
const DEK_USAGES: KeyUsage[] = ["encrypt", "decrypt"];

/** What a sealed text is bound to (its AAD). See the header. */
export type TextBinding =
  | { chatRef: string; kind: "message"; messageId: string }
  | { chatRef: string; kind: "title" }
  | { chatRef: string; kind: "note" };

/** The passphrase or recovery key does not open the record (or the record's
 *  wrap was tampered with). Deliberately says nothing about which. */
export class WrongSecretError extends Error {
  constructor() {
    super("That passphrase or recovery key does not unlock your private chats.");
    this.name = "WrongSecretError";
  }
}

/** An envelope did not open: malformed, unknown version, tampered, wrong key,
 *  or bound to a different chat / message / kind. */
export class DecryptError extends Error {
  constructor() {
    super("This encrypted value could not be opened.");
    this.name = "DecryptError";
  }
}

// ── public API ─────────────────────────────────────────────────────────────

/** First-time setup. `record` is the whole PUT body (record + both proofs);
 *  `recoveryKey` is shown to the user once; `masterKey` goes to the key session. */
export async function enrol(
  passphrase: string,
): Promise<{ record: UserCryptoEnrol; recoveryKey: string; masterKey: CryptoKey }> {
  const salt = randomBytes(KDF_SALT_BYTES);
  const { kek, proof } = await passphraseSecrets(passphrase, salt, KDF_ITERATIONS);
  const recovery = await newRecoveryKey();
  // Extractable only so it can be wrapped twice below; never leaves this scope.
  const extractable = await crypto.subtle.generateKey({ name: AES, length: KEY_BITS }, true, WRAPPING_USAGES);
  const wrappedMasterKey = await wrap(extractable, kek, AAD_LABEL.masterKey);
  const recoveryWrappedMasterKey = await wrap(extractable, recovery.kek, AAD_LABEL.masterKey);
  const masterKey = await unwrap(wrappedMasterKey, kek, AAD_LABEL.masterKey, false, WRAPPING_USAGES);
  if (!masterKey) throw new Error("enrol: freshly wrapped master key did not unwrap");
  return {
    record: {
      kdf: KDF,
      kdfParams: { iterations: KDF_ITERATIONS },
      salt: bytesToBase64(salt),
      wrappedMasterKey,
      recoveryWrappedMasterKey,
      authProof: proof,
      recoveryAuthProof: recovery.proof,
    },
    recoveryKey: recovery.display,
    masterKey,
  };
}

/** The master key (non-extractable), or `WrongSecretError`. */
export async function unlockWithPassphrase(record: UserCrypto, passphrase: string): Promise<CryptoKey> {
  return (await openMasterKey(record, { passphrase }, false)).key;
}

/** The master key (non-extractable), `MalformedRecoveryKeyError` (from
 *  `recovery-key.ts`, before any derivation) or `WrongSecretError`. */
export async function unlockWithRecoveryKey(record: UserCrypto, recoveryKey: string): Promise<CryptoKey> {
  return (await openMasterKey(record, { recoveryKey }, false)).key;
}

/** Change the passphrase: a new salt + passphrase wrap of the SAME master key,
 *  so no chat key or message is touched. `rewrap` is the whole PATCH body:
 *  `currentProof` proves whichever secret unlocked the change, `authProof` is
 *  the new passphrase's. The recovery wrap is left alone (and omitted, with
 *  its proof) unless `reissueRecoveryKey`, which also returns a new recovery
 *  key to show once. */
export async function rewrapMasterKey(
  record: UserCryptoRecord,
  unlock: { passphrase: string } | { recoveryKey: string },
  newPassphrase: string,
  opts?: { reissueRecoveryKey?: boolean },
): Promise<{ rewrap: UserCryptoRewrap; recoveryKey?: string }> {
  // The one extractable master-key handle outside enrol: alive until the last
  // `wrap` below, then dropped. Its bytes never enter JS (wrapKey).
  const current = await openMasterKey(record, unlock, true);
  const extractable = current.key;
  const salt = randomBytes(KDF_SALT_BYTES);
  const next = await passphraseSecrets(newPassphrase, salt, KDF_ITERATIONS);
  const rewrap: UserCryptoRewrap = {
    kdf: KDF,
    kdfParams: { iterations: KDF_ITERATIONS },
    salt: bytesToBase64(salt),
    wrappedMasterKey: await wrap(extractable, next.kek, AAD_LABEL.masterKey),
    authProof: next.proof,
    currentProof: current.proof,
    version: record.version,
  };
  if (!opts?.reissueRecoveryKey) return { rewrap };
  const recovery = await newRecoveryKey();
  rewrap.recoveryWrappedMasterKey = await wrap(extractable, recovery.kek, AAD_LABEL.masterKey);
  rewrap.recoveryAuthProof = recovery.proof;
  return { rewrap, recoveryKey: recovery.display };
}

/** A new chat's key: `wrappedDek` is stored on the chat, `dek` is non-extractable. */
export async function createChatKey(masterKey: CryptoKey): Promise<{ wrappedDek: string; dek: CryptoKey }> {
  // Extractable only to be wrapped; the caller gets the re-opened, locked copy.
  const extractable = await crypto.subtle.generateKey({ name: AES, length: KEY_BITS }, true, DEK_USAGES);
  const wrappedDek = await wrap(extractable, masterKey, AAD_LABEL.chatKey);
  return { wrappedDek, dek: await openChatKey(masterKey, wrappedDek) };
}

/** A chat's key (non-extractable), or `DecryptError`. */
export async function openChatKey(masterKey: CryptoKey, wrappedDek: string): Promise<CryptoKey> {
  const dek = await unwrap(wrappedDek, masterKey, AAD_LABEL.chatKey, false, DEK_USAGES);
  if (!dek) throw new DecryptError();
  return dek;
}

export async function sealText(dek: CryptoKey, binding: TextBinding, plaintext: string): Promise<string> {
  const iv = randomBytes(ENVELOPE_IV_BYTES);
  const sealed = await crypto.subtle.encrypt(
    { name: AES, iv, additionalData: textAad(binding) },
    dek,
    new TextEncoder().encode(plaintext),
  );
  return toEnvelope(iv, sealed);
}

export async function openText(dek: CryptoKey, binding: TextBinding, envelope: string): Promise<string> {
  const parts = fromEnvelope(envelope);
  if (!parts) throw new DecryptError();
  try {
    const plain = await crypto.subtle.decrypt(
      { name: AES, iv: parts.iv, additionalData: textAad(binding) },
      dek,
      parts.sealed,
    );
    return new TextDecoder().decode(plain);
  } catch (err) {
    if (isCryptoFailure(err)) throw new DecryptError();
    throw err;
  }
}

// ── key derivation ─────────────────────────────────────────────────────────

/** The master key plus the proof of the secret that opened it. */
async function openMasterKey(
  record: UserCrypto,
  unlock: { passphrase: string } | { recoveryKey: string },
  extractable: boolean,
): Promise<{ key: CryptoKey; proof: string }> {
  const [secrets, wrapped] =
    "passphrase" in unlock
      ? [await recordSecrets(record, unlock.passphrase), record.wrappedMasterKey]
      : [await recoverySecrets(unlock.recoveryKey), record.recoveryWrappedMasterKey];
  const key = await unwrap(wrapped, secrets.kek, AAD_LABEL.masterKey, extractable, WRAPPING_USAGES);
  if (!key) throw new WrongSecretError();
  return { key, proof: secrets.proof };
}

type Secrets = { kek: CryptoKey; proof: string };

/** The KEK + proof for a stored record, with the record's own parameters. */
function recordSecrets(record: UserCrypto, passphrase: string): Promise<Secrets> {
  switch (record.kdf) {
    case "pbkdf2-sha256":
      return passphraseSecrets(passphrase, base64ToBytes(record.salt), record.kdfParams.iterations);
    default:
      return assertNever(record.kdf);
  }
}

/** Passphrase → PBKDF2 → HKDF → non-extractable AES-GCM KEK + proof.
 *  The passphrase is NFC-normalised (the same phrase typed on two OSes must
 *  derive the same key) and otherwise used verbatim — no trimming. */
async function passphraseSecrets(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<Secrets> {
  const pw = new TextEncoder().encode(passphrase.normalize("NFC"));
  let stretched: Uint8Array<ArrayBuffer> | undefined;
  try {
    const base = await crypto.subtle.importKey("raw", pw, "PBKDF2", false, ["deriveBits"]);
    pw.fill(0);
    stretched = new Uint8Array(
      await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, KEY_BITS),
    );
    return await hkdfSecrets(stretched, HKDF_INFO.passphrase);
  } finally {
    pw.fill(0);
    stretched?.fill(0);
  }
}

/** A typed recovery key → its KEK + proof. Malformed input throws before any work. */
async function recoverySecrets(recoveryKey: string): Promise<Secrets> {
  const bytes = parseRecoveryKey(recoveryKey);
  try {
    return await hkdfSecrets(bytes, HKDF_INFO.recovery);
  } finally {
    bytes.fill(0);
  }
}

/** A fresh recovery key: its display string, KEK and proof. */
async function newRecoveryKey(): Promise<Secrets & { display: string }> {
  const bytes = randomBytes(RECOVERY_KEY_BYTES);
  try {
    return { display: formatRecoveryKey(bytes), ...(await hkdfSecrets(bytes, HKDF_INFO.recovery)) };
  } finally {
    bytes.fill(0);
  }
}

/** HKDF-SHA256 with an empty salt (RFC 5869 §2.2: HashLen zeros) → the KEK
 *  (inside WebCrypto, non-extractable) and the proof (32 bytes, base64), from
 *  two distinct `info` labels. The input is already uniformly random (a PBKDF2
 *  output or 128 random bits), and the recovery KEK must NOT depend on the
 *  passphrase salt — a passphrase change replaces the salt and must leave the
 *  recovery wrap valid. `importKey` copies `ikm`, so the caller may zero it as
 *  soon as this returns. */
async function hkdfSecrets(
  ikm: Uint8Array<ArrayBuffer>,
  info: { kek: string; proof: string },
): Promise<Secrets> {
  const base = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveKey", "deriveBits"]);
  const params = (label: string) => ({
    name: "HKDF",
    hash: "SHA-256",
    salt: new Uint8Array(0),
    info: new TextEncoder().encode(label),
  });
  const kek = await crypto.subtle.deriveKey(
    params(info.kek),
    base,
    { name: AES, length: KEY_BITS },
    false,
    WRAPPING_USAGES,
  );
  const proofBytes = new Uint8Array(await crypto.subtle.deriveBits(params(info.proof), base, AUTH_PROOF_BYTES * 8));
  try {
    return { kek, proof: bytesToBase64(proofBytes) };
  } finally {
    proofBytes.fill(0);
  }
}

// ── wrapping, AAD and the envelope ─────────────────────────────────────────

async function wrap(key: CryptoKey, wrappingKey: CryptoKey, label: string): Promise<string> {
  const iv = randomBytes(ENVELOPE_IV_BYTES);
  const sealed = await crypto.subtle.wrapKey("raw", key, wrappingKey, {
    name: AES,
    iv,
    additionalData: encodeParts([label]),
  });
  return toEnvelope(iv, sealed);
}

/** The unwrapped key, or null when the envelope is malformed or does not
 *  authenticate under `wrappingKey` + `label`. */
async function unwrap(
  envelope: string,
  wrappingKey: CryptoKey,
  label: string,
  extractable: boolean,
  usages: KeyUsage[],
): Promise<CryptoKey | null> {
  const parts = fromEnvelope(envelope);
  if (!parts) return null;
  try {
    return await crypto.subtle.unwrapKey(
      "raw",
      parts.sealed,
      wrappingKey,
      { name: AES, iv: parts.iv, additionalData: encodeParts([label]) },
      { name: AES },
      extractable,
      usages,
    );
  } catch (err) {
    if (isCryptoFailure(err)) return null;
    throw err;
  }
}

/** GCM authentication failure (OperationError) or an unwrapped blob that is not
 *  a valid AES key (DataError). Anything else is a bug and is rethrown. */
function isCryptoFailure(err: unknown): boolean {
  return err instanceof DOMException && (err.name === "OperationError" || err.name === "DataError");
}

function textAad(binding: TextBinding): Uint8Array<ArrayBuffer> {
  switch (binding.kind) {
    case "message":
      return encodeParts([AAD_LABEL.text, binding.kind, binding.chatRef, binding.messageId]);
    case "title":
    case "note":
      return encodeParts([AAD_LABEL.text, binding.kind, binding.chatRef]);
    default:
      return assertNever(binding);
  }
}

/** Canonical tuple encoding: each part as [u32 big-endian byte length][UTF-8]. */
export function encodeParts(parts: readonly string[]): Uint8Array<ArrayBuffer> {
  const encoded = parts.map((p) => new TextEncoder().encode(p));
  const out = new Uint8Array(encoded.reduce((n, e) => n + 4 + e.length, 0));
  const view = new DataView(out.buffer);
  let offset = 0;
  for (const e of encoded) {
    view.setUint32(offset, e.length);
    out.set(e, offset + 4);
    offset += 4 + e.length;
  }
  return out;
}

/** WebCrypto's ciphertext‖tag → the envelope's [version][iv][tag][ciphertext]. */
function toEnvelope(iv: Uint8Array, sealed: ArrayBuffer): string {
  const s = new Uint8Array(sealed);
  const ctLen = s.length - ENVELOPE_TAG_BYTES;
  const out = new Uint8Array(1 + ENVELOPE_IV_BYTES + s.length);
  out[0] = ENVELOPE_VERSION;
  out.set(iv, 1);
  out.set(s.subarray(ctLen), 1 + ENVELOPE_IV_BYTES);
  out.set(s.subarray(0, ctLen), 1 + ENVELOPE_IV_BYTES + ENVELOPE_TAG_BYTES);
  return ENVELOPE_PREFIX + bytesToBase64(out);
}

/** The reverse, or null for anything that is not a v2 envelope (shape and
 *  version byte checked by `isEnvelope`). */
function fromEnvelope(
  envelope: string,
): { iv: Uint8Array<ArrayBuffer>; sealed: Uint8Array<ArrayBuffer> } | null {
  if (!isEnvelope(envelope)) return null;
  const b = base64ToBytes(envelope.slice(ENVELOPE_PREFIX.length));
  const ivEnd = 1 + ENVELOPE_IV_BYTES;
  const tagEnd = ivEnd + ENVELOPE_TAG_BYTES;
  const ct = b.subarray(tagEnd);
  const sealed = new Uint8Array(ct.length + ENVELOPE_TAG_BYTES);
  sealed.set(ct);
  sealed.set(b.subarray(ivEnd, tagEnd), ct.length);
  return { iv: b.slice(1, ivEnd), sealed };
}

// ── bytes ──────────────────────────────────────────────────────────────────

function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** Chunked so a 400 KB envelope does not overflow the argument stack. */
const B64_CHUNK = 0x8000;

export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += B64_CHUNK) {
    s += String.fromCharCode(...bytes.subarray(i, i + B64_CHUNK));
  }
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
