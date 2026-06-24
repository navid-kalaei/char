# Documentation

Long-form docs for **char** (formerly loob), grouped by topic. Start with
[`operations/DEPLOYMENT.md`](operations/DEPLOYMENT.md) to ship, or
[`planning/ROADMAP.md`](planning/ROADMAP.md) for what's next.

## operations/ — running the service in production
- [DEPLOYMENT.md](operations/DEPLOYMENT.md) — authoritative, step-by-step deploy guide (env, Docker, migrations, error monitoring)
- [BACKUPS.md](operations/BACKUPS.md) — one-archive backup + scratch-only restore, verify & cron recipe
- [POSTGRES-MAJOR-UPGRADE.md](operations/POSTGRES-MAJOR-UPGRADE.md) — major-version Postgres upgrade procedure

## data/ — storage architecture & schema migrations
- [DATA-STORAGE-BEST-PRACTICE.md](data/DATA-STORAGE-BEST-PRACTICE.md) — what lives in Postgres vs. on disk, and why
- [DRIZZLE-MIGRATION-PLAN.md](data/DRIZZLE-MIGRATION-PLAN.md) — Drizzle/drizzle-kit own the schema; how to add a table
- [STORAGE-NORMALIZATION-PLAN.md](data/STORAGE-NORMALIZATION-PLAN.md) — JSON doc-store → relational tables
- [STORAGE-HARDENING-PLAN.md](data/STORAGE-HARDENING-PLAN.md) — durability/consistency hardening
- [ZOD-VALIDATION-PLAN.md](data/ZOD-VALIDATION-PLAN.md) — the zod validation layer's guarantees

## sillytavern-decoupling/ — removing the SillyTavern dependency
- [ST-DECOUPLING-AND-CHARACTER-STORAGE.md](sillytavern-decoupling/ST-DECOUPLING-AND-CHARACTER-STORAGE.md) — master plan: decouple inference & character storage from ST
- [DECOUPLE-PHASE-0-BASELINE.md](sillytavern-decoupling/DECOUPLE-PHASE-0-BASELINE.md) — pre-decoupling baseline measurements
- [DECOUPLING-COMPLETE.md](sillytavern-decoupling/DECOUPLING-COMPLETE.md) — completion record
- [ST-PARITY-PLAN.md](sillytavern-decoupling/ST-PARITY-PLAN.md) — reaching feature parity with ST
- [ST-FEATURE-GAPS.md](sillytavern-decoupling/ST-FEATURE-GAPS.md) — remaining gaps vs. ST
- [ST-DIVERGENCE.md](sillytavern-decoupling/ST-DIVERGENCE.md) — where char intentionally diverges from ST

## features/ — feature plans & specs
- [MULTIUSER_AUTH.md](features/MULTIUSER_AUTH.md) — multi-user auth (also §8: running it locally)
- [FEATURE-PAYMENTS-BILLING.md](features/FEATURE-PAYMENTS-BILLING.md) — prepaid wallet, metering, Stripe top-ups
- [PRICING-PLAN.md](features/PRICING-PLAN.md) — pricing & commission model
- [MEMORY-AND-DYNAMIC-CHARACTERS.md](features/MEMORY-AND-DYNAMIC-CHARACTERS.md) — long-RP memory, scene state, self-writing lorebook
- [RECALL_BENCHMARK.md](features/RECALL_BENCHMARK.md) — recall & context benchmark
- [analytics-dashboard-plan.md](features/analytics-dashboard-plan.md) — /admin/analytics dashboard
- [HOMEPAGE_DISCOVERY_UX.md](features/HOMEPAGE_DISCOVERY_UX.md) — discover/homepage UX
- [PUBLISH_TO_DISCOVER_SPEC.md](features/PUBLISH_TO_DISCOVER_SPEC.md) — publishing characters to Discover

## growth/ — marketing & community
- [SOCIAL_GROWTH_DISCORD.md](growth/SOCIAL_GROWTH_DISCORD.md) — Discord social-growth strategy
- [SOCIAL_GROWTH_DISCORD_PROMPTS.md](growth/SOCIAL_GROWTH_DISCORD_PROMPTS.md) — ready-to-run prompts for the above

## planning/ — roadmap & cross-cutting initiatives
- [ROADMAP.md](planning/ROADMAP.md) — ordered priority list for what to build next
- [REBRANDING-LOOB-TO-CHAR.md](planning/REBRANDING-LOOB-TO-CHAR.md) — the loob → char rename

## characters/ — character content & curation
- [character-card-audit-prompt.md](characters/character-card-audit-prompt.md) — prompt to audit/sanitize ST character cards for import
- [char_links.md](characters/char_links.md) — curated source links for characters
