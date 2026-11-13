import { defineConfig, globalIgnores } from "eslint/config";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import tseslint from "typescript-eslint";

// The enforcement rules below are the mechanical half of the CODE-FRAGILITY-AUDIT
// prevention strategy (see docs/archive/code-quality/code-fragility-audit.md + CLAUDE.md "Code
// hygiene"). Prose conventions have a ceiling; these turn the recurring
// fragility classes into lint errors so a new feature can't reintroduce them:
//   - switch-exhaustiveness-check  → audit #2  (silent wrong-branch on a new union member)
//   - no `process.env.X === "1"`   → audit #12 (=1 works but =true silently doesn't)
//   - no `Number(process.env.X)`   → audit #20 (garbage env → NaN → limiter silently off)

// esquery fragment matching a `process.env.<NAME>` member access (its `object`
// is the `process.env` member, so `object.object` is the `process` identifier).
const PROCESS_ENV = "[object.object.name='process'][object.property.name='env']";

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
    // Agent git worktrees (EnterWorktree) check out ANOTHER branch inside this one.
    // `eslint .` walks into them, so linting this branch silently lints a second copy
    // of the codebase — reporting problems that belong to a different branch and can
    // neither be fixed nor reproduced from here. They're already excluded from git
    // (.git/info/exclude); exclude them from lint too.
    ".claude/worktrees/**/*",
    // Scratch Playwright scripts a verification session parks under a dot-dir
    // inside scripts/ (scripts/.s5tmp, scripts/.s6tmp — they must live in the
    // repo so `require("playwright")` resolves). A .cjs there lands in a config
    // block that names react-hooks rules without the plugin and `eslint .`
    // aborts with "could not find plugin react-hooks" — before the Stop hook
    // can run anything else.
    "scripts/.*/**/*",
    // Designer-authored hi-fi mock runtime (support.js etc.) — visual reference
    // artifacts, not app code; never linted.
    "docs/design_handoff_character_creator/**/*",
    "docs/design_handoff_hifi/**/*",
    "docs/design_handoff_image_studio/**/*",
    "docs/design_handoff_image_entry_points/**/*",
    "docs/design_handoff_lightbox/**/*",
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

  // Type-aware rules for source AND for scripts/**/*.ts — the security/isolation/
  // billing suites and the ops tools. scripts/ used to sit outside BOTH halves of
  // the net (tsconfig.json excludes it, and this block was scoped to src/**), so
  // nothing checked it at all: a suite asserting cross-user isolation could type-
  // drift against the very store it tests and still be green.
  // ONE lint-only tsconfig covers both halves (see tsconfig.lint.json). Neither
  // project-discovery nor a `project: [a, b]` array works well here: discovery
  // finds only the nearest `tsconfig.json`, which is the one that EXCLUDES
  // scripts, and an array builds a separate program per entry — each carrying
  // its own full copy of the node_modules type universe, with src/ in both.
  // Merging them is what cut the lint heap floor ~2176 MB → ~1664 MB.
  {
    files: ["src/**/*.ts", "src/**/*.tsx", "scripts/**/*.ts", "tests/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: ["./tsconfig.lint.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      // Audit #2: a switch over a finite union that is missing members is a
      // compile-clean silent bug the moment a new variant is added. This forces
      // every such switch to either handle all members or carry an explicit
      // default (use `default: return assertNever(x)` from src/lib/utils.ts). A
      // default counts as exhaustive, so the deliberately-graceful switches
      // (Stripe event.type, demographics gender, lorebook selectiveLogic) pass.
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: true },
      ],

      // Companion to tsconfig `noUncheckedIndexedAccess`: that flag makes
      // `arr[i]`/`map.get(k)` `T | undefined`, and a `!` non-null assertion is
      // exactly how you'd silently defeat it. Ban `!` so index access must be
      // guarded/defaulted, not asserted away. A genuinely-proven-safe assertion
      // uses a scoped eslint-disable + one-line rationale.
      "@typescript-eslint/no-non-null-assertion": "error",

      // `strict` only bans an `any` you WRITE. It says nothing about an `any`
      // that leaks IN from an untyped boundary — JSON.parse, a `.catch(err =>
      // …)` param, a lib whose generic defaults to `any` (SWR's Error param did
      // exactly this, silently untyping `error` at 7 call sites). Once one
      // lands, every value derived from it is unchecked and tsc stays green, so
      // these rules are the only thing that surfaces it. `unknown` + a zod
      // safeParse is the fix (CLAUDE.md rule 4), never a cast.
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-unsafe-argument": "error",

      // A cast that the types already prove is dead weight — and it hides the
      // moment the underlying type changes and the cast starts LYING.
      "@typescript-eslint/no-unnecessary-type-assertion": "error",
    },
  },

  // Test doubles are `any` at the source: vi.spyOn/vi.fn generics default to it
  // and `expect.any()` is `any` by definition. Enforcing the unsafe-* family here
  // buys no runtime safety and just litters specs with casts, so the boundary
  // rules stop at the test files. Everything else (incl. no-explicit-any) still
  // applies — this is a carve-out for inferred mock types, not for sloppy tests.
  {
    files: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    rules: {
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
    },
  },

  // scripts/** gets the SAME carve-out, for the same reason plus one more: these
  // suites drive the app over HTTP, so `await res.json()` is `any` at the source
  // and the unsafe-* family fires on every probe assertion. What still applies is
  // the half that carries signal in a test — an `any` someone TYPED OUT
  // (no-explicit-any), a cast the types already disprove, and a non-exhaustive
  // switch.
  //
  // `no-non-null-assertion` is off here and NOT in src: in app code a `!` silently
  // defeats noUncheckedIndexedAccess and ships a runtime crash to a user; in a
  // suite the same `!` throws inside the run that was asserting it, which is a
  // (noisy) failure rather than a silent one. ~180 existing sites would each need
  // a semantic judgement call to convert, so this stays a deliberate carve-out
  // rather than a mechanical sweep.
  //
  // tests/** (the Playwright visual suite) is the same kind of code — it drives
  // the app over HTTP and a browser — so it gets the same carve-out.
  {
    files: ["scripts/**/*.ts", "tests/**/*.ts"],
    rules: {
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  },

  // All DB access funnels through the single Drizzle client (`db`): the query
  // builder where it reads cleanly, or db.execute(sql`…`) / db.transaction(…)
  // for genuinely-raw SQL (analytics aggregations, pgvector, FOR UPDATE locks,
  // dynamic table names). Direct pgPool.query / pgPool.connect in app code
  // bypasses that single seam, so flag it. The env-flag restrictions
  // (audit #12 / #20) live here too so they cover all of src/**.
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    rules: {
      // Native alert/confirm/prompt are a grey system box titled with the site's
      // address on a phone. Ask with ui/confirm-dialog; show a failure inline
      // next to the control that failed, which stays the retry (rule 13).
      "no-alert": "error",
      // libvips' thread pool and operation cache are process-global; the ONE
      // module that imports sharp sets both (concurrency, cache) at load, so a
      // direct import would run an encoder on the defaults before it loads.
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "sharp",
              message:
                'Import sharp from "@/lib/images/sharp" — it sets libvips concurrency + cache once for the process (design §6.4).',
            },
          ],
        },
      ],
      "no-restricted-properties": [
        "error",
        {
          object: "pgPool",
          property: "query",
          message:
            "Route DB access through the Drizzle client `db`: db.execute(sql`…`) for raw SQL, or the query builder. Direct pgPool.query bypasses the single client seam.",
        },
        {
          object: "crypto",
          property: "randomUUID",
          message:
            "crypto.randomUUID exists only in a secure context (https/localhost) and is undefined on a phone reaching dev over http. Use uuid() from src/lib/utils in the browser, or `import { randomUUID } from \"node:crypto\"` on the server.",
        },
        {
          object: "pgPool",
          property: "connect",
          message:
            "Use db.transaction(async (tx) => …) instead of a raw pooled connection. A session-pinned pgPool.connect is reserved for boot infra (src/db, src/instrumentation-node).",
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          // Audit #12: a boolean env flag compared to a literal ("1"/"true"/…)
          // honors `=1` but silently ignores `=true`/`=on`/`=off`. Route it
          // through truthyEnv()/disabledEnv() in src/lib/env-flags.ts. Mode/enum
          // comparisons (NODE_ENV === "production", CHAR_CATALOG_SOURCE ===
          // "file", NEXT_RUNTIME === "nodejs") are NOT matched — only
          // boolean-shaped right-hand literals are.
          selector: `BinaryExpression[operator=/^[=!]==?$/][left.object.object.name='process'][left.object.property.name='env'][right.value=/^(1|0|true|false|on|off|yes|no)$/i]`,
          message:
            "Boolean env flag compared to a literal — use truthyEnv()/disabledEnv() from src/lib/env-flags.ts so =true/=on/=off all work, not just =1 (audit #12).",
        },
        {
          // Audit #20: Number(process.env.X) is NaN on a garbage value, and NaN
          // defeats every `count > limit` guard (rate limiter silently off). Use
          // numEnv() from src/lib/env-flags.ts (Number.isFinite-based).
          selector: `CallExpression[callee.name=/^(Number|parseInt|parseFloat)$/] > MemberExpression${PROCESS_ENV}`,
          message:
            "Number(process.env.X) is NaN on garbage input — use numEnv() from src/lib/env-flags.ts so a bad value falls back instead of silently disabling the guard (audit #20).",
        },
        {
          // A hand-rolled SQLSTATE check reads `err.code`, but Drizzle wraps every
          // driver error in a DrizzleQueryError whose `.cause` is the real pg error
          // — so the naive comparison silently NEVER matches. That shipped: the
          // character store's local copy missed the wrapper, and a racing character
          // edit 500'd instead of raising CharacterEditConflict, while the memory
          // store's cause-walking copy worked. One helper now owns the question.
          selector: `Literal[value="23505"]`,
          message:
            "Don't compare a SQLSTATE by hand — Drizzle wraps driver errors, so `err.code === '23505'` never matches. Use isUniqueViolation() from src/lib/db/errors.ts (it walks the cause chain).",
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
  // Private-chat key material is browser-only: no API route may import the
  // client crypto (the server must never be able to open an `enc:v2:` value).
  // A later `no-restricted-imports` block REPLACES the earlier one for the files
  // it matches, so the sharp restriction is repeated here. Twin of the static
  // guard `npm run test:private-crypto-guard` (R2), which also follows imports
  // transitively; this catches it in the editor.
  {
    files: ["src/app/api/**/*.{ts,tsx}", "src/**/route.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "sharp",
              message:
                'Import sharp from "@/lib/images/sharp" — it sets libvips concurrency + cache once for the process (design §6.4).',
            },
          ],
          patterns: [
            {
              group: ["**/private-chat/crypto", "**/private-chat/key-session", "**/private-chat/recovery-key"],
              message: "Private-chat key material is browser-only: a server module must never import the client crypto.",
            },
          ],
        },
      ],
    },
  },
  // The shared sharp module is the one place allowed to import it.
  {
    files: ["src/lib/images/sharp.ts"],
    rules: { "no-restricted-imports": "off" },
  },
]);
