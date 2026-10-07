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
  // The page-body view transition (components/page-transition.tsx) is skipped
  // by the browser when the tab is hidden or the viewport resizes mid-commit.
  // React reports those as recoverable errors whenever Chrome's wording drifts
  // from the exact strings it knows (Chrome 154 appended ". Document hidden").
  // The navigation still lands; nothing to act on. nav-progress avoids the
  // common case, this keeps the rare race out of GlitchTip.
  ignoreErrors: [
    /Transition was aborted because of invalid state/,
    /view transition was skipped/i,
    /Skipping view transition/,
  ],
  beforeSend: (event) => scrubEvent(event),
});
