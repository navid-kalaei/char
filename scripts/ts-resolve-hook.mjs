// ESM resolution hook: lets plain `node` (with built-in type-stripping) import
// the app's TypeScript modules that use extensionless relative specifiers
// (e.g. `import { pgPool } from "../auth/db"`). Node's resolver doesn't add
// extensions, so we map a relative, extensionless specifier to its `.ts` file
// when one exists. Used by the wallet DB test (see package.json test:billing:wallet).
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export async function resolve(specifier, context, next) {
  // `next/cache` only resolves inside a Next build; redirect to a no-op stub so
  // lib modules that import it (public-library, discover-*) are testable here.
  if (specifier === "next/cache") {
    return next(new URL("./stubs/next-cache.mjs", import.meta.url).href, context);
  }
  const relative = specifier.startsWith("./") || specifier.startsWith("../");
  const hasExt = /\.[a-zA-Z0-9]+$/.test(specifier);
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
