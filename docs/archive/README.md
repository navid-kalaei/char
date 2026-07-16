# Archive — completed & historical docs

> ⚠️ **Nothing in this folder describes the current system.** These are finished
> plans, executed migrations, realized design docs, and point-in-time records, kept
> for engineering history. For how char works **today**, read `docs/architecture/`,
> `docs/operations/`, `docs/features/`, and `docs/product/`. For what's **planned**,
> read `docs/roadmap/`.

## code-quality/ — the code-quality refactor program (done)
The audit → plan → wave/priority series that decomposed the god-files and adopted
the route auth/validation helpers. **Waves 0–5 and Priorities 1–3 are complete and
merged.** The never-started **Wave 6** (test harness, eslint→0, ~26 cast migrations)
plus a few deferred polish items are tracked FORWARD in
[`../roadmap/engineering/code-quality-wave-6.md`](../roadmap/engineering/code-quality-wave-6.md) — the plans
here are the detail those roadmap items point back to. The separately-tracked
wallet-settle work lives in `../roadmap/engineering/wallet-reconciliation-and-zod.md`.
- `audit.md`, `assessment.md` — the original diagnoses
- `improvement-plan.md` — the parent refactor playbook (hosts the Wave 6 detail)
- `code-fragility-audit.md` — the 2026-07-05 eight-track fragility investigation (superseded as a live checklist by `../../reviews/quality-assessment-2026-07-13.md`)
- `eslint-react-hooks-sweep.md` — the React 19 react-hooks sweep (36→0)
- `wave-1.md` … `wave-5.md` — per-wave execution plans
- `priority-2-withuser-readjsonbody.md`, `priority-3-stream-pump-extraction.md` — executed pre-wave hardening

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

## feature-plans/ — realized designs & implementation-time artifacts
Plans, plan-mode prompts, and review logs for features that have since shipped. Their
current-truth docs live in `../features/` / `../architecture/`.
- `homepage-discovery-ux.md` — the Discover/homepage redesign proposal (built: `src/components/discover/*`)
- `dependency-upgrades-phase-1.md` — the phase-1 major bumps (React/Next/zod/Stripe/AI SDK, all landed)
- `chat-import-export-implementation-prompt.md` — the build prompt for chat import/export (shipped)
- `character-editing-code-review.md` — a one-off diff-review log for the character-editing PR
- `discord-growth-prompts.md` — the plan-mode PR prompts used to build the Discord funnel
- `recall-benchmark.md` — the memory recall-benchmark writeup (harness since removed)

## standalone records
- `rebranding-loob-to-char.md` — the loob → char rename (executed 2026-06-22)
- `rebrand-char-completion-plan.md` — the follow-on brand-polish plan (Phase 1 executed)
- `char-links.md` — a raw, unmaintained list of character source URLs (no longer referenced)
