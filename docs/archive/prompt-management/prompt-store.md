# Managed prompt store — runtime-editable task prompts

> **ARCHIVED 2026-08-22 — fully built.** Every element of §1–§6 shipped and was
> verified against the code. Current truth: `docs/architecture/prompts.md`.
> Residual gaps (R17 boot-time compat check, playground) are tracked in
> `docs/BACKLOG.md`.

Status: **CONFIRMED as the app-side spine + Plan B** (2026-07-17 — see "Confirmed on
review" below). The requirements and the now-resolved architectural decisions (D1–D17)
live in [`prompt-management-requirements.md`](./prompt-management-requirements.md) §0;
this design embodies each decision's *recommended* option and is finalized
once the owner confirms them. This document is the fully-specified **in-house
build option** for decision D1 (adopt an external prompt-management/
observability platform vs. build) — the owner is researching platforms
against the capability list in the requirements doc; candidates are compared
against this design. Supersedes part of
[`prompt-observability.md`](./prompt-observability.md): the requirement has
changed — the owner wants to **manage, edit, version, and roll back prompts at
runtime without a deploy**, with full per-run traceability (model, cost,
duration, input, output, feedback).

## Confirmed on review (2026-07-17)

Reviews (`/plan-ceo-review` → `/plan-eng-review` → `/plan-design-review`, all cleared)
resolved the register. This design is confirmed as the **app-side spine** (built
regardless of platform) and the **Plan B** if no platform clears the residency gate:

- **D1 = adopt a self-hosted platform** (owner). This build stays as Plan B + the source
  of the app-side spine.
- **Platform seam = full `PromptPlatform` adapter** + `FakePlatform` test double; the v1
  interface is `getActive`/`writeTrace` only; the platform SDK is imported in exactly one
  module (so the build proceeds before a platform is picked, and a swap touches one file).
- **`llm_task_run` (Postgres) is AUTHORITATIVE**; the platform trace is a derived,
  rebuildable view. Cascade-delete, isolation, and billing joins are on Postgres only.
- **D14 = metered from click 1** (wallet reserve/settle; entitlement = managed access AND
  balance > 0; no free tier).
- **UI:** the zero-balance wand stays enabled → click opens the U4 top-up state (distinct
  from the BYOK U3 disabled+upgrade); the interaction-state matrix and `/admin/prompts`
  information hierarchy are pinned in
  [`prompt-management-build-plan.md`](./prompt-management-build-plan.md).
- Expansions (A/B, eval-CI, playground, semantic search, streaming, quotas, multi-variant,
  all-call observability) are **trigger-gated, not v1.**

The iterative `/feature` build sequence is in
[`prompt-management-build-plan.md`](./prompt-management-build-plan.md).

## Requirement

For the planned family of single-call LLM "task" features (enhance a character
description, generate an avatar prompt from a description, and more of the same
shape), the owner must be able to:

1. **Edit a prompt in production** from an admin UI, effective within seconds,
   no build or restart.
2. **Version every edit** — full history, diff between versions, one-click
   rollback.
3. **See what each prompt is for** — task name, description, the variables it
   accepts.
4. **Trace every run** — which prompt version, which model, token cost, the
   actual rendered input, the output, and user feedback (kept / regenerated /
   rating).
5. **Compare versions** — acceptance/outcome and cost per prompt version, per
   task, in `/admin/analytics`.

## Scope — two tiers of prompts

| Tier | Examples | Where they live | Runtime-editable? |
| --- | --- | --- | --- |
| **Task prompts** (single-call templates with a few variables) | enhance-description, avatar-prompt, future one-shot tasks | **`llm_prompt` table (this proposal)** | **Yes** |
| **Composer prompts** (logic: token clamps, roster selection, conditional injection) | chat turn composer, summariser, extractor | `src/lib/prompts/` as code, unchanged (`docs/architecture/prompts.md`) | No — they are code, not templates; flattening them into DB strings would be a regression |

This proposal covers the first tier only. Nothing about the chat composer,
summariser, or extractor changes.

## Design

### 1. Schema (Drizzle migration)

```
llm_prompt(
  id            uuid PK,
  task          text,        -- closed set, mirrors the LlmTask union ("enhance_description", …)
  version       int,         -- monotonic per task; UNIQUE(task, version)
  template      text,        -- the prompt body with {{variable}} placeholders
  model         text,        -- managed catalog model id this version runs on
  fallback_models jsonb,     -- ordered list (may be empty): tried in order on refusal/hard error
  description   text,        -- what this prompt is for (admin-facing)
  notes         text,        -- optional change note for this version
  active        boolean,     -- exactly one active version per task (partial unique index)
  created_at    timestamptz,
  created_by    text         -- admin user id
)

llm_task_run(
  id              uuid PK,
  user_id         text,      -- isolation rule 6: every read/write scoped by user_id
  task            text,
  prompt_id       uuid REFERENCES llm_prompt(id),   -- exact version used
  model           text,
  group_id        uuid,      -- one per user request; shared by all attempts for the same source input
  attempt         int,       -- 1 = original, 2+ = regenerations; UNIQUE(group_id, attempt)
  input           text,      -- rendered prompt actually sent
  output          text,      -- what the model returned for THIS attempt
  cost_micro      bigint,    -- from meterCall, same units as usage_event
  duration_ms     int,       -- wall-clock of the provider call, request → full response
  outcome         text,      -- nullable until known: accepted | regenerated | edited | rejected
  failure_code    text,      -- WHY it produced nothing (NULL on a run that produced output)
  failure_detail  text,      -- one redacted line per attempted model: "char-prime: timeout after 60.0s"
  final_text      text,      -- when outcome = edited: the text the user actually kept
  outcome_at      timestamptz, -- when the outcome landed
  created_at      timestamptz
)
```

#### Output lifecycle — how regenerations and edits are traced

Every attempt is its own row (each regeneration is a separate inference call
anyway); `group_id` + `attempt` chain them:

1. User triggers the task → row (`group_id = g`, `attempt = 1`, `outcome = null`).
2. **Regenerate** → the attempt-1 row gets `outcome = 'regenerated'`; a new row
   is written (`g`, `attempt = 2`). Repeat per click.
3. **Accept as-is** → that attempt's row gets `outcome = 'accepted'`.
4. **Edit then accept** → `outcome = 'edited'`, `final_text` = the user's kept
   text (diff against `output` shows exactly what they changed).
5. **Abandon** (navigate away) → `outcome` stays `null`; treat as `rejected`
   after the fact.

This answers the iteration questions directly, per group:

- *How many regenerations?* — `MAX(attempt)`.
- *What was the original and each generation?* — rows ordered by `attempt`;
  every attempt's `input` and `output` is kept verbatim.
- *Was it edited, and to what?* — `outcome = 'edited'` + `output` vs
  `final_text`.
- *Who?* — `user_id` is on every row (a task always runs on the owner's own
  data, so the editor is the row's user).

Explicit 👍/👎, if a feature's UI adds it, is folded into `outcome`
(`accepted`/`rejected`) rather than a parallel column — one closed set, one
source of truth (fragility rule 3/5). The prompt-quality signal for the
analytics chart is the outcome distribution per prompt version: high
`regenerated`-per-group and heavy `edited` diffs mean a weak prompt; mostly
attempt-1 `accepted` means a strong one.

- **Append-only versions.** Editing a prompt inserts a new `llm_prompt` row
  (`version = MAX(version)+1` for that task) — never an UPDATE of the template.
  This is the character-revisions pattern (immutable snapshots + history).
- **Activation is a flag flip** inside a `mutateDoc`-style advisory-locked
  transaction: deactivate current, activate target. Rollback = activate an
  older row. A partial unique index (`UNIQUE(task) WHERE active`) makes
  "two active versions" a constraint violation, not an app-code promise.
- **`llm_task_run` retention:** prune rows older than ~30 days (it exists for
  prompt iteration, not as a product record). `llm_prompt` rows are kept
  forever (they are small and are the audit trail).

### 2. Seed from code — zero manual DB configuration

Current/initial prompts ship as code defaults in `src/lib/prompts/tasks.ts`.
An idempotent boot-time seed (the `char_catalog` / `catalog:seed` pattern,
migration 0013) inserts each as `version 1, active` **only if the task has no
rows yet**. After first boot, Postgres is the source of truth; the code
defaults are seed-only and never overwrite DB state.

### 3. Runtime resolution

A resolver in `src/lib/prompts/` (e.g. `prompt-store.ts`, server-only):

```
getActivePrompt(task: LlmTask): Promise<{ id, version, template }>
```

- Short-TTL in-process cache + the catalog's `updated_at` probe for
  cross-replica freshness — an admin edit is live on every replica within
  seconds, no restart.
- **Task validation — one source list.** The `task` column is `text` in
  Postgres, but a task name is never trusted as free text. One constant array
  is the single source (fragility rules 3/5), everything derives from it:

  ```ts
  export const LLM_TASKS = ["enhance_description", "avatar_prompt"] as const;
  export type LlmTask = (typeof LLM_TASKS)[number];
  export const llmTaskSchema = z.enum(LLM_TASKS);
  ```

  - **Compile time:** internal callers pass `LlmTask` — a typo is a type error.
  - **API boundary:** every request body naming a task (admin editor CRUD,
    the feedback/outcome endpoint) parses with `llmTaskSchema` via
    `readJsonBody` — an unknown task is a 400, never a row.
  - **Read boundary:** rows coming back from the DB re-validate `task` with
    the same schema (zod at every external boundary, fragility rule 4) — a
    stale row for a since-removed task fails loud instead of leaking through.
  - **Boot check:** the seed asserts every `LLM_TASKS` member has an active
    `llm_prompt` row and warns on DB rows whose task is no longer in the list
    (drift in either direction is visible, not silent).

  No Postgres `CHECK`/enum on the column — the app layer is the only writer,
  and a DB-side list would mean a migration per new task for no added safety.
- Template rendering is deliberately dumb: `{{name}}`-style substitution over
  a zod-validated variables object. No conditionals, no loops, no template
  engine dependency — a task needing logic belongs in tier 2 (code).
- **Fail loud:** if the store is unreachable or the task has no active row,
  the task feature returns an error — never a silent fallback to a stale or
  hard-coded prompt (fragility rule 7: don't swallow a load error).

### 3b. Model routing & fallback

**Tier-2 tasks (summariser, entity extractor) keep their existing routing and
are not moved here.** They already have a dedicated-model resolver
(`resolveExtractionModel()` off the catalog's `extractionModelId`), a
refusal→turn-model escalation router (≤2 calls, both metered on distinct
`refId`s), a per-chat circuit breaker, and refund-on-refusal — battle-tested
machinery this store must not duplicate or destabilize.

**Tier-1 task prompts pin their model per version.** `model` plus an ordered
`fallback_models` chain live on the `llm_prompt` row, because a prompt is
tuned against a model — activating a version activates the pairing, and
rolling back a prompt rolls back its models with it. Editable in the same
admin editor (dropdowns over the managed catalog, the Phase-4
`extractionModelId` UI pattern).

Execution reuses the extraction escalation shape, generalized to a chain:

1. Call the version's `model`.
2. On refusal or hard provider error, advance through `fallback_models` in
   order — each tried **once**, every call metered on a distinct `refId`.
3. Chain exhausted → the task's declared failure policy applies (fail loud
   for user-facing artifacts; deterministic default for in-pipeline tasks) —
   never a silent retry loop. zod-validate `fallback_models` on save against
   the catalog, and cap the chain length (e.g. 3) so a misconfigured version
   can't burn a long chain of metered calls per run.

The run log's `model` column records the model that actually produced the
stored output — so fallback usage needs no extra column: a run whose `model`
differs from its prompt version's primary *is* a fallback (its position in
the chain is recoverable from the version's `fallback_models`), and the
fallback rate per version is one `GROUP BY` away.

### Wall-clock budgets and the failure record

Each attempt is bounded by `providerTimeoutMsFor(model, base, ceiling)`: the
base budget (`TASK_TIMEOUT_BASE_MS`, `lib/prompts/task-timing.ts`) for a normal
model, stretched by the catalog's own `reasoningReserveMultiplier` for one
flagged `reasoning: true`, and capped by `TASK_CHAIN_BUDGET_MS` across the whole
chain. This matters because **the model pin is admin-editable per prompt
version**, so any task can be pointed at a thinker; a flat budget made that pin
a guaranteed dead-end instead of a slow success. `/admin/prompts` warns when a
reasoning model is selected, using the same constants.

A chain that ends with nothing writes **`failure_code` + `failure_detail`** on
the run row and emits ONE `llm-task/exhausted` event tagged with task, model,
prompt id, code and duration (per-attempt failures are tagged separately as
`llm-task/generate`). Both halves exist because a failed run used to be written
exactly like an abandoned one — output NULL, outcome NULL — so a model that
timed out on every call was indistinguishable in `/admin/analytics` from a
prompt users simply walked away from. `promptVersionStats` therefore counts
`failed` as its own bucket (carved OUT of `unresolved`), lists the reasons, and
computes latency over successful runs only — a timeout's duration is the budget,
not the model's speed.

**Tier gating (R10).** Task features are managed-tier-only. The executor
checks entitlement server-side through one seam — `canUseLlmTasks(user)`,
v1-implemented off the existing managed-vs-BYOK decider (`isManagedSource`) —
and rejects unentitled calls with a distinct error code (e.g. 403
`tier_restricted`). The UI renders the feature disabled for BYOK users with a
hover tooltip ("Update your tier to use this feature"); the tooltip is UX,
the API check is the security boundary. Swapping to an explicit plan entity
later (decision D13) touches only that one function. Structured-output capability, where
a task needs it, is checked against the existing catalog capability flag
(`model-capabilities.ts`), not re-declared here.

### 4. The run log — written at the inference seam

Each task call goes through the existing provider layer with its own `task`
label and a distinct `refId` (the memory-extractor `meterCall` pattern), and
appends one `llm_task_run` row: prompt id (hence exact version), model,
rendered input, output, metered cost, call duration (`duration_ms`, timed
around the provider call at this same seam), and its `group_id`/`attempt`
position in the request chain. The outcome lands later as an update to that row
(`accepted` / `regenerated` / `edited` + `final_text` / `rejected`) from the
feature UI — see "Output lifecycle" above.

### 5. Admin UI (`/admin/prompts`)

`withAdmin`-guarded (admin + 2FA, security rule 4), modeled on the catalog
Phase-2 CRUD editor:

- **List** — tasks with active version, description, last-edited.
- **Detail** — version history; view/diff any two versions; per-version run
  count, mean cost, acceptance rate.
- **Edit** — textarea for the template, declared variables shown from the
  task's zod schema, change note → **Save as new version** → **Activate**
  (two explicit steps, so a draft can exist without going live).
- **Rollback** — activate any historical version.
- **Recent runs** — last N `llm_task_run` rows per task (attempt chain, input/output/outcome),
  admin-only visibility, consistent with the 30-day retention.

### 6. Analytics

One section on `/admin/analytics` (existing dependency-free SQL + SVG
pattern): per task, a per-version bar/line of acceptance rate (`outcome`
distribution), mean cost, and latency (mean + p95 `duration_ms`, also split
by `model` — latency is usually a model property, not a prompt property),
`GROUP BY prompt_id`. This is the "which version is winning" view.

## Security & invariants checklist

- `llm_task_run` scoped by `user_id` on every access path; admin views go
  through `withAdmin` (which is also the 2FA gate).
- Prompt editing is **admin-only, 2FA-enforced** — a prompt is injected into
  inference, so treat the editor as a privileged surface.
- All request bodies zod-validated via `readJsonBody`.
- Rendered variables are zod-validated before substitution; templates never
  interpolate un-validated user input keys.
- No new public routes; nothing added to `proxy.ts`.
- Tests: cross-user isolation on `llm_task_run`; store CRUD + activation
  uniqueness; seed idempotency; resolver cache/fallback behavior;
  `npm run test:route-guard` for the new routes.

## What this deliberately does not do

- **No external platform assumed** — whether to adopt a prompt-management/
  observability platform instead of (or alongside) this build is decision D1
  in the requirements doc, currently under owner research; this design is the
  build option it is compared against.
- **No template logic** (conditionals/loops) — logic-bearing prompts stay code.
- **No non-admin editing, no per-user prompts** — one global active version
  per task.
- **No A/B serving** of two active versions — compare versions sequentially
  via the analytics chart. Add A/B only if sequential comparison proves too
  slow to converge.

## Build order

Build with (not before) the first task feature — they share the write path:

1. Migration: `llm_prompt` + `llm_task_run` (+ partial unique index).
2. Seed + resolver (`src/lib/prompts/tasks.ts`, `prompt-store.ts`).
3. First task feature calling `getActivePrompt` → provider layer → run log.
4. `/admin/prompts` CRUD + activation.
5. Analytics section + feedback wiring.
6. Test suites + docs (`docs/architecture/prompts.md` gains the two-tier map;
   `prompt-observability.md` marked superseded-in-part by this doc).

## Revisit triggers

- Curated eval datasets with LLM-as-judge re-runs on every prompt edit, across
  dozens of prompts → reconsider a dedicated eval harness (build or buy).
- Multi-step agentic task pipelines whose failures can't be diagnosed from the
  run log → reconsider tracing infra.

## Related

- [`prompt-observability.md`](./prompt-observability.md) — the prior decision
  this partially supersedes (its buy-vs-build analysis is reopened as D1; its
  "prompts-as-code only" stance is replaced by the two-tier model above)
- `docs/architecture/prompts.md` — the `src/lib/prompts/` seam (tier 2)
- `docs/features/analytics-dashboard.md` — the `/admin/analytics` SQL+SVG pattern
- `docs/operations/memory-cost-and-combined-pass.md` — the metering/`refId`
  pattern the run log reuses
