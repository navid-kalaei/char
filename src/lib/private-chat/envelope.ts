// The private-chat ciphertext ENVELOPE — the one shape shared by the browser
// (which seals and opens it, `crypto.ts`) and the server (which may only
// recognise it). Pure, isomorphic, no key material and no crypto here.
//
//   enc:v2:<base64( [0x02][iv 12][tag 16][ciphertext] )>
//
// AES-256-GCM, a fresh random 96-bit IV per envelope, the 128-bit tag stored
// before the ciphertext (the layout of `crypto/evidence-box.ts`). The version
// byte is what lets a later primitive change be migrated row by row. Message
// text, titles, notes and the wrapped keys all use this one envelope; what they
// are bound to (the AAD) is the sealer's business and is not stored.
//
// The server uses this to REFUSE plaintext where a private chat must hold
// ciphertext, and for nothing else: it has no key and no decrypt for `enc:v2:`
// (guard: `npm run test:private-crypto-guard`).

import { z } from "zod";
import { MAX_MESSAGE_CHARS } from "@/lib/text-limits";

export const ENVELOPE_PREFIX = "enc:v2:";
/** First byte of the decoded body. */
export const ENVELOPE_VERSION = 2;
export const ENVELOPE_IV_BYTES = 12;
export const ENVELOPE_TAG_BYTES = 16;
/** version + iv + tag — an envelope of the empty string. */
export const ENVELOPE_MIN_BYTES = 1 + ENVELOPE_IV_BYTES + ENVELOPE_TAG_BYTES;

/** Ceiling on an envelope's length in characters: the largest message
 *  (`MAX_MESSAGE_CHARS`, ≤ 4 UTF-8 bytes each) plus the header, base64'd. */
export const MAX_ENVELOPE_CHARS =
  ENVELOPE_PREFIX.length + Math.ceil((MAX_MESSAGE_CHARS * 4 + ENVELOPE_MIN_BYTES) / 3) * 4;

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Decoded byte length of a padded base64 string, without decoding it. */
function base64Bytes(body: string): number {
  const pad = body.endsWith("==") ? 2 : body.endsWith("=") ? 1 : 0;
  return (body.length / 4) * 3 - pad;
}

/** Is this string a well-formed `enc:v2:` envelope? Shape only — it says
 *  nothing about whether any key opens it. */
export function isEnvelope(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith(ENVELOPE_PREFIX)) return false;
  if (value.length > MAX_ENVELOPE_CHARS) return false;
  const body = value.slice(ENVELOPE_PREFIX.length);
  if (body.length % 4 !== 0 || !BASE64.test(body)) return false;
  if (base64Bytes(body) < ENVELOPE_MIN_BYTES) return false;
  // The version byte lives in the first base64 quartet.
  return atob(body.slice(0, 4)).charCodeAt(0) === ENVELOPE_VERSION;
}

/** A request field that must carry ciphertext. */
export const EnvelopeSchema = z
  .string()
  .max(MAX_ENVELOPE_CHARS)
  .refine(isEnvelope, "Expected an encrypted value.");
