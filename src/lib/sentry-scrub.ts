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
function deepRedact(value: unknown, depth: number): unknown {
  if (depth > 12) return value;
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = deepRedact(value[i], depth + 1);
    return value;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const k of Object.keys(obj)) obj[k] = deepRedact(obj[k], depth + 1);
    return value;
  }
  return value;
}

export function scrubEvent<T extends Event>(event: T): T {
  return deepRedact(event, 0) as T;
}
