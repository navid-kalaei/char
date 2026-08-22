# Prompt surface — where the large LLM prompts live

> Resolves fragility-audit **Item #5** ("Large LLM system prompts frozen in
> TypeScript"). Before this, the app's big prompts were scattered TS literals
> across five files, so tuning meant hunting across the tree, and the
> safety-critical card-moderation policy could only change via a TypeScript
> deploy. This is the map of where each prompt lives now.

## The one seam: `src/lib/prompts/`

Every large prompt is centralized under `src/lib/prompts/` — one exported const
(or a small builder, where the prompt interpolates runtime values) per prompt. The
**pure** modules (`composer.ts`, `defaults.ts`, `memory.ts`) are client-safe
leaves: they import nothing server-only, so `settings-schema.ts` (imported by
client code) can safely reference their defaults, and they can't create an import
cycle. `moderation-policy.ts` is the one **server-only** module (it reads the
filesystem).

| File | Exports | Consumed by |
|---|---|---|
| `prompts/composer.ts` | `PRECEDENCE_PREAMBLE`, `buildStyleGuard(char,user)`, `CONTINUITY_REMINDER` | `prompt-composer.ts` |
| `prompts/memory.ts` | `SUMMARISER_PERSONA`, `buildExtractorSystemPrompt(shapeHint)`, `COMBINED_SYSTEM_PROMPT_SUFFIX` | `summariser.ts`, `settings-schema.ts`, `entity-extraction/schema.ts` |
| `prompts/defaults.ts` | `DEFAULT_SYSTEM_PROMPT`, `DEFAULT_SUMMARY_PROMPT` | `settings-schema.ts` `.default(…)` |
| `prompts/moderation-policy.ts` | `loadModerationPolicy()`, `moderationPolicyText()` (server-only, fs) | `card-moderation.ts` |

There is **no barrel** — each consumer imports the specific module it needs
directly (e.g. `import { PRECEDENCE_PREAMBLE } from "./prompts/composer"`). The
server-only `moderation-policy.ts` is pulled in only by `card-moderation.ts`, so a
client bundle can never reach `fs` through the pure prompt modules.

> This file maps where the prompt *text* lives. How `prompt-composer.ts` assembles those
> pieces into a turn — the five-stage pipeline, the token budget, the "re-measure the
> assembled prompt" accounting loop, and the pre-flight overflow reject — is documented in
> [`memory-pipeline.md` §"Prompt composition order"](./memory-pipeline.md#part-4--prompt-composition-order).

### Coexistence with `memory-prompts.ts` (Item #6)

`src/lib/memory-prompts.ts` is a separate leaf that owns the **shared render
fragments** used mid-prompt — `renderTranscript`, `previousSummaryBlock`,
`TASK_HEADER`. `prompts/memory.ts` owns the **top-level prose frames** (personas /
system prompts). They complement each other; neither duplicates the other. The
extractor's JSON shape stays **derived from the parser schema**
(`EXTRACTION_SHAPE_HINT` in `entity-extraction.ts`) and is passed into
`buildExtractorSystemPrompt(shapeHint)` — so Item #6's derive-from-parser
guarantee is untouched, and `prompts/memory.ts` holds only the static prose.

### Byte-identical guarantee

This was a pure refactor: every migrated prompt is **byte-identical** on the wire
to its old inline literal. Goldens pin each one:

- extractor `SYSTEM_PROMPT` / `COMBINED_SYSTEM_PROMPT` / `SUMMARISER_PERSONA` —
  `scripts/memory-tests.ts` (item#5 + item#6 blocks)
- composer preamble / style guard / continuity + settings defaults —
  `scripts/context-budget-tests.ts` (item#5 block)
- moderation classifier wire — `src/lib/card-moderation.test.ts`
- summariser persona seam — `scripts/summariser-persona-tests.ts` (`test:billing`)

## The summariser persona seam

The summariser used to hardcode its system persona while only the *user* turn
(`settings.summaryPrompt`) was configurable. It now flows through the **same
seam**: `settings.summaryPersona` (an `AppSettings` field defaulting to
`SUMMARISER_PERSONA`) → `SummariseArgs.persona` → `resolveSummaryPersona()` in
`summariser.ts`. The default is byte-identical, so the wire **and metering** are
unchanged out of the box (token counts are computed over the same
`promptMessages`). It rides the existing `PUT /api/settings` route — already
`withUser`-guarded + zod-validated — so **no new endpoint** and no migration
(JSONB doc-store).

**Scope limitation:** `summaryPersona` applies to the **two-call** memory path
(`summariser.ts`). The experimental **combined pass** (`memoryCombinedPass`, OFF by
default) produces its summary as a side output of the *extractor* call, so its
running summary is written in the extractor's voice, not the user's persona.
Threading a second persona into that single structured call is deferred to the
combined-pass work (`probe:combined-memory` A/B) — see the note at
`entity-extraction.ts` where `COMBINED_SYSTEM_PROMPT` is selected.

## The moderation policy: file-backed, fail-closed

The hard-block category list (CSAM etc.) is `config/moderation-policy.yaml`, a
file a T&S owner can edit without a TypeScript change. `prompts/moderation-policy.ts`
loads + validates it once (memoized), imitating `char-catalog.ts`'s loud
load-time validation:

- **Fails closed / loud.** A missing, malformed, or **empty** policy **throws** —
  it never yields an empty policy that would classify every card against nothing.
  `card-moderation.ts` builds the classifier prompt **outside** its fail-open
  try/catch, so a broken safety policy **blocks imports** (the import errors)
  rather than being swallowed into an ALLOW. This is distinct from the moderation
  call's existing infra fail-*open* (no connection / classifier error → ALLOW +
  log), which is unchanged.
- **Default is image-bundled** at `config/` (COPY'd into the container, not the
  mounted `data/` volume), so a fresh deploy always has a valid policy.
- **No-redeploy edits:** point `CHAR_MODERATION_POLICY` at a file on the `data/`
  volume and restart. See `docs/operations/deployment.md` §8.
- `npm run check:env` fails the deploy if the resolved policy is missing/broken.

Instance-global config — not per-user. It respects the strict per-user isolation
invariant (nothing here is keyed by user).

## The task registry (`llm_prompt` store) — runtime-tunable task prompts

The "any DB table for prompts" deferral below predates the prompt-management
program and no longer holds for **tasks**: the managed task family (the
magic-wand generations + the internal pipeline tasks) resolves its prompt text
at runtime from Postgres (`llm_prompt`, seeded from `TASK_DEFS` in
`src/lib/prompts/tasks.ts`, owner-tunable in `/admin/prompts`). Full contract:
`docs/archive/prompt-management/prompt-store.md`. Adding a task = one `LLM_TASKS`
entry + one `TASK_DEFS` def; route, executor, seeding, admin UI, billing, and
rate limiting all derive from the registry (no migration).

> ### Editing `TASK_DEFS` propagates at boot — via `syncPrompts` (2026-08-11)
> Every boot runs **`syncPrompts()`** (`prompt-store.ts`; also `npm run
> prompts:sync`, `--dry-run` to inspect): per task, one advisory-locked
> transaction that
> - **seeds** version 1 active when the task has no rows (the old
>   `seedPromptsIfAbsent` behavior — that function still exists, absent-only,
>   for the test harnesses);
> - **no-ops** when the ACTIVE version's content (template/model/fallbacks,
>   template compared trimmed; `description`/`notes` excluded) already equals
>   the code seed — regardless of who authored it;
> - otherwise **appends** a code-authored version (`created_by NULL`, notes
>   `"code-seed sync"`) and **activates it iff the current active version is
>   also code-authored** (audited as actor `system:prompt-sync`);
> - **HOLDS** when the active version is admin-authored: the code seed stays
>   as an inactive draft, the task is warned at boot ("draft vN already saved —
>   activate or ignore in /admin/prompts"), and the admin's version keeps
>   serving. **Admin edits are never auto-clobbered.**
>
> Every branch is idempotent (re-runs cause zero version churn), so the same
> code deploy converges local, staging, and prod without manual steps — the
> pre-2026-08-11 trap ("I fixed the prompt and nothing changed", which bit prod
> on 2026-07-27 via `IMAGE_PROMPT_FORMAT_RULES`) is closed. Two behavior notes:
> a task with rows but NO active version is *healed* (sync activates the code
> seed — a deliberately-deactivated task does not stay down across a boot), and
> an aborted test run's `created_by NULL` residue rows self-heal back to the
> code seed on the next dev boot.
>
> Prompts are **not** managed by Langfuse (deliberate — see
> `docs/archive/prompt-management/langfuse-integration-plan.md` §0): Postgres is the
> system of record, Langfuse only mirrors run traces, and this sync would work
> identically with Langfuse deleted.
>
> **Visibility & deploy gate (2026-08-12):** the boot sync is per-task
> isolated (one failing task can't block the rest from seeding — failures land
> in `SyncResult.errors`) and version numbers are computed across ALL variants
> of a task (`UNIQUE(task, version)` spans variants). Sync errors, HELD tasks,
> and tasks left with no active version report to GlitchTip (scope
> `prompt-sync`) in addition to the boot log. `/api/health` exposes
> `prompts.missing` (task ids with no active row — never template text), and
> `scripts/smoke-release.mjs` FAILS the deploy when it is non-empty: an
> environment can no longer silently serve with an unseeded prompt store.

### Tuning workflow — local edits → staging/prod via CI/CD

**Code (`TASK_DEFS`) is the source of truth.** `/admin/prompts` edits are
per-environment: they live only in that env's DB, and `syncPrompts` HOLDs
rather than propagates them. To promote local tuning:

1. Iterate in local `/admin/prompts` (or edit `tasks.ts` directly).
2. `npm run prompts:export` — prints, per admin-tuned task, a unified diff of
   your active version vs. the code seed (plus model/fallback deltas).
3. Re-express the change in `TASK_DEFS` (`src/lib/prompts/tasks.ts`) — mind
   the shared fragments (`CANON_RULE`, `closing()`, `IMAGE_PROMPT_*_RULES`):
   edit the composed source, don't paste the rendered text over it.
4. `npm run prompts:sync -- --dry-run` — the tuned task should now report as
   a **no-op** (your local admin version matches the new code seed).
5. Push. Staging auto-deploys; boot sync appends + activates the new version
   in every env (or HOLDs where that env's admin diverged — reported to
   GlitchTip), and the release smoke verifies no task is left without an
   active prompt.

Two task classes:

- **User-invocable** (the default): metered to the caller through `runTask`
  (`/api/tasks/generations`), surfaced by `generate-wand.tsx`. Includes the
  character-field family and the slice-2b image prompt-derivation pair
  **`image_prompt_from_character`** / **`image_prompt_from_persona`** (card or
  persona → an image-generation prompt in the chosen image model's format —
  the format/hint variables come from the image catalog, trusted; the card/
  persona fields are fenced untrusted data).
- **`internal: true`** tasks are executed by a dedicated server flow and are
  REJECTED by `/api/tasks/generations` (400): their cost is platform-paid and
  their inputs are server-assembled. The one instance is **`image_screen`**
  (community §10.1): the multimodal screen-at-generation gate in
  `src/lib/images/screen.ts` — provider structured output against
  `imageScreenResultSchema`, model pinned by the active prompt row (seed:
  `char-screen`), FAIL-CLOSED on any failure. Its verdict + `explicit` flag land
  on `generated_image`; the screen call is never metered to the user.
  Two policy facts that are CODE, not template: the schema's **`minor`** boolean
  is the only thing that blocks (any other `refuse` is downgraded to `flag` and
  delivered — `generate.ts`), and the whole screen is gated on
  **`CHAR_IMAGE_SCREEN`, default off**. Keeping the block/deliver decision out
  of the template is the same rule as `userSelectable`/`byok`: the prompt is
  admin-editable, so it may describe judgement but never enforce it.

The large **chat-composition** prompts below are unchanged — they stay
const-modules under `src/lib/prompts/`, not registry tasks.

## Task→model bindings + BYOK (task→model→route, 2026-08-16)

A task's model is resolved through ONE chain (`src/lib/prompts/task-binding.ts`):
**user binding → admin pin → the pin's fallbacks** — a stale binding DEGRADES to
the pin, never breaks a pipeline. Two CODE-ONLY `TaskDef` flags gate it (they
decide whether the executor may skip the wallet, so they are security policy,
never admin/DB-editable; the committed snapshot in `task-model-pins.test.ts`
makes any change a visible diff):

- **`userSelectable`** — the task reads `AppSettings.taskBindings[task]`
  (a `{source, model}` ref, same shape as chat's connection; written ONLY by
  `PUT /api/tasks/[task]/binding`, which validates task name + eligibility). Eligibility
  is DERIVED, never a parallel list: per-token tasks offer the public chat menu
  (enabled + showToUsers); `creator_suggestion` offers the keys of
  `SUGGESTION_PRICES_MICRO` (each entry a measured ×3 flat price — the map IS
  the offer, frozen with the model id on the `creator_deal` row at enqueue).
- **`byok`** — the binding may point at the user's OWN provider key: `runTask`
  then skips entitlement/reserve/settle entirely (zero wallet rows by
  construction) while the render, output cap, output contract, claim idempotency
  and failure classification all still run. The call goes through
  `callModelByok` (the summariser's proven shape — user's connection + stored
  secret, NO managed routing pin, no failover). Run rows carry the
  `byok:<source>/<model>` prefix and a NULL `costMicro`; usage rows carry the
  user's provider and no credential.

**Invariant: internal tasks never resolve through user bindings or BYOK** —
"generation may be BYOK; judgment never." Enforced at three layers, all routed
through `task-binding.ts`: the binding API (400), the resolver (non-selectable
tasks never read the map), and the creator deal flow (which bypasses `runTask`
and does its own resolve at enqueue). Per-serve attribution lands on every
`usage_event` row (`task`, `served_model`, `served_credential` — which real
backend answered, through which credential); `/api/health` reports
`prompts.ineligible` when a screen pin lacks vision+structuredOutput, and
`check:catalog` validates the code-shipped seed pins against the deploy's YAML.

## Deliberately deferred (audit "Optional, larger")

- **Per-tenant / A-B prompt overrides** and any **DB table for prompts** —
  *for the chat-composition prompt surface*. (Tasks got their DB store above;
  the composer/memory/moderation prompts remain const modules by design.)
- **`card-moderation.ts`'s `parseVerdict`** stays a hand-rolled parser (a
  safety-critical path where prose + parser are co-located in one file) — already
  deferred under Item #6.
