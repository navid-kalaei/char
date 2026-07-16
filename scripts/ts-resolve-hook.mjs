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
  // `next/cache` only resolves inside a Next build; redirect to a no-op stub so
  // lib modules that import it (public-library, discover-*) are testable here.
  if (specifier === "next/cache") {
    return next(new URL("./stubs/next-cache.mjs", import.meta.url).href, context);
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
