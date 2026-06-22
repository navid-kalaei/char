// Sentry/GlitchTip init for the browser. The Sentry webpack plugin auto-injects
// this into the client bundle. The DSN is a NEXT_PUBLIC_* value (inlined at
// BUILD time, like every other client-visible config), so it must be present
// as a build arg — see the Dockerfile / docker-compose.prod.yml. Blank = no-op.
import * as Sentry from "@sentry/nextjs";
import { scrubEvent } from "./src/lib/sentry-scrub";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

Sentry.init({
  dsn,
  enabled: Boolean(dsn),
  environment: process.env.NODE_ENV,
  // Errors only — no client performance tracing or session replay.
  tracesSampleRate: 0,
  sendDefaultPii: false,
  beforeSend: (event) => scrubEvent(event),
});
