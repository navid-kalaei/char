// Test-harness stub for `next/headers`, which only resolves inside a Next
// build. Without it, ANY module a `.ts` suite imports that transitively reaches
// `lib/auth/current-user.ts` dies at IMPORT time with ERR_MODULE_NOT_FOUND —
// a failure that has nothing to do with what the suite was testing, that
// typecheck and lint both pass on, and that only shows up if you happen to run
// that one suite (this cost a debugging session during the URL cutover, when
// the user.short_id resolvers briefly landed in current-user.ts and killed
// test:moderation-queue).
//
// Every export THROWS when called rather than returning an empty cookie/header
// store. That distinction is the whole design: a stub that quietly answered
// "no cookies" would let a suite exercise a session-dependent path and pass
// vacuously — the exact failure shape this codebase keeps re-learning. Import
// is free; USING a request context outside a request is a loud error.
const unavailable = (name) => () => {
  throw new Error(
    `next/headers ${name}() is not available under the script loader ` +
      `(scripts/ts-register.mjs) — it needs a Next request context. A suite ` +
      `that reaches this is calling session code; use the data-layer module ` +
      `instead (e.g. lib/auth/user-refs.ts), or drive the route over HTTP.`,
  );
};

export const cookies = unavailable("cookies");
export const headers = unavailable("headers");
export const draftMode = unavailable("draftMode");
