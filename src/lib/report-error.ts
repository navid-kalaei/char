// Server-side bridge to the error backend (GlitchTip / Sentry). Kept in its own
// module — and imported lazily by callers — so the Sentry SDK never lands in a
// client bundle (upstream-error.ts, which calls this, is also imported by a
// client component for its message helpers). All calls no-op without a DSN.
//
// Redaction is NOT done here: scrubEvent (wired into Sentry.init's beforeSend)
// is the single choke point that cleans message/exception/request/extra fields
// before anything leaves the process.
import * as Sentry from "@sentry/nextjs";

/** Report a handled upstream/integration failure (the kind we catch and turn
 * into a friendly message, so it never throws and is invisible to the
 * auto-instrumented error path). */
export function reportUpstream(
  scope: string,
  status: number | string | null,
  body: unknown
): void {
  Sentry.captureMessage(`upstream:${scope} status=${status ?? "n/a"}`, {
    level: "error",
    tags: { scope, kind: "upstream" },
    extra: { status: String(status ?? "n/a"), body },
  });
}

/** Report an arbitrary handled server error, tagged with a scope. */
export function reportError(
  scope: string,
  err: unknown,
  extra?: Record<string, unknown>
): void {
  Sentry.captureException(err, { tags: { scope }, extra });
}
