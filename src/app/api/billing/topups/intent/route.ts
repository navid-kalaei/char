import { NextResponse } from "next/server";
import { z } from "zod";
import { ageRestrictedResponse, getSession } from "@/lib/auth/current-user";
import { isMinor } from "@/lib/auth/demographics";
import { readJsonBody } from "@/lib/validation";
import { topupAmountError } from "@/lib/billing/payment-providers";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { createTopupPaymentIntent } from "@/lib/billing/stripe";
import { isProviderActive } from "@/lib/billing/payment-providers-server";
import {
  CardDeclinedError,
  InvalidAmountError,
  logPaymentError,
  publicPaymentMessage,
} from "@/lib/billing/payment-error";
import { topupCreateGate } from "@/lib/billing/payment-watch";
import type { TopupIntentResponse } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z.object({
  amountUsd: z.unknown().optional(),
  // One-tap saved-card path: the pm must belong to THIS user's Stripe customer
  // (looked up from the session's payment_customer row) — Stripe rejects any
  // other id, so a foreign/guessed pm fails cleanly with no charge.
  paymentMethodId: z.string().regex(/^pm_[A-Za-z0-9_]+$/).max(200).optional(),
  // One id per top-up ATTEMPT, minted by the client and resent on every retry of
  // that attempt — the only token that is stable across a retry, since a retry
  // is a fresh request. It becomes part of a Stripe idempotency key, so the
  // shape is pinned to a uuid: bounded length (keys cap at 255 chars) and no
  // room for a caller to smuggle structure into the key. Namespacing by the
  // SESSION userId happens server-side, so this can never address another
  // account's intent. Optional — a stale browser bundle must degrade to the old
  // behaviour, never 400 on a money path.
  idempotencyKey: z.string().uuid().optional(),
});

/**
 * Create (and, for a saved card, confirm) a Stripe PaymentIntent for an
 * in-sheet top-up — the Payment Element sibling of topup/create. Same
 * discipline: amount server-validated against the registry limits, identity
 * ONLY from the session, the shared cooldown + hourly card-testing cap, and a
 * payment_topup row at create time so this path counts toward that cap. The
 * wallet is credited ONLY by the webhook on payment_intent.succeeded.
 */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // Stored-minor lockout — a minor account must not be able to buy credits.
  if (isMinor(session.user)) return ageRestrictedResponse();
  const userId = session.user.id;
  const email = session.user.email ?? null;

  if (!isProviderActive("stripe")) {
    return NextResponse.json(
      { error: publicPaymentMessage("config"), code: "config" },
      { status: 503 }
    );
  }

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
  const amountUsd = Number(parsed.data.amountUsd);
  const amountMicro = Number.isFinite(amountUsd) ? Math.round(amountUsd * MICRO_PER_USD) : NaN;
  const amountError = topupAmountError("stripe", amountMicro);
  if (amountError) {
    return NextResponse.json({ error: amountError, code: "invalid_amount" }, { status: 400 });
  }

  try {
    const { clientSecret, status } = await createTopupPaymentIntent({
      userId,
      email,
      amountMicro,
      savedPaymentMethodId: parsed.data.paymentMethodId,
      attemptKey: parsed.data.idempotencyKey,
    });
    return NextResponse.json({ clientSecret, status } satisfies TopupIntentResponse);
  } catch (err) {
    if (err instanceof InvalidAmountError) {
      return NextResponse.json(
        { error: publicPaymentMessage("invalid_amount"), code: "invalid_amount" },
        { status: 400 }
      );
    }
    if (err instanceof CardDeclinedError) {
      return NextResponse.json(
        { error: publicPaymentMessage("card_declined"), code: "card_declined" },
        { status: 402 }
      );
    }
    const code = logPaymentError("topup-intent", "provider", err);
    return NextResponse.json({ error: publicPaymentMessage(code), code }, { status: 502 });
  }
}
