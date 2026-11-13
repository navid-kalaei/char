import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { UserCryptoEnrolSchema, UserCryptoRewrapSchema } from "@/lib/private-chat/user-crypto-schema";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  enrolUserCrypto,
  readUserCrypto,
  rewrapUserCrypto,
  sendUserCryptoEmail,
} from "@/lib/privacy/user-crypto";
import { privateChatsEnabled } from "@/lib/chat/private-chat";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Enrol + passphrase-change attempts per user. Each success sends a security
 *  email and PATCH checks a 256-bit proof of knowledge — so this bounds email
 *  spam and noise, not guessing (the proof's entropy is the guessing defence).
 *  Constants, not env: there is no posture to tune per environment. */
const CRYPTO_WRITES_PER_MIN = 5;
const CRYPTO_WRITES_PER_DAY = 30;

async function rateLimited(userId: string): Promise<Response | null> {
  const rate = await checkRateLimit({
    bucket: "privacy_crypto",
    subject: userId,
    perMin: CRYPTO_WRITES_PER_MIN,
    perDay: CRYPTO_WRITES_PER_DAY,
  });
  if (rate.ok) return null;
  return NextResponse.json(
    { error: "Too many attempts. Try again shortly.", code: "rate_limited", retryAfterSec: rate.retryAfterSec },
    { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
  );
}

// The caller's OWN private-chat key record (private-encrypted-chats.md §4).
// There is no id in the URL: identity is the session, and nobody can address
// another user's record. Every body carries WRAPPED keys only — no field here
// may hold a passphrase, a recovery key or any unwrapped key
// (`npm run test:private-crypto-guard`).

/** 200 `{ enrolled: true, ...UserCryptoRecord }` or `{ enrolled: false }` —
 *  never the proofs or their hashes. */
export const GET = withUser(async (_req, _ctx, userId) => {
  const record = await readUserCrypto(userId);
  return NextResponse.json(record ? { enrolled: true, ...record } : { enrolled: false });
});

/** Enrol (set-once). Body `UserCryptoEnrolSchema` (strict). 201 `{ enrolled:
 *  true, ...record }` · 400 bad body · 403 `private_unavailable` (launch switch
 *  off) · 409 `already_enrolled` · 429 `rate_limited`. */
export const PUT = withUser(async (req, _ctx, userId) => {
  const limited = await rateLimited(userId);
  if (limited) return limited;
  const parsed = await readJsonBody(req, UserCryptoEnrolSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  // The switch gates starting private chats at all; an existing enrolment is
  // never affected (GET / PATCH stay open).
  if (!privateChatsEnabled()) {
    return NextResponse.json(
      { error: "Private chats aren't available yet.", code: "private_unavailable" },
      { status: 403 },
    );
  }
  const record = await enrolUserCrypto(userId, parsed.data);
  if (!record) {
    return NextResponse.json(
      { error: "Private chats are already set up on this account.", code: "already_enrolled" },
      { status: 409 },
    );
  }
  void sendUserCryptoEmail(userId, "enrolled");
  return NextResponse.json({ enrolled: true, ...record }, { status: 201 });
});

/** Passphrase change (re-wrap). Body `UserCryptoRewrapSchema` (strict). 200
 *  `{ enrolled: true, ...record }` (version bumped) · 400 bad body · 403
 *  `proof_mismatch` (`currentProof` matches neither stored proof; nothing
 *  written) · 404 `not_enrolled` · 409 `stale_version` (re-read and re-wrap) ·
 *  429 `rate_limited`. */
export const PATCH = withUser(async (req, _ctx, userId) => {
  const limited = await rateLimited(userId);
  if (limited) return limited;
  const parsed = await readJsonBody(req, UserCryptoRewrapSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const result = await rewrapUserCrypto(userId, parsed.data);
  switch (result.kind) {
    case "rewrapped":
      void sendUserCryptoEmail(userId, "rewrapped");
      return NextResponse.json({ enrolled: true, ...result.record });
    case "proof_mismatch":
      return NextResponse.json(
        { error: "That passphrase or recovery key isn't right.", code: "proof_mismatch" },
        { status: 403 },
      );
    case "stale":
      return NextResponse.json(
        { error: "Your key changed on another device. Reload and try again.", code: "stale_version" },
        { status: 409 },
      );
    case "not_enrolled":
      return NextResponse.json(
        { error: "Private chats aren't set up on this account.", code: "not_enrolled" },
        { status: 404 },
      );
    default:
      return assertNever(result);
  }
});
