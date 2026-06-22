// Next.js instrumentation hook. Loads the right Sentry/GlitchTip init for the
// active runtime at server startup. Enabled via experimental.instrumentationHook
// in next.config.mjs (required on Next 14). All inits no-op without a DSN.
import * as Sentry from "@sentry/nextjs";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("../sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("../sentry.edge.config");
  }
}

// Captures errors thrown inside the React Server Components / route render
// pipeline (these never reach our try/catch + logUpstreamError path).
export const onRequestError = Sentry.captureRequestError;
