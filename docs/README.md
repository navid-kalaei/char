# Documentation

Long-form docs for **char**, organized so it's obvious what is **current truth**
vs. **planned** vs. **finished history**. Every doc carries a `Status:` line near
the top; if a folder and a doc ever disagree, the folder wins.

| You want to… | Read |
| --- | --- |
| Build a feature the right way | [`feature-playbook.md`](feature-playbook.md) ← **read first** |
| Understand the whole product, fast | [`product/platform-overview.md`](product/platform-overview.md) |
| Know how the live system works | [`architecture/`](#architecture--how-the-system-works-today-current-truth) |
| Operate / deploy the service | [`operations/deployment.md`](operations/deployment.md) (§0 is an AI-agent runbook) |
| Know how a shipped feature works | [`features/`](#features--how-shipped-product-features-work-current-truth) |
| Plan what product to build next | [`roadmap/roadmap.md`](roadmap/roadmap.md) |
| See ALL open work in one place | [`BACKLOG.md`](BACKLOG.md) ← **the single backlog entry point** |
| See the latest state-of-the-project snapshot | [`reviews/`](#reviews--dated-point-in-time-snapshots-not-standing-truth) |

> **Two folders are NOT current truth.** [`roadmap/`](#roadmap--planned-not-yet-built-work-proposals)
> is proposals; [`archive/`](#archive--completed--historical-not-current-truth) is finished
> history. For how the system actually works today, read `architecture/`, `operations/`,
> `features/`, and `product/`.

---

## The layout at a glance

```
docs/
  feature-playbook.md   ← the definition of done — read before building anything
  BACKLOG.md            ← the ONE index of open work (each item links to its owning doc)
  product/              plain-language tours (all audiences)
  architecture/         how the system works today (current truth)
  operations/           running & deploying the service (current truth)
  features/             how individual shipped features work (current truth)
  reviews/              dated point-in-time snapshots (audits, state-of-project)
  roadmap/              planned, not-yet-built work (proposals)
    monetization/       pricing & monetization strategy
    engineering/        technical backlog & tech-debt (not product roadmap)
    sillytavern-parity/ remaining behavioral gaps vs. SillyTavern
  archive/              completed & historical (NOT current truth)
```

**Building a feature? Read [`feature-playbook.md`](feature-playbook.md) first** — the
definition of done (which skills to read, the auth/React/shadcn conventions, the
test + security + docs bar). It's also summarized in the repo-root `CLAUDE.md` and
auto-triggered by the `/feature` Claude Code skill.

---

## product/ — plain-language tours *(narrative, all-audiences)*
- [platform-overview.md](product/platform-overview.md) — a complete plain-language tour of everything char does (user + admin + infra), for onboarding a contributor or partner. Current-truth narrative; for engineering detail see `architecture/`.
- [standout-features.md](product/standout-features.md) — the pitch: what we've built and why it wins, for founders/operators telling the story. **Marketing narrative, not engineering truth.**
- [venice-ai-pricing-margins.md](product/venice-ai-pricing-margins.md) + [.csv](product/venice-ai-pricing-margins.csv) — competitor **image/video** pricing and margin research (Venice AI, Novita, OpenRouter, the consumer NSFW platforms), plus open-weight substitutes for each closed model. Snapshot 2026-08-04.
- [clod-llm-pricing.md](product/clod-llm-pricing.md) + [.csv](product/clod-llm-pricing.csv) — CLōD (app.clod.io) **text LLM** catalogue: 28 self-hosted models on an energy-based dynamic output price (43–48% off their own list) and 21 lab pass-throughs at a flat 1.05×. Snapshot 2026-08-10.

## architecture/ — how the system works today *(current truth)*
- [data-storage.md](architecture/data-storage.md) — what lives in Postgres vs. on disk, and why
- [storage-guarantees.md](architecture/storage-guarantees.md) — durability/consistency guarantees the storage layer actually makes (advisory locks, `withChatTx`, CAS)
- [zod-validation.md](architecture/zod-validation.md) — the zod validation layer at the JSONB boundary (write/read policy)
- [auth.md](architecture/auth.md) — multi-user auth (Better Auth, per-user isolation); §11 two-factor auth, **§12 security invariants every new route/page must follow**, §13 gate architecture + verified gate matrix, §14 patch posture & CVEs
- [app-shell-and-navigation.md](architecture/app-shell-and-navigation.md) — how every authenticated page is framed: `AppNav` **is** the shell (desktop sidebar + collapse, mobile tab bar + More sheet) and is mounted in **THREE** places because Discover lives in `(public)` and chat forces a rail; the bell/Gallery/Favorites entries, the nav theme tokens (and the `bg-popover` trap), and the accent-across-groups rule
- [url-inventory.md](architecture/url-inventory.md) — **the API URL scheme, shipped 2026-08-21** (pre-launch hard cutover, the REST twin of `ui-url-inventory.md`; a retired route 404s). **§7 is the one-screen map** of every API/byte route with its path-param formats, query params and the page(s) that call it; §8 the builders and outbound URLs; §9 the numbered inconsistency list that drove the redesign, each item now marked fixed-or-kept. **§10 is the rule set a NEW route must satisfy** — one short-id currency (A2), identity in the path (A1), sub-collections over scope discriminators (A4), no verbs in paths (A5), and A10's no-oracle refusal. §11–§13 record what moved where; §14 is settled, don't relitigate — its §14.12 carries findings F1–F8 from implementing it
- [ui-url-inventory.md](architecture/ui-url-inventory.md) — **the BROWSER URL scheme, shipped 2026-08-21** (pre-launch hard cutover; a retired URL 404s). **§2 is the one-screen map** of all 70 pages with their path-param id formats and every query param they actually read (accepted values, fallback-vs-404, client-read-and-stripped); §3–§7 the per-param behavior; §8 what is deliberately left. **§11 is the rule set a NEW page must satisfy** — one param vocabulary, identity in the path, canonical 308s that carry the whole query, filters in the URL, the publish wall, and (§11.17) "a `(public)` page's body is identical for every viewer". §13 records what moved and why; §15 is settled, don't relitigate
- [url-redesign-backlog.md](architecture/url-redesign-backlog.md) — **what the 2026-08-21 URL cutovers did NOT do**, after both shipped. As of the 2026-08-22 audit only **items 6 and 8 remain open** (the pre-existing Stripe sandbox one-tap failure; the URL guard's `src/`-only scope) — 3/4/5/7/9 closed, 10/11 are deliberate carve-outs/records. Plus **eleven defects the two migrations surfaced and fixed** — read these before writing a test that asserts a 404, a fixture that hand-writes SQL, or a codemod that touches imports. (`user.short_id` and the API redesign were items 1–2; both shipped, so both are deleted)
- [payments-billing.md](architecture/payments-billing.md) — prepaid wallet, metering, Stripe top-ups (decisions + cost model)
- [billing-reserve-and-reasoning.md](architecture/billing-reserve-and-reasoning.md) — the implemented money path: how a turn is reserved (pre-authorized) and settled (charged), the per-model reasoning-reserve multiplier, and the webhook/alerting safeguards; §9 also carries the promo ledger contract + the add-a-payment-provider runbook
- [promotions.md](architecture/promotions.md) — the promotion engine: redemption codes + top-up bonuses as provider-agnostic ledger constructs (deliberately NO Stripe Coupons), expiring grants (promo-first FIFO spend + capped expiry clawback), the money contract, every flow (redeem/bonus/clawback/backstop sweep), the security model, admin surface, and the test map
- [lorebooks.md](architecture/lorebooks.md) — how lore reaches a chat (global / character / persona binding), the data model, binding from the character, the entry editor, and import→lorebook ingestion
- [llm-tasks-and-flows.md](architecture/llm-tasks-and-flows.md) — **the feature reference for every AI call**: all 26 registry tasks + the const prompts, each with inputs (variables, trust, how the server assembles them), outputs (schema, where it lands), model/pricing/metering, and the flow it belongs to; the flows themselves (wand, image generation, studio, creator deal/build/reroll, publish screens, card moderation, chat turn, memory extraction) as stage graphs; the dependency map and the flow↔task matrix
- [prompts.md](architecture/prompts.md) — where the large LLM prompts live: the centralized `src/lib/prompts/` seam, the summariser persona seam, and the fail-closed card-moderation policy
- [publish-screen.md](architecture/publish-screen.md) — **the LLM content judgment on every publish** (§10.1): what model judges on what instructions, chat chunking + the screen budget + the too-long owner alert, verdict storage, every tuning knob (prompt/policy/model repin/budget), cost + observability honest state
- [memory.md](architecture/memory.md) — **canonical** for the dynamic per-chat memory tier (the self-writing entity store + "Memory" panel): extraction, injection via `selectEntries()`, the safety/rollback model, capture UX
- [memory-pipeline.md](architecture/memory-pipeline.md) — end-to-end walkthrough of the **three memory tiers**: cadence/latency/cost formula, summarisation triggers, entity + vector recall, and the exact **prompt composition order** (defers to `memory.md` on the entity store)
- [chat-import-export.md](architecture/chat-import-export.md) — SillyTavern-**format** chat import + export: the real wire format, the mapping contract + swipe-invariant repair, the analyze→commit trust boundary, and the security posture for untrusted-file ingest

## operations/ — running the service in production *(current truth)*
- [deployment.md](operations/deployment.md) — authoritative deploy guide; **§0 is an AI-agent runbook** (migrate → gated deploy → smoke), **§0b is CI/CD**: staging auto-deploy, SOPS/age env custody, rollback runbook, self-hosted runner setup; then env, Docker, Drizzle migrations, R2 image storage, GlitchTip error monitoring, updates
- [staging-and-cicd-bringup.md](operations/staging-and-cicd-bringup.md) — **the one-time ordered runbook** for standing up `staging.char.chat` + the whole CI/CD pipeline from nothing: blockers, key custody, Cloudflare (Access/Origin CA/R2/WAF), GitHub environments + self-hosted runner, server, nginx, the env file, first deploy, verification, monitoring, and the production catch-up. Self-contained and checkbox-driven; ends with a trap index of the 17 failures that are silent. Read `deployment.md` for reference detail, this for the sequence
- [environment-replay-book.md](operations/environment-replay-book.md) — **the distilled do-it-again sequence** for the prod cutover or a fresh server: per-env value sheet, phases marked ⚙ automated / 🖱 dashboard / ⌨ terminal, the execution-verified proof ladder, working cron lines, prod-swap deltas. Read THIS first for a new environment; the bring-up doc is the deep detail behind it
- [cicd-bringup-retro.md](operations/cicd-bringup-retro.md) — retro on the 2026-08 staging bring-up: why "one day" took three (pre-existing debt surfaced), the five recurring failure shapes behind the 32 traps, what to keep doing (progress log, execution-verification), and the ranked automation candidates
- [verification-pitfalls.md](operations/verification-pitfalls.md) — **read before saying "verified"**: ten checks that produced a confident WRONG answer on this repo — `ci:local` ≠ CI (it skips `docker-build`) and the `act`+Colima flags, `| tail` destroying exit codes, "passes locally / fails in CI" being database STATE (boot-seeded prompts), `numEnv("")` being 0 so a compose `${VAR:-}` silently disables a feature, "installed" ≠ on cron's PATH, `BatchMode` skipping passphrase-protected keys, and which checks genuinely cannot run yet
- [prod-server-audit-2026-08-06.md](operations/prod-server-audit-2026-08-06.md) — **first direct inspection of the prod host** (read-only, measured not inferred): what actually runs, the 871-commit/97-migration drift, the missing-node finding that blocks `deploy.sh`, the restore-verified backup, the ⚠ `BETTER_AUTH_SECRET`-decrypts-everything trap, and the user-base numbers behind the **swap-don't-upgrade** decision that replaces the bring-up runbook's §11
- [cloudflare.md](operations/cloudflare.md) — **the edge in front of prod**: owner action list (trusted-proxy hop count ⚠, origin lock-down, the UK/US-states geo-block that gates the first public page, verification recipe). Read before touching proxying, rate limiting, or client IPs
- [origin-lockdown.md](operations/origin-lockdown.md) — ⚠ **OPEN finding (2026-08-07)**: the origin IP answers direct connections, bypassing Access/geo-block entirely; the plain-words threat, the proof curl, the ufw fix (NOT yet applied), and the verify-after checklist
- [CICD-DEVOPS-PROPOSAL.md](CICD-DEVOPS-PROPOSAL.md) — the confirmed CI/CD design (requirements R1–R13 → mechanisms); implemented laptop-side 2026-07-26, host-side setup pending
- [moderation-runbook.md](operations/moderation-runbook.md) — **what to do when a report arrives**: the 24 h/72 h SLA, NCMEC CyberTipline procedure + the 90-day preservation duty, manual removal/ban SQL until the slice-7 queue, DSA gap table. Drafted in-house, unreviewed by counsel
- [operator-backlog.md](operations/operator-backlog.md) — **the owner's manual-task list**: everything that must be done by hand outside the repo (Stripe Dashboard webhook event + descriptor, DMCA agent registration, lawyer ToS, Resend email config, Cloudflare owner actions, recurring habits), each item linking to the doc that owns the detail
- [billing-open-gaps.md](operations/billing-open-gaps.md) — the living "what's left" ledger across pricing/billing/observability/safety after the 2026-08-05 hardening: ranked top-three (Stripe webhook clicks, managed card-moderation, alert-delivery check), accepted residuals, and the moderation-is-platform-cost policy decision
- [creator-build-benchmark-2026-08-18.md](operations/creator-build-benchmark-2026-08-18.md) — **the creator-pipeline baseline to diff against**: per-stage latency/cost/reliability of aion-2.0 vs GLM-5.2 (measured with real spend), the fan-out contention finding, price-vs-COGS margin math, and the exact SQL to re-run the benchmark after any repin or flow change; §9–§12 are the blueprint→parallel prototype runs (gate + host lock + n=10 divergence audit)
- [creator-consistency-benchmark-runbook.md](operations/creator-consistency-benchmark-runbook.md) — **how to RE-RUN the divergence audit + quality gate after any creator prompt change**: the generate/judge procedure, the verbatim blind-judge rubrics, blinding rules, pass bars against the 2026-08-18 baselines, and the judge-noise caveats (counts over scores, n≥10, never n=3)
- [ai-spend-tracking.md](operations/ai-spend-tracking.md) — the inventory of EVERY surface that burns provider money and whether it's charged / usage-recorded / COGS-recorded; the visibility gaps (screens burn invisibly, image COGS is a static assumption) and the invariant that new provider-calling features must land in the table
- [platform-cost-breakdown.md](operations/platform-cost-breakdown.md) — the dollar view of running Char: per-unit COGS (inference, images), platform-paid overhead, payment-rail fees, fixed infra, unit-economics summary, and the triggers that mean this file needs updating
- [billing-audit-2026-08-05.md](operations/billing-audit-2026-08-05.md) — deep payment-system audit (execution-verified): what the test suites proved, the ranked findings (async-payment webhook gap, missing negative-margin alert, margin-analytics blind spots), accepted residual risks, and what remains unverified
- [staging-smoke-access.md](operations/staging-smoke-access.md) — how agents/scripts drive staging E2E through both walls: the Cloudflare Access service token (headers, custody, rotation) and the seeded smoke user + minted session (`npm run staging:smoke-user`); cookie mechanics, browse recipe, safety posture
- [stripe-webhooks.md](operations/stripe-webhooks.md) — **the ONE Stripe webhook-event checklist**: all 9 events the Dashboard endpoint must subscribe to (per-env endpoints, what silently breaks without each, copy-paste list, verify steps); update it whenever `dispatchStripeEvent` gains a case
- [stripe-survival-plan.md](operations/stripe-survival-plan.md) — the ordered, actionable payments-risk checklist (2026-08-04): Dashboard profile → refund-on-request → EFW auto-refund → crypto rail → drafted adult-processor application → RTA decision → two surface bugs → deferred SFW-by-construction slice; §9 the shipped data-survival layer (webhook payload archive + daily provider snapshots + drift alerts); with an explicit not-doing list
- [promotions-runbook.md](operations/promotions-runbook.md) — **running campaigns day to day**: launch a code campaign / top-up bonus via the admin API (curl-ready), monitoring + the promo alerts, pause/end/disable, the incident playbook (leaked code, disputed bonus top-up), knobs, and the verify commands
- [legal-risk-and-content-compliance.md](operations/legal-risk-and-content-compliance.md) — engineer's legal-risk map (2026-08): **§0 recommended posture** (SFW-by-construction public surface, honest Stripe + pre-built exits, CSAM gate hardest-in-product), realistic risk ranking (processor termination > DMCA > likeness > age-verification > CSAM), the NSFW payments landscape (why Stripe bans, MATCH list, adult processors, what JanitorAI/Civitai/Venice actually use), image-screening vendor landscape, Canadian-corp vs US plaintiffs, lawsuit case studies, action checklist. **Not legal advice**
- [backups.md](operations/backups.md) — one-archive backup + scratch-only restore, verify & cron recipe
- [db-migrations.md](operations/db-migrations.md) — how migrations are owned (Better Auth + Drizzle), bootstrapped, verified, rolled back
- [test-db-hygiene.md](operations/test-db-hygiene.md) — test-suite cleanup convention: the ONE `wipeTestFootprint()` sweep every suite calls, and the `test:db-residue` guard that fails CI when a suite leaks rows
- [memory-cost-and-combined-pass.md](operations/memory-cost-and-combined-pass.md) — owner's guide to memory-maintenance COGS: the `/admin/analytics` cost cards, the co-gated summariser+extractor, and the optional combined-pass (`memoryCombinedPass`, OFF) + its A/B test
- [image-model-pricing.md](operations/image-model-pricing.md) — image roster pricing: the **sell = 2× measured Novita cost** rule, the empirical measurement method (Novita publishes no price for the legacy checkpoint API), and the re-measure runbook
- [price-drift.md](operations/price-drift.md) — what happens when a provider reprices under a fixed sell price: the 2026-08-14 glm-5.2 incident, the guard layers (admin write / `check:catalog` / per-debit anomaly / daily realized sweep), the alarm runbook, the gap list G1–G10, and the open decisions
- [char-screen-margin-2026-08-17.md](operations/char-screen-margin-2026-08-17.md) — **OPEN decision**: OpenRouter raised qwen2.5-vl-72b's input leg $0.25→$0.80/M, putting the (platform-paid) `char-screen` vision critic at 1.00× on its busy leg; the three options (reprice / swap backend / accept) with commands and constraints
- [creator-near-twin-dedupe-2026-08-18.md](operations/creator-near-twin-dedupe-2026-08-18.md) — **OPEN decision**: the creator's near-twin drop is DISABLED in code (`NEAR_TWIN_DROP_ENABLED`, owner call — the lexical check dropped genuinely distinct nominees); what the disable costs, and the three options (semantic dedupe / tune the lexical rules / retire the drop)
- [margin-integrity-plan.md](operations/margin-integrity-plan.md) — **historical** (shipped 2026-08-16, then SIMPLIFIED 2026-08-17: breaker/catalog-sweep/price-history removed by owner decision — see the doc's header note). The original plan: guard on **realized ledger margin** instead of a published price. Items P0–P8 + R1–R8 + N1–N10
- [margin-integrity-remaining-work.md](operations/margin-integrity-remaining-work.md) — the to-do list that survived that plan (much of it resolved or mooted by the 2026-08-17 simplification — see its header note): the ordered operator runbook, the prod config to verify, and what we are deliberately not building
- [task-model-route-program.md](operations/task-model-route-program.md) — **the 2026-08-16/17 task→model→route program record**: why (the design decisions — price attaches to the pick, disclosure to the serve, judgment never BYOK), what shipped per phase with file refs (provider content-policy, task flags, per-user bindings + BYOK executor, nominee per-model pricing with enqueue-time freezes, per-serve attribution, the Discord alert fixes), the bugs found on the way (COGS double-count, aion-2.0 `disableReasoning`, the char-prime reprice off a real measurement), the live-fire verification, and the open follow-ups. Start HERE when picking the binding/BYOK work back up; the living architecture is `architecture/prompts.md` §Task→model bindings
- [pricing-and-providers-inputs.md](operations/pricing-and-providers-inputs.md) — **OWNER INTAKE, open**: every decision and value blocking the pricing/provider work, each with why it's blocked and a recommended default. Covers the unimplemented provider fallbacks (every model has ONE backend and all three "credentials" share one key), the Llama attribution question, the production env values and two API keys, and the two flat per-action prices still at 2× after the 3× pass
- [margin-plan-review.md](operations/margin-plan-review.md) — adversarial read of that plan against the billing code: two verified defects (promo-funded spend counts as revenue; image COGS is written conditionally) and four structural gaps (detection with no mitigation, unstated time-to-detect, gross margin ≠ profit, delivery ≠ receipt)
- [glm-5.2-provider-benchmark.md](operations/glm-5.2-provider-benchmark.md) — one-off survey of every OpenRouter host serving `z-ai/glm-5.2`: price, live discount volatility, uptime, and measured latency; price and latency turned out uncorrelated
- [postgres-major-upgrade.md](operations/postgres-major-upgrade.md) — major-version Postgres upgrade procedure
- [langfuse-local-dev.md](operations/langfuse-local-dev.md) — run the local self-hosted Langfuse stack for dev (`npm run langfuse:up`), env setup, ports, `test:langfuse`, troubleshooting (the derived-trace platform; prod is Phase 2)

## features/ — how shipped product features work *(current truth)*
- [character-editing.md](features/character-editing.md) — user-editable characters (v1 / Tier 1, shipped): per-user lineage identity, edit/revert/clone-to-edit, per-chat snapshot pinning
- [analytics-dashboard.md](features/analytics-dashboard.md) — `/admin/analytics` dashboard (Phase 0 live; Phase 1 behavioral events pending)
- [behavior-tracking.md](features/behavior-tracking.md) — PostHog layers: autocapture, masked session replay (18+ rules), server job-lifecycle events, the `activity` exit-state super-property
- [discover-page.md](features/discover-page.md) — the `/` layout: one ranked grid, spotlight as a grid cell, sections-as-chips, "Jump back in"
- [publish-to-discover.md](features/publish-to-discover.md) — admin publish/unpublish of characters to Discover (self-contained `published_character` catalog; no shared account)
- [discord-growth.md](features/discord-growth.md) — the live Discord community funnel (navbar, modal, nudges, showcase)
- [community-profile.md](features/community-profile.md) — public profile `/u/[handle]` + THE public-page template later community pages copy (PublicShell, crawlable consent overlay, real-404 rule, AttributionChip, `entity_viewed`)
- [image-studio.md](features/image-studio.md) — the paid image generator's UI: studio + priced generate, every money/safety state, the private library, the §10.3 set-as-avatar crossover, and the shared inline avatar modal
- [persona-publishing.md](features/persona-publishing.md) — persona publishing + `/p/[id]` (slice 3a): the irreversibility modal, `publish_screen`, the §10.2 avatar + profile-avatar gates, versions, tombstones
- [community-social.md](features/community-social.md) — the social layer (slice 3b): reactions, content reports + the 24 h-SLA admin email, profile bios, "Use this persona" + the offer-never-push update, account-deletion tombstones
- [community-forks-comments.md](features/community-forks-comments.md) — forking a published story (slice 4b): the one fork flow (from the end / from any message), version pinning, the provenance banner, the Continuations shelf, and the shared server-rendered `Comments` component
- [character-publishing.md](features/character-publishing.md) — character publishing + `/c/[id]` (slice 5a): the one publish core behind two doors, versions as pinned cards, the §10.2 provenance gate, the multimodal `publish_screen`, and the widened B1 chat-publish predicate
- [character-remix.md](features/character-remix.md) — remix (slice 5b): the permanent version-pinning stamp, the H2 distinctness gate resolved inline, lineage + family stats (H5), and the "+N variants" grid stacking
- [character-gallery.md](features/character-gallery.md) — image publishing + the gallery (slice 5c): the screen-less publish and its two-hop character resolution, the lightbox as a VIEW of `/c/[id]`, creator hide vs. delete, the tombstone byte-purge matrix, message highlights, and the computed §10.4 update offer
- [community-inbox.md](features/community-inbox.md) — the notification inbox (slice 6b): the aggregation rule that IS a partial unique index, the slice 3–5 write retro-wiring (incl. the §10.4 version fan-out), the bell across all three shell mounts, and `/inbox` marking itself read in its own render
- [community-browse.md](features/community-browse.md) — the browse surfaces (slice 6c): the global `/gallery` behind its `CHAR_GALLERY` launch flag + a 24-image sidebar gate, `/t/[tag]` (a tag has no table — the page filters the cached catalog, and one `tagKey()` means one URL), the mixed character+image grid, and clickable tag chips everywhere
- [community-moderation.md](features/community-moderation.md) — the moderation queue (slice 7b): `/admin/moderation` as UI over the finished 7a cascade engine — J2 grouping (one row per item), the §10.4 priority sort, the blast-radius confirms + the returned `CascadeAudit`, the already-deleted auto-resolve, and the report-affordance audit across all seven UGC surfaces
- [community-favorites-and-views.md](features/community-favorites-and-views.md) — favorites + view counting (slice 6a): the private ☆ whose privacy is structural (PK column order, no count function, a `{favorited}`-only response), `/favorites`, and the §4 view counter recorded during the public page's own render
- [community-share-and-og.md](features/community-share-and-og.md) — share, OG cards & the sitemap (slice 8, the program's last): the ONE `/og/[kind]/[id]` card route (7 kinds) and why it isn't one file per surface, the decision-16 blur resolved from stored classification (an avatar's sha256 IS its generation's hash), `ShareSheet` on all five public surfaces, `/sitemap.xml` + `robots.txt`, and the static guard that keeps every community URL going through `urls.ts`
- [humane-urls.md](features/humane-urls.md) — §7.1 extended INWARD: `short_id` alias columns give `/chat`, `/characters`, `/personas`, `/lorebooks` humane URLs, short-id-ONLY (no legacy UUID fallback — a UUID URL 404s), `src/lib/short-id.ts` + `src/lib/app-urls.ts`, and `test:short-ids`

## reviews/ — dated point-in-time snapshots *(not standing truth)*
Findings are as of their date — verify before acting on any single item.
- [fragility-sweep-2026-07-19.md](reviews/fragility-sweep-2026-07-19.md) — **2026-07-19** fragility sweep of the post-audit code (prompt stack, Langfuse, discover, analytics): 20 findings incl. the unforwarded compose env vars, mystery flags, and ST naming residue; checkbox tracker
- [fragility-fix-prompts-2026-07-19.md](reviews/fragility-fix-prompts-2026-07-19.md) — **2026-07-19** ready-to-paste agent prompt per fix batch (A–G) for the sweep above, with model routing (Sonnet/Opus/Fable) and plan-mode guidance
- [project-state-2026-07-18.md](reviews/project-state-2026-07-18.md) — **2026-07-18** state-of-the-project: all long-running programs closed, the uncommitted leak-hardening pass, the GEN-2-vs-P6 fork, and the full recommended sequence with the manager decisions that gate it
- [project-state-2026-07-15.md](reviews/project-state-2026-07-15.md) — **2026-07-15** state-of-the-project: what's verified shipped vs. open (against source), quality-remediation status, and the recommended next sequence
- [quality-assessment-2026-07-13.md](reviews/quality-assessment-2026-07-13.md) — **2026-07-13** code-quality audit: measured size/churn/growth, the god-component claims that did and did not hold up, a prioritized remediation list, and **§11: a ready-to-paste agent prompt per issue**

## roadmap/ — planned, not-yet-built work *(proposals, not current truth)*
> **Start at [`../BACKLOG.md`](BACKLOG.md)** — the one verified index of everything
> still open across roadmap/, operations/, and architecture/ (audited 2026-08-22).
- [roadmap.md](roadmap/roadmap.md) — ordered priority list for what to build next (with a shipped section)

### roadmap/community/ — the community layer (public pages, publishing, reactions)
The active program: character pages, published chats/personas/images, profiles,
reactions, moderation. Design truth: [`DESIGN-BRIEF-COMMUNITY.md`](DESIGN-BRIEF-COMMUNITY.md)
(+ [`DESIGN-PROMPTS-COMMUNITY.md`](DESIGN-PROMPTS-COMMUNITY.md)); wireframes in
Claude Design project `c180029b-17a7-4723-8a29-1c993d599cef`.
- [community/architecture.md](roadmap/community/architecture.md) — the technical contract: full target schema, shared unions/zod seams, gate matrix for the new public routes, removal-cascade matrix, shared components
- [community/plan.md](roadmap/community/plan.md) — **the living slice ledger**: build order, per-slice scope + checklist, current status — read this to know what exists and what's next
- [community/feature-prompts.md](roadmap/community/feature-prompts.md) — copy-pastable `/feature` prompts, one per implementation stage (big slices pre-split), each self-contained for a fresh session
- [image-storage-and-moderation.md](roadmap/image-storage-and-moderation.md) — avatar storage shipped (Postgres `bytea`); the **moderation** half is the remaining design
- [character-editing-and-revisions.md](roadmap/character-editing-and-revisions.md) — v1 shipped (see `features/character-editing.md`); this doc now tracks only **Phase 2** named revisions

### roadmap/studio/ — the chat-driven image Studio
- [studio/architecture.md](roadmap/studio/architecture.md) — the `/studio` program: slice ledger (slice 1 SHIPPED 2026-08-10), data model + invariants (prompt never serialized, images outlive sessions, the turn-row zero-balance queue), quality tiers, code map, tests
- [studio/feature-prompts.md](roadmap/studio/feature-prompts.md) — copy-pastable `/feature` prompts for slices 2–5, each self-contained for a fresh session

### roadmap/monetization/ — pricing & monetization strategy
- [pricing.md](roadmap/monetization/pricing.md) — proposed pricing tiers & monetization model
- [tier-subscription-planning.md](roadmap/monetization/tier-subscription-planning.md) — full planning reference for tiered-access + subscription billing (design; no subscription code exists yet)
- [monetization-opportunities.md](roadmap/monetization/monetization-opportunities.md) — brainstorm menu of *additional* monetization levers (image gen, voice, creator marketplace, …)
- [open-world-and-monetization-research.md](roadmap/monetization/open-world-and-monetization-research.md) — research dossier: open-world roleplay + monetization strategy input (not a build plan)

### roadmap/engineering/ — technical backlog & tech-debt *(not product roadmap)*
*(The 2026-08-22 audit archived the finished docs — Wave 6, wallet-reconciliation,
and the whole prompt-management set now live in `archive/`; open residue is in
[`BACKLOG.md`](BACKLOG.md).)*
- [testing-strategy.md](roadmap/engineering/testing-strategy.md) — automated-testing strategy. Adopted: fast-check + the §7 billing Tier-1 matrix (all done). Still open: Playwright, k6, `docs/USER-FLOWS.md`, the five heavy components, ~8 Tier-2/3 stragglers
- [image-pipeline-concurrency-and-memory.md](roadmap/engineering/image-pipeline-concurrency-and-memory.md) — §3.1–§3.3 shipped 2026-08-10 (semaphore, streamed `/img`, maxDuration); **§3.4 (job table + polling) is the open remainder**, gated on the §4 triggers
- [ssrf-request-filtering-agent-migration.md](roadmap/engineering/ssrf-request-filtering-agent-migration.md) — **unstarted**: replace the custom import-URL SSRF guard with `request-filtering-agent` (closes the rebinding TOCTOU)
- [dependency-upgrades-phase-2.md](roadmap/engineering/dependency-upgrades-phase-2.md) — **unstarted**: the Phase 2 isolated leaf-major bumps (transformers, sharp, lucide, js-yaml, TS 6); re-check §2.5 toolchain compat against Next 16 first

### roadmap/sillytavern-parity/ — remaining behavioral gaps vs. SillyTavern
*(ST is already removed; these are feature-gap wishlists, not a dependency.)*
- [st-parity-plan.md](roadmap/sillytavern-parity/st-parity-plan.md) — ordered plan to close remaining parity gaps
- [st-feature-gaps.md](roadmap/sillytavern-parity/st-feature-gaps.md) — checklist of ST features char still lacks

## archive/ — completed & historical *(NOT current truth — see [archive/README.md](archive/README.md))*
Finished refactor waves, executed migration plans, the SillyTavern decoupling record,
the loob→char rebrand, realized design docs (memory tier, discovery UX), and
implementation-time artifacts (build logs, plan-mode prompts, code-review notes, the
reusable character-card audit prompt). Kept for engineering history; consult
`architecture/`, `operations/`, `features/`, and `product/` for how the system actually
works today.
