// The real SDK, with captureException recorded into `globalThis.__sentrySpy`
// ({ err, tags, extra, level }) — see sentry-spy-hook.mjs.
export * from "@sentry/nextjs";

export function captureException(err, ctx) {
  (globalThis.__sentrySpy ??= []).push({ err, ...ctx });
}
