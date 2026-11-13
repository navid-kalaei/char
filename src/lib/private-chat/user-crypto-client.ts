// The browser's calls to /api/privacy/crypto. They carry the WRAPPED record
// (`UserCrypto`) and the re-wrap (`UserCryptoRewrap`) only — never a passphrase
// or recovery key, which this module never sees. Every response is zod-parsed.
// A failed load is its own result (`{ ok: false }`), never "not enrolled".

import { z } from "zod";
import { apiGet, apiSend, ApiError, NETWORK_ERROR_MESSAGE } from "@/lib/api-client";
import { PRIVACY_CRYPTO_API } from "@/lib/api-urls";
import {
  UserCryptoRecordSchema,
  type UserCryptoEnrol,
  type UserCryptoRecord,
  type UserCryptoRewrap,
} from "@/lib/private-chat/user-crypto-schema";

const EnrolledSchema = UserCryptoRecordSchema.extend({ enrolled: z.literal(true) });
const GetSchema = z.union([z.object({ enrolled: z.literal(false) }), EnrolledSchema]);

/** `record: null` = not enrolled; `{ ok: false }` = could not load. */
export type UserCryptoLoad = { ok: true; record: UserCryptoRecord | null } | { ok: false };

export async function fetchUserCrypto(signal?: AbortSignal): Promise<UserCryptoLoad> {
  try {
    const body = await apiGet(PRIVACY_CRYPTO_API, GetSchema, { signal, cache: "no-store" });
    if (!body.enrolled) return { ok: true, record: null };
    const { enrolled: _enrolled, ...record } = body;
    return { ok: true, record };
  } catch {
    return { ok: false };
  }
}

export type EnrolResult =
  | { ok: true; record: UserCryptoRecord }
  | { ok: false; kind: "already_enrolled" | "unavailable" | "rate_limited" | "failed"; message: string };

export type RewrapResult =
  | { ok: true; record: UserCryptoRecord }
  | { ok: false; kind: "stale_version" | "not_enrolled" | "proof_mismatch" | "rate_limited" | "failed"; message: string };

function failureOf(err: unknown): { status: number | null; code: string | undefined; message: string } {
  if (err instanceof ApiError) return { status: err.status, code: err.code, message: err.message };
  // A ZodError's message is a JSON dump of the issues; the user gets a sentence.
  if (err instanceof z.ZodError) return { status: null, code: undefined, message: "The server sent an unexpected response." };
  return { status: null, code: undefined, message: err instanceof Error ? err.message : NETWORK_ERROR_MESSAGE };
}

function recordOf(body: z.infer<typeof EnrolledSchema>): UserCryptoRecord {
  const { enrolled: _enrolled, ...record } = body;
  return record;
}

/** PUT exactly what `enrol()` returned (the record + its two proofs; the schema
 *  is strict, so nothing is added). 201 → the stored record. */
export async function putUserCrypto(record: UserCryptoEnrol): Promise<EnrolResult> {
  try {
    return { ok: true, record: recordOf(await apiSend("PUT", PRIVACY_CRYPTO_API, record, EnrolledSchema)) };
  } catch (err) {
    const f = failureOf(err);
    if (f.status === 409 && f.code === "already_enrolled") return { ok: false, kind: "already_enrolled", message: f.message };
    if (f.status === 403 && f.code === "private_unavailable") return { ok: false, kind: "unavailable", message: f.message };
    if (f.status === 429) return { ok: false, kind: "rate_limited", message: f.message };
    return { ok: false, kind: "failed", message: f.message };
  }
}

/** PATCH the re-wrap `rewrapMasterKey()` returned. */
export async function patchUserCrypto(rewrap: UserCryptoRewrap): Promise<RewrapResult> {
  try {
    return { ok: true, record: recordOf(await apiSend("PATCH", PRIVACY_CRYPTO_API, rewrap, EnrolledSchema)) };
  } catch (err) {
    const f = failureOf(err);
    if (f.status === 409 && f.code === "stale_version") return { ok: false, kind: "stale_version", message: f.message };
    if (f.status === 404 && f.code === "not_enrolled") return { ok: false, kind: "not_enrolled", message: f.message };
    if (f.status === 403 && f.code === "proof_mismatch") return { ok: false, kind: "proof_mismatch", message: f.message };
    if (f.status === 429) return { ok: false, kind: "rate_limited", message: f.message };
    return { ok: false, kind: "failed", message: f.message };
  }
}
