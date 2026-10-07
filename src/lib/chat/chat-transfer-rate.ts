// Rate limits for the bulk data-movement endpoints: chat IMPORT (untrusted bytes
// in), character-CARD import (untrusted bytes in, plus a platform-paid moderation
// screen), IMAGE upload (untrusted bytes in, a sharp decode each), and chat EXPORT
// (the user's own history out). All are limited per-USER and per-IP, and all
// answer a trip with 429 + Retry-After.
//
// Why per-IP as well as per-user: the per-user limit is the wrong instrument against
// a scripted client that has a stolen session or is churning throwaway accounts. The
// export limit in particular exists so that a compromised session cannot vacuum an
// account's entire history in a tight loop — it turns a smash-and-grab into something
// slow and noisy.
//
// The IP allowance is a MULTIPLE of the user allowance, derived here rather than
// configured separately: several users legitimately share one NAT, and two knobs that
// must stay in a sane ratio are two knobs that will drift apart.

import { NextResponse } from "next/server";
import { numEnv } from "@/lib/env-flags";
import { ipSubject } from "@/lib/client-ip";
import { checkRateLimit, type RateBucket, type RateResult } from "@/lib/rate-limit";

/** How much more traffic an IP may make than a single user (shared NAT headroom). */
const IP_MULTIPLIER = 4;

const IMPORT_PER_MIN = numEnv(process.env.CHAR_IMPORT_RATE_PER_MIN, 6);
const IMPORT_PER_DAY = numEnv(process.env.CHAR_IMPORT_RATE_PER_DAY, 100);
const CARD_IMPORT_PER_MIN = numEnv(process.env.CHAR_CARD_IMPORT_RATE_PER_MIN, 6);
const CARD_IMPORT_PER_DAY = numEnv(process.env.CHAR_CARD_IMPORT_RATE_PER_DAY, 100);
const IMAGE_UPLOAD_PER_MIN = numEnv(process.env.CHAR_IMAGE_UPLOAD_RATE_PER_MIN, 10);
const IMAGE_UPLOAD_PER_DAY = numEnv(process.env.CHAR_IMAGE_UPLOAD_RATE_PER_DAY, 200);
const EXPORT_PER_MIN = numEnv(process.env.CHAR_EXPORT_RATE_PER_MIN, 20);
const EXPORT_PER_DAY = numEnv(process.env.CHAR_EXPORT_RATE_PER_DAY, 300);

type TransferBucket = Extract<RateBucket, "chat_import" | "card_import" | "image_upload" | "chat_export">;

function limitsFor(bucket: TransferBucket): { perMin: number; perDay: number } {
  switch (bucket) {
    case "chat_import":
      return { perMin: IMPORT_PER_MIN, perDay: IMPORT_PER_DAY };
    case "card_import":
      return { perMin: CARD_IMPORT_PER_MIN, perDay: CARD_IMPORT_PER_DAY };
    case "image_upload":
      return { perMin: IMAGE_UPLOAD_PER_MIN, perDay: IMAGE_UPLOAD_PER_DAY };
    case "chat_export":
      return { perMin: EXPORT_PER_MIN, perDay: EXPORT_PER_DAY };
  }
}

function tooManyRequests(result: Extract<RateResult, { ok: false }>, action: string): NextResponse {
  const message =
    result.scope === "day"
      ? `You've reached today's ${action} limit. Please try again later.`
      : `Too many ${action} requests — wait a moment and try again.`;
  return NextResponse.json(
    { error: message, code: "rate_limited", retryAfterSec: result.retryAfterSec },
    // Retry-After and the window it advertises both derive from billing/timing.ts,
    // so the header can never promise a window the limiter doesn't enforce.
    { status: 429, headers: { "Retry-After": String(result.retryAfterSec) } }
  );
}

/**
 * Enforce the per-user AND per-IP limit for a transfer bucket. Returns a ready-made
 * 429 response when either trips, or null to proceed.
 *
 * The per-IP check runs FIRST: a burst from one IP across many accounts should be
 * stopped before it gets to spend anyone's per-user budget.
 */
export async function enforceTransferLimit(
  req: Request,
  userId: string,
  bucket: TransferBucket
): Promise<NextResponse | null> {
  const { perMin, perDay } = limitsFor(bucket);
  const action = bucket === "chat_export" ? "export" : bucket === "image_upload" ? "upload" : "import";

  const ip = ipSubject(req);
  if (ip) {
    const byIp = await checkRateLimit({
      bucket,
      subject: `ip:${ip}`,
      perMin: perMin * IP_MULTIPLIER,
      perDay: perDay * IP_MULTIPLIER,
    });
    if (!byIp.ok) return tooManyRequests(byIp, action);
  }

  const byUser = await checkRateLimit({ bucket, subject: userId, perMin, perDay });
  if (!byUser.ok) return tooManyRequests(byUser, action);
  return null;
}
