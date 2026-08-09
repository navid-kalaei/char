// Server-side bridge to the error backend (GlitchTip / Sentry). Kept in its own
// module — and imported lazily by callers — so the Sentry SDK never lands in a
// client bundle (upstream-error.ts, which calls this, is also imported by a
// client component for its message helpers). All calls no-op without a DSN.
//
// Redaction is NOT done here: scrubEvent (wired into Sentry.init's beforeSend)
// is the single choke point that cleans message/exception/request/extra fields
// before anything leaves the process.
import * as Sentry from "@sentry/nextjs";
import { resolveAppUrl } from "@/lib/billing/app-url";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

// An error reporter is called from catch blocks and best-effort paths, so it must
// itself NEVER throw — otherwise it converts a handled failure into an unhandled
// one (and, e.g., breaks the Langfuse adapter's never-throw contract). The Sentry
// SDK is a no-op export until Sentry.init runs (bare-node contexts, tests, a
// pre-init window), where these calls are not functions. Guard like
// alertPaymentAnomaly does.

/** Report a handled upstream/integration failure (the kind we catch and turn
 * into a friendly message, so it never throws and is invisible to the
 * auto-instrumented error path). */
export function reportUpstream(
  scope: string,
  status: number | string | null,
  body: unknown,
  /** Identifying scalars (task, model, prompt version, duration, failure code)
   *  promoted to TAGS so the event is filterable/alertable in GlitchTip — an
   *  untagged "upstream failed" event can be seen but not acted on. */
  context?: Record<string, string | number | boolean | null | undefined>
): void {
  try {
    const tags: Record<string, string> = { scope, kind: "upstream" };
    for (const [k, v] of Object.entries(context ?? {})) {
      if (v != null) tags[k] = String(v);
    }
    Sentry.captureMessage(`upstream:${scope} status=${status ?? "n/a"}`, {
      level: "error",
      tags,
      extra: { status: String(status ?? "n/a"), body, ...context },
    });
  } catch {
    /* never let error reporting throw into a catch block */
  }
}

/** Report an arbitrary handled server error, tagged with a scope. */
export function reportError(
  scope: string,
  err: unknown,
  extra?: Record<string, unknown>
): void {
  try {
    Sentry.captureException(err, { tags: { scope }, extra });
  } catch {
    /* never let error reporting throw into a catch block */
  }
}

/** Alert on a MONEY anomaly that must never pass silently — a clawback that
 * can't resolve its user, a non-USD event, a settle that exceeded its reserve.
 * Tagged `kind:payment_anomaly` so the error backend can route/alert on it.
 * Fire-and-forget; never throws (a broken alert must not break billing). The
 * `extra` is scrubbed by Sentry.init's beforeSend before it leaves the process. */
export function alertPaymentAnomaly(
  scope: string,
  detail: Record<string, unknown>
): void {
  // ALWAYS log to the container (traceable even with no error backend / DSN) —
  // a money anomaly must never be silent. The `extra` here is NOT scrubbed (logs
  // are server-side), so keep payloads to ids/amounts, never secrets.
  try {
    console.error(`[payment-anomaly] ${scope}`, JSON.stringify(detail));
  } catch {
    /* ignore */
  }
  // AND push to Sentry/GlitchTip when a DSN is configured (→ email/Slack alerts).
  // No-ops without a DSN; scrubbed by Sentry.init's beforeSend.
  try {
    Sentry.captureMessage(`payment-anomaly:${scope}`, {
      level: "error",
      tags: { scope, kind: "payment_anomaly" },
      extra: detail,
    });
  } catch {
    /* never let alerting break the money path */
  }
  // AND push to a Discord channel when DISCORD_BILLING_WEBHOOK_URL is set — a
  // money alert must reach a human even if the error backend is down/unset.
  // Fire-and-forget; the payload is the same ids/amounts-only detail as the
  // console path (never secrets). The webhook URL itself is a secret (anyone
  // holding it can post to the channel) — SOPS custody like the other keys.
  try {
    const hook = process.env.DISCORD_BILLING_WEBHOOK_URL;
    if (hook) {
      void fetch(hook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: discordAnomalyMessage(scope, detail) }),
      }).catch(() => {});
    }
  } catch {
    /* never let alerting break the money path */
  }
}

/** Render an anomaly for Discord so the message alone is enough to act — no
 * GlitchTip or site visit needed: an environment-stamped headline, ONE compact
 * facts line (user · $amount · provider/source · transaction ref · IPs — each
 * included whenever the payload carries it, µUSD rendered as dollars), an
 * admin deep link (taken from the payload, or DERIVED from userId so every
 * user-bearing alert links without per-call-site wiring), then the full JSON
 * payload as the lossless record. The env tag ([production]/[staging]/[dev])
 * leads the title so even a notification preview names its environment — dev
 * and prod may share one Discord server. Exported for tests. */
export function discordAnomalyMessage(
  scope: string,
  detail: Record<string, unknown>
): string {
  // CHAR_ENV is the deploy pipeline's environment marker (forwarded by compose);
  // absent = a local dev server.
  const envName = process.env.CHAR_ENV || "dev";
  const lines = [`🚨 **[${envName}] payment-anomaly: ${scope}**`];
  const facts: string[] = [];
  const userId = typeof detail.userId === "string" ? detail.userId : null;
  if (userId) facts.push(`user \`${userId}\``);
  if (typeof detail.amountUsd === "number") facts.push(`$${detail.amountUsd}`);
  else if (typeof detail.amountMicro === "number") {
    facts.push(`$${(detail.amountMicro / MICRO_PER_USD).toFixed(2)}`);
  }
  const provider = detail.provider ?? detail.source;
  if (typeof provider === "string") facts.push(provider);
  const ref = [detail.refId, detail.eventId, detail.chargeId, detail.sessionId].find(
    (r): r is string => typeof r === "string"
  );
  if (ref) facts.push(`ref \`${ref}\``);
  if (Array.isArray(detail.ips) && detail.ips.length > 0) {
    facts.push(`ip ${detail.ips.map((x) => String(x)).join(", ")}`);
  }
  if (facts.length > 0) lines.push(facts.join(" · "));
  if (typeof detail.adminUrl === "string") lines.push(detail.adminUrl);
  else if (userId) {
    // Central fallback: any alert naming a user links to its admin page even
    // when the call site never built a URL.
    lines.push(`${resolveAppUrl()}/admin/billing?userId=${encodeURIComponent(userId)}`);
  }
  const head = lines.join("\n");
  // Discord caps content at 2000 chars — give the blob whatever room is left;
  // the full payload is always in the container log + GlitchTip regardless.
  const room = 1880 - head.length;
  if (room <= 20) return head.slice(0, 1900);
  return `${head}\n\`\`\`json\n${JSON.stringify(detail).slice(0, room)}\n\`\`\``;
}
