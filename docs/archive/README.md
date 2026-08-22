# Archive — completed & historical docs

> ⚠️ **Nothing in this folder describes the current system.** These are finished
> plans, executed migrations, realized design docs, and point-in-time records, kept
> for engineering history. For how char works **today**, read `docs/architecture/`,
> `docs/operations/`, `docs/features/`, and `docs/product/`. For what's **planned**,
> read `docs/roadmap/`.

## code-quality/ — the code-quality refactor program (done)
The audit → plan → wave/priority series that decomposed the god-files and adopted
the route auth/validation helpers. **Waves 0–6 and Priorities 1–4 are complete and merged** (Wave 6 verified
2026-08-22; its Playwright residue is tracked in `../BACKLOG.md`).
- `audit.md`, `assessment.md` — the original diagnoses
- `improvement-plan.md` — the parent refactor playbook (hosts the Wave 6 detail)
- `code-fragility-audit.md` — the 2026-07-05 eight-track fragility investigation (superseded as a live checklist by `../../reviews/quality-assessment-2026-07-13.md`)
- `eslint-react-hooks-sweep.md` — the React 19 react-hooks sweep (36→0)
- `wave-1.md` … `wave-6.md` — per-wave execution plans (wave-6: test harness + eslint→0 + cast migrations, archived 2026-08-22)
- `priority-2-withuser-readjsonbody.md`, `priority-3-stream-pump-extraction.md` — executed pre-wave hardening
- `priority-4-wallet-reconciliation-and-zod.md` — wallet-settle reconciliation + zod tightening (shipped, verified 2026-08-22)

## data-migrations/ — executed storage migrations (done)
How the current Postgres-backed storage layer was built. The *outcome* is documented
as current truth in `../architecture/data-storage.md`; these are the migration plans.
- `drizzle-migration.md` — adopting Drizzle/drizzle-kit (executed 2026-06-23)
- `storage-normalization.md` — JSONB doc-stores → relational tables (executed 2026-06-23)

## sillytavern-decoupling/ — removing SillyTavern (done)
**SillyTavern is no longer a dependency or runtime component.** These record how it
was removed and why. Remaining *behavioral* parity gaps are tracked forward in
`../roadmap/sillytavern-parity/`.
- `decoupling-complete.md` — completion record
- `st-decoupling-and-character-storage.md` — the master decoupling/storage plan
- `decouple-phase-0-baseline.md` — pre-decoupling baseline + per-phase log
- `st-divergence.md` — historical prompt-composition comparison vs. the old vendored `st/` tree (which no longer exists)

## memory/ — the dynamic-memory design & build record (shipped)
The design and implementation-time docs for the per-chat self-writing memory tier.
**The tier shipped;** current truth is `../architecture/memory.md` (canonical) and
`../architecture/memory-pipeline.md`. Kept for the design rationale.
- `memory-and-dynamic-characters.md` — the original design direction
- `memory-extraction-improvements.md` — the concern-by-concern decision doc (all resolved)
- `memory-extraction-implementation-prompts.md` — the per-batch build prompts (all done)
- `memory-extraction-validation.md` — the batch 0–5 validation/test report
- `combined-memory-pass-summary-loss-prompt.md` — the combined-pass summary-ownership bug brief (fixed)

## prompt-management/ — the runtime-editable task-prompt program (shipped)
The requirements → design → build-plan series for the managed prompt store
(`llm_prompt`/`llm_task_run`, `runTask`, `/admin/prompts`, the wand UI, Langfuse
traces). **All 6 iterations shipped; verified against the code 2026-08-22.**
Current truth: `../architecture/prompts.md`; open residue (R17 boot check,
uncatalogued tasks, E1–E8): `../BACKLOG.md`.
- `prompt-observability.md` — the earlier "no Langfuse" decision (REVERSED — see its banner)
- `prompt-management-requirements.md` — requirements + decision register D1–D17 (all implemented)
- `prompt-store.md` — the design of record (fully built)
- `prompt-management-build-plan.md` — the 6-iteration build plan (all done)
- `langfuse-integration-plan.md` — iteration 6: self-hosted Langfuse adoption (shipped 2026-07-18)

## feature-plans/ — realized designs & implementation-time artifacts
Plans, plan-mode prompts, and review logs for features that have since shipped. Their
current-truth docs live in `../features/` / `../architecture/`.
- `homepage-discovery-ux.md` — the Discover/homepage redesign proposal (built: `src/components/discover/*`)
- `dependency-upgrades-phase-1.md` — the phase-1 major bumps (React/Next/zod/Stripe/AI SDK, all landed)
- `chat-import-export-implementation-prompt.md` — the build prompt for chat import/export (shipped)
- `character-editing-code-review.md` — a one-off diff-review log for the character-editing PR
- `discord-growth-prompts.md` — the plan-mode PR prompts used to build the Discord funnel
- `recall-benchmark.md` — the memory recall-benchmark writeup (harness since removed)
- `creator-avatar-prompts.md` — the two build prompts for creator avatar generation + the admin Images tab (both executed)

## standalone records
- `rebranding-loob-to-char.md` — the loob → char rename (executed 2026-06-22)
- `rebrand-char-completion-plan.md` — the follow-on brand-polish plan (Phase 1 executed)
- `char-links.md` — a raw, unmaintained list of character source URLs (no longer referenced)
