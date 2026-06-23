import { withSentryConfig } from "@sentry/nextjs";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Enable the instrumentation hook (src/instrumentation.ts) — required on
  // Next 14 to load the Sentry/GlitchTip server init at startup. Harmless when
  // no DSN is configured (the init no-ops).
  experimental: {
    instrumentationHook: true,
    // The local embedder (Phase 3 vectors) ships native onnxruntime-node binaries
    // + WASM that must NOT be webpack-bundled — keep them external so they load
    // from node_modules at runtime.
    serverComponentsExternalPackages: ["@huggingface/transformers", "onnxruntime-node"],
  },

  // Emit a self-contained server (.next/standalone) so the Docker image can run
  // `node server.js` without the full node_modules tree. Keeps the image small.
  //
  // Note: we deliberately do NOT set experimental.outputFileTracingExcludes.
  // The vendored ./st SillyTavern tree is never imported by the app, so it is
  // never traced into the standalone bundle anyway — and an excludes entry
  // triggers a Next 14 bug that drops package.json files (e.g. next/package.json),
  // which breaks `require('next')` at runtime.
  output: 'standalone',

  // Allow verifying a production build without clobbering a live `next dev`'s
  // shared .next dir: `NEXT_DIST_DIR=.next-verify next build`. Defaults to the
  // standard .next when unset, so dev and normal prod builds are unaffected.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),

  // Baseline security headers for every response. nosniff is the load-bearing
  // one: user-imported files are served from API routes, and it guarantees the
  // browser never re-interprets an image response as HTML/script. The CSP here
  // deliberately leaves script-src alone (Next inlines bootstrap scripts) and
  // only pins the no-cost directives.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Content-Security-Policy",
            value: "object-src 'none'; base-uri 'self'; frame-ancestors 'self'",
          },
        ],
      },
    ];
  },
};

// Wrap with the Sentry build plugin. We deliberately keep it minimal for a
// self-hosted GlitchTip backend: no source-map upload (GlitchTip doesn't ingest
// them and it would require an auth token), and telemetry OFF so the build
// never phones home to Sentry's cloud — matching the "data stays on our infra"
// posture. `disableLogger` tree-shakes Sentry's logger out of the client bundle.
export default withSentryConfig(nextConfig, {
  silent: !process.env.CI,
  telemetry: false,
  sourcemaps: { disable: true },
  webpack: {
    // Strip Sentry's logger and all tracing/performance code from the bundle —
    // we capture errors only (tracesSampleRate: 0), so none of it is used.
    treeshake: { removeDebugLogging: true, removeTracing: true },
  },
});
