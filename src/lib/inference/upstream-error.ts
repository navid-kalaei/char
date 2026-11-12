/**
 * Friendly, non-leaky error mapping for upstream (SillyTavern / LLM provider)
 * failures. Raw upstream bodies routinely contain things the browser must not
 * see — internal hostnames and ports, request IDs, HTML error pages, even
 * echoed credentials — and things the user can't act on ("ST /generate
 * returned 400"). Routes log the raw payload server-side (logUpstreamError)
 * and hand the client a classified, actionable message instead.
 */

import { APICallError, RetryError } from "ai";
import { PRIVATE_REDACTED } from "@/lib/chat/private-chat";

/** Per-call logging posture. `private`: the failure belongs to a PRIVATE chat
 *  turn (private-chat.ts) — some providers echo the prompt back in a 4xx body,
 *  so the log and the error report carry the status and the CLASSIFIED code,
 *  never the raw body or error text. */
export interface UpstreamLogOpts {
  private?: boolean;
}

/** The closed classification set, as ONE list (fragility rule 5) — the union, the
 *  message table, and every downstream failure-code set derive from it, so adding
 *  a code is a single edit that compile-errors everywhere it must be handled. */
export const UPSTREAM_ERROR_CODES = [
  "auth", // key invalid / expired / revoked / no permission
  "no_key", // no credential saved for the selected provider
  "quota", // billing problem or credit exhausted
  "rate_limit", // slow down and retry
  "model", // unknown model or endpoint path
  "context_overflow", // prompt longer than the model's context window
  "bad_request", // provider rejected the payload
  "provider_down", // upstream 5xx / overloaded
  "routing_unavailable", // OpenRouter: no host satisfies the routing (max_price ceiling, a closed pin, a guardrail)
  "timeout", // ran past OUR wall-clock budget and was aborted (or upstream 504)
  "backend_unreachable", // Char couldn't reach its own model backend
  "unknown",
] as const;

export type UpstreamErrorCode = (typeof UPSTREAM_ERROR_CODES)[number];

export interface UpstreamError {
  code: UpstreamErrorCode;
  message: string;
}

// Discord is our one support channel. When an invite is configured, error
// copy that would otherwise dead-end ("contact whoever runs this server")
// points users there instead; with no invite set we fall back to the neutral
// line, mirroring the self-gating in SocialIconLink / DiscordNudge so we never
// surface a pointer to a Discord that doesn't exist.
const DISCORD_CONFIGURED = Boolean(process.env.NEXT_PUBLIC_DISCORD_INVITE_URL);

const MESSAGES: Record<UpstreamErrorCode, string> = {
  auth: "The AI provider rejected your API key — it may be invalid, expired, or revoked. Update it in Connection settings.",
  no_key:
    "No API key is saved for the selected provider. Add one in Connection settings and test the connection.",
  quota:
    "Your provider account is out of credit or over its quota. Check your billing/plan with the provider, then try again.",
  rate_limit:
    "The AI provider is rate-limiting requests right now. Wait a moment and try again.",
  model:
    "The provider doesn't recognize the selected model. Pick a different model in Connection settings.",
  context_overflow:
    "This conversation is too long for the selected model's context window. Pick a model with a larger window, or lower the “Context window override” in Connection settings to match your model.",
  bad_request:
    "The AI provider rejected the request. Double-check the model and generation settings in Connection settings.",
  provider_down:
    "The AI provider is having trouble right now. Try again in a moment.",
  // Measured 2026-09-06: a 404 whose body carries `failed_routing_step`. The
  // price ceiling (provider-selection.md §4b) refused every host — the model's
  // hosts got dearer than the estimate allows. Nothing was charged.
  routing_unavailable:
    "No provider can serve this model within its price ceiling right now. Try again in a bit, or pick another model.",
  // A timeout is OURS (the abort budget), not the provider's refusal — say what
  // ran out and what shortens it, because "try again" alone repeats the wait.
  timeout:
    "The model took too long to answer and the request was cut off. Try again — a shorter prompt, or a faster model, gets there sooner.",
  backend_unreachable: DISCORD_CONFIGURED
    ? "Char couldn't reach the model service. Try again in a moment — if it keeps happening, ask for help in our Discord."
    : "Char couldn't reach the model service. Try again in a moment — if it keeps happening, contact whoever runs this server.",
  unknown:
    "Something went wrong while generating a reply. Try again — if it keeps happening, re-check Connection settings.",
};

export function messageForCode(code: UpstreamErrorCode): string {
  return MESSAGES[code];
}

/** Error codes the user can fix themselves on the Connection settings page. */
export function isConnectionFixable(code: string | undefined): boolean {
  return (
    code === "auth" ||
    code === "no_key" ||
    code === "quota" ||
    code === "model" ||
    code === "context_overflow" ||
    code === "bad_request"
  );
}

/** On the MANAGED (Char catalog) path these codes describe OUR credential — out
 *  of credit, over its daily limit, revoked — not anything the user controls,
 *  so their copy ("your API key", "your provider account", "Connection
 *  settings") would send the user to fix something that isn't theirs. */
export function isManagedCredentialFailure(code: UpstreamErrorCode): boolean {
  return code === "auth" || code === "no_key" || code === "quota";
}

// Keyword sniffing refines ambiguous statuses: many providers return 400 (not
// 401) for a bad key — Google's "API key not valid", Anthropic's
// "invalid x-api-key" — so the status alone under-classifies the common case.
function sniffCode(body: string): UpstreamErrorCode | null {
  const t = body.toLowerCase();
  if (
    /api[ _-]?key|x-api-key|incorrect key|invalid key|unauthorized|unauthenticated|authentication|credential|expired|revoked|forbidden|permission denied/.test(
      t
    )
  ) {
    return "auth";
  }
  // A per-KEY spend cap is quota too. OpenRouter's (measured 2026-11-03, a 402):
  // "Prompt tokens limit exceeded: 21585 > 19682 … adjust the key's daily limit"
  // — checked here, BEFORE overflow, whose `tokens.{0,30}exceed` it also matches.
  if (/quota|billing|insufficient[ _]?(credit|funds|balance)|payment required|exceeded your current|daily limit|key'?s limit|credit limit|spend(ing)? limit/.test(t)) {
    return "quota";
  }
  if (/rate[ _-]?limit|too many requests|overloaded|capacity/.test(t)) {
    return "rate_limit";
  }
  // Overflow first: providers phrase it as a context/token-limit error, often
  // with a 400, which would otherwise read as a generic "bad request".
  if (/context[ _-]?(length|window)|maximum context|too many tokens|tokens.{0,30}exceed|reduce the length|prompt is too long|input is too long/.test(t)) {
    return "context_overflow";
  }
  if (/model.{0,40}(not (found|exist|available)|does not exist|unknown|invalid)/.test(t)) {
    return "model";
  }
  // Last: a body that merely SAYS it timed out. Checked after the specific codes
  // above because "rate limit … timeout" is a rate limit, not a timeout.
  if (TIMEOUT_TEXT.test(t)) return "timeout";
  return null;
}

// OpenRouter's routing-funnel bodies: `"failed_routing_step":"Filter by Max
// Price"`, "No endpoints found that satisfy the max price for this request",
// "No endpoints found for <model>." (a closed pin / guardrail left nothing).
const ROUTING_FUNNEL_TEXT = /failed_routing_step|routing_funnel|no endpoints found|no available model provider|routing requirements/i;

// Wording used by our own abort path, Node/undici, and providers' gateway 504s.
const TIMEOUT_TEXT =
  /timed?[ _-]?out|timeout|deadline exceeded|aborted (?:due to )?(?:timeout|time limit)|the operation was aborted/i;

/**
 * Did this thrown error come from a wall-clock abort rather than a provider
 * answer? `AbortSignal.timeout()` rejects with a `TimeoutError` DOMException,
 * a manual `controller.abort()` with `AbortError`, and undici wraps both — so
 * the NAME is the reliable signal and the message is the fallback.
 *
 * Exported because every call site with an abort budget (tasks, image screen,
 * image provider) needs the same answer, and each one hand-rolling a regex is
 * how they drift.
 */
export function isTimeoutError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { name?: unknown; message?: unknown; cause?: unknown };
  if (e.name === "TimeoutError" || e.name === "AbortError") return true;
  if (typeof e.message === "string" && TIMEOUT_TEXT.test(e.message)) return true;
  // undici's `fetch failed` carries the real reason on `cause`.
  return e.cause != null && e.cause !== err ? isTimeoutError(e.cause) : false;
}

/**
 * A SHORT code for an exception THROWN by an AI SDK model call (creator
 * stages, screens) — what `usage_event.failure_code` stores so "why did this
 * attempt fail" is one SQL question for EVERY failure, not only the two that
 * used to write a row (timeout, schema miss). Until 2026-10-12 a 402, a 429, a
 * dead socket and a missing catalog model wrote NO row, so 580 credit-reserve
 * refusals in 14 days showed only in GlitchTip and the retry rate could not be
 * read off the usage log. Shape, groupable on `split_part(code, ':', 1)`:
 *   `<upstream code>:<status>`   a provider response (`quota:402`, `rate_limit:429`)
 *   `retry_exhausted:<inner>`    the SDK's own retries (maxRetries, 429/5xx) ran out
 *   `network:<errno>`            a dead socket (`ENOTFOUND`, `ECONNRESET`)
 *   `timeout`                    our abort budget (the code the timeout rows already used)
 *   `error:<name>`               anything else
 * A code, never prose — the usage log must not carry provider or model text.
 */
export function failureCodeForThrown(err: unknown): string {
  if (isTimeoutError(err)) return "timeout";
  if (RetryError.isInstance(err)) return `retry_exhausted:${failureCodeForThrown(err.lastError)}`;
  if (APICallError.isInstance(err) && err.statusCode != null) {
    return `${classifyUpstreamError(err.statusCode, err.responseBody ?? "").code}:${err.statusCode}`;
  }
  const errno = errnoOf(err);
  if (errno) return `network:${errno}`;
  return `error:${err instanceof Error ? err.name : "unknown"}`;
}

/** undici's `fetch failed` (and the SDK's wrapper around it) carry the real
 *  reason as `cause.code` — ENOTFOUND, ECONNRESET, UND_ERR_SOCKET. */
function errnoOf(err: unknown, depth = 0): string | null {
  if (typeof err !== "object" || err === null || depth > 4) return null;
  const e = err as { code?: unknown; cause?: unknown };
  if (typeof e.code === "string" && /^[A-Z][A-Z0-9_]+$/.test(e.code)) return e.code;
  return e.cause != null && e.cause !== err ? errnoOf(e.cause, depth + 1) : null;
}

/**
 * Map an upstream HTTP status + raw response body to a friendly error.
 * Pass status null for mid-stream errors that arrive as SSE payloads.
 */
export function classifyUpstreamError(
  status: number | null,
  rawBody: string
): UpstreamError {
  // ST's own credential guards reply `400 {"error":true}` with no message at
  // all (missing API key / service-account JSON, chat-completions.js) — real
  // providers always say something. Surface that as "no key saved", not the
  // misleading generic "provider rejected the request".
  if (status === 400 && /^\s*\{\s*"error"\s*:\s*true\s*\}\s*$/.test(rawBody)) {
    return { code: "no_key", message: MESSAGES.no_key };
  }
  // OpenRouter's routing funnel (measured 2026-09-06) — a 404 with
  // `failed_routing_step` / "No endpoints found …" — is NOT an unknown model:
  // max_price, a closed pin or an account guardrail left no host. Checked
  // BEFORE the status ladder, where a 404 would read as `model` and tell the
  // user to pick a different one in Connection settings.
  if (ROUTING_FUNNEL_TEXT.test(rawBody)) return { code: "routing_unavailable", message: MESSAGES.routing_unavailable };
  const sniffed = sniffCode(rawBody);
  let code: UpstreamErrorCode;
  if (status === 401 || status === 403) code = "auth";
  // 402 is Payment Required: it is about money, never prompt length — a body
  // that happens to mention tokens (OpenRouter's "you requested up to N tokens,
  // but can only afford M") must not tell the user to shrink the context.
  else if (status === 402) code = sniffed && sniffed !== "context_overflow" ? sniffed : "quota";
  else if (status === 429) code = sniffed === "quota" ? "quota" : "rate_limit";
  // 504 BEFORE the generic 5xx: a gateway timeout — and our own abort budget,
  // which surfaces as a synthetic 504 (provider.ts) — is a timeout, not a
  // provider outage. Collapsing it into `provider_down` is what made a 60 s
  // dead-end read as "the provider is having trouble".
  else if (status === 504 || status === 408) code = "timeout";
  else if (status !== null && status >= 500) code = sniffed ?? "provider_down";
  else if (status === 404) code = sniffed ?? "model";
  else if (status === 400) code = sniffed ?? "bad_request";
  else code = sniffed ?? "unknown";
  return { code, message: MESSAGES[code] };
}

/**
 * The common proxy-route pattern: log the raw upstream failure server-side,
 * then classify it into a friendly, non-leaky error for the client. Use this
 * wherever a route logs-then-classifies with the SAME status + body. Routes
 * that log and classify different payloads (e.g. log the full JSON envelope but
 * classify only its inner message), or that must log before a failover decision
 * and classify only after, call `logUpstreamError` + `classifyUpstreamError`
 * separately instead.
 */
export function handleUpstreamError(
  scope: string,
  status: number | null,
  rawBody: string,
  opts?: UpstreamLogOpts
): UpstreamError {
  logUpstreamError(scope, status, rawBody, undefined, opts);
  return classifyUpstreamError(status, rawBody);
}

/** Mask anything that looks like a credential before text can reach a client.
 *  Defense-in-depth for Langfuse keys: the `sk-`/`pk-` rule matches `sk-lf-…` /
 *  `pk-lf-…` and the 40+ char rule matches a base64 Basic auth header, so either
 *  is scrubbed IF it ever lands in an event (asserted in scripts/langfuse-tests.ts).
 *  The primary guarantee is upstream, though: the Langfuse adapter never passes a
 *  key or auth header to reportError — only ids ({runId, task, userId}). */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b(?:sk|pk|rk|key)-[A-Za-z0-9_-]{10,}/gi, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b[A-Za-z0-9+/_-]{40,}\b/g, "[redacted]");
}

/**
 * Pull a short, displayable detail line out of an upstream error body — the
 * provider's own human-readable message ("Incorrect API key provided…"),
 * which is the actionable clue on the Connection settings page. Returns
 * undefined for anything that isn't a clean JSON error message (HTML error
 * pages, stack traces, proxy dumps) so those never reach the browser.
 */
export function safeProviderDetail(rawBody: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  const obj = parsed as { error?: unknown; message?: unknown };
  const err = obj.error as { message?: unknown } | string | undefined;
  const candidate =
    (typeof err === "object" && err && typeof err.message === "string" && err.message) ||
    (typeof err === "string" && err) ||
    (typeof obj.message === "string" && obj.message) ||
    "";
  const cleaned = redactSecrets(candidate).trim();
  if (!cleaned) return undefined;
  return cleaned.length > 240 ? `${cleaned.slice(0, 240)}…` : cleaned;
}

/**
 * Identifying context for ONE upstream failure — which task, which model, which
 * prompt version, how long it ran. Values become Sentry/GlitchTip TAGS (hence
 * scalars only, stringified), which is what makes an event filterable and
 * alertable there instead of just another line in a message stream. Never put
 * user content here: tags are not scrubbed by field name, and a tag value is
 * indexed. Ids, model names, durations, codes.
 */
export type UpstreamContext = Record<string, string | number | boolean | null | undefined>;

/** Log the raw upstream failure server-side — the only place it should land. */
export function logUpstreamError(
  scope: string,
  status: number | string | null,
  raw: unknown,
  context?: UpstreamContext,
  opts?: UpstreamLogOpts,
): void {
  const body = opts?.private
    ? privateUpstreamBody(status, raw)
    : typeof raw === "string" ? raw.slice(0, 500) : raw instanceof Error ? raw.message : raw;
  const ctx = context
    ? ` ${Object.entries(context)
        .filter(([, v]) => v != null)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(" ")}`
    : "";
  console.error(`[upstream:${scope}] status=${status ?? "n/a"}${ctx}`, body);
  // Mirror to the error backend on the server only. Lazy import keeps the
  // Sentry SDK out of the client bundle (this module is also imported by a
  // client component for its message helpers); fire-and-forget so logging
  // never blocks or throws into the request path. No-op without a DSN.
  if (typeof window === "undefined") {
    void import("@/lib/report-error")
      .then((m) => m.reportUpstream(scope, status, body, context))
      .catch(() => {});
  }
}

/** What a private turn's upstream failure logs in place of the raw body: the
 *  classified code only (exported for the unit test). */
export function privateUpstreamBody(status: number | string | null, raw: unknown): string {
  const code =
    typeof raw === "string"
      ? classifyUpstreamError(typeof status === "number" ? status : null, raw).code
      : failureCodeForThrown(raw);
  return `${PRIVATE_REDACTED} code=${code}`;
}

// Matches messages thrown by Node/system internals rather than written for
// users: fs/network errno codes and anything carrying a filesystem path.
const SYSTEMISH =
  /ENOENT|EACCES|EPERM|ECONN|ETIMEDOUT|EAI_AGAIN|EPIPE|ERR_|fetch failed|socket|getaddrinfo|[/\\](?:Users|home|var|tmp|etc)[/\\]|node_modules/i;

/**
 * For routes that surface their own thrown errors: keep deliberate messages
 * ("Chat session not found"), but swap system-level ones (which leak paths,
 * hostnames, errno codes) for the fallback. Raw error still goes to the log.
 */
export function publicErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error) || !err.message) return fallback;
  return SYSTEMISH.test(err.message) ? fallback : err.message;
}
