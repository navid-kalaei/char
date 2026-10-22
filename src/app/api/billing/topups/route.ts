import { NextResponse } from "next/server";
import { z } from "zod";
import { ageRestrictedResponse, getSession } from "@/lib/auth/current-user";
import { isMinor } from "@/lib/auth/demographics";
import { safeNextPath } from "@/lib/auth/safe-redirect";
import { readJsonBody } from "@/lib/validation";
import {
  PaymentProviderIdSchema,
  topupAmountError,
} from "@/lib/billing/payment-providers";
import { PAYMENT_PROVIDER_BACKENDS, isProviderActive } from "@/lib/billing/payment-providers-server";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import {
  InvalidAmountError,
  logPaymentError,
  publicPaymentMessage,
} from "@/lib/billing/payment-error";
import { topupCreateGate } from "@/lib/billing/payment-watch";
import type { TopupCheckoutResponse } from "@/lib/validators";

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

  // The shared cooldown + hourly card-testing cap (payment-watch owns both;
  // the topup/intent route runs the same gate against the same state).
  const gate = await topupCreateGate(userId);
  if (gate) {
    return NextResponse.json(
      {
        error:
          gate === "cooldown"
            ? "Please wait a moment before trying again."
            : "Too many top-ups in the last hour — please wait and try again.",
        code: "rate_limited",
      },
      { status: 429 }
    );
  }

  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: publicPaymentMessage("invalid_amount"), code: "invalid_amount" },
      { status: 400 }
    );
  }
  const provider = parsed.data.provider;
  const backend = PAYMENT_PROVIDER_BACKENDS[provider];

  // Switched off (CHAR_PAYMENT_RAILS) or unkeyed — same answer to the user.
  if (!isProviderActive(provider)) {
    return NextResponse.json(
      { error: publicPaymentMessage("config"), code: "config" },
      { status: 503 }
    );
  }

  const amountUsd = Number(parsed.data.amountUsd);
  const amountMicro = Number.isFinite(amountUsd) ? Math.round(amountUsd * MICRO_PER_USD) : NaN;
  const amountError = topupAmountError(provider, amountMicro);
  if (amountError) {
    return NextResponse.json({ error: amountError, code: "invalid_amount" }, { status: 400 });
  }

  const origin = req.headers.get("origin") ?? undefined;
  const returnPath = parsed.data.returnPath ? safeNextPath(parsed.data.returnPath) : undefined;
  try {
    const { url } = await backend.createTopupCheckout({ userId, email, amountMicro, origin, returnPath });
    return NextResponse.json({ url } satisfies TopupCheckoutResponse);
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
