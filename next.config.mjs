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
};

export default nextConfig;
