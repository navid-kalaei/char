import { createHash } from "crypto";
import { NextResponse } from "next/server";
import { IpnSchema, verifyIpnSignature } from "@/lib/billing/nowpayments-ipn";
import { handleNowpaymentsIpn, nowpaymentsEventId } from "@/lib/billing/nowpayments";
import { archiveWebhookEvent, markWebhookOutcome } from "@/lib/billing/webhook-audit";
import { logPaymentError, publicPaymentMessage } from "@/lib/billing/payment-error";
import { noteWebhookSignatureFailure } from "@/lib/billing/payment-watch";
import { alertPaymentAnomaly } from "@/lib/report-error";
import { clientIp } from "@/lib/client-ip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * NOWPayments IPN — the crypto rail's settlement channel. Unauthenticated
 * (NOWPayments has no session) but gated by HMAC-SHA512 verification over the
 * raw body; an unsigned/forged body is rejected before any wallet mutation.
 * Crediting additionally requires the server-side GET /v1/payment cross-check
 * (nowpayments.ts) and is idempotent on `${payment_id}:${payment_status}`.
 *
 * The raw request body is required for signature verification — read it with
 * req.text() BEFORE any parsing.
 */
export async function POST(req: Request) {
  const signature = req.headers.get("x-nowpayments-sig");
  if (!signature) {
    // Burst detection: one unsigned POST is internet noise, a stream of them
    // is someone probing the money endpoint (payment-watch thresholds it; the
    // IP rides along so the alert names who to block).
    noteWebhookSignatureFailure("nowpayments", clientIp(req));
    return NextResponse.json(
      { error: publicPaymentMessage("signature") },
      { status: 400 }
    );
  }

  const rawBody = await req.text();

  const secret = process.env.NOWPAYMENTS_IPN_SECRET ?? "";
  if (!secret || !verifyIpnSignature(rawBody, signature, secret)) {
    noteWebhookSignatureFailure("nowpayments", clientIp(req));
    const code = logPaymentError(
      "nowpayments-webhook-verify",
      "signature",
      new Error(secret ? "x-nowpayments-sig mismatch" : "NOWPAYMENTS_IPN_SECRET is not set")
    );
    return NextResponse.json({ error: publicPaymentMessage(code) }, { status: 400 });
  }

  // Signature verified — the body is authentically NOWPayments'. A shape we
  // can't parse is anomalous (their contract moved), not retryable: archive the
  // authentic body under a synthetic id (it may be the only surviving copy of a
  // money event we couldn't act on), alert, and 200 so they don't redeliver an
  // event we'll never understand.
  const parsed = IpnSchema.safeParse(JSON.parse(rawBody));
  if (!parsed.success) {
    await archiveWebhookEvent("nowpayments", {
      id: `unparsed:${createHash("sha256").update(rawBody).digest("hex").slice(0, 16)}`,
      type: "unparsed",
      rawBody,
    });
    alertPaymentAnomaly("nowpayments-ipn-shape", {
      issues: parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`),
    });
    return NextResponse.json({ received: true, handled: false, applied: false });
  }

  // Archive BEFORE dispatch (provider-loss resilience) — never an idempotency
  // gate; a replay archives nothing new and still dispatches. The IPN carries
  // no userId (order → user is resolved in the handler), so attribution stays
  // null; IPN bodies hold no cardholder PII.
  const eventId = nowpaymentsEventId(parsed.data);
  await archiveWebhookEvent("nowpayments", {
    id: eventId,
    type: parsed.data.payment_status,
    rawBody,
  });

  try {
    const result = await handleNowpaymentsIpn(parsed.data);
    await markWebhookOutcome("nowpayments", eventId, "ok");
    // Always 200 on a verified event — even ones we don't act on
    // (handled:false) or duplicates (applied:false) — so their finite retry
    // budget isn't spent on no-ops.
    return NextResponse.json({ received: true, ...result });
  } catch (err) {
    // A processing failure (DB down mid-credit, transient cross-check failure):
    // log, return 500 so NOWPayments RETRIES. Crediting is idempotent, and the
    // reconcile sweep backstops their finite retry budget.
    await markWebhookOutcome("nowpayments", eventId, "error");
    const code = logPaymentError("nowpayments-webhook-handle", "unknown", err);
    return NextResponse.json({ error: publicPaymentMessage(code) }, { status: 500 });
  }
}
