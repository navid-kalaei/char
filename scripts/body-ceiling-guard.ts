// Drift guard for the PLATFORM request-body ceiling.
//
//   npm run test:body-ceiling
//
// Because this app has a proxy (`src/proxy.ts`), Next buffers every request body
// before the route handler runs and TRUNCATES past its cap. The cap lives in
// `next.config.mjs`; the app's own import limits are sized to fit underneath it
// (`src/lib/chat-import/limits.ts`). Two things can silently break that pairing,
// and BOTH have actually happened:
//
//   1. VALUE DRIFT — the config and MAX_REQUEST_BODY_CONFIG stop matching, so a
//      route advertises a cap the platform will not honour.
//   2. THE KEY GOES INERT — the cap is written somewhere Next does not read. This
//      is the nastier one: an unrecognized key is dropped with a startup WARNING,
//      not an error, so the 10 MB truncating default comes back and everything
//      looks fine until someone imports a big file. It shipped once, with the key
//      at the config root instead of under `experimental` (Next 16 also renamed
//      middlewareClientMaxBodySize → proxyClientMaxBodySize).
//
// Guard (2) by parsing the config with NEXT'S OWN SCHEMA rather than a hand-kept
// list of legal key names — that is the same validator that prints the startup
// warning, so it stays correct across Next upgrades and catches a future rename
// of this key (and any other typo'd key) instead of us guessing.

import { MAX_REQUEST_BODY_BYTES, MAX_REQUEST_BODY_CONFIG } from "../src/lib/chat-import/limits.ts";

let fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

/** "24mb" → 25165824. Mirrors the byte maths the caps are written in. */
function toBytes(size: string | number): number | null {
  if (typeof size === "number") return size;
  const m = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)$/i.exec(size.trim());
  if (!m?.[1] || !m[2]) return null;
  const mult = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }[m[2].toLowerCase()];
  return mult === undefined ? null : Number(m[1]) * mult;
}

console.log("\n\x1b[1mPlatform request-body ceiling\x1b[0m");

// The default export is the Sentry-wrapped config — i.e. exactly the object Next
// itself loads, so a wrapper that dropped `experimental` would be caught too.
const nextConfig = (await import("../next.config.mjs")).default as Record<string, unknown>;
const { configSchema } = await import("next/dist/server/config-schema.js");

// (2) Would Next actually honour every key here? Its schema rejects unknown keys,
// which is precisely the "silently dropped, cap goes inert" failure.
const parsed = configSchema.safeParse(nextConfig);
const issues: { message?: string }[] = parsed.success ? [] : (parsed.error?.issues ?? []);
check(
  "next.config.mjs has no keys Next would silently drop",
  parsed.success,
  issues.map((i) => i.message).join("; "),
);

const experimental = nextConfig["experimental"];
const cap =
  experimental && typeof experimental === "object"
    ? (experimental as Record<string, unknown>)["proxyClientMaxBodySize"]
    : undefined;

check(
  "the body cap is set at experimental.proxyClientMaxBodySize",
  typeof cap === "string" || typeof cap === "number",
  cap === undefined
    ? "missing — Next falls back to its 10MB TRUNCATING default"
    : `got ${typeof cap}`,
);

// (1) Value drift between the config and the constant the route caps are sized from.
check(
  `config cap matches MAX_REQUEST_BODY_CONFIG (${MAX_REQUEST_BODY_CONFIG})`,
  cap === MAX_REQUEST_BODY_CONFIG,
  `next.config.mjs has ${JSON.stringify(cap)}`,
);

// ...and that the string and the byte count agree, since routes compare bytes.
const capBytes = typeof cap === "string" || typeof cap === "number" ? toBytes(cap) : null;
check(
  `MAX_REQUEST_BODY_BYTES equals those bytes (${MAX_REQUEST_BODY_BYTES})`,
  capBytes !== null && capBytes === MAX_REQUEST_BODY_BYTES,
  capBytes === null ? `could not parse ${JSON.stringify(cap)}` : `cap is ${capBytes} bytes`,
);

console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${4 - fail} passed, ${fail} failed\x1b[0m`);
if (fail > 0) process.exitCode = 1;
