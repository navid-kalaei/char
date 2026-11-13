import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { getPassView, purchaseOrRenewPass, setAutoRenew } from "@/lib/privacy/pass";
import {
  INSUFFICIENT_CREDIT_CODE,
  PRIVATE_UNAVAILABLE_CODE,
  PassPatchBodySchema,
  PassPurchaseBodySchema,
  TWO_FACTOR_REQUIRED_CODE,
} from "@/lib/privacy/pass-schema";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The caller's OWN Privacy Pass (private-encrypted-chats.md §11.1). No id in
// the URL: identity is the session.

/** 200 `PassView`. */
export const GET = withUser(async (_req, _ctx, userId) => NextResponse.json(await getPassView(userId)));

/**
 * Buy / renew. 201 `PassView` · 200 `{ ...PassView, already: true }` (active —
 * no debit) · 403 `private_unavailable` (launch switch) · 403
 * `two_factor_required` (checked before any debit) · 402 `insufficient_credit`
 * `{ requiredUsd, availableUsd }` where availableUsd is the PAID balance.
 */
export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, PassPurchaseBodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  // `consent: true` is schema-required, so the consent instant is this request's.
  const result = await purchaseOrRenewPass(userId, { attemptKey: parsed.data.attemptKey, consentAt: Date.now() });
  switch (result.kind) {
    case "activated":
      return NextResponse.json(result.view, { status: 201 });
    case "already":
      return NextResponse.json({ ...result.view, already: true });
    case "unavailable":
      return NextResponse.json(
        { error: "Private chats aren't available yet.", code: PRIVATE_UNAVAILABLE_CODE },
        { status: 403 },
      );
    case "two_factor_required":
      return NextResponse.json(
        { error: "Turn on two-factor authentication before buying Private.", code: TWO_FACTOR_REQUIRED_CODE },
        { status: 403 },
      );
    case "insufficient":
      return NextResponse.json(
        {
          error: "Your paid balance doesn't cover Private. Add funds to continue (promo credit can't be used).",
          code: INSUFFICIENT_CREDIT_CODE,
          requiredUsd: result.requiredMicro / MICRO_PER_USD,
          availableUsd: Math.max(0, result.paidAvailableMicro) / MICRO_PER_USD,
        },
        { status: 402 },
      );
    default:
      return assertNever(result);
  }
});

/** `{ autoRenew }` → 200 `PassView`. false = cancel (runs to period end). */
export const PATCH = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, PassPatchBodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  return NextResponse.json(await setAutoRenew(userId, parsed.data.autoRenew));
});
