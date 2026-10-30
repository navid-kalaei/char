import { withSentryConfig } from "@sentry/nextjs";

// The visual-regression server's switch (scripts/lib/visual-server.ts), parsed
// with env-flags semantics. Imported ONLY when the var is present: Node prints a
// MODULE_TYPELESS_PACKAGE_JSON warning for a .ts import from this .mjs, and no
// other boot (the user's dev server, the prod build) should pay for it.
const envFlags = process.env.CHAR_VISUAL_SERVER ? await import("./src/lib/env-flags.ts") : null;
const visualServer = envFlags ? envFlags.truthyEnv(process.env.CHAR_VISUAL_SERVER) : false;
// Turbopack's in-memory cache budget for the visual server, MiB. 9a's 1.5 GiB
// is the default; `CHAR_VISUAL_TURBOPACK_MEMORY_MIB` lets a CI-sizing
// experiment lower it (9b: one viewport's crawl grew next-server to ~18 GB of
// anonymous memory under this budget — docs/testing/visual-regression.md
// §6.3). Honoured only under CHAR_VISUAL_SERVER, which check:env refuses in
// a prod env file, so it needs no rule of its own.
const visualTurbopackMemoryMiB = envFlags ? envFlags.numEnv(process.env.CHAR_VISUAL_TURBOPACK_MEMORY_MIB, 1536) : 1536;

/** @type {import('next').NextConfig} */
const nextConfig = {
  // The instrumentation hook (src/instrumentation.ts) loads the Sentry/GlitchTip
  // server init at startup. Stable since Next 15 — the `experimental.instrumentationHook`
  // flag was removed, the hook is always on now. Harmless when no DSN is configured.

  // The local embedder (Phase 3 vectors) ships native onnxruntime-node binaries
  // + WASM that must NOT be bundled — keep them external so they load from
  // node_modules at runtime. (Renamed from experimental.serverComponentsExternalPackages
  // to the top-level serverExternalPackages in Next 15.)
  serverExternalPackages: ["@huggingface/transformers", "onnxruntime-node"],

  // Standalone tracing follows onnxruntime_binding.node but not the .so files the
  // OS loader opens beside it, so without this every image shipped with recall
  // dead (docs/operations/vector-memory-missing-onnx-2026-10-30.md). process.arch
  // mirrors how onnxruntime-node/dist/binding.js picks its directory. Named files,
  // not `*.so*`: npm ci's postinstall also downloads CUDA libraries (343 MB) this
  // CPU-only host never loads. Guarded by the import probe in deploy.sh step 8 and
  // the CI docker-build job.
  outputFileTracingIncludes: {
    "/**/*": ["libonnxruntime.so.1", "libonnxruntime_providers_shared.so"].map(
      (lib) => `./node_modules/onnxruntime-node/bin/napi-v3/linux/${process.arch}/${lib}`,
    ),
  },

  // React Compiler (stable in Next 16): auto-memoizes components, cutting
  // needless re-renders with no manual useMemo/useCallback. Runs a Babel pass,
  // so build/dev compile is slower — kept on deliberately (benchmarked).
  reactCompiler: true,

  // Dev-only: let a phone on the LAN (or a 127.0.0.1 tab) load `next dev`'s
  // internal resources. Next blocks them cross-origin by default, which leaves
  // the page painted but never hydrated — buttons do nothing. Ignored in prod.
  allowedDevOrigins: ["127.0.0.1", "10.*.*.*", "192.168.*.*", "172.*.*.*"],

  // Emit a self-contained server (.next/standalone) so the Docker image can run
  // `node server.js` without the full node_modules tree. Keeps the image small.
  //
  output: 'standalone',

  // Allow verifying a production build without clobbering a live `next dev`'s
  // shared .next dir: `NEXT_DIST_DIR=.next-verify next build`. Defaults to the
  // standard .next when unset, so dev and normal prod builds are unaffected.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),

  // The visual-regression server (scripts/lib/visual-server.ts) hides the
  // `next dev` "N" badge, which would otherwise sit in every screenshot. Dev-only:
  // the indicator never renders in a production build, and check:env refuses
  // CHAR_VISUAL_SERVER in a prod env file.
  ...(visualServer ? { devIndicators: false } : {}),

  // Because this app has middleware (src/proxy.ts), Next buffers each request body
  // before the route handler runs, capped here. The DEFAULT IS 10MB and it TRUNCATES
  // past that ("Only the first 10MB will be available") — which silently broke chat
  // import for anyone bringing over more than a couple of SillyTavern logs at once,
  // and still caps the 25MB the character-card import advertises.
  //
  // This is the hard ceiling the chat-import caps are sized against; keep it in sync
  // with MAX_REQUEST_BODY_CONFIG in src/lib/chat-import/limits.ts. It is deliberately
  // NOT huge: it bounds how much an unauthenticated POST can make us buffer.
  //
  // It lives under `experimental` — Next's config schema has it in
  // ExperimentalConfig, and an unrecognized ROOT key is dropped with only a
  // warning, silently restoring the 10MB default that TRUNCATES. If the startup
  // banner ever says "Unrecognized key(s) ... ClientMaxBodySize", the cap is not
  // in effect. (Next 16 renamed middlewareClientMaxBodySize → proxy…, matching
  // the middleware→proxy rename this repo already follows in src/proxy.ts.)
  experimental: {
    proxyClientMaxBodySize: "24mb",

    // React's <ViewTransition> on route navigations: the page body fades
    // between pages below `lg` (components/page-transition.tsx owns the one
    // boundary, globals.css the motion, lib/hooks/nav-progress.ts decides
    // which navigations count as a page change). Experimental in Next 16.2;
    // test:body-ceiling parses this file with Next's own schema, so a rename
    // of the key trips it rather than silently going inert.
    viewTransition: true,

    // `usehooks-ts` is a barrel: importing one hook pulls the whole library into
    // the client chunk. 17 client files do exactly that (useIsClient,
    // useLocalStorage, useMediaQuery, useSessionStorage). Unlike lucide-react it
    // is NOT in Next's built-in optimizePackageImports list, so it needs naming
    // here. Zero call sites change.
    optimizePackageImports: ["usehooks-ts"],

    // The visual server compiles ~80 routes in one warm-up; uncapped, Turbopack
    // held them all and, beside Chromium and the Colima VM, OOM-reaped a 16 GB
    // dev machine twice (visual-regression session 5a). A cap makes it evict.
    // Visual server only (dev-only, like devIndicators above).
    // No filesystem compile cache either: the visual server wipes its dist dir
    // every boot, so the cache is never read back, and writing it stalled
    // requests for up to 85 s (compaction included), which is what hung the
    // 9a warm-ups ("hung 90 s") on 2026-09-30.
    ...(visualServer ? { turbopackMemoryLimit: visualTurbopackMemoryMiB * 1024 ** 2, turbopackFileSystemCacheForDev: false } : {}),
  },

  // Dev-server heap guard — APPLIES ONLY TO `next dev --webpack`. Next 16 runs
  // `next dev` on Turbopack by default and never calls this hook without that
  // flag, so on `npm run dev` (no flag) nothing below is in effect. Kept for the
  // day someone falls back to webpack; do not read it as a live guard.
  //
  // `next dev --webpack` OOM'd at ~6.7GB on 2026-08-03,
  // dying inside webpack's PackFileCacheStrategy (the crash stack was a zlib
  // inflate callback pushing chunks into an array — its gzipped `.pack.gz`
  // cache being rehydrated).
  //
  // Raising --max-old-space-size is NOT the fix: Next already sizes the dev
  // process at ~43% of system RAM (~6.9GB of the 16GB here), so a higher
  // ceiling buys swap thrash, not headroom. The lever is what webpack KEEPS.
  //
  // `maxMemoryGenerations: 1` purges deserialized modules from memory after
  // each compilation instead of holding them for webpack's dev default of 5
  // generations. That is the documented knob for exactly this symptom; it costs
  // a little rebuild speed and bounds the growth that killed the process.
  //
  // Dev only — a production `next build` is a single compilation, has no
  // generations to retain, and must keep every ounce of cache reuse.
  webpack(config, { dev }) {
    if (dev && config.cache && typeof config.cache === "object") {
      config.cache.maxMemoryGenerations = 1;
    }
    return config;
  },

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
      {
        // /sitemap.xml is `force-dynamic` (it queries Postgres, and ISR would
        // prerender it at BUILD time where there is no database — see the
        // comment in src/app/sitemap.ts). The hourly cache it used to get from
        // `revalidate = 3600` is preserved HERE instead: the edge serves one
        // cached copy per hour, so four table scans can't be driven per request
        // by anything hammering the path.
        source: "/sitemap.xml",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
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
