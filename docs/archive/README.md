# Archive — completed & historical docs

> ⚠️ **Nothing in this folder describes the current system.** These are finished
> plans, executed migrations, and point-in-time records, kept for engineering
> history. For how char works **today**, read `docs/architecture/`,
> `docs/operations/`, and `docs/features/`. For what's **planned**, read
> `docs/roadmap/`.

## code-quality/ — the code-quality refactor program (done)
The audit → plan → wave/priority series that decomposed the god-files and adopted
the route auth/validation helpers. **Waves 0–4 and Priorities 1–3 are complete and
merged.** A few polish items (Wave 5 FE-11 / FE-10b) and the never-started Wave 6
remain — those, plus the still-open wallet reconciliation work, live in
`docs/roadmap/` (see `wallet-reconciliation-and-zod.md`), not here.
- `audit.md`, `assessment.md` — the original diagnoses
- `improvement-plan.md` — the parent refactor playbook
- `eslint-react-hooks-sweep.md` — the React 19 react-hooks sweep (36→0)
- `wave-1.md` … `wave-5.md` — per-wave execution plans
- `priority-2-withuser-readjsonbody.md`, `priority-3-stream-pump-extraction.md` — executed pre-wave hardening

## data-migrations/ — executed storage migrations (done)
How the current Postgres-backed storage layer was built. The *outcome* is documented
as current truth in `docs/architecture/data-storage.md`; these are the migration plans.
- `drizzle-migration.md` — adopting Drizzle/drizzle-kit (executed 2026-06-23)
- `storage-normalization.md` — JSONB doc-stores → relational tables (executed 2026-06-23)

## sillytavern-decoupling/ — removing SillyTavern (done)
**SillyTavern is no longer a dependency or runtime component.** These record how it
was removed and why. Remaining *behavioral* parity gaps are tracked forward in
`docs/roadmap/sillytavern-parity/`.
- `decoupling-complete.md` — completion record
- `st-decoupling-and-character-storage.md` — the master decoupling/storage plan
- `decouple-phase-0-baseline.md` — pre-decoupling baseline + per-phase log

## standalone records
- `rebranding-loob-to-char.md` — the loob → char rename (executed 2026-06-22)
- `char-links.md` — a raw, unmaintained list of character source URLs (no longer referenced)
