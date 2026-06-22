// Sentry/GlitchTip init for the Edge runtime (middleware, edge routes). Loaded
// by src/instrumentation.ts when NEXT_RUNTIME === "edge". No-op without a DSN.
import * as Sentry from "@sentry/nextjs";
import { scrubEvent } from "./src/lib/sentry-scrub";

const dsn = process.env.SENTRY_DSN;

Sentry.init({
  dsn,
  enabled: Boolean(dsn),
  environment: process.env.NODE_ENV,
  tracesSampleRate: 0,
  sendDefaultPii: false,
  beforeSend: (event) => scrubEvent(event),
});
