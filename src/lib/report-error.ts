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
import { nowMs } from "@/lib/now";
import { sweepMap } from "@/lib/utils";
import { adminBillingUrl } from "@/lib/app-urls";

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
  extra?: Record<string, unknown>,
  /** A handled, self-healed misconfiguration (e.g. a retired model fallen back
   *  from) — visible to ops without paging like a failure. */
  level?: "warning"
): void {
  try {
    Sentry.captureException(err, { tags: { scope }, extra, level });
  } catch {
    /* never let error reporting throw into a catch block */
  }
}

// ── Alert throttle (margin-integrity-plan N1) ────────────────────────────────
// alertPaymentAnomaly used to post unconditionally, and the per-debit
// `negative-margin` anomaly fires once per DEBIT — so one traffic-bearing model
// going underwater floods the webhook into Discord's rate limit, where the
// POST's swallowed failure makes a dropped 429 indistinguishable from delivery.
// Every OTHER alert then vanishes during the exact incident the channel exists
// for. At most one Discord + one Sentry event per (scope, dedup key) per window;
// the next allowed post carries `suppressedCount` so the volume stays visible.
// `console.error` is NEVER throttled — the container log is the lossless record.
const ALERT_THROTTLE_MS = 10 * 60_000;
/** Live-key bound: the default key is per-refId, i.e. unbounded input. */
const ALERT_THROTTLE_MAX_KEYS = 500;
const alertThrottle = new Map<string, { until: number; suppressed: number }>();

/** The dedup key is derived PER SCOPE so two distinct problems never suppress
 * each other: a margin anomaly repeats per model, wallet-went-negative per user,
 * anything else per its own event ref (which is already unique, so it throttles
 * only true duplicates). */
function dedupKey(scope: string, detail: Record<string, unknown>): string {
  const s = (v: unknown): string | null =>
    typeof v === "string" || typeof v === "number" ? String(v) : null;
  // Covers negative-margin and the realized-margin-* sweeps — the model is the
  // axis worth keeping distinct for both, falling back to the realized sweep's
  // `group` (product|model) because creator/flat-price debits carry NO model
  // key at all and would otherwise all collapse onto one throttle slot.
  const per = scope.includes("margin")
    ? (s(detail.model) ?? s(detail.modelId) ?? s(detail.group))
    : scope.startsWith("host-health")
      ? `${s(detail.model) ?? "-"}|${s(detail.host) ?? "-"}`
      : scope === "wallet-went-negative"
        ? s(detail.userId)
        : s(detail.refId);
  return `${scope}|${per ?? "-"}`;
}

/** Consume one slot for (scope, key): `null` = suppressed, otherwise the number
 * of posts dropped since the last allowed one. Never throws — a broken throttle
 * must let the alert through, never silence it. */
function throttleAlert(scope: string, detail: Record<string, unknown>): number | null {
  try {
    const key = dedupKey(scope, detail);
    const now = nowMs();
    const hit = alertThrottle.get(key);
    if (hit && hit.until > now) {
      hit.suppressed += 1;
      return null;
    }
    alertThrottle.set(key, { until: now + ALERT_THROTTLE_MS, suppressed: 0 });
    sweepMap(alertThrottle, ALERT_THROTTLE_MAX_KEYS, (v) => v.until <= now);
    return hit?.suppressed ?? 0;
  } catch {
    return 0;
  }
}

/** Test-only: drop all throttle state so one suite's keys can't silence the
 * next one's. Not called by app code. */
export function resetAlertThrottle(): void {
  alertThrottle.clear();
}

/** Fire-and-forget POST to the billing Discord channel — the ONE Discord seam
 * (the margin heartbeat reuses it rather than opening a second channel). No-ops
 * unless DISCORD_BILLING_WEBHOOK_URL is set; never throws. The webhook URL is a
 * SECRET (anyone holding it can post to the channel) — SOPS custody like the
 * other keys. */
export function postDiscordBilling(content: string): void {
  try {
    const hook = process.env.DISCORD_BILLING_WEBHOOK_URL;
    if (!hook) return;
    // C3: a dropped POST must be VISIBLE somewhere or a dead/revoked webhook
    // looks exactly like a healthy quiet channel. console.error (the container
    // log survives) + Sentry via reportError — which must NEVER recurse into
    // another Discord post, so the failure is reported with a scope no caller
    // of postDiscordBilling ever uses, and reportError itself only writes to
    // Sentry/console. Still fire-and-forget: alerting must not slow money.
    void fetch(hook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Discord rejects content over 2000 chars outright — a truncated alert
      // beats a 400 nobody sees.
      body: JSON.stringify({ content: content.slice(0, 1990) }),
    }).then(
      (res) => {
        // `res &&`: real fetch never resolves undefined; test mocks may.
        if (res && !res.ok) {
          console.error(`[discord-billing] webhook POST failed: HTTP ${res.status}`);
          reportError("discord.billing/post-failed", new Error(`HTTP ${res.status}`), {
            status: res.status,
          });
        }
      },
      (err: unknown) => {
        console.error("[discord-billing] webhook POST failed:", err);
        reportError("discord.billing/post-failed", err);
      },
    );
  } catch {
    /* never let alerting break the money path */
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
  // The PUSH channels below are throttled per (scope, dedup key) so a flood
  // can't take the channel down for every other alert; the log above is not.
  const suppressed = throttleAlert(scope, detail);
  if (suppressed === null) return;
  const payload = suppressed > 0 ? { ...detail, suppressedCount: suppressed } : detail;
  // Push to Sentry/GlitchTip when a DSN is configured (→ email/Slack alerts).
  // No-ops without a DSN; scrubbed by Sentry.init's beforeSend.
  try {
    Sentry.captureMessage(`payment-anomaly:${scope}`, {
      level: "error",
      tags: { scope, kind: "payment_anomaly" },
      extra: payload,
    });
  } catch {
    /* never let alerting break the money path */
  }
  // AND push to a Discord channel when DISCORD_BILLING_WEBHOOK_URL is set — a
  // money alert must reach a human even if the error backend is down/unset.
  // Same ids/amounts-only payload as the console path (never secrets). RENDERING
  // is inside the guard too: discordAnomalyMessage JSON.stringifies the payload,
  // which throws on a circular/unserialisable detail — outside a try that would
  // turn a handled money anomaly into an unhandled exception.
  try {
    postDiscordBilling(discordAnomalyMessage(scope, payload));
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
  // `externalId` included: the payment-watch drift alerts carry the provider's
  // session/payment id under that key, and a drift alert without its ref makes
  // the reader open the JSON blob for the one string they need (seen live on a
  // settled_uncredited alert, 2026-08-17).
  const ref = [detail.refId, detail.eventId, detail.chargeId, detail.sessionId, detail.externalId].find(
    (r): r is string => typeof r === "string"
  );
  if (ref) facts.push(`ref \`${ref}\``);
  // Margin-sweep facts (C10 — these alerts used to render an EMPTY facts line,
  // with the model id only inside the truncated JSON blob): name the offender
  // and its numbers in the text a human actually reads.
  if (typeof detail.model === "string") facts.push(`model \`${detail.model}\``);
  if (typeof detail.task === "string") facts.push(`task \`${detail.task}\``);
  if (typeof detail.product === "string") facts.push(detail.product);
  if (typeof detail.window === "string") facts.push(`window ${detail.window}`);
  if (typeof detail.ratio === "number") facts.push(`ratio ${detail.ratio}×`);
  const asUsd = (v: unknown): string | null =>
    typeof v === "number" ? `$${(v / MICRO_PER_USD).toFixed(2)}` : null;
  const rev = asUsd(detail.revenueMicro);
  const cogsUsd = asUsd(detail.costMicro);
  if (rev || cogsUsd) facts.push(`rev ${rev ?? "?"} / cogs ${cogsUsd ?? "?"}`);
  const loss = asUsd(detail.lossMicroPerDay);
  if (loss && loss !== "$0.00") facts.push(`bleeding ${loss}/day`);
  if (Array.isArray(detail.ips) && detail.ips.length > 0) {
    facts.push(`ip ${detail.ips.map((x) => String(x)).join(", ")}`);
  }
  // Stamped by the throttle: how many identical alerts were dropped while this
  // (scope, key) was cooling down — the flood stays visible as a number.
  if (typeof detail.suppressedCount === "number" && detail.suppressedCount > 0) {
    facts.push(`+${detail.suppressedCount} suppressed`);
  }
  if (facts.length > 0) lines.push(facts.join(" · "));
  if (typeof detail.adminUrl === "string") lines.push(detail.adminUrl);
  else if (userId) {
    // Central fallback: any alert naming a user still links to the billing page,
    // but WITHOUT a preselect — since §10 A2 that page selects by
    // `user.short_id`, and `detail.userId` is the uuid. Resolving it would mean
    // a DB read inside `alertPaymentAnomaly`, which is deliberately synchronous
    // and must never throw on the money path; producers that can resolve pass a
    // ready `adminUrl` (see billing/payment-watch.ts). The uuid is in the JSON
    // payload below either way, so the account is still identifiable.
    lines.push(`${resolveAppUrl()}${adminBillingUrl()}`);
  }
  const head = lines.join("\n");
  // Discord caps content at 2000 chars — give the blob whatever room is left;
  // the full payload is always in the container log + GlitchTip regardless.
  const room = 1880 - head.length;
  if (room <= 20) return head.slice(0, 1900);
  return `${head}\n\`\`\`json\n${JSON.stringify(detail).slice(0, room)}\n\`\`\``;
}
