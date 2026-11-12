/**
 * Single redaction choke point for everything sent to our error backend
 * (GlitchTip / Sentry). It mirrors the browser-facing guarantee of
 * upstream-error.ts: raw provider bodies, API keys, and bearer tokens must
 * never reach a client — and must not be persisted to a third-party error
 * store either. Wired into every Sentry.init via `beforeSend`, so it runs for
 * BOTH auto-captured exceptions and the messages we report explicitly.
 */
import type { Event } from "@sentry/nextjs";
import { redactSecrets } from "@/lib/inference/upstream-error";

// Redact every string leaf in the event, in place. Going deep (rather than
// scrubbing a known list of fields) matters: secrets can ride along in places
// that are easy to forget — exception messages, but also stacktrace source
// context lines, captured frame-local variables, breadcrumb data, request
// query strings/bodies, and our own `extra` payloads. We walk the parsed
// object and redact each string value individually; redacting the *serialized*
// JSON instead would let the `Bearer \S+` rule chew through closing quotes and
// corrupt the structure. The depth guard is a cheap backstop against any
// pathological nesting.
function deepRedact(value: unknown, depth: number, dbEvent: boolean): unknown {
  if (depth > 12) return value;
  if (typeof value === "string") {
    const text = redactSecrets(stripQueryParams(value));
    return dbEvent ? redactPgValues(text) : text;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = deepRedact(value[i], depth + 1, dbEvent);
    return value;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    // A serialized DrizzleQueryError (extras, contexts, a console breadcrumb's
    // arguments) carries its bound values as `params` beside the `query`.
    if (typeof obj.query === "string" && "params" in obj) obj.params = PARAMS_REDACTED;
    // …and its `cause`, a pg DatabaseError, whose `detail` quotes row values
    // ("Failing row contains (…, <message text>, …)").
    if (typeof obj.severity === "string" && typeof obj.detail === "string") obj.detail = PARAMS_REDACTED;
    // …whose MESSAGE can quote a value too (redacted on its own, so a pg error
    // object rides scrubbed even inside an event not otherwise marked as DB).
    if (typeof obj.severity === "string" && typeof obj.message === "string") obj.message = redactPgValues(obj.message);
    for (const k of Object.keys(obj)) obj[k] = deepRedact(obj[k], depth + 1, dbEvent);
    return value;
  }
  return value;
}

// ── Drizzle query errors (private-chats audit F1) ───────────────────────────
// drizzle-orm's DrizzleQueryError has `.message = "Failed query: <sql>\nparams:
// <values>"` and carries `.query`/`.params` — the BOUND VALUES, i.e. a failed
// chat_message insert's message text. It reaches stdout via `console.*(…, err)`
// and Sentry via `reportError(err)` and console breadcrumbs. The SQL is kept
// (placeholders only, useful); everything from `params:` on is dropped — that
// tail is also where a stringified error's stack and own props follow.

const PARAMS_REDACTED = "[redacted]";
const DRIZZLE_PARAMS = /(Failed query:[\s\S]*?)\nparams:[\s\S]*$/;

/** Remove a Drizzle query error's bound values from any text that embeds one. */
export function stripQueryParams(text: string): string {
  return text.includes("Failed query:") ? text.replace(DRIZZLE_PARAMS, `$1\nparams: ${PARAMS_REDACTED}`) : text;
}

// ── Postgres error messages ─────────────────────────────────────────────────
// A pg MESSAGE can quote the offending value: `invalid input syntax for type
// uuid: "…"`, `invalid input value for enum chat_role: "…"`, a unique/exclusion
// violation's `Key (col)=(value)`, `Failing row contains (…)`. Values follow a
// colon or an `=`; identifiers (`constraint "chat_pkey"`, `column "seq"`) do
// not, so they survive. (`value too long for type character varying(255)`
// carries no value.) A quoted value can itself hold quotes, parens and
// newlines, so each rule redacts from the value's opening to the END of the
// string — over-redacting a tail is safe, a half-matched value is not.

const PG_COLON_QUOTED = /(:\s*)"[\s\S]*$/;
const PG_EQ_LIST = /=\([\s\S]*$/;
const PG_FAILING_ROW = /(Failing row contains )\([\s\S]*$/;

/** Redact the values a Postgres error message can quote. */
export function redactPgValues(text: string): string {
  return text
    .replace(PG_FAILING_ROW, `$1(${PARAMS_REDACTED})`)
    .replace(PG_EQ_LIST, `=(${PARAMS_REDACTED})`)
    .replace(PG_COLON_QUOTED, `$1"${PARAMS_REDACTED}"`);
}

const DB_ERROR_TYPES = new Set(["DrizzleQueryError", "DatabaseError"]);

/** Does this event carry a Drizzle query error or a pg error? Then every
 *  string in it gets the pg-value redaction (the message travels as the
 *  exception value, a breadcrumb, a log line…). */
function isDbErrorEvent(event: Event): boolean {
  if (event.exception?.values?.some((v) => v.type != null && DB_ERROR_TYPES.has(v.type))) return true;
  try {
    return JSON.stringify(event).includes("Failed query:");
  } catch {
    return true; // unserializable — scrub the strict way
  }
}

/** A Postgres SQLSTATE (`23505`), on the error or its `cause` (Drizzle wraps the pg error). */
function pgCode(err: unknown, depth = 0): string | null {
  if (typeof err !== "object" || err === null || depth > 3) return null;
  const e = err as { code?: unknown; cause?: unknown };
  if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) return e.code;
  return e.cause != null && e.cause !== err ? pgCode(e.cause, depth + 1) : null;
}

/**
 * A log-safe rendering of a caught error for `console.*` on the chat path:
 * class name, pg SQLSTATE, and the message with any Drizzle `params:` tail
 * removed. Never the error object itself — `console.warn(msg, err)` prints the
 * message, the stack, `.params` and the pg `cause` (whose `detail` can quote a
 * value). Use for every log of an error that may come from a chat write.
 */
export function errForLog(err: unknown): string {
  if (!(err instanceof Error)) return `non-Error thrown (${typeof err})`;
  const ctor = (err as { constructor?: { name?: unknown } }).constructor?.name;
  const name = typeof ctor === "string" && ctor && ctor !== "Error" ? ctor : err.name;
  const code = pgCode(err);
  const message = stripQueryParams(err.message);
  return `${name}${code ? ` [${code}]` : ""}: ${code ? redactPgValues(message) : message}`;
}

export function scrubEvent<T extends Event>(event: T): T {
  // The incoming request BODY. @sentry/node's HTTP server instrumentation
  // captures it by default (maxIncomingRequestBodySize "medium", not gated by
  // sendDefaultPii) and requestDataIntegration always attaches it — so any
  // event inside a chat turn's request carried the user's message. Never ship
  // it; nothing we debug needs it.
  if (event.request) delete event.request.data;
  return deepRedact(event, 0, isDbErrorEvent(event)) as T;
}
