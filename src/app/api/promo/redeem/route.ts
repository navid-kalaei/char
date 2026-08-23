// POST /api/promo/redeem — redeem a promo code for wallet credit.
//
// Security posture (per the promo design red-team):
// - withUser: never anonymous; the 18+ lockout and ban gate ride along. On top,
//   a verified-email gate — throwaway unverified accounts can't farm codes.
// - Rate limited BEFORE any DB lookup, per-IP first (a burst across many
//   accounts is stopped before it spends anyone's per-user budget), then
//   per-user. Failed attempts feed the payment-watch burst alert, which fires
//   even when the fail-open DB limiter is degraded.
// - Anti-enumeration: every failure mode except "you already redeemed it"
//   returns the SAME 400 body — unknown, expired, exhausted, disabled, and
//   paused-campaign are indistinguishable to the caller. (already_redeemed is
//   409: the caller proved the code by redeeming it — nothing left to leak.)
// - The guessing defence is code ENTROPY (promo-config.ts), not these limits;
//   custom human codes are public-by-design and bounded by campaign budget.

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser, getSession } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { numEnv } from "@/lib/env-flags";
import { ipSubject } from "@/lib/client-ip";
import { checkRateLimit, type RateResult } from "@/lib/rate-limit";
import { redeemCode } from "@/lib/billing/promo/promo";
import { notePromoRedeemFailure } from "@/lib/billing/payment-watch";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import type { PromoRedeemResponse } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Shared-NAT headroom, same ratio discipline as chat-transfer-rate.ts. */
const IP_MULTIPLIER = 3;
const PER_MIN = numEnv(process.env.CHAR_PROMO_RATE_PER_MIN, 5);
const PER_DAY = numEnv(process.env.CHAR_PROMO_RATE_PER_DAY, 20);

const BodySchema = z.object({ code: z.string().min(1).max(64) });

/** The ONE failure body for every unredeemable-code cause (anti-enumeration). */
function invalidCode(): NextResponse {
  return NextResponse.json(
    { error: "That code isn't valid or has expired.", code: "invalid_code" },
    { status: 400 }
  );
}

function tooManyRequests(result: Extract<RateResult, { ok: false }>): NextResponse {
  const message =
    result.scope === "day"
      ? "You've reached today's redemption limit. Please try again later."
      : "Too many attempts — wait a moment and try again.";
  return NextResponse.json(
    { error: message, code: "rate_limited", retryAfterSec: result.retryAfterSec },
    { status: 429, headers: { "Retry-After": String(result.retryAfterSec) } }
  );
}

export const POST = withUser(async (req, _ctx, userId) => {
  // Rate limit before anything touches promo tables.
  const ip = ipSubject(req);
  if (ip) {
    const byIp = await checkRateLimit({
      bucket: "promo_redeem",
      subject: `ip:${ip}`,
      perMin: PER_MIN * IP_MULTIPLIER,
      perDay: PER_DAY * IP_MULTIPLIER,
    });
    if (!byIp.ok) return tooManyRequests(byIp);
  }
  const byUser = await checkRateLimit({
    bucket: "promo_redeem",
    subject: userId,
    perMin: PER_MIN,
    perDay: PER_DAY,
  });
  if (!byUser.ok) return tooManyRequests(byUser);

  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  // Free-credit farming gate: a code grants money, so require a verified email
  // (Discord OAuth accounts arrive verified; prod requires verification anyway).
  const session = await getSession();
  if (!session?.user?.emailVerified) {
    return NextResponse.json(
      { error: "Verify your email address to redeem a code.", code: "email_unverified" },
      { status: 403 }
    );
  }

  const result = await redeemCode(userId, parsed.data.code);
  if (!result.ok) {
    if (result.reason === "already_redeemed") {
      return NextResponse.json(
        { error: "You've already redeemed this code.", code: "already_redeemed" },
        { status: 409 }
      );
    }
    notePromoRedeemFailure(ip);
    return invalidCode();
  }
  return NextResponse.json({
    ok: true,
    amountUsd: result.amountMicro / MICRO_PER_USD,
    balanceUsd: result.balanceMicro / MICRO_PER_USD,
  } satisfies PromoRedeemResponse);
});
