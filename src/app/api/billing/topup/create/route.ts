import { NextResponse } from "next/server";
import { z } from "zod";
import { ageRestrictedResponse, getSession } from "@/lib/auth/current-user";
import { isMinor } from "@/lib/auth/demographics";
import { safeNextPath } from "@/lib/auth/safe-redirect";
import { readJsonBody } from "@/lib/validation";
import {
  PAYMENT_PROVIDERS,
  PaymentProviderIdSchema,
} from "@/lib/billing/payment-providers";
import { PAYMENT_PROVIDER_BACKENDS } from "@/lib/billing/payment-providers-server";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import {
  InvalidAmountError,
  logPaymentError,
  publicPaymentMessage,
} from "@/lib/billing/payment-error";
import {
  noteTopupCapBlocked,
  recentTopupCreations,
  TOPUP_CAP_PER_HOUR_DEFAULT,
} from "@/lib/billing/payment-watch";
import { numEnv } from "@/lib/env-flags";
import { sweepMap } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z.object({
  amountUsd: z.unknown().optional(),
  // Wire-compatible: the current client sends no provider → stripe.
  provider: PaymentProviderIdSchema.default("stripe"),
  // Where the browser returns after checkout (the Studio's top-up sheet sends
  // its own page). USER-SUPPLIED → sanitized through safeNextPath below.
  returnPath: z.string().max(500).optional(),
});

// Light in-process throttle to absorb duplicate top-up clicks. IP-scoped
// rate limiting belongs at the proxy; this just stops a double-submit from
// opening two Checkout Sessions. (Single-instance app — see lib/auth/db.ts.)
const lastCreate = new Map<string, number>();
const COOLDOWN_MS = 2000;

/**
 * Start a hosted-checkout top-up with the chosen provider (default stripe).
 * The amount is server-authoritative: we read it from the body but validate it
 * against the provider's registry limits here (and again in the provider's
 * createTopupCheckout) — the client cannot dictate the charge. userId + email
 * come ONLY from the verified session. Provider dispatch goes through
 * PAYMENT_PROVIDER_BACKENDS; this route never names a specific rail.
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
  const provider = parsed.data.provider;
  const backend = PAYMENT_PROVIDER_BACKENDS[provider];
  const limits = PAYMENT_PROVIDERS[provider];

  if (!backend.configured()) {
    return NextResponse.json(
      { error: publicPaymentMessage("config"), code: "config" },
      { status: 503 }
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
  if (amountMicro < limits.minTopupMicro) {
    return NextResponse.json(
      {
        error: `Minimum top-up is $${(limits.minTopupMicro / MICRO_PER_USD).toFixed(2)}.`,
        code: "invalid_amount",
      },
      { status: 400 }
    );
  }
  if (amountMicro > limits.maxTopupMicro) {
    return NextResponse.json(
      {
        error: `Maximum top-up is $${(limits.maxTopupMicro / MICRO_PER_USD).toFixed(2)} — split larger amounts across multiple top-ups.`,
        code: "invalid_amount",
      },
      { status: 400 }
    );
  }

  // Card-testing wall — the velocity detector's enforcement half: the sweep
  // ALERTS at 5 creations/hour, this BLOCKS past the cap (default 10). Counted
  // from payment_topup rows, so only successfully created checkouts count and
  // the check costs one query on otherwise-valid requests only. `=0` disables.
  const capPerHour = numEnv(process.env.CHAR_TOPUP_MAX_PER_HOUR, TOPUP_CAP_PER_HOUR_DEFAULT);
  const recentCreations = capPerHour > 0 ? await recentTopupCreations(userId) : 0;
  if (capPerHour > 0 && recentCreations >= capPerHour) {
    noteTopupCapBlocked(userId, capPerHour, recentCreations);
    return NextResponse.json(
      { error: "Too many top-ups in the last hour — please wait and try again.", code: "rate_limited" },
      { status: 429 }
    );
  }

  const origin = req.headers.get("origin") ?? undefined;
  const returnPath = parsed.data.returnPath ? safeNextPath(parsed.data.returnPath) : undefined;
  try {
    const { url } = await backend.createTopupCheckout({ userId, email, amountMicro, origin, returnPath });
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
