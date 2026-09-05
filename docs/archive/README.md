# Archive — completed & historical docs

> ⚠️ **Nothing in this folder describes the current system.** These are finished
> plans, executed migrations, dated audits and benchmarks, realized design docs,
> and point-in-time records, kept for engineering history. **They are preserved
> verbatim — their stale statements are the point, not a bug.** For how char works
> **today**, read `docs/architecture/`, `docs/operations/`, `docs/features/`, and
> `docs/product/`. For what's **planned**, read `docs/roadmap/`.
>
> The only edits ever made here are *path* repairs when a referenced doc moves —
> never a change to a claim.

## audits/ — dated point-in-time audits
- `db-design-audit-2026-07-21.md` — schema + query/ORM antipattern sweep across all 23 app tables and the ~39 modules importing the `db` client (2026-07-21)
- `ponytail-audit.md` — whole-`src` over-engineering & duplication scan (435 files); verdict "disciplined codebase", findings were duplication and dead residue
- `billing-audit-2026-08-05.md` — deep payment-system audit, execution-verified against real Postgres and live Stripe test-mode events (2026-08-05)
- `prod-server-audit-2026-08-06.md` — the first direct inspection of the prod host: what actually runs, the 871-commit/97-migration drift, the swap-don't-upgrade decision (2026-08-06)

## benchmarks/ — one-off measurements, not maintained pipelines
- `creator-build-benchmark-2026-08-18.md` — the creator-pipeline baseline: per-stage latency/cost/reliability of aion-2.0 vs GLM-5.2 with real spend, plus the blueprint→parallel prototype runs. The **living** re-run procedure is `../../operations/creator-consistency-benchmark-runbook.md`
- `glm-5.2-provider-benchmark.md` — a survey of every OpenRouter host serving `z-ai/glm-5.2` (price, discount volatility, uptime, latency); price and latency turned out uncorrelated (2026-08-14)
- `deepseek-v4-pro-provider-survey-2026-09-05.md` — the same survey for the DEFAULT chat model: the `deepseek` pin was dead (account guardrail, 404 on every key), Alibaba served 100% and was the slowest host; the fastest hosts leaked prompt boilerplate when they skipped reasoning; re-pinned to parasail/fp8 → baseten/fp4 on a price/latency/quality gate and repriced to house rule (2026-09-05)

## cicd/ — the staging + CI/CD bring-up (done)
- `cicd-devops-proposal.md` — the confirmed CI/CD design (requirements R1–R13 → mechanisms), implemented 2026-07-26. Still cited by `deploy-staging.yml` and `docker-compose.prod.yml` for the §13.4 runner-isolation invariant and the §4 one-compose-file rule
- `staging-and-cicd-bringup.md` — the one-time ordered runbook that stood up `staging.char.chat` and the pipeline from nothing. Superseded for *future* environments by the living `../../operations/environment-replay-book.md`
- `cicd-bringup-retro.md` — the retro on executing it: why "one day" took three, the five recurring failure shapes behind the 32 traps, the ranked automation candidates

## code-quality/ — the code-quality refactor program (done)
The audit → plan → wave/priority series that decomposed the god-files and adopted
the route auth/validation helpers. **Waves 0–6 and Priorities 1–4 are complete and
merged** (Wave 6 verified 2026-08-22).
- `audit.md`, `assessment.md` — the original diagnoses
- `improvement-plan.md` — the parent refactor playbook (hosts the Wave 6 detail)
- `code-fragility-audit.md` — the 2026-07-05 eight-track fragility investigation. **Still the canonical reference for the numbered fragility items** cited from `eslint.config.mjs` and a dozen `src/` comments
- `design-magic-numbers-audit.md` — the arbitrary-value audit whose prompt-1 artifact became the living `../../architecture/design-token-mapping.md`
- `eslint-react-hooks-sweep.md` — the React 19 react-hooks sweep (36→0)
- `wave-1.md` … `wave-6.md` — per-wave execution plans
- `priority-2-withuser-readjsonbody.md`, `priority-3-stream-pump-extraction.md` — executed pre-wave hardening
- `priority-4-wallet-reconciliation-and-zod.md` — wallet-settle reconciliation + zod tightening (shipped)

## community/ — the community layer program (shipped, slices 0–8)
The build ledger and one-shot prompts for the community program, complete
2026-07-25 → 2026-07-28. **The living contract graduated to
`../architecture/community.md`; per-feature truth lives in `../features/`.**
- `plan.md` — the slice ledger: build order, per-slice scope, what landed when, the standing checklist
- `feature-prompts.md` — the copy-pastable `/feature` prompts, one per stage (all executed)
- `image-generator.md` — the slice-2 image-generator build spec (2a/2b/2c all shipped; current truth is `../features/image-studio.md`)

## data-migrations/ — executed storage migrations (done)
How the current Postgres-backed storage layer was built. The *outcome* is current
truth in `../architecture/data-storage.md`; these are the migration plans.
- `drizzle-migration.md` — adopting Drizzle/drizzle-kit (executed 2026-06-23)
- `storage-normalization.md` — JSONB doc-stores → relational tables (executed 2026-06-23)

## design/ — the design program (briefs, prompts, and the rollout log)
- `design-brief-community.md` — the designer-facing brief for the community layer (epics A–J); the design truth the shipped community surfaces were built from
- `design-prompts-community.md` — the eight wireframe-pass prompts for that brief (all DONE; outputs live in the Claude Design project)
- `agent-prompt-hifi-rollout.md` — the coding-agent brief for implementing `design_handoff_hifi/` (written pre-rebrand, hence "loob")
- `design-implementation-prompts.md` — that rollout split into 11 self-contained session prompts, one PR each
- `design-implementation-log.md` — the 5,508-line per-step rollout log: what landed, what deviates and why. Still cited from `src/components/app-nav.tsx` for the 2026-08-24 rail/overlay and sidebar-ordering decisions

## feature-plans/ — realized designs & implementation-time artifacts
Plans, plan-mode prompts, and review logs for features that have since shipped.
Their current-truth docs live in `../features/` / `../architecture/`.
- `homepage-discovery-ux.md` — the Discover/homepage redesign proposal (built)
- `dependency-upgrades-phase-1.md` — the phase-1 major bumps (React/Next/zod/Stripe/AI SDK, all landed)
- `chat-import-export-implementation-prompt.md` — the build prompt for chat import/export (shipped)
- `character-editing-code-review.md` — a one-off diff-review log for the character-editing PR
- `discord-growth-prompts.md` — the plan-mode PR prompts used to build the Discord funnel
- `recall-benchmark.md` — the memory recall-benchmark writeup (harness since removed)
- `creator-avatar-prompts.md` — the two build prompts for creator avatar generation + the admin Images tab (both executed)

## margin/ — the margin-integrity program (shipped, then simplified)
Shipped 2026-08-16, then cut back by owner decision 2026-08-17 (the auto-breaker,
daily catalog sweep, price history and trailing-median baseline were all removed).
**What still runs, and what's left to do, is the living
`../../operations/margin-integrity-remaining-work.md`.**
- `margin-integrity-plan.md` — the original plan: guard on realized ledger margin instead of a published price (items P0–P8 + R1–R8 + N1–N10)
- `margin-plan-review.md` — the adversarial read of that plan against the billing code: two verified defects and four structural gaps (2026-08-15)
- `margin-implementation-prompts.md` — the six per-session build prompts for it (all executed)

## memory/ — the dynamic-memory design & build record (shipped)
**The tier shipped;** current truth is `../architecture/memory.md` (canonical) and
`../architecture/memory-pipeline.md`. Kept for the design rationale.
- `memory-and-dynamic-characters.md` — the original design direction
- `memory-extraction-improvements.md` — the concern-by-concern decision doc (all resolved). Still cited from `scripts/memory-tests.ts` and the settings UI
- `memory-extraction-implementation-prompts.md` — the per-batch build prompts (all done)
- `memory-extraction-validation.md` — the batch 0–5 validation/test report
- `combined-memory-pass-summary-loss-prompt.md` — the combined-pass summary-ownership bug brief (fixed)

## program-records/ — one-sitting program records & executed agent prompts
- `task-model-route-program.md` — the 2026-08-16/17 task→model→route program: the design decisions (price attaches to the pick, disclosure to the serve, judgment never BYOK), what shipped per phase, the bugs found, the live-fire verification. The living architecture is `../../architecture/prompts.md` §Task→model bindings
- `agent-prompt-pricing-providers.md` — the self-contained agent brief for the pricing/naming/providers/fallbacks pass
- `admin-billing-parity.md` — the task prompt that brought `/admin/billing` to parity with the user billing dashboard (executed; the surface exists at `src/app/(app)/admin/billing/`)

## prompt-management/ — the runtime-editable task-prompt program (shipped)
The requirements → design → build-plan series for the managed prompt store
(`llm_prompt`/`llm_task_run`, `runTask`, `/admin/prompts`, the wand UI, Langfuse
traces). **All 6 iterations shipped.** Current truth: `../architecture/prompts.md`.
- `prompt-observability.md` — the earlier "no Langfuse" decision (REVERSED — see its banner)
- `prompt-management-requirements.md` — requirements + decision register D1–D17 (all implemented)
- `prompt-store.md` — the design of record (fully built); still cited from `src/db/schema/prompts.ts`
- `prompt-management-build-plan.md` — the 6-iteration build plan (all done)
- `langfuse-integration-plan.md` — iteration 6: self-hosted Langfuse adoption (shipped 2026-07-18); still cited from the Langfuse test suites

## reviews/ — dated point-in-time snapshots
Findings are as of their date and were **not** re-verified during archiving.
- `code-quality-audit-2026-08-13.md` — static scan of `src/` (767 files) against the Vercel React/composition and Stripe rule sets; cited from `scripts/stripe-idempotency-guard.mjs`
- `fragility-sweep-2026-07-19.md` — the post-audit fragility sweep (prompt stack, Langfuse, discover, analytics): 20 findings; cited from `scripts/provider-signal-guard.mjs`
- `fragility-fix-prompts-2026-07-19.md` — a ready-to-paste agent prompt per fix batch (A–G) for that sweep
- `open-gaps-2026-07-19.md` — what was still outstanding after the sweep, mostly product decisions; cited three times from `src/lib/auth/account-erasure.ts`
- `quality-assessment-2026-07-13.md` — the code-quality audit: measured size/churn/growth, which god-component claims held up, §11 a ready-to-paste prompt per issue
- `project-state-2026-07-15.md`, `project-state-2026-07-18.md` — state-of-the-project snapshots
- `manual-testing-observations.md` — the running log from owner-driven manual testing (started 2026-07-29)

## sillytavern-decoupling/ — removing SillyTavern (done)
**SillyTavern is no longer a dependency or runtime component.** These record how it
was removed and why. Remaining *behavioral* parity gaps are tracked forward in
`../roadmap/sillytavern-parity/`.
- `decoupling-complete.md` — the completion record
- `st-decoupling-and-character-storage.md` — the master decoupling/storage plan
- `decouple-phase-0-baseline.md` — the pre-decoupling baseline + per-phase log
- `st-divergence.md` — the historical prompt-composition comparison vs. the old vendored `st/` tree

## studio/ — the image Studio program (shipped)
- `feature-prompts.md` — the copy-pastable `/feature` prompts for slices 2–5 (all shipped). The living architecture graduated to `../architecture/studio.md`

## url-redesign/ — the 2026-08-21 URL cutovers (shipped)
- `url-redesign-prompt.md` — the one-shot task prompt that produced the browser-URL scheme. The resulting schemes are living docs (`../architecture/ui-url-inventory.md`, `../architecture/url-inventory.md`); the open remainder is `../architecture/url-redesign-backlog.md`

## standalone records
- `rebranding-loob-to-char.md` — the loob → char rename (executed 2026-06-22)
- `rebrand-char-completion-plan.md` — the follow-on brand-polish plan (Phase 1 executed)
- `character-card-audit-prompt.md` — a reusable prompt for auditing an imported character card
- `char-links.md` — a raw, unmaintained list of character source URLs (no longer referenced)
