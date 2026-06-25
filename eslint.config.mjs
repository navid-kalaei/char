import { defineConfig, globalIgnores } from "eslint/config";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

export default defineConfig([
  // Build output (incl. the NEXT_DIST_DIR scratch dirs used by the verify/test
  // flows), vendored SillyTavern, runtime data, and deps are never linted.
  // `next lint` only ever traversed source dirs; `eslint .` walks everything, so
  // these have to be excluded explicitly to keep parity.
  globalIgnores([
    "node_modules/**/*",
    ".next/**/*",
    ".next-*/**/*",
    "st/**/*",
    "data/**/*",
  ]),
  {
    extends: [...nextCoreWebVitals],

    rules: {
      "react/no-unescaped-entities": "off",

      // eslint-config-next 16 bundles eslint-plugin-react-hooks v6, which adds
      // the React Compiler safety rules as errors. They flag pre-existing
      // patterns the Next 14 config never checked. Keep them as warnings here so
      // the upgrade stays green and the signal is surfaced for a follow-up sweep
      // (these are advisory — the React Compiler simply bails out per-component
      // on code it can't safely optimize; they are not build-fatal).
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/static-components": "warn",
      "react-hooks/refs": "warn",
    },
  },

  // All DB access funnels through the single Drizzle client (`db`): the query
  // builder where it reads cleanly, or db.execute(sql`…`) / db.transaction(…)
  // for genuinely-raw SQL (analytics aggregations, pgvector, FOR UPDATE locks,
  // dynamic table names). Direct pgPool.query / pgPool.connect in app code
  // bypasses that single seam, so flag it.
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "pgPool",
          property: "query",
          message:
            "Route DB access through the Drizzle client `db`: db.execute(sql`…`) for raw SQL, or the query builder. Direct pgPool.query bypasses the single client seam.",
        },
        {
          object: "pgPool",
          property: "connect",
          message:
            "Use db.transaction(async (tx) => …) instead of a raw pooled connection. A session-pinned pgPool.connect is reserved for boot infra (src/db, src/instrumentation-node).",
        },
      ],
    },
  },
  // The db client itself, Better Auth's pool, the migrator, and the boot-time
  // reconciliation lock legitimately hold/own the raw pool.
  {
    files: ["src/lib/auth/**", "src/lib/db/**", "src/db/**", "src/instrumentation-node.ts"],
    rules: { "no-restricted-properties": "off" },
  },
]);
