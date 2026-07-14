# Documentation

Long-form docs for **char**, organized so it's obvious what is **current truth**
vs. **planned** vs. **finished history**.

- **Building or operating the live system?** Read `operations/` + `architecture/`.
- **Want to know how a shipped feature works?** Read `features/`.
- **Planning what's next?** Read `roadmap/`.
- **`archive/` is completed/historical** — kept for the record, **not** a description
  of the current system. Don't treat it as current truth.

New here? Start with [`operations/deployment.md`](operations/deployment.md) to ship,
or [`roadmap/roadmap.md`](roadmap/roadmap.md) for what's next.

**Building a feature? Read [`feature-playbook.md`](feature-playbook.md) first** — the
definition of done (which skills to read, the auth/React/shadcn conventions, the
test + security + docs bar). It's also summarized in the repo-root `CLAUDE.md` and
auto-triggered by the `/feature` Claude Code skill.

---

## Point-in-time reviews *(dated snapshots, not standing truth)*
- [QUALITY-ASSESSMENT.md](QUALITY-ASSESSMENT.md) — **2026-07-13** code-quality audit:
  measured size/churn/growth, the god-component claims that did and did not hold up, a
  prioritized ~6 day remediation list, and **§11: a ready-to-paste agent prompt per
  issue** (each tagged paste-directly / `/feature`). Headline: the codebase is
  disciplined (0 `any`, 49 test suites), but the two newest subsystems are accreting fast,
  and a 371-line file duplicates the platform's margin formula four times — one copy has
  already diverged. **Three items are recommendations *against* work** — including one a
  third verification pass refuted outright (the card-schema `name` asymmetry is deliberate
  and pinned by a test; "fixing" it breaks the test). Findings are as of that date —
  verify before acting on any single item.

---

## operations/ — running the service in production *(current truth)*
- [deployment.md](operations/deployment.md) — authoritative deploy guide; **§0 is an AI-agent runbook** (read-and-deploy: migrate → gated deploy → smoke), then env, Docker, Drizzle migrations, GlitchTip error monitoring, updates
- [backups.md](operations/backups.md) — one-archive backup + scratch-only restore, verify & cron recipe
- [db-migrations.md](operations/db-migrations.md) — how migrations are owned (Better Auth + Drizzle), bootstrapped, verified, rolled back
- [memory-cost-and-combined-pass.md](operations/memory-cost-and-combined-pass.md) — owner's guide to memory-maintenance COGS: the `/admin/analytics` cost cards, the co-gated summariser+extractor, and the optional combined-pass (`memoryCombinedPass`, OFF) + its A/B test — what to do and how it affects prod
- [postgres-major-upgrade.md](operations/postgres-major-upgrade.md) — major-version Postgres upgrade procedure

## architecture/ — how the system works today *(current truth)*
- [data-storage.md](architecture/data-storage.md) — what lives in Postgres vs. on disk, and why
- [storage-guarantees.md](architecture/storage-guarantees.md) — durability/consistency guarantees the storage layer actually makes
- [zod-validation.md](architecture/zod-validation.md) — the zod validation layer at the JSONB boundary (write/read policy)
- [auth.md](architecture/auth.md) — multi-user auth (Better Auth, per-user isolation); §8 run it locally, §11 two-factor auth (2FA), **§12 security invariants every new route/page must follow**, §13 gate architecture + verified gate matrix, §14 patch posture & known CVEs (incl. CVE-2025-29927: not affected)
- [payments-billing.md](architecture/payments-billing.md) — prepaid wallet, metering, Stripe top-ups (spec-of-record for the live system)
- [lorebooks.md](architecture/lorebooks.md) — how lore reaches a chat (global / character / persona binding), the data model, binding from the character, the entry editor, and import→lorebook ingestion (with diagrams)
- [prompts.md](architecture/prompts.md) — where the large LLM prompts live: the centralized `src/lib/prompts/` seam, the summariser persona seam, and the fail-closed file-backed card-moderation policy
- [memory.md](architecture/memory.md) — the dynamic **per-chat** memory tier (the self-writing entity store + "Memory" panel): extraction, injection via `selectEntries()`, the Tier-A safety/rollback model, and capture UX
- [memory-pipeline.md](architecture/memory-pipeline.md) — end-to-end walkthrough of the **three memory tiers**: entity extraction (cadence, latency, cost formula + worked examples), summarisation triggers, entity + vector recall, and the exact **prompt composition order** — the reference for the recurring "how does memory work" questions
- [chat-import-export.md](architecture/chat-import-export.md) — SillyTavern chat import + ST-compatible export: the real ST wire format (and the three things its reputation gets wrong), the mapping contract + swipe-invariant repair, group-chat detection, the analyze→commit trust boundary, the queued memory backfill, and the security posture for untrusted-file ingest + data egress

## features/ — how shipped product features work *(current truth)*
- [analytics-dashboard.md](features/analytics-dashboard.md) — /admin/analytics dashboard (Phase 0 live; Phase 1 behavioral events pending)
- [publish-to-discover.md](features/publish-to-discover.md) — admin publish/unpublish of characters to the public library
- [recall-benchmark.md](features/recall-benchmark.md) — measured recall behavior of the memory system (historical; benchmark harness since removed)
- [discord-growth.md](features/discord-growth.md) — the live Discord community funnel (navbar, modal, nudges, showcase)
- [discord-growth-prompts.md](features/discord-growth-prompts.md) — phased implementation prompts used to build the funnel

## characters/ — character content & curation
- [character-card-audit-prompt.md](characters/character-card-audit-prompt.md) — reusable prompt to audit/sanitize untrusted character cards before import

## roadmap/ — planned, not-yet-built work *(proposals, not current truth)*
- [roadmap.md](roadmap/roadmap.md) — ordered priority list for what to build next
- [pricing.md](roadmap/pricing.md) — proposed pricing tiers & monetization model
- [monetization-opportunities.md](roadmap/monetization-opportunities.md) — brainstorm menu of *additional* monetization levers to consider (image gen, voice, creator marketplace, etc.); candidates for `pricing.md`, not committed
- [memory-and-dynamic-characters.md](roadmap/memory-and-dynamic-characters.md) — long-RP memory, scene state, self-writing lorebook (design)
- [character-editing-and-revisions.md](roadmap/character-editing-and-revisions.md) — user-editable characters: v1 = simple edit + automatic invisible history, read-only public cards (clone-to-edit), per-chat snapshot pinning; named revisions deferred to Phase 2 (design)
- [homepage-discovery-ux.md](roadmap/homepage-discovery-ux.md) — proposed Discover/homepage redesign
- [image-storage-and-moderation.md](roadmap/image-storage-and-moderation.md) — image storage architecture + moderation hardening (design)
- [wallet-reconciliation-and-zod.md](roadmap/wallet-reconciliation-and-zod.md) — wallet-settle reconciliation + zod on remaining mutating routes
- [ssrf-request-filtering-agent-migration.md](roadmap/ssrf-request-filtering-agent-migration.md) — replace the custom import-URL SSRF guard with `request-filtering-agent` (closes the rebinding TOCTOU); proposal + tradeoffs
- [dependency-upgrades.md](roadmap/dependency-upgrades.md) — sequenced dependency-upgrade plan
- [dependency-upgrades-phase-2.md](roadmap/dependency-upgrades-phase-2.md) — research for the Phase 2 isolated major bumps
- **sillytavern-parity/** — remaining behavioral gaps vs. SillyTavern (ST is already removed; these are feature gaps, not a dependency)
  - [st-parity-plan.md](roadmap/sillytavern-parity/st-parity-plan.md) — ordered plan to close parity gaps (card field injection, swipes, continue, …)
  - [st-feature-gaps.md](roadmap/sillytavern-parity/st-feature-gaps.md) — checklist of ST features char still lacks
  - [st-divergence.md](roadmap/sillytavern-parity/st-divergence.md) — where/why char's prompt composition diverges from ST

## archive/ — completed & historical *(NOT current truth — see [archive/README.md](archive/README.md))*
Finished refactor waves, executed migration plans, the SillyTavern decoupling record,
the loob→char rebrand, and superseded notes. Kept for engineering history; an agent
should consult `architecture/`, `operations/`, and `features/` for how the system
actually works today.
