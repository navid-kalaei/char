// Resolve hook a suite registers (before its dynamic imports) to OBSERVE
// reportError: under plain node `@sentry/nextjs` resolves to a build without
// `captureException`, so the real reporter is a silent no-op there. Every
// importer except the spy itself gets `sentry-spy.mjs` instead.
const SPY = new URL("./sentry-spy.mjs", import.meta.url).href;

export async function resolve(specifier, context, next) {
  if (specifier === "@sentry/nextjs" && context.parentURL !== SPY) return { url: SPY, shortCircuit: true };
  return next(specifier, context);
}
