# Prompt observability & versioning — build vs. Langfuse

> **ARCHIVED 2026-08-22 — the headline decision here was REVERSED.** Langfuse
> WAS adopted (self-hosted, `LangfusePlatform` in `src/lib/prompts/platform.ts`,
> `docker-compose.langfuse.yml`), and prompts are DB rows edited at
> `/admin/prompts`, not code constants. Everything in the "planned build"
> section shipped, via the later prompt-management program. Current truth:
> `docs/architecture/prompts.md`.

Status: **decision made, build pending** (2026-07-16). Decision: **do not adopt
Langfuse**; extend the existing Postgres telemetry with a per-run log table when
the first prompt-enhancement feature ships.

## Context

A family of small LLM "task" features is planned — enhance a user's character
description, generate an avatar prompt from a description, and more of the same
shape. Each is one inference call with an internal prompt we iterate on. That
raised the question: adopt Langfuse for prompt versioning, tracing, and
performance tracking, or extend what's here?

## Decision

Stay on the existing seams. The needs decompose into things the codebase
already has or can add as one table + one admin chart:

| Need | Langfuse answer | Char answer |
| --- | --- | --- |
| Prompt versioning | Prompt text in their DB, integer bump, fetch-by-label | Prompts are **code** in `src/lib/prompts/` (composer logic, token clamps, roster selection — not swappable templates); a `version` constant next to each prompt; git history as audit trail |
| Per-call cost/model/tokens | Traces + dashboards | `usage_event` + metering (`meterCall`, distinct `refId` per task) + `/admin/analytics` — already built |
| See real input→output pairs per task | Trace bodies | **Missing — the one gap.** Add `llm_task_run` (below) |
| User feedback on result quality | Score API attached to traces | Feedback capture is our UI either way; a `score` column on `llm_task_run` |
| Compare prompt versions | Dashboard | `GROUP BY prompt_version` + one SVG chart on the existing dependency-free `/admin/analytics` pattern |
| Failure observability | Trace errors | `report-error.ts` → GlitchTip + extraction-breaker telemetry — already built |

### Why not Langfuse

1. **Infra weight.** Self-hosted Langfuse v3 requires Postgres + ClickHouse +
   Redis + S3-compatible blob storage + a separate async worker — 4 stateful
   services and 2 app containers next to our current 1 Postgres + 1 app.
   ClickHouse exists because trace analytics is OLAP at millions-of-traces
   scale; our volume is ~1 call per chat turn, which Postgres handles.
2. **Privacy surface.** Traces capture full prompt/completion bodies — user
   chat content in a second datastore with its own retention, access, and
   backup story. On a strict-isolation 18+ platform that is a liability, not a
   feature. Langfuse Cloud (content leaves our infra) is a non-starter.
3. **The value is already built.** A large share of what Langfuse sells —
   per-call cost, model attribution, failure classification, admin charts —
   this codebase built by hand (`usage_event`, metering, analytics dashboard,
   `report-error.ts`).
4. **It doesn't measure performance.** Langfuse stores scores *you* compute
   and charts them. The honest quality signals for these tasks are product
   events (kept / regenerated / heavily edited) which we must emit from our own
   UI in either world.
5. **Prompt "versioning" mismatch.** Our prompts are entangled with composer
   logic; they can't live in a template store without flattening real code into
   strings. UI prompt editing only pays off when a non-engineer edits prompts
   or runtime swaps must skip a deploy — neither applies (solo engineer,
   prompts-as-code).

### Where Langfuse genuinely earns its keep (for calibration)

Mixed-role teams (PM edits prompts in a UI, no deploy); deep multi-step
agent pipelines needing nested trace debugging; systematic eval regression
(curated datasets + LLM-as-judge re-run on every prompt change); teams with
zero existing cost/latency observability; compliance-grade audit trails.
None currently describes Char.

## Planned build (when the first task feature ships)

Build the logging seam **with** the first prompt-enhancement feature — they
share the write path.

1. **Table** (Drizzle migration):

   ```
   llm_task_run(
     id, user_id, task, prompt_version,
     input, output, model,
     score,          -- nullable; user feedback (kept/regenerated/rating)
     created_at
   )
   ```

   - Scoped by `user_id` like every user-data table (isolation rule 6).
   - Retention: prune after ~30 days (it exists for prompt iteration, not as a
     product record).
2. **Write at the inference seam** — each task goes through the existing
   provider layer with its own `task` label and `refId` (the memory extractor's
   `meterCall` pattern), and appends one `llm_task_run` row.
3. **Version constants** — a `version` string next to each task prompt in
   `src/lib/prompts/`; bump on edit.
4. **Feedback** — implicit (kept vs. regenerated vs. edited) and/or explicit
   👍/👎 in the feature UI, written to `score`.
5. **Admin view** — recent runs per task + a per-`prompt_version` score/acceptance
   chart on `/admin/analytics` (existing SQL + SVG pattern).

Rule of thumb going forward: **if a new need is "another column or another
chart," it's our Postgres. Langfuse earns its infra only when the need is a
workflow we'd otherwise build as a product** — annotation queues with multiple
reviewers, versioned eval datasets re-run automatically on prompt edits,
side-by-side playground diffing.

## Revisit triggers

Re-open this decision if any of these become real:

- Curated eval datasets with LLM-as-judge scoring re-run on every prompt change,
  across dozens of prompts (the harness cost starts beating the infra cost).
- A non-engineer needs to edit prompts without a deploy.
- Multi-step agentic pipelines whose failures can't be diagnosed from
  `usage_event` + GlitchTip.

## Related

- `docs/architecture/prompts.md` — where prompts live (`src/lib/prompts/` seam)
- `docs/features/analytics-dashboard.md` — the `/admin/analytics` SQL+SVG pattern
- `docs/operations/memory-cost-and-combined-pass.md` — the metering/`refId`
  pattern the task seam reuses
