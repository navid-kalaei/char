# Prompt management — iterative build plan (`/feature` prompts)

> **ARCHIVED 2026-08-22 — all 6 iterations shipped and verified.** The one
> route-name drift: the doc's `POST /api/tasks/generate` shipped as
> `/api/tasks/generations`. Current truth: `docs/architecture/prompts.md`.

Status: **ready to build** (2026-07-17). Decisions of record:
[`prompt-management-requirements.md`](./prompt-management-requirements.md) §0 +
[`prompt-store.md`](./prompt-store.md). Design decisions are pinned at the bottom of
this doc.

This splits the v1 build into **6 small `/feature` iterations**, each independently
shippable and testable. Do them in order — each depends on the previous. Every prompt
starts by telling `/feature` to read the decided docs so it inherits the direction, and
ends with an explicit **NOT in scope** boundary so it doesn't try to build the whole
system in one run.

> **How to use:** paste one `/feature` block at a time. Let it plan → build → test →
> report. `/review` the diff, then `/ship`. Only then move to the next iteration.

**Golden rules that apply to every iteration** (state them so `/feature` honours them):
the platform SDK is imported in exactly one module (the `PromptPlatform` adapter);
**Postgres `llm_task_run` is the authoritative store**, the platform trace is derived;
build and test everything behind `FakePlatform` + the existing fake-inference seam (zero
spend); every user-data query is `userId`-scoped; zod at every boundary; new routes get
`test:route-guard`.

---

## Parallel track (no `/feature`, no code) — pick the platform

Run this research **alongside** iterations 1–4; it only becomes load-bearing at Iteration 6.
Evaluate candidate self-hosted prompt-management/observability platforms against the D1
selection criteria, with **two hard disqualifiers**:
1. **Not self-hostable** → rejected (C1: intimate chat content cannot egress).
2. **No per-user trace cascade-delete** → rejected (R15b, legal/ToS on an 18+ platform).

Also score: judge-refusal story for 18+ content (gates E1), TypeScript SDK quality,
self-host infra footprint (extra datastores), overlap with existing metering/analytics.
If **no** candidate clears both hard gates, the adopt path collapses to Plan B (build
`prompt-store.md` in-house) — the app-side spine from iterations 1–5 already IS that build.

---

## Iteration 1 — Schema + resolver foundation (no UI, no task yet)

**Goal:** the tables, the swappable adapter, the registry, and the seed/resolver — the
skeleton everything else hangs on.

```
/feature Build the prompt-store foundation (iteration 1 of the prompt-management build).
FIRST read docs/archive/prompt-management/prompt-management-requirements.md §0 and
docs/archive/prompt-management/prompt-store.md for the decisions of record. Scope:
- Drizzle migration: llm_prompt + llm_task_run per prompt-store.md §1, PLUS indexes
  (user_id), (task, prompt_id), UNIQUE(group_id, attempt), (created_at); the partial
  unique index UNIQUE(task, variant) WHERE active; and a variant column defaulting
  'default' (E8 schema anticipation only — no variant UI).
- A PromptPlatform adapter interface with ONLY getActive(task) and writeTrace(run), and
  a FakePlatform implementation (mirror the existing CHAR_FAKE_INFERENCE test seam so it
  runs deterministically with zero spend). The platform SDK is imported in exactly ONE
  module.
- tasks.ts registry: the single LLM_TASKS const array + LlmTask type + llmTaskSchema
  (zod), validated at API, DB-readback, and boot boundaries. Seed 'enhance_description'
  from code, mirroring the char-catalog.ts seed + short-TTL updated_at cross-replica probe.
- getActivePrompt(task) resolver with the cache + updated_at probe; fail-loud when the
  store is unreachable or a task has no active row (never a silent stale/hardcoded prompt).
Tests: seed idempotency, activation-uniqueness constraint, task validation at all three
boundaries, resolver cache/fresh/fail-loud. Run test:route-guard if any route is added.
NOT in scope: any task execution, any billing/entitlement, any UI, any /admin page, any
real platform SDK — all later iterations. Do NOT build the expansions (E1-E8).
```

**Ships:** migration + adapter + registry + resolver, tested behind FakePlatform.
**Depends on:** nothing.

---

## Iteration 2 — Metered execution spine (still no UI)

**Goal:** one task actually runs end-to-end — fenced, budgeted, entitled, metered, logged
to the authoritative Postgres run log — all headless and testable.

```
/feature Build the task execution spine (iteration 2). FIRST read
docs/archive/prompt-management/prompt-management-requirements.md §0 and prompt-store.md. Scope,
for the enhance_description task only:
- Register enhance_description fully in the tasks.ts registry: its zod variables schema,
  output contract, failure policy (D7: user-facing artifact = fail loud), outcome mode.
- The executor: fence untrusted variables (fenceUntrusted, R14) + input-budget clamp
  (R18, reuse the prompt-composer clamp approach — clamp oversized user text, never drop)
  -> getActivePrompt -> provider call via meterCall with a distinct refId -> writeTrace
  (FakePlatform) -> append ONE llm_task_run row (Postgres is authoritative). Record model
  that actually answered; support the ordered fallback chain (R8), each tried once.
- Entitlement: canUseLlmTasks(user) = managed access (isManagedSource) AND wallet balance
  > 0. Server-side reject unentitled with 403 tier_restricted.
- D14 metered: wallet reserve/settle at the seam (reuse chat-billing); insufficient
  balance blocks the call with a distinct error the UI can turn into a top-up prompt.
- Rate limit (reuse chat-rate-limit, R12), idempotency (one in-flight generation per field
  per user; UNIQUE(group_id, attempt), R20), and a kill switch via env-flags (R23).
Tests (the R21 bar): cross-user isolation on llm_task_run; entitlement no-bypass (a BYOK
user calling the API directly gets 403); metered debit happens; insufficient-balance
blocks; idempotency (double-submit -> no duplicate metered row); budget clamp; kill switch
off -> feature 403 with zero provider calls. Use FakePlatform + fake-inference (zero spend).
Run test:route-guard on the new route(s).
NOT in scope: any UI/wand, the /admin page, outcome tracking from a UI, real platform SDK,
expansions. Just the headless, tested execution path for one task.
```

**Ships:** a fully-metered, tested task execution path (no user surface yet).
**Depends on:** Iteration 1.
**Status: SHIPPED (2026-07-17).** `src/lib/prompts/task-executor.ts` (`runTask` — the
one enforcement seam), `entitlement.ts` (`canUseLlmTasks`), `task-rate-limit.ts` (new
`llm_task` bucket), `POST /api/tasks/generate`. Registry entry for `enhance_description`
is now a full `TaskDef` (zod variables, output contract, `fail_loud` policy, `artifact`
outcome mode, output token cap). Kill switch `CHAR_LLM_TASKS`. Tests: `npm run
test:task-exec` (28/28, in CI). Run rows carry `outcome=null` until the wand UI (iter 3).

---

## Iteration 3 — The wand UI for `enhance_description` (first user-facing)

**Goal:** the magic-wand affordance + the Accept/Regenerate/Edit pattern that doubles as
the outcome instrumentation.

```
/feature Build the generation wand UI for enhance_description (iteration 3). FIRST read
prompt-management-requirements.md §0 (esp. U1-U5) and the "Design decisions" section of
prompt-management-build-plan.md. Scope:
- The magic-wand affordance on the character description field: build from the existing
  icon-button.tsx + the existing tooltip / useCoarsePointer convention (do NOT invent a
  new component). Consistent icon/placement (U1).
- The three-control result pattern (U2): trigger -> in-progress -> Accept / Regenerate /
  Edit. These controls ARE the outcome instrumentation: Accept -> outcome 'accepted';
  Regenerate -> prior row 'regenerated' + new attempt row; Edit-then-accept -> 'edited' +
  final_text (the kept text). Wire the group_id/attempt chain and the outcome PATCH to the
  authoritative llm_task_run row.
- States (the interaction-state matrix in this doc): in-progress = indeterminate spinner on
  the wand, field content preserved and non-editable (U5 non-destructive), cancelable.
  Error = sanitized (upstream-error.ts), with retry (U4). BYOK/unentitled = wand DISABLED +
  upgrade tooltip, tap/focus-safe on coarse pointers (U3). Zero wallet balance = wand stays
  ENABLED; clicking opens the U4 insufficient-balance state with a Top-up CTA (NOT an error,
  NOT disabled — distinct from the BYOK state).
Tests: outcome enum mapping (each control -> correct row update), non-destructive (a generated
result never overwrites field content until Accept), zero-balance -> top-up path, BYOK ->
disabled. A /browse pass including the error and zero-balance paths, not just success.
NOT in scope: other task features, the /admin page, streaming (E6), expansions.
```

**Ships:** users can generate + accept/regenerate/edit a character description.
**Depends on:** Iteration 2.
**Status: SHIPPED (2026-07-17).** `src/components/generate-wand.tsx` (the reusable
U1/U2 affordance — icon-button + coarse-pointer tooltip, Accept/Regenerate/Edit ⇒
outcome enum) wired into the Description field of `character-form.tsx`. Outcome
instrumentation: `recordTaskOutcome` (task-executor.ts, userId-scoped) + `PATCH
/api/tasks/generate` (Accept→accepted, Regenerate→regenerated + new attempt,
Edit→edited+final_text, dismiss→rejected); `GET /api/tasks/generate` is the
managed-vs-BYOK entitlement probe (U3). States verified end-to-end via /browse:
empty-draft disabled, $0→Top-up (enabled, not error), success (non-destructive —
field preserved until Accept), rate-limit error+Retry, BYOK disabled+upgrade
tooltip (tap-safe, zero calls). Tests: `npm run test:task-outcome` (15/15, in CI).

---

## Iteration 4 — `/admin/prompts` (edit / version / rollback)

**Goal:** the owner can edit the prompt live, version it, and roll back — no deploy.

```
/feature Build the /admin/prompts admin surface (iteration 4). FIRST read prompt-store.md
§5 and the "Design decisions" section of prompt-management-build-plan.md. Scope, all behind
withAdmin (admin + 2FA):
- List view, leading with the "which version is winning" scan: task name -> active version +
  acceptance-rate + last-edited.
- Detail view, in this hierarchy: active template + change note first -> version history +
  diff between any two versions -> per-version stats (run count, mean cost, acceptance) ->
  recent runs LAST (deepest, most privacy-sensitive raw user content, R15 minimal-visibility;
  log admin views of raw input/output).
- Edit: textarea for the template, the task's declared zod variables shown, a change note,
  "Save as new version" (append-only insert, never UPDATE) then a separate "Activate" step
  (draft can exist un-activated, D9b). Model + ordered fallback_models editable as dropdowns
  over the managed catalog (mirror the catalog Phase-2 / extractionModelId editor).
- Rollback: activate any historical version, via confirm-dialog.tsx.
- R16 audit trail: every activation AND rollback records who + when.
Mirror the existing char-catalog Phase-2 CRUD editor patterns. Tests: test:route-guard;
activation uniqueness enforced through the UI path; append-only (edit never mutates a prior
version); audit trail written on activate/rollback. /browse pass.
NOT in scope: the analytics charts (iteration 5), the test-run/playground (gated E3),
A/B (E2), per-user prompts, expansions.
```

**Ships:** live prompt editing + versioning + rollback for the owner.
**Depends on:** Iterations 1–2 (schema + at least one task).
**Status: SHIPPED (2026-07-17).** Migration 0018 adds the append-only
`llm_prompt_audit` table (`action ∈ activate | rollback | view_runs`) serving BOTH
R16 (activation/rollback: who + when) and R15 (logging admin reveals of raw run
content); `PROMPT_AUDIT_ACTIONS` is the single-sourced closed set in `tasks.ts`.
`src/lib/prompts/admin-prompts.ts` is the data + write layer (list/detail/runs
views + `saveDraftVersion` append-only, `activateVersion` advisory-locked flag-flip
+ audit + `reloadPrompts`, `recordRunsAccess`); it validates template placeholders ⊆
declared zod vars (R17, on save AND activate), model + fallback chain against the
managed catalog, and caps the chain at `MAX_FALLBACK_CHAIN = 3`. Routes: `POST
/api/admin/prompts/edit` (`saveVersion`/`activate`) and `POST /api/admin/prompts/runs`
(the logged raw-content reveal), both `withAdmin`. UI: `/admin/prompts` (server list —
task → active version + acceptance + last-edited) and `/admin/prompts/[task]` (server →
`prompt-detail-view.tsx` client: active template → editor → version history + line diff
(`line-diff.ts`, no dep) → per-version stats → recent runs LAST; rollback via
`confirm-dialog.tsx`). AdminTabs gains a "Prompts" entry. Tests: `npm run
test:prompt-admin` (25/25, in CI — append-only, save validation, activation
uniqueness, activate/rollback audit, R17 activation-time compat, R15 access log,
lineDiff) + `test:route-guard` (85, both routes guarded). Verified: unauthed
`/admin/prompts` → 307 `/login?next=…` (route-group gate); both API routes → 401
unauthenticated. NOT built: analytics charts (iter 5), R17 boot-time incompatible-
active detection, playground (E3).

---

## Iteration 5 — Lifecycle: cascade-delete, retention, analytics, product events

**Goal:** the compliance + measurement layer that makes v1 shippable on an 18+ platform.

```
/feature Build the prompt-management lifecycle + analytics layer (iteration 5). FIRST read
prompt-management-requirements.md §0 (R6, R15, R22, D10). Scope:
- Cascade-delete: llm_task_run rows delete with the user account (Postgres is the
  authoritative delete). Best-effort delete of the corresponding platform traces via the
  adapter, but the PG delete is what counts.
- Tiered retention (D10c): keep per-version aggregate stats forever; prune raw input/output
  older than the retention window. The prune must be batched/partition-friendly, NOT a
  single big DELETE on the hot table. Single-source the retention-days constant with a
  drift-guard test.
- Analytics section on /admin/analytics (reuse the dependency-free SQL + SVG pattern): per
  task, per prompt-version acceptance-rate (outcome distribution), mean cost, and latency
  (mean + p95 duration_ms, split by model), GROUP BY prompt_id.
- R22 behavioral funnel events through the existing analytics pipeline (allowlisted client
  events + server sink): wand shown -> clicked -> generation shown -> accepted/abandoned.
Tests: cascade-delete reaches the authoritative PG rows; retention prune batching; analytics
SQL correctness on seeded rows; the drift-guard for the retention constant.
NOT in scope: A/B (E2), eval-CI (E1), semantic search (E5), streaming (E6), quotas (E7).
```

**Ships:** compliant v1 with version-comparison analytics.
**Depends on:** Iterations 2–4.
**Status: SHIPPED (2026-07-17).** No migration (iteration-1 indexes already anticipated
this). Cascade-delete: `deleteUserTaskRuns` (authoritative PG `DELETE` + best-effort
`PromptPlatform.deleteTraces`, added to the adapter) wired into the account-delete hook
(`account-cleanup.ts`) — `llm_task_run` is the ONE exception to the retain-for-audit
posture (R15b). **Amended 2026-07-19 (sweep #11):** the derived-copy erasure is no
longer one best-effort call — it is queued in `pending_trace_erasure` (migration 0022)
before the first attempt and re-driven by the retention sweep (`drivePendingErasures`)
until an enumeration pass verifies the copy is empty; see the Phase 3 section of
`langfuse-integration-plan.md`. Tiered retention (D10c): `src/lib/prompts/run-lifecycle.ts` —
`RAW_BODY_RETENTION_DAYS = 30` (single-sourced, owner-set), `pruneRawTaskBodies` scrubs
raw bodies (input/output/final_text) past the window in bounded batches (partition-
friendly UPDATE, idempotent) while KEEPING aggregate columns forever; daily fleet-locked
sweep `startRetentionPruneLoop` (`CHAR_RETENTION_INTERVAL_MS`, mirrors the integrity
scan). Analytics: `src/lib/analytics/prompt-analytics.ts` (`promptVersionStats` — outcome
distribution + acceptance + mean cost + latency mean/p95 split by model, GROUP BY
prompt_id; `promptFunnel`) rendered on a new `/admin/analytics` **Prompts** tab (SVG/SQL
pattern reused). R22 funnel: five events (`prompt_wand_*`/`prompt_generation_*`, names
single-sourced in `prompt-funnel-events.ts`) allowlisted + fired from `generate-wand.tsx`
(metadata only, never content). Tests: `npm run test:prompt-lifecycle` (40/40, in CI —
cascade-delete reaches PG + platform, prune batching/idempotency/aggregate-survival,
retention-days drift guard, per-version analytics incl. p95-by-model, funnel).

---

## Iteration 6 — Swap `FakePlatform` → the real chosen platform

**Goal:** replace the fake with the real self-hosted platform once a candidate clears the
two hard gates (self-host + per-user trace cascade-delete). Small by design — one module.

```
/feature Swap FakePlatform for the chosen self-hosted platform (iteration 6). FIRST read
prompt-management-requirements.md §0 (residency + gates) and the parallel-track criteria in
prompt-management-build-plan.md. Prereq: a platform that PASSES both hard gates
(self-hostable; per-user trace cascade-delete) has been selected. Scope:
- Implement the PromptPlatform interface (getActive/writeTrace) against the real SDK, in the
  single adapter module. Wire its config through the deploy pipeline (.env.production.example,
  npm run check:env, deployment §0 runbook, backup/restore for its datastore, R23).
- Keep Postgres llm_task_run authoritative; the platform trace is the derived view. Verify
  the residency posture: full-fidelity traces stored inside self-hosted infra only.
- A residency/cascade-delete integration test: deleting a user removes their PG rows
  (authoritative) and best-effort clears platform traces.
Tests: the swap changes ONLY the adapter module (grep-verify the SDK isn't imported
elsewhere); existing iteration 1-5 tests still pass against the real adapter; deletion test.
NOT in scope: the expansions — those come later, per their triggers.
```

**Ships:** the real platform, live. **Depends on:** the parallel platform-selection track.
**Status: SHIPPED (2026-07-18).** D1 = **Langfuse, self-hosted** (v3.221.1). The
`LangfusePlatform` adapter (REST via `fetch`, no SDK) lives beside `FakePlatform` in the
ONE module `src/lib/prompts/platform.ts`, selected by `CHAR_PROMPT_PLATFORM`
(`fake` default | `langfuse`); `getActive` still reads Postgres (prompts never moved),
only `writeTrace`/`deleteTraces`/`pruneTracesOlderThan` cross the network — all
best-effort, timeout- + wall-clock-bounded, never throwing into a task or account delete.
Postgres `llm_task_run` stays authoritative; Langfuse is the derived, rebuildable copy.
Deploy pipeline wired: `.env.production.example`, `check:env` no-egress guard (rejects
`*.langfuse.com` + missing/`NEXT_PUBLIC_` keys + weak overlay secrets), a SEPARATE
`-p char-langfuse` compose project (six pinned services), 3-store encrypted backup,
`deployment.md` §0/§8/§10. Verified end-to-end against a REAL local Langfuse
(`CHAR_PROMPT_PLATFORM=langfuse` + `CHAR_FAKE_INFERENCE`, zero spend): `test:langfuse`
(29/29 — SDK-isolation grep, secret redaction, selector, kill switch, `check:env`
guards, live write+delete), `test:langfuse:e2e` (12/12 — a genuine executor run mirrors
with real userId/prompt/cost/latency), `test:langfuse:retention` (14/14 — cascade-delete
reaches PG **and** Langfuse, retention prunes on the single-sourced `RAW_BODY_RETENTION_DAYS`
window, and the **#8834** gate confirms per-user delete erases the MinIO blob, not just the
ClickHouse row). Every iteration-1..5 suite passes IDENTICALLY under both `fake` and
`langfuse` (27/28/19/26/40). `test:route-guard` 85/0, `tsc`/`lint` clean. **v1 build
complete.** Future expansions E1–E8 remain trigger-gated.

---

## After v1 — the repeatable "add a task" unit

Every new task feature (generate greeting, suggest tags, generate persona, etc.) is **one
registry entry + one seeded template + its UI**, not a re-build. Template prompt:

```
/feature Add the <TASK_NAME> task to the prompt-management system. FIRST read
prompt-management-requirements.md §0 and §1 (the task catalog). Scope: add <TASK_NAME> to
the LLM_TASKS registry with its zod variables + output contract + failure policy + outcome
mode; seed its default template from code; add the wand affordance (U1/U2 pattern, reuse the
iteration-3 components) on its field(s). Reuse the entire existing spine (executor,
entitlement, billing, rate-limit, run log) unchanged. Tests: the task-specific variable
validation + outcome mapping; the spine is already covered. NOT in scope: changing the spine,
the expansions.
```

**Do NOT anchor a first task on:** `impersonate` (heavy R18 budget + V9 transcript privacy),
`avatar_prompt` (blocked on the R13 image-moderation gate — see
`roadmap/image-storage-and-moderation.md`), or the responder-picker (R19 latency + D7
deterministic fallback). Those come after the spine is proven on the simple tasks.

---

## Expansions — later, trigger-gated (each its own `/feature` when its trigger fires)

| # | Expansion | Trigger to unlock |
|---|-----------|-------------------|
| E1 | Eval-gated activation | prompt count > a handful AND a judge-refusal story for 18+ content exists (T8) |
| E2 | A/B experimentation | task-feature traffic crosses a stated significance floor |
| E3 | Prompt playground / test-run | any time after Iteration 4 (executor seam exists) |
| E4 | Unified all-call observability | explicit memory-tier opt-in decision |
| E5 | Semantic run search + clustering | run corpus outgrows SQL/grep |
| E6 | Streaming task output | when a long task (sample dialogues) ships |
| E7 | Quotas-as-monetization | if/when a free tier is wanted (base is already metered) |
| E8 | Multi-variant templates (UI) | schema is anticipated in Iteration 1; build the UI when a real variant need appears |

---

## Design decisions (pinned — referenced by iterations 3 & 4)

**Reuse (no new primitives):** wand = `icon-button.tsx` + existing tooltip/`useCoarsePointer`;
Accept/Regenerate/Edit = `button.tsx` variants; version status = `status-badge.tsx`;
destructive rollback = `confirm-dialog.tsx`.

**Zero-balance wand (from D14=metered):** managed user with $0 balance sees the wand
**ENABLED**; clicking surfaces the U4 insufficient-balance state with a **Top-up** CTA (a
recoverable state, not an error). Visually **distinct** from the BYOK-unentitled state
(U3: wand DISABLED + upgrade tooltip). Different problems, different CTAs, never conflated.

**Interaction-state matrix (per surface):**
```
SURFACE          | LOADING       | EMPTY               | ERROR                 | SUCCESS/OTHER
-----------------|---------------|---------------------|-----------------------|-------------------------
Wand generation  | spinner ON    | n/a (field content  | sanitized error+retry | Accept/Regen/Edit shown;
                 | wand; field   | preserved, U5)      | (upstream-error.ts)   | $0 balance -> U4 top-up
                 | non-editable  |                     |                       |
/admin list      | skeleton row  | "No task prompts     | load error (surface,  | task + active ver +
                 |               | seeded yet"         | never fake "0")       | acceptance% + edited
/admin recent-   | skeleton      | "No runs yet"       | load error banner     | attempt chain +
 runs            |               | (warmth + context)  |                       | input/output/outcome
```

**`/admin/prompts` information hierarchy:** list leads with task -> active version +
acceptance-rate + last-edited (the "which version is winning" scan). Detail order: active
template + change note -> version history/diff -> per-version stats -> recent runs LAST
(deepest + most privacy-sensitive).

**Wand in-progress (v1):** indeterminate spinner on the wand, field content preserved and
non-editable (U5), cancelable. Token-streaming is expansion E6, not v1.
