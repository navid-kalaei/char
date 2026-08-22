// ESM resolution hook: lets plain `node` (with built-in type-stripping) import
// the app's TypeScript modules that use extensionless relative specifiers
// (e.g. `import { pgPool } from "../auth/db"`) or the `@/*` tsconfig alias
// (e.g. `import { structuredGenerate } from "@/lib/inference"`). Node's resolver
// doesn't add extensions or know the alias, so we map both forms to their `.ts`
// (or barrel `/index.ts`) file when one exists. Used by the wallet DB test and
// the node-runner test scripts (see package.json test:memory, test:billing:wallet).
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// tsconfig path alias: `@/*` → `<repo>/src/*`. Resolve against this file's
// location (scripts/ → repo root → src/) so it works from any cwd.
const SRC_ROOT = new URL("../src/", import.meta.url);

export async function resolve(specifier, context, next) {
  // Next server modules that only resolve inside a Next build. Without a stub,
  // a lib module importing one kills the suite at IMPORT time — which is what
  // `next/cache` was stubbed for, and what `next/headers` did to
  // test:moderation-queue during the URL cutover (url-redesign-backlog #9).
  // `next/cache` is a NO-OP stub (caching is not the subject under test);
  // `next/headers` and `next/navigation` THROW on use, because answering
  // "no cookies" or "didn't redirect" would let a suite pass vacuously.
  const STUBS = {
    "next/cache": "./stubs/next-cache.mjs",
    "next/headers": "./stubs/next-headers.mjs",
    "next/navigation": "./stubs/next-navigation.mjs",
  };
  const stub = STUBS[specifier];
  if (stub) {
    return next(new URL(stub, import.meta.url).href, context);
  }
  // `next/server` is REAL (NextResponse etc.) — it just isn't exported for
  // Node's resolver without the extension. Point at the file rather than
  // stubbing: a suite that reaches it should get the genuine class.
  if (specifier === "next/server") {
    return next("next/server.js", context);
  }
  const hasExt = /\.[a-zA-Z0-9]+$/.test(specifier);
  // `@/…` alias → an absolute file URL under src/. Extensionless, so apply the
  // same `.ts` / `/index.ts` probing as relative specifiers below.
  if (specifier.startsWith("@/") && !hasExt) {
    const aliasBase = new URL(specifier.slice(2), SRC_ROOT);
    try {
      const tsUrl = new URL(specifier.slice(2) + ".ts", SRC_ROOT);
      if (existsSync(fileURLToPath(tsUrl))) return next(tsUrl.href, context);
      const indexUrl = new URL(specifier.slice(2) + "/index.ts", SRC_ROOT);
      if (existsSync(fileURLToPath(indexUrl))) return next(indexUrl.href, context);
      return next(aliasBase.href, context);
    } catch {
      return next(aliasBase.href, context);
    }
  }
  const relative = specifier.startsWith("./") || specifier.startsWith("../");
  if (relative && !hasExt && context.parentURL) {
    try {
      // Plain `.ts` sibling (e.g. `../auth/db` → `../auth/db.ts`).
      const tsUrl = new URL(specifier + ".ts", context.parentURL);
      if (existsSync(fileURLToPath(tsUrl))) return next(specifier + ".ts", context);
      // Barrel directory (e.g. `./inference` → `./inference/index.ts`), which
      // Node's ESM resolver rejects but webpack/tsc resolve fine.
      const indexUrl = new URL(specifier + "/index.ts", context.parentURL);
      if (existsSync(fileURLToPath(indexUrl))) return next(specifier + "/index.ts", context);
    } catch {
      /* fall through to default resolution */
    }
  }
  return next(specifier, context);
}
