// Sentry/GlitchTip init for the Node.js server runtime. Loaded by
// src/instrumentation.ts when NEXT_RUNTIME === "nodejs". A blank SENTRY_DSN
// makes this a complete no-op, so local dev and the test suites are unaffected
// until a DSN is configured in production.
import * as Sentry from "@sentry/nextjs";
import { scrubEvent } from "./src/lib/sentry-scrub";

const dsn = process.env.SENTRY_DSN;

Sentry.init({
  dsn,
  enabled: Boolean(dsn),
  environment: process.env.NODE_ENV,
  // GlitchTip is error-focused; we capture exceptions, not performance traces.
  tracesSampleRate: 0,
  // Never ship IP addresses, cookies, or request headers to the error store.
  sendDefaultPii: false,
  // The http integration buffers every incoming request BODY ("medium" by
  // default, NOT gated by sendDefaultPii) and attaches it to any event raised
  // during that request — for a chat turn that is the user's message. Stop the
  // capture at the source; scrubEvent also deletes `request.data` as the belt.
  integrations: [Sentry.httpIntegration({ maxIncomingRequestBodySize: "none" })],
  beforeSend: (event) => scrubEvent(event),
});
