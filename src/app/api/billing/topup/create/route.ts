import { NextResponse } from "next/server";
import { z } from "zod";
import { ageRestrictedResponse, getSession } from "@/lib/auth/current-user";
import { isMinor } from "@/lib/auth/demographics";
import { readJsonBody } from "@/lib/validation";
import {
  createTopupCheckout,
  isStripeConfigured,
  InvalidAmountError,
  MIN_TOPUP_MICRO,
  MAX_TOPUP_MICRO,
} from "@/lib/billing/stripe";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { logPaymentError, publicPaymentMessage } from "@/lib/billing/payment-error";
import { sweepMap } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z.object({ amountUsd: z.unknown().optional() });

// Light in-process throttle to absorb duplicate top-up clicks. IP-scoped
// rate limiting belongs at the proxy; this just stops a double-submit from
// opening two Checkout Sessions. (Single-instance app — see lib/auth/db.ts.)
const lastCreate = new Map<string, number>();
const COOLDOWN_MS = 2000;

/**
 * Start a Stripe Checkout top-up. The amount is server-authoritative: we read it
 * from the body but validate the $10 minimum and snap to cents in
 * createTopupCheckout — the client cannot dictate the charge. userId + email
 * come ONLY from the verified session.
 */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // Stored-minor lockout — a minor account must not be able to buy credits.
  // (getSession route, so the 18+ invariant is applied here explicitly.)
  if (isMinor(session.user)) return ageRestrictedResponse();
  const userId = session.user.id;
  const email = session.user.email ?? null;

  if (!isStripeConfigured()) {
    return NextResponse.json(
      { error: publicPaymentMessage("config"), code: "config" },
      { status: 503 }
    );
  }

  const now = Date.now();
  const prev = lastCreate.get(userId) ?? 0;
  if (now - prev < COOLDOWN_MS) {
    return NextResponse.json(
      { error: "Please wait a moment before trying again.", code: "rate_limited" },
      { status: 429 }
    );
  }
  lastCreate.set(userId, now);
  // Bound the throttle map on a long-lived process.
  sweepMap(lastCreate, 1000, (ts) => now - ts >= COOLDOWN_MS);

  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: publicPaymentMessage("invalid_amount"), code: "invalid_amount" },
      { status: 400 }
    );
  }
  const amountUsd = Number(parsed.data.amountUsd);
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
    return NextResponse.json(
      { error: publicPaymentMessage("invalid_amount"), code: "invalid_amount" },
      { status: 400 }
    );
  }
  const amountMicro = Math.round(amountUsd * MICRO_PER_USD);
  if (amountMicro < MIN_TOPUP_MICRO) {
    return NextResponse.json(
      {
        error: `Minimum top-up is $${(MIN_TOPUP_MICRO / MICRO_PER_USD).toFixed(2)}.`,
        code: "invalid_amount",
      },
      { status: 400 }
    );
  }
  if (amountMicro > MAX_TOPUP_MICRO) {
    return NextResponse.json(
      {
        error: `Maximum top-up is $${(MAX_TOPUP_MICRO / MICRO_PER_USD).toFixed(2)} — split larger amounts across multiple top-ups.`,
        code: "invalid_amount",
      },
      { status: 400 }
    );
  }

  const origin = req.headers.get("origin") ?? undefined;
  try {
    const { url } = await createTopupCheckout({ userId, email, amountMicro, origin });
    return NextResponse.json({ url });
  } catch (err) {
    if (err instanceof InvalidAmountError) {
      return NextResponse.json(
        { error: publicPaymentMessage("invalid_amount"), code: "invalid_amount" },
        { status: 400 }
      );
    }
    const code = logPaymentError("topup-create", "provider", err);
    return NextResponse.json({ error: publicPaymentMessage(code), code }, { status: 502 });
  }
}
