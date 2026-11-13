import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { getPaidAvailableMicro } from "@/lib/billing/wallet";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { getCatalogEntry } from "@/lib/characters/published-catalog";
import { emailVerifiedGate } from "@/lib/community/guards";
import {
  PRICE_CHANGED_CODE,
  UnlockBodySchema,
  type UnlockState,
} from "@/lib/community/character-pricing";
import { canUseCharacter, sendUnlockReceipt, unlockCharacter } from "@/lib/community/character-unlocks";
import { INSUFFICIENT_CREDIT_CODE } from "@/lib/privacy/pass-schema";
import { checkRateLimit } from "@/lib/rate-limit";
import { reportError } from "@/lib/report-error";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A paid character's unlock, for the CALLER (identity is the session). `[id]`
// is the catalog public id, like the clone and remix routes beside it.

// Constants, not env knobs: the debit is already idempotent, so this only
// bounds a client hammering a money endpoint — nothing an operator tunes.
const PER_MIN = 10;
const PER_DAY = 100;

type Ctx = { params: Promise<{ id: string }> };

const NOT_FOUND = "That character isn't available.";

/** 200 `UnlockState` — what the unlock dialog renders from. */
export const GET = withUser(async (_req, { params }: Ctx, userId) => {
  const publicId = decodeURIComponent((await params).id);
  const entry = await getCatalogEntry(publicId);
  if (!entry) return NextResponse.json({ error: NOT_FOUND }, { status: 404 });
  const access = await canUseCharacter(userId, entry);
  return NextResponse.json({
    price: access.ok ? null : access.price,
    unlocked: access.ok,
    paidAvailableMicro: await getPaidAvailableMicro(userId),
  } satisfies UnlockState);
});

/**
 * Unlock. 201 `{ unlocked: true }` · 200 `{ unlocked: true, already: true }`
 * (already unlocked, free, or the caller's own — no debit) · 404 · 409
 * `price_changed` `{ price }` (nothing charged; the dialog re-renders) · 402
 * `insufficient_credit` `{ requiredUsd, availableUsd }` where availableUsd is
 * the PAID balance.
 */
export const POST = withUser(async (req, { params }: Ctx, userId) => {
  const publicId = decodeURIComponent((await params).id);
  const unverified = await emailVerifiedGate();
  if (unverified) return unverified;

  const parsed = await readJsonBody(req, UnlockBodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const rate = await checkRateLimit({ bucket: "character_unlock", subject: userId, perMin: PER_MIN, perDay: PER_DAY });
  if (!rate.ok) {
    return NextResponse.json(
      { error: `Too many attempts — try again in a moment (${rate.scope} limit).`, code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  let result;
  try {
    // `consent: true` is schema-required, so the consent instant is this request's.
    result = await unlockCharacter(userId, publicId, {
      expectedPriceMicro: parsed.data.expectedPriceMicro,
      attemptKey: parsed.data.attemptKey,
      consentAt: Date.now(),
    });
  } catch (err) {
    reportError("community.character.unlock", err, { userId });
    return NextResponse.json({ error: "Couldn't unlock. You were not charged — try again." }, { status: 500 });
  }

  switch (result.kind) {
    case "unlocked":
      await sendUnlockReceipt(userId, { publicId, cardId: result.cardId, priceMicro: result.priceMicro });
      return NextResponse.json({ unlocked: true }, { status: 201 });
    case "already":
    case "free":
      return NextResponse.json({ unlocked: true, already: true });
    case "not_found":
      return NextResponse.json({ error: NOT_FOUND }, { status: 404 });
    case "price_changed":
      return NextResponse.json(
        { error: "The price changed. Check the new price and confirm again.", code: PRICE_CHANGED_CODE, price: result.price },
        { status: 409 },
      );
    case "insufficient":
      return NextResponse.json(
        {
          error: "Your paid balance doesn't cover this unlock. Add funds to continue (promo credit can't be used).",
          code: INSUFFICIENT_CREDIT_CODE,
          requiredUsd: result.priceMicro / MICRO_PER_USD,
          availableUsd: Math.max(0, result.paidAvailableMicro) / MICRO_PER_USD,
        },
        { status: 402 },
      );
    default:
      return assertNever(result);
  }
});
