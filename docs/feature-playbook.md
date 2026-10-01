# Feature playbook — the definition of done

The bar for building or changing a feature in Char, so quality, security, and
docs are the default rather than something that has to be re-requested. This is
the **version-controlled source of truth**; it's surfaced two ways:

- `CLAUDE.md` (repo root) carries the short checklist and is auto-loaded for AI
  agents every session.
- The local `/feature` Claude Code skill (`.claude/skills/feature/`, per-machine,
  not committed — see note at the bottom) auto-triggers on feature requests and
  points back here.

Follow it top-to-bottom. Detailed security rules: `docs/architecture/auth.md` §12.

## 0. Scope, clarify, and plan — before any code

Do this first, every time:

- **Restate the goal** in a sentence so it's clear what's being built.
- **Ask clarifying questions only for genuine ambiguity or decisions the user
  should own** — scope, security posture (e.g. "required for admins or
  everyone?"), data model, irreversible/UX tradeoffs. Surface these up front, the
  way the 2FA enrollment-scope and trust-device questions were asked — don't bury
  them mid-build. Do **not** ask about things with a sensible default; state the
  assumption and proceed.
- **For non-trivial work, propose the approach before editing** — key files,
  schema/data changes, edge cases, and the test plan — and get a thumbs-up.
  Prefer **plan mode** (the approval gate) for anything sizable; trivial, clearly
  scoped changes can skip straight to implementation with assumptions stated.

## 1. Load the right knowledge first

Read the matching skill **before** touching the file, then conform to it. Don't
write first and reconcile later.

| The work touches… | Read this skill first |
|---|---|
| Claude / Anthropic API (`claude-*`, `@anthropic-ai`, agents, tool use, prompts) | `claude-api` |
| React components, Next.js pages, hooks, data fetching, bundle/render perf | `vercel-react-best-practices` |
| Forms / inputs / buttons / accessibility / visual UI | `web-design-guidelines` |
| Refactoring component shape (compound components, context, render props) | `vercel-composition-patterns` |
| A new reusable / component-library surface | `building-components` |
| LLM features via the Vercel AI SDK (streaming, structured output, tools) | `ai-sdk` |
| Payments / Stripe (checkout, subscriptions, webhooks, keys) | `stripe-best-practices` |

Also scan project memory + `docs/` for prior art before designing — don't
reinvent an existing pattern.

## 2. Match the codebase's conventions (don't invent your own)

**Auth & isolation** (full detail: `docs/architecture/auth.md` §12):
- Identity comes only from the verified session — never a body/param/path.
- Every API handler is wrapped in `withUser` or `withAdmin`. Never a bare
  `GET/POST`, never a hand-rolled `role === "admin"` check (it skips the 2FA
  gate). Admin surfaces use `withAdmin` only.
- Making a route public is a deliberate edit to `src/proxy.ts` PUBLIC_PATHS.
- Validate every request body with zod via `readJsonBody`.

**React / Next:**
- Derive values during render; don't store derived state in `useState`+`useEffect`.
- Prefer a server-derived prop over a client fetch effect when the page is
  server-rendered (read it in the RSC, pass it down).
- No god components — split into orchestrator + focused children + presentational
  bits; keep each single-purpose.
- Dynamically `import()` a heavy dep used in only one flow.
- Use the `src/components/ui/*` shadcn primitives. **Plain controlled inputs are
  the house style — do NOT introduce react-hook-form** (it isn't a dependency).

**Data:** app tables are Drizzle migrations; Better Auth owns its own tables via
`@better-auth/cli migrate` (`npm run db:setup`) — don't hand-write a Drizzle
migration for an auth/plugin table.

**Code hygiene (fragility prevention).** These are the conventions that stop the
recurring bug classes catalogued in `docs/archive/code-quality/code-fragility-audit.md`. The ones
marked *(lint)* are enforced by `eslint.config.mjs` and will fail `npm run lint`;
the rest are review/test conventions — follow them anyway:

- **Exhaustive switches** over a finite union end in `default: return
  assertNever(x)` (`src/lib/utils.ts`) so a new variant is a compile error, not a
  silent wrong branch. *(lint: `switch-exhaustiveness-check`.)*
- **Env flags/numbers go through `src/lib/env-flags.ts`** — `truthyEnv` /
  `disabledEnv` (so `=true`/`=on`/`=off` work, not only `=1`) and `numEnv`
  (so a garbage value falls back instead of `NaN`-disabling a guard). Never
  `process.env.X === "1"` or `Number(process.env.X)`. *(lint.)*
- **Single-source constants + strings; import, never copy.** No bare magic
  numbers — name them, and when two sites must agree, derive one from the other
  (see the `SAFETY_MARGIN` / `timing.ts` pattern) and pin it with a drift-guard
  test that fails if the literal returns (`no-magic-numbers` lint is too noisy for
  this codebase, so the test is the guard). LLM prompts + duplicated wire/contract
  strings live in `src/lib/prompts/` (`docs/architecture/prompts.md`), derived
  from one schema — a value or string duplicated across files is the trap.
- **Validate at EVERY external boundary with zod `safeParse`**, not just request
  bodies (`readJsonBody` covers those). Stored JSONB, provider/API responses, and
  `localStorage` are external too — parse and degrade deliberately, don't `as T`
  a raw shape.
- **Model closed sets as discriminated unions / derived types**, not parallel
  string lists compared with `===` (see `ProviderDef` + the derived `Source`).
  One list; adding a member should force the compiler to make you handle it.
- **Isolation is a data-layer property, not just an auth-layer one.** Every
  read/mutation of user data is scoped by `userId` — including child tables (a
  child with no `userId` column must be scoped through an owned-parent subquery).
  This is where the one live IDOR came from (`deleteLineage`); an isolation test
  is what actually catches it (§3).
- **DB access through the `db` client, lock-safe.** No raw `pgPool.query`/`connect`
  in app code *(lint)*. A read-modify-write that must stay correct across replicas
  goes through `mutateDoc` / `withChatTx` (advisory-locked transaction), not a
  naive read-then-write (`docs/architecture/storage-guarantees.md`).
- **Never swallow a load error into an empty product state.** Distinguish
  "couldn't load" from "genuinely empty" (`Loaded<T>` discriminant); an outage
  must surface, not render as "$0 / no data".
- **Index access is `T | undefined`** (`noUncheckedIndexedAccess` is on) —
  `arr[i]` / `map.get(k)` may be absent, so guard, default (`?? x`), or use
  `.at()`. Never `!` past it (a non-null assertion defeats the flag) *(lint:
  `no-non-null-assertion`)*; a proven-safe assertion uses a scoped `eslint-disable`
  + rationale.

## 3. Tests — prove it WORKS and that it FAILS correctly

- Add or extend a focused `scripts/…` suite (wired as `test:<name>` in
  package.json) that exercises the **real HTTP stack** like
  `scripts/two-factor-tests.mjs` / `scripts/e2e-smoke.mjs` (boot an isolated
  server on its own port + `NEXT_DIST_DIR`, cookie-jar sign-in, clean up rows).
- Cover **both paths**: the happy path AND failure / security edge cases —
  wrong/invalid input rejected, unauthorized blocked (401/403), no-bypass,
  single-use / attempt-lockout where relevant, wrong-password gates, direct hits
  without the required cookie.
- **Any route that reads or mutates user data → add a cross-user isolation
  assertion** (user B cannot see/modify/delete user A's rows, child tables
  included), the way the store suites (`test:secrets`, `test:character-store`,
  `test:characters-native`) do. This is the test that catches an IDOR; a passing
  auth-wrapper check does not.
- Adding or changing routes → run `npm run test:route-guard`.
- UI work → a `/browse` pass that includes **at least one error path** (e.g. a
  wrong code shows an inline error and does not navigate), not just success.
- UI work → **`npm run test:visual`** (the visual-regression gate,
  `docs/testing/visual-regression.md` §6.1: every page and pinned state at five
  viewports in four auth states, compared with committed baselines in the
  pinned Linux browser). An unintended diff is a regression: fix the code. An
  intended change: `npm run test:visual:update`, and review the baseline diff
  in the PR like code.
- **A new `src/app` page needs a crawl-manifest row** in
  `tests/visual/crawl.urls.ts` (or an explicit exclusion there) — the
  `test:visual-crawl-guard` static check in `test:guards` fails without one.
- **New UI states** (a sheet, a modal, a loading/empty/error variant, anything
  pinned rather than incidental) go into the matching flow spec under
  `tests/visual/flows/` — see `docs/testing/visual-regression.md` §4.4.3 —
  not just into the crawl, which only sees a page's default state.
- A change that touches the smallest emulated viewport's real-device
  equivalents (keyboard, safe-area, momentum scroll, pinch/swipe, long-press)
  should also be run through `docs/testing/device-checklist.md` before
  release — the emulated gate cannot see those.

## 4. Verify before claiming done

- `npx tsc --noEmit` and `npm run lint` — both clean. Lint now mechanically
  enforces part of the §2 hygiene (exhaustive switches, env-flag/number helpers);
  a failure there is a fragility guard, not noise — fix the code, don't disable
  the rule (a genuine, documented exception uses a scoped `eslint-disable` with a
  one-line rationale, as in `instrumentation-node.ts`).
- `npm run test:guards` — the fast static guards (auth on every route, client
  cleanup, migration checksums). These also run automatically: a `PostToolUse` hook
  typechecks each TS edit and a `Stop` hook runs lint + the guards before work is
  handed back (`.claude/settings.json`, scripts in `scripts/hooks/`).
- Run the relevant `test:*` suites; report the real counts.
- **Any new or changed SQL query: `npm run db:explain`.**

  ```bash
  npm run db:explain -- --table user --rows 200000 --nulls 0.8 \
    --sql 'SELECT id FROM {{t}} WHERE lower({{t}}.handle) = ANY($1::text[])' \
    --params '[["yukidraws"]]'
  ```

  It clones the table's real indexes into a temp table, fills it, and gives a
  Seq-Scan verdict. Non-negotiable because the dev database has a few dozen rows
  and seq-scans *everything* — a plan taken against it is not evidence. Two things
  only this catches: a functional index (`ON lower(col)`) silently missed by a query
  on the bare column, and an index sized for the wrong NULL fraction.
- **Execute a new raw-SQL fragment at least once.** `tsc` happily accepts SQL that
  Postgres rejects (a JS array interpolated into a drizzle `sql` template becomes n
  placeholders, so `= ANY(${arr}::text[])` is invalid SQL that only fails at runtime).
- **A client component that starts long-lived work returns a destructor.** Check the
  unmount path specifically — cancelling on the next keystroke is a different
  problem. The leak is the request that outlives the component.
- **Distinguish "couldn't load" from "empty"** on the client too, and never let an
  unreachable check disable the only way forward through a mandatory step.
- Don't run `next build` against the live `.next` (it clobbers a running dev
  server) — boot a separate port with `NEXT_DIST_DIR`, then tear it down and
  delete any throwaway DB rows.

## 5. Security pass

- Re-read `docs/architecture/auth.md` §12 (invariants) and §13 (gate architecture)
  for anything adding a route or page.
- **The route-group gating trap:** gates live in LAYOUTS, not in "being
  authenticated" — a page outside a gated group inherits NO gate. Adding a new
  top-level route or route group is the dangerous moment: explicitly decide which
  gates apply (auth? onboarding/age? admin?), enforce them in a LAYOUT (clean 307,
  not a page's meta-refresh), and remember `proxy.ts` only checks cookie presence
  and `PUBLIC_PATHS` bypass it entirely (self-gate proxy-public routes).
- For auth / 2FA / billing / secrets / admin work, adversarially ask "how could
  this be bypassed?" and **verify the gate matrix with runtime probes across user
  states** (logged-out / authed-not-onboarded / onboarded / admin / admin-no-2FA),
  not by reading code. When in doubt, run a short adversarial sub-agent review.
- Any user-supplied redirect (`?next=`) goes through `safeNextPath()`.

## 6. Migrations, deployment & observability — update what the feature touched

Easy to forget; check each, and update it if the feature touched it:

- **Migrations (Drizzle).** A relational schema change means a migration: edit the
  schema under `src/db/schema/`, run `npx drizzle-kit generate`, **review the
  generated SQL** in `migrations/`, and confirm it applies (`npm run db:migrate`
  against a scratch/dev DB — boot also runs them, fail-fast + advisory-locked).
  Better Auth / plugin tables are **not** Drizzle — they come from
  `@better-auth/cli migrate` (`npm run db:setup`); don't hand-write a Drizzle
  migration for them. Update `docs/operations/db-migrations.md` only if the
  process itself changed.
- **Deployment.** A new env var, build arg, container/service, or deploy/runtime
  step means updating **`.env.production.example`** AND
  **`docs/operations/deployment.md`** — keep its top "Agent runbook" (§0)
  accurate, because an agent reads and *executes* that file. Every `NEXT_PUBLIC_*`
  var must be wired as a Dockerfile ARG + compose build arg or it's silently
  empty in prod. Run `npm run check:env`.
- **Every new secret/credential/provider config ships WITH its pre-deploy
  validation** — config that is only validated by production traffic fails as an
  incident (a single pasted `=` in the Stripe webhook secret 400'd every staging
  delivery, 2026-08-11). Two halves, both run by `deploy.sh` before anything
  boots:
  1. **Static, in `scripts/check-env.mjs`**: presence, cross-field pairing,
     env-mode guards (staging must not hold live keys and vice versa), and a
     format check STRICT enough to catch paste artifacts — full-string regex,
     never just a prefix test.
  2. **Live, where the provider has an API**: a read-only preflight proving the
     credential actually authenticates and the provider-side config matches
     what the code requires — pattern: `scripts/stripe-preflight.mjs` (key
     auth + livemode-vs-`CHAR_ENV` + webhook events derived from the code's own
     handler list), wired into `deploy.sh` step 2. Failure semantics: **block
     on proven misconfig, warn (don't block) on provider-unreachable.**
  What a preflight can't reach (e.g. a signing secret the provider never
  returns) gets a documented post-deploy check instead
  (`docs/operations/stripe-webhooks.md` §verify is the template).
- **Error tracking & traceability.** New failure paths report through
  `src/lib/report-error.ts` (Sentry → self-hosted GlitchTip). Never leak raw
  provider/SillyTavern errors to the client — classify with
  `src/lib/inference/upstream-error.ts` and scrub via `src/lib/sentry-scrub.ts`. A new
  external integration → document its monitoring/config in
  `.env.production.example` + deployment §8. Confirm errors are captured and
  scrubbed and that request traceability (ids / structured logs) stays intact.

## 7. Docs & memory

- Update the relevant `docs/` (architecture / features / operations) and the repo
  `CLAUDE.md` **if an invariant changed**; keep `docs/README.md` pointing at new
  sections.
- Record durable, non-obvious project state as a memory (not what code or git
  history already shows).

## 8. Report honestly

- State what's tested vs. not. Never claim "perfect." Name residual gaps
  (untested edge cases, missing unit tests, manual-only verification) plainly.

---

> **Why the skill isn't committed:** this repo keeps Claude Code skills
> per-machine (`.claude/skills/` and `.agents/skills/` are gitignored — they're
> installed, not version-controlled). So this doc is the durable source of truth;
> the `/feature` skill is a thin local trigger that points here. To get the skill
> on a new machine, recreate `.claude/skills/feature/SKILL.md` (a short trigger
> that says "follow docs/feature-playbook.md") — or rely on the `CLAUDE.md`
> checklist, which every agent loads regardless.
