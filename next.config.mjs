/** @type {import('next').NextConfig} */
const nextConfig = {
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

export default nextConfig;
