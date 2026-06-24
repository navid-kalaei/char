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
]);
