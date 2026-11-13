# Documentation

Long-form docs for **char**, organized so it's obvious what is **current truth**
vs. **planned** vs. **finished history**.

**The rule that decides where a doc lives:** if it describes how the system works
*today*, it's in `architecture/` / `operations/` / `features/` / `product/`. If it
describes work *not yet built*, it's in `roadmap/`. If it's date-stamped, or a
record of a finished effort (an audit, a benchmark, a retro, a build plan, an
implementation prompt), it's in `archive/` — kept verbatim, staleness included.

---

## Start here

| You want to… | Read |
| --- | --- |
| **Build or change a feature** | [`feature-playbook.md`](feature-playbook.md) — the definition of done. **Read first.** |
| **Add a route, page, or admin surface** | [`architecture/auth.md`](architecture/auth.md) §12 (security invariants) + §13 (the gate matrix / route-group trap) |
| **Validate a request or a stored blob** | [`architecture/zod-validation.md`](architecture/zod-validation.md) |
| **Deploy** | [`operations/deployment.md`](operations/deployment.md) — **§0 is the executable agent runbook**, §0b is CI/CD |
| **See every open work item** | [`BACKLOG.md`](BACKLOG.md) — the one index; each line links to the doc that owns the detail |
| **Understand the product end to end** | [`product/platform-overview.md`](product/platform-overview.md) |
| **Pin or re-pin a model's provider** | [`operations/provider-selection.md`](operations/provider-selection.md) — the gates, the runbook, the pass bars |
| **Say "verified" honestly** | [`operations/verification-pitfalls.md`](operations/verification-pitfalls.md) |

## The layout at a glance

```
docs/
  README.md             ← this index
  feature-playbook.md   ← the definition of done — read before building anything
  BACKLOG.md            ← the ONE index of open work (each item links to its owning doc)
  architecture/         how the system works today (current truth)
  features/             how individual shipped features work (current truth)
  operations/           running & deploying the service (current truth)
  testing/              the testing programs and their decision records (current truth)
  product/              plain-language tours & pricing research (current truth)
  roadmap/              planned, NOT-yet-built work (proposals)
  archive/              completed & historical (NOT current truth)
  design_handoff_*/     design-tool artifacts (.dc.html canvases + assets)
```

> **Two trees are NOT current truth.** [`roadmap/`](#roadmap--planned-not-yet-built-work-proposals)
> is proposals; [`archive/`](#archive--completed--historical-not-current-truth) is finished history.

---

## architecture/ — how the system works today *(current truth)*

**Storage & data**
- [private-chats.md](architecture/private-chats.md) — private (zero-access) chats as built: the promise and its limits, threat table, key hierarchy/envelope/AAD, a private turn, the full plaintext-sink table, zero-retention routing, lifecycle, the verification programme, a "when you add…" checklist, known gaps. **Read before touching any chat code**
- [data-storage.md](architecture/data-storage.md) — what lives in Postgres vs. on disk, and why
- [storage-guarantees.md](architecture/storage-guarantees.md) — the durability/consistency guarantees the storage layer actually makes (advisory locks, `withChatTx`, CAS)
- [zod-validation.md](architecture/zod-validation.md) — the zod validation layer at every external boundary (write/read policy, the JSONB CHECK constraints)

**Auth, shell & URLs**
- [auth.md](architecture/auth.md) — multi-user auth (Better Auth, per-user isolation); §11 two-factor, **§12 the security invariants every new route/page must follow**, §13 gate architecture + the verified gate matrix, §14 patch posture
- [app-shell-and-navigation.md](architecture/app-shell-and-navigation.md) — how every page is framed: `AppNav` **is** the shell, mounted in **NINE** places through **ONE** definition (`src/components/app-shell.tsx`), full vs. rail variants, the guest sidebar, the nav theme tokens
- [url-inventory.md](architecture/url-inventory.md) — **the API URL scheme** (shipped 2026-08-21). §7 is the one-screen map of every API/byte route; **§10 is the rule set a NEW route must satisfy**
- [ui-url-inventory.md](architecture/ui-url-inventory.md) — **the BROWSER URL scheme** (shipped 2026-08-21). §2 maps all 70 pages with their params; **§11 is the rule set a NEW page must satisfy**
- [url-redesign-backlog.md](architecture/url-redesign-backlog.md) — what the two 2026-08-21 URL cutovers did NOT do; as of the 2026-08-22 audit only items 6 and 8 remain open, plus the eleven defects the migrations surfaced

**Money**
- [payments-billing.md](architecture/payments-billing.md) — prepaid wallet, metering, Stripe top-ups (decisions + cost model)
- [billing-reserve-and-reasoning.md](architecture/billing-reserve-and-reasoning.md) — the implemented money path: reserve → settle, the reasoning-reserve multiplier, webhook/alerting safeguards; §9 the promo ledger contract + the add-a-payment-provider runbook
- [promotions.md](architecture/promotions.md) — the promotion engine: redemption codes + top-up bonuses as provider-agnostic ledger constructs, expiring grants, every flow, the security model, the admin surface

**AI & prompts**
- [llm-tasks-and-flows.md](architecture/llm-tasks-and-flows.md) — **the reference for every AI call**: all registry tasks with inputs/outputs/model/pricing, the flows they belong to as stage graphs, the flow↔task matrix
- [token-usage-scenarios.md](architecture/token-usage-scenarios.md) — the short scenario-level map of every place the app spends LLM tokens (traced from code 2026-08-25); the deep per-task reference is `llm-tasks-and-flows.md`
- [prompts.md](architecture/prompts.md) — where the large LLM prompts live: the `src/lib/prompts/` seam, task→model bindings + BYOK policy, the fail-closed card-moderation policy
- [publish-screen.md](architecture/publish-screen.md) — the LLM content judgment on every publish (§10.1): what model judges on what instructions, chunking + the screen budget, verdict storage, every tuning knob
- [memory.md](architecture/memory.md) — **canonical** for the dynamic per-chat memory tier (the self-writing entity store + "Memory" panel): extraction, injection, the safety/rollback model
- [memory-pipeline.md](architecture/memory-pipeline.md) — end-to-end walkthrough of the **three memory tiers** and the exact prompt composition order (defers to `memory.md` on the entity store)
- [lorebooks.md](architecture/lorebooks.md) — how lore reaches a chat (global / character / persona binding), the data model, the entry editor, import→lorebook ingestion

**Shipped programs (cross-cutting contracts)**
- [community.md](architecture/community.md) — the community layer's technical contract (slices 0–8, all shipped): target schema, shared unions/zod seams, the gate matrix for public routes, the removal-cascade matrix, shared components. Per-feature truth lives in `features/`
- [studio.md](architecture/studio.md) — the `/studio` chat-driven image Studio (all slices shipped): data model + invariants (prompt never serialized, images outlive sessions, the turn-row zero-balance queue), quality tiers, code map, tests
- [image-generation-flows.md](architecture/image-generation-flows.md) — the complete inventory of every path that renders an image (chat ✨, avatar modal, studio turn/reference/retry, creator first portrait + batch, the three background loops, the admin playground, the CLI scripts) plus what only LOOKS like generation; the `generateImage()`/`renderImage()` seam rule
- [image-flows-audit-2026-09.md](roadmap/engineering/image-flows-audit-2026-09.md) — code audit of every image-generation flow + the shared seam (2026-09-09): no critical, 5 high (pending trips the breaker, 60 s pending poll, trait-change age floor, creator late-attach strands `running`, sibling retries re-fire platform portraits), seven cross-cutting themes, a fix-first list, §3.1 on the user-editable scene prompt (owned by design, not a jailbreak, the widest door + the consistency drift), per-flow "done correctly" evidence and test gaps

**Other**
- [chat-import-export.md](architecture/chat-import-export.md) — SillyTavern-**format** chat import + export: the real wire format, the mapping contract + swipe-invariant repair, the analyze→commit trust boundary, the untrusted-file security posture
- [design-token-mapping.md](architecture/design-token-mapping.md) — the arbitrary-value → token/utility mapping table. **Machine-parsed**: `npm run check:design-tokens` (in `test:guards`) compiles every replacement class in it against the real `globals.css`, so this table is executable, not prose

## features/ — how shipped features work *(current truth)*
- [character-editing.md](features/character-editing.md) — user-editable characters (v1): per-user lineage identity, edit/revert/clone-to-edit, per-chat snapshot pinning
- [humane-urls.md](features/humane-urls.md) — `short_id` alias columns give `/chats`, `/characters`, `/personas`, `/lorebooks` humane URLs, short-id-ONLY (a UUID URL 404s)
- [discover-page.md](features/discover-page.md) — the `/` layout: one ranked grid, spotlight as a grid cell, sections-as-chips, "Jump back in"
- [publish-to-discover.md](features/publish-to-discover.md) — admin publish/unpublish of characters to Discover (self-contained `published_character` catalog; no shared account)
- [image-studio.md](features/image-studio.md) — the paid image generator's UI: studio + priced generate, every money/safety state, the private library, the §10.3 set-as-avatar crossover
- [privacy-pass.md](features/privacy-pass.md) — the wallet-debited pass that entitles private chats: paid-only debit, renewal/grace/lapse/cancel, what a lapsed user can still do, emails, env, operator runbook
- [paid-characters.md](features/paid-characters.md) — admin-priced one-time character unlocks as built: the price ladder and timed sales, the one access predicate behind clone/remix/fork and the locked preview, the paid-only wallet purchase, refund and overdraft reversal, marketplace readiness, known gaps
- [community-profile.md](features/community-profile.md) — public profile `/u/[handle]` + **the public-page template** later community pages copy (PublicShell, crawlable consent overlay, the real-404 rule, AttributionChip)
- [persona-publishing.md](features/persona-publishing.md) — persona publishing + `/p/[id]`: the irreversibility modal, `publish_screen`, the §10.2 avatar + profile-avatar gates, versions, tombstones
- [community-social.md](features/community-social.md) — the social layer: reactions, content reports + the 24 h-SLA admin email, profile bios, "Use this persona", account-deletion tombstones
- [community-forks-comments.md](features/community-forks-comments.md) — forking a published story: the one fork flow, version pinning, the provenance banner, the Continuations shelf, the shared server-rendered `Comments`
- [character-publishing.md](features/character-publishing.md) — character publishing + `/c/[id]`: the one publish core behind two doors, versions as pinned cards, the §10.2 provenance gate, the multimodal `publish_screen`
- [character-remix.md](features/character-remix.md) — remix: the permanent version-pinning stamp, the H2 distinctness gate, lineage + family stats, the "+N variants" grid stacking
- [character-gallery.md](features/character-gallery.md) — image publishing + the gallery: the screen-less publish and its two-hop character resolution, the lightbox as a VIEW of `/c/[id]`, the tombstone byte-purge matrix
- [community-favorites-and-views.md](features/community-favorites-and-views.md) — favorites + view counting: the private ☆ whose privacy is structural (PK column order), `/favorites`, the view counter recorded during the public page's own render
- [community-inbox.md](features/community-inbox.md) — the notification inbox: the aggregation rule that IS a partial unique index, the bell across the shell mounts, `/inbox` marking itself read in its own render
- [community-browse.md](features/community-browse.md) — the browse surfaces: `/gallery` behind its `CHAR_GALLERY` launch flag, `/t/[tag]` (a tag has no table), the mixed character+image grid, clickable tag chips
- [community-moderation.md](features/community-moderation.md) — `/admin/moderation` as UI over the finished 7a cascade engine: grouping, the priority sort, blast-radius confirms, the report-affordance audit across all seven UGC surfaces
- [community-share-and-og.md](features/community-share-and-og.md) — share, OG cards & the sitemap: the ONE `/og/[kind]/[id]` route (7 kinds), `ShareSheet` on all five public surfaces, `/sitemap.xml` + `robots.txt`, the static URL guard
- [analytics-dashboard.md](features/analytics-dashboard.md) — the `/admin/analytics` dashboard (dependency-free SVG over direct SQL)
- [behavior-tracking.md](features/behavior-tracking.md) — PostHog layers: autocapture, masked session replay (18+ rules), server job-lifecycle events, the `activity` exit-state super-property
- [discord-growth.md](features/discord-growth.md) — the live Discord community funnel (navbar, the ask card in the attention slot — server-decided, post-value, dismissal sticks — nudges, showcase)
- [celebrations.md](features/celebrations.md) — confetti + the attention slot: `celebrate(preset)` as the ONE door to canvas-confetti, `showMoment` (one slot, priorities, hold rules), the one-time signup welcome via `?welcome=1`; achievements (`user_achievement`, the `unlockAchievement` seam, `/achievements`); server-owned moments (`user_moment`, `pendingMoments` — the ONE ask predicate, `GET/POST /api/moments`)

## operations/ — running the service *(current truth)*

**Deploy & environment**
- [deployment.md](operations/deployment.md) — the authoritative deploy guide; **§0 is an AI-agent runbook** (migrate → gated deploy → smoke), **§0b is CI/CD**: staging auto-deploy, SOPS/age env custody, rollback; then env, Docker, migrations, R2, GlitchTip
- [environment-replay-book.md](operations/environment-replay-book.md) — **the distilled do-it-again sequence** for a prod cutover or a fresh server: per-env value sheet, ⚙/🖱/⌨ phase markers, the execution-verified proof ladder, working cron lines, prod-swap deltas
- [db-migrations.md](operations/db-migrations.md) — how migrations are owned (Better Auth + Drizzle), bootstrapped, verified, rolled back
- [postgres-major-upgrade.md](operations/postgres-major-upgrade.md) — the major-version Postgres upgrade procedure
- [backups.md](operations/backups.md) — one-archive backup + scratch-only restore, verify & cron recipe
- [cloudflare.md](operations/cloudflare.md) — **the edge in front of prod**: the trusted-proxy hop count, origin lock-down, the geo-block that gates the first public page, the verification recipe
- [origin-lockdown.md](operations/origin-lockdown.md) — ✅ **CLOSED 2026-10-08**: the origin IP answered direct connections, bypassing Access/geo-block; now a Hetzner Cloud Firewall (`scripts/hetzner-firewall.sh`) admits 80/443 from Cloudflare only. The proof curl + re-verify recipe
- [staging-smoke-access.md](operations/staging-smoke-access.md) — how agents/scripts drive staging E2E through both walls (the Cloudflare Access service token + the seeded smoke user and minted session)
- [evals.md](operations/evals.md) — the paid scored eval harness (`npm run eval -- <flow>`): fixtures, judge pin, Langfuse dataset layout, baseline policy, money rules
- [langfuse-local-dev.md](operations/langfuse-local-dev.md) — run the local self-hosted Langfuse stack for dev (`npm run langfuse:up`), env setup, ports, `test:langfuse`, troubleshooting

**Money & pricing**
- [platform-cost-breakdown.md](operations/platform-cost-breakdown.md) — the dollar view of running Char: per-unit COGS, platform-paid overhead, payment-rail fees, fixed infra, unit economics, and the triggers that mean this file needs updating
- [ai-spend-tracking.md](operations/ai-spend-tracking.md) — the inventory of EVERY surface that burns provider money and whether it's charged / usage-recorded / COGS-recorded, plus the visibility gaps
- [novita-outage-2026-08-28.md](operations/novita-outage-2026-08-28.md) — **cured 2026-09-01 by the Runpod cutover** (§6.1 breaker, §6.2 reclaim sweeper and §6.3 second provider all shipped; Novita rows dormant): Novita accepts and never schedules our custom-checkpoint render tasks, so image generation is DOWN in prod; the evidence that rules out our key/balance/models/code, the full endpoint inventory (no sync escape hatch), the paste-ready support ticket, and the ordered plan (breaker → reclaim sweeper → second provider)
- [creator-build-together-host-2026-10-01.md](operations/creator-build-together-host-2026-10-01.md) — **fixed same day** (timeout usage row + `durationP90Ms` sweep metric, opener schema requires paragraphs + quoted dialogue, 30 s pin timeout; prod still needs the hand quarantine): a 24-member cast built in 90–155 s per member with one-paragraph, quote-less openers because OpenRouter served `char-concept` (glm-5.2) from Together (35–59 s into the 60 s stage timeout, JSON with paragraph breaks and quotes stripped); the ledger/Langfuse/GlitchTip diagnosis, why the host-health sweep is blind to a timed-out call, and the ordered fix (timeout usage row + duration metric → stricter opener schema → shorter first-attempt timeout)
- [vector-memory-missing-onnx-2026-10-30.md](operations/vector-memory-missing-onnx-2026-10-30.md) — **fixed on staging 2026-10-30, prod still on the broken July image**: every Docker image lacked `libonnxruntime.so.1`, so chat recall silently returned nothing; root cause, proof, the 3.5 GB batching trap, when recall actually reaches the model, why no check caught it, and what to verify on the prod deploy
- [image-model-pricing.md](operations/image-model-pricing.md) — image roster pricing: the **sell = 2× measured Novita cost** rule, the empirical measurement method, the re-measure runbook
- [image-provider-options.md](operations/image-provider-options.md) — **where renders should run** (survey 2026-09-09): Runpod vs Venice vs fal vs ModelsLab vs the big-lab models on price, our SDXL contract (seed/negative/img2img), adult-content terms and latency shape; verdict = YES switch to Venice as primary for txt2img ($0.01, sync, uncensored SDXL rows) — gated on the latency probe, never sole (two hosts always); Runpod kept for img2img + fallback, no active workers, big-lab only for the wholesome cohort; §3a = Venice throughput (20 req/min standard, 60 Partner, 429 → `rate_limited`) and the latency probe still to run
- [provider-selection.md](operations/provider-selection.md) — **THE reference for choosing OpenRouter hosts for a managed model**: the 8 principles (two hosts always, cost is a pin, NSFW is a gate, measure on the real prompt, verify with the ledger), the 10 hard gates, the two-host / `allow_fallbacks` rule, the price rule (undiscounted, worst time-of-day slot, worst PINNED host), the four NSFW layers, pass bars, the runbook (`npm run provider:survey` → forced-route probe → `prompt:ab`), the decision-record template, what the guards cannot see
- [pricing-and-profit.md](operations/pricing-and-profit.md) — **start here for money**: the one knob (`MARGIN_TARGET`), the cost-plus charge/hold/ceiling formulas with a worked turn, the market-tracking estimate, the flat prices, where profit is recorded, every guard and what it fires on, the honest list of what can still eat margin, and the levers in order
- [price-drift.md](operations/price-drift.md) — what happens when a provider reprices under a fixed sell price: the 2026-08-14 glm-5.2 incident, the guard layers, the alarm runbook, gaps G1–G10
- [billing-open-gaps.md](operations/billing-open-gaps.md) — the living "what's left" ledger across pricing/billing/observability/safety; the top open code gap is S1 (card-import moderation)
- [crypto-only-prod-deploy-assessment-2026-10-13.md](operations/crypto-only-prod-deploy-assessment-2026-10-13.md) — can `main` ship to production with NOWPayments as the only rail? Verified against the decrypted prod env, the live NOWPayments API and the prod host: the rail is ready, the deploy is blocked by PhotoDNA + R2, two client surfaces still post to Stripe, and prod sits 92 migrations behind
- [billing-audit-2026-10-11.md](operations/billing-audit-2026-10-11.md) — full money audit against code, live provider bills and all three databases: prod has $0 live revenue and phantom test-mode credit, Runpod image rows sell below the real bill, build-resume settles $0, measured unit costs per flow, and the profit model with scenarios
- [margin-integrity-remaining-work.md](operations/margin-integrity-remaining-work.md) — what survived the margin program after the 2026-08-17 simplification: the ordered operator runbook, the prod config to verify, and what we deliberately won't build
- [stripe-webhooks.md](operations/stripe-webhooks.md) — **the ONE Stripe webhook-event checklist**: all 9 events the Dashboard endpoint must subscribe to; update it whenever `dispatchStripeEvent` gains a case
- [stripe-survival-plan.md](operations/stripe-survival-plan.md) — the ordered payments-risk checklist: Dashboard profile → refund-on-request → EFW auto-refund → crypto rail → adult-processor application; §9 the shipped data-survival layer
- [promotions-runbook.md](operations/promotions-runbook.md) — running campaigns day to day: launch a code campaign / top-up bonus, monitoring + alerts, pause/end, the incident playbook, the verify commands

**Safety, legal & moderation**
- [moderation-runbook.md](operations/moderation-runbook.md) — **what to do when a report arrives**: the 24 h/72 h SLA, the NCMEC CyberTipline procedure + the 90-day preservation duty, manual removal/ban SQL, the DSA gap table. Drafted in-house, unreviewed by counsel
- [legal-risk-and-content-compliance.md](operations/legal-risk-and-content-compliance.md) — the engineer's legal-risk map: §0 recommended posture, the realistic risk ranking, the NSFW payments landscape, the image-screening vendor landscape, lawsuit case studies. **Not legal advice**
- [legal-compliance-action-plan.md](operations/legal-compliance-action-plan.md) — **the legal ACTION reference (2026-09-20)**: every claim in the three docs below re-verified against primary sources, 15 corrections to fold back, a 20-row code audit with `file:line`, the tiered action plan (legal hold, NCMEC/Cybertip, logged-out takedown intake, refusal set, admin audit, AI disclosure, SFW-for-anonymous, deny-list, paperwork), the owner decisions, and a verification log. Read this first; it is newer than the three below. **Not legal advice** Its execution plan: [roadmap/engineering/legal-resilience-plan.md](roadmap/engineering/legal-resilience-plan.md)
- [content-policy-legal-reference.md](operations/content-policy-legal-reference.md) — **the content-category reference (2026-09-19)**: every gate as built, the three enforcement classes (criminal / regulator / processor contract), the law by jurisdiction (Canada first, US, EU, UK, DE) with sources, card-network and processor prohibited lists, the category × surface matrix, the gaps list and the owner decisions. Written after the screen refused adult-sibling fiction on a rule nobody wrote. **Not legal advice**

**Testing & verification**
- [verification-pitfalls.md](operations/verification-pitfalls.md) — **read before saying "verified"**: ten checks that produced a confident WRONG answer on this repo (`ci:local` ≠ CI, `| tail` destroying exit codes, `numEnv("")` silently disabling a guard, …)
- [test-db-hygiene.md](operations/test-db-hygiene.md) — the ONE `wipeTestFootprint()` sweep every DB suite calls, and the `test:db-residue` guard that fails CI when a suite leaks rows
- [creator-consistency-benchmark-runbook.md](operations/creator-consistency-benchmark-runbook.md) — **how to RE-RUN the creator divergence audit + quality gate** after any creator prompt change: the procedure, the verbatim blind-judge rubrics, pass bars, judge-noise caveats

**Memory ops**
- [memory-cost-and-combined-pass.md](operations/memory-cost-and-combined-pass.md) — the owner's guide to memory-maintenance COGS: the `/admin/analytics` cost cards, the co-gated summariser+extractor, the optional combined pass and its A/B test

**Owner decisions & manual work**
- [operator-backlog.md](operations/operator-backlog.md) — **the owner's manual-task list**: everything that must be done by hand outside the repo, each item linking to the doc that owns the detail
- [pricing-and-providers-inputs.md](operations/pricing-and-providers-inputs.md) — **OWNER INTAKE, partly open**: every decision and value still blocking the pricing/provider work, each with why it's blocked and a recommended default
- [char-screen-margin-2026-08-17.md](operations/char-screen-margin-2026-08-17.md) — ⚠ **OPEN decision**: the platform-paid `char-screen` vision critic sits at 1.00× after an OpenRouter reprice; three options with commands and constraints
- [creator-near-twin-dedupe-2026-08-18.md](operations/creator-near-twin-dedupe-2026-08-18.md) — ⚠ **OPEN decision**: the creator's near-twin drop is DISABLED in code; what the disable costs and the three permanent replacements
- [default-model-migration-question.md](operations/default-model-migration-question.md) — ⚠ **OPEN decision brief**: should existing users be migrated onto a new default model?

## testing/ — testing programs *(current truth)*
- [visual-regression.md](testing/visual-regression.md) — the visual-regression program's **decision record**: the four viewports (derived from the breakpoint prefixes actually used), the auth-state × page-group matrix, the determinism recipe (own server, `CHAR_FAKE_*`, seeded-old timestamps), the short mask list, the Linux-container baseline rule, and the triage rubric
- [visual-testing-prompts.md](testing/visual-testing-prompts.md) — the 13 session prompts that build the program, with the progress tracker and dependency table. `scripts/visual-program.mjs` (`npm run visual:program`) runs them unattended.
- [visual-decisions.md](testing/visual-decisions.md) — the user's standing answers to the questions the program's sessions raise (branch, commits, pushing, money, the clock design, what escalates), plus answers to escalated questions
- [visual-triage.md](testing/visual-triage.md) — the visual-regression **fix list**: triaged findings per state group (stable `VT-NNN` IDs, severity per the rubric, capture path, likely component, status), the suspected systemic causes, and counts
- [device-checklist.md](testing/device-checklist.md) — the real-device pass to run before a release: a real iPhone (Safari), a real Android phone (Chrome), and a short iPad Safari pass, covering only what the emulated visual-regression gate structurally can't see (keyboard, safe-area, momentum scroll, pinch/swipe, scroll lock, the Stripe Element on real Safari)
- [mobile-a52-findings.md](testing/mobile-a52-findings.md) — the Samsung A52 real-device pass: findings M-1 … M-17, each with root cause, what shipped and what was not checked.
- [mobile-native-sessions.md](testing/mobile-native-sessions.md) — the six follow-up session prompts (system popups, keyboard hints, hover-only controls, leftover layout fixes, unchecked pages + install icon, page transitions), with the shared rules, a progress tracker and a Result block each session fills in.

## product/ — plain-language tours & pricing research *(current truth)*
- [platform-overview.md](product/platform-overview.md) — a complete plain-language tour of everything char does (user + admin + infra), for onboarding a contributor or partner. For engineering detail see `architecture/`
- [standout-features.md](product/standout-features.md) — the pitch: what we've built and why it wins, for founders/operators telling the story. **Marketing narrative, not engineering truth**
- [venice-ai-pricing-margins.md](product/venice-ai-pricing-margins.md) + [.csv](product/venice-ai-pricing-margins.csv) — competitor **image/video** pricing and margin research, plus open-weight substitutes for each closed model. Snapshot 2026-08-04
- [clod-llm-pricing.md](product/clod-llm-pricing.md) + [.csv](product/clod-llm-pricing.csv) — the CLōD **text LLM** catalogue: 28 self-hosted models on dynamic output pricing and 21 lab pass-throughs at a flat 1.05×. Snapshot 2026-08-10

## roadmap/ — planned, not-yet-built work *(proposals, not current truth)*
> **Start at [`BACKLOG.md`](BACKLOG.md)** — the one verified index of everything still
> open. When a roadmap doc ships, it moves to `archive/` and its still-true content
> graduates to `architecture/` or `features/`.

- [roadmap.md](roadmap/roadmap.md) — the ordered priority list for what to build next (with a shipped section)
- [image-storage-and-moderation.md](roadmap/image-storage-and-moderation.md) — avatar storage shipped (character avatars in the R2 blob store since 2026-10, persona avatars Postgres `bytea`); the P0 CSAM **hash-match screen on uploads shipped 2026-10-08** but is not live until the owner's PhotoDNA key lands (operator-backlog); the AI-classifier half remains open
- [engineering/csam-evidence-capture-and-preservation.md](roadmap/engineering/csam-evidence-capture-and-preservation.md) — what a CSAM upload match records today, what US/Canadian law asks to preserve, and the proposed evidence-capture slice (original file, upload IP, encrypted quarantine, legal hold)
- [character-editing-and-revisions.md](roadmap/character-editing-and-revisions.md) — v1 shipped (see `features/character-editing.md`); this now tracks only **Phase 2** named revisions. §0–§9 are preserved as the v1 as-built record
- [community/slice-3a-followups.md](roadmap/community/slice-3a-followups.md) — the open residue of the otherwise-complete community program: §3 production ops gates, §4 the publish-anonymously decision, §5 publish-after-edit friction

### roadmap/engineering/ — technical backlog & tech-debt *(not product roadmap)*
- [image-flow-attribution-audit.md](roadmap/engineering/image-flow-attribution-audit.md) — **data audit (2026-10-16)**: can the database say how many images came from the Studio, chat or character generation? No — `generated_image` has no flow column; the flow lives only in a best-effort analytics event (since 2026-09-03, chat and card portraits share one name), a partial render-task table and a ledger category that the creator's `build:` pseudo session id gets wrong. Root fix: a required `origin` union at the seam, stamped on the row, with the achievement and spend category derived from it; no backfill (dev stage), legacy rows read NULL
- [image-origin-execution-sessions.md](roadmap/engineering/image-origin-execution-sessions.md) — **paste-able session prompts (2026-10-16)** executing the audit above: Session 1 the origin at the seam (union, required input, `generated_image.origin`, five callers, achievement + spend category derived, the `build:` pseudo session id removed), Session 2 the event props + the admin images-by-origin chart, Session 3 an independent `/qa` pass; status board + per-session leftovers
- [attention-moments-execution-sessions.md](roadmap/engineering/attention-moments-execution-sessions.md) — **paste-able session prompts (2026-10-15)**: the audit of how the signup welcome, achievement toasts, the Discord invite modal and the consent gate collide, the decisions (ONE attention slot with priorities + hold rules, the Discord ask as a non-blocking card after the first message, server-owned `user_moment` state, dismissal = forever, guild-membership detection), and four sessions with model/effort/mode, a status board and per-session leftovers
- [open-items-2026-10-17.md](roadmap/engineering/open-items-2026-10-17.md) — **the CURRENT "what is still open" list** (2026-10-17): every leftover from the 2026-10-14 → 10-17 docs (DB OOM, tick timeout, image origin, moments Sessions 1–8, celebrations, signup credit) verified against the code and ranked A (do first, prod) → B (core-flow bugs) → C (trust: image origin, visual baselines) → D (later) → E (owner decisions) → F (before release); items the notes still list but the code already fixes are marked resolved. Supersedes the 10-07 audit for these areas.
- [open-items-audit-2026-10-07.md](roadmap/engineering/open-items-audit-2026-10-07.md) — **START HERE for "what is still open"**: every doc's TODOs / deferred / follow-up / `- [ ]` items verified against the code on 2026-10-07 and classified OPEN / STALE / UNVER with `file:line` evidence — §1.0 the single urgency ranking (P0 now / P1 this month / P2 schedule / P3 decide-or-park, 56 numbered rows), §1.0b an action card per P0/P1 item (source doc §, target `file:line`, fix shape, the suite to run), §1.1–1.7 the detail by area (security, money, data, legal code halves, ops, UX, deferred engineering), §2 the stale rows each doc should strike, §3 the per-doc raw sweep, §4 a suggested order of attack. Re-run its §0 method rather than re-deriving
- [legal-resilience-plan.md](roadmap/engineering/legal-resilience-plan.md) — **the legal-resilience execution plan (2026-09-20)**: every Code/Docs item of the action plan's Tier 1–2 (T1-1…T2-7) mapped onto the tree with `file:line`, the §4 owner decisions batched, the owner checklist, the cross-cutting design (ONE legal-hold predicate over nine destructive doors, ONE SLA clock, ONE SFW resolver, ONE screen-decision writer), thirteen ordered slices with estimates, a first-slice runbook (S1 legal hold + S2 logged-out `/report`), the audit errata, Tier 3 planned on the 2026-09-20 owner decisions (all defaults), and a self-contained execution prompt per slice
- [testing-strategy.md](roadmap/engineering/testing-strategy.md) — the automated-testing strategy. The §7 billing Tier-1 matrix is done and in CI; still open: Playwright, k6, a `docs/USER-FLOWS.md` (never written), the five heavy components
- [image-pipeline-concurrency-and-memory.md](roadmap/engineering/image-pipeline-concurrency-and-memory.md) — §3.1–§3.3 shipped 2026-08-10 (semaphore, streamed `/img`, maxDuration); **§3.4 (job table + polling) is the open remainder**, gated on the §4 triggers
- [ssrf-request-filtering-agent-migration.md](roadmap/engineering/ssrf-request-filtering-agent-migration.md) — **unstarted**: replace the custom import-URL SSRF guard with `request-filtering-agent` (closes the rebinding TOCTOU)
- [private-encrypted-chats.md](roadmap/engineering/private-encrypted-chats.md) — **research + decision log (2026-10-12); BUILT slices 1–4 on 2026-11-12/13 — as-built: `architecture/private-chats.md`, `features/privacy-pass.md`**: how to make a chat unreadable even to admins — zero-access at rest with a user-held key (Proton/Bitwarden key hierarchy, AES-256-GCM + PBKDF2/Argon2id per OWASP, recovery key, passkey PRF), the honest limit that the model must see plaintext during a reply (Lumo's transient no-log model vs. Apple PCC / WhatsApp Private Processing attested enclaves), the plaintext-sink inventory this codebase must dark (traces, memory, admin viewer, search, export, provider ZDR), the §7 verification programme (static guard + CI canary leak test + open source/audit/published build hashes), owner decisions and a four-phase plan; **§11 (2026-11-12)** adds the product side — sold inside the Privacy Pack, wallet-debited pass vs. Stripe recurring (open), read-only on lapse, the private/public crossing rules, emails, account events
- [character-consistency-lora.md](roadmap/engineering/character-consistency-lora.md) — **parked**: per-character likeness LoRAs (traits = prompt anchoring, identity = LoRA), the base-family binding rule, the seed-set → train → load flow, and the two cheap dev-pod tests to run first
- [runpod-image-generation.md](roadmap/engineering/runpod-image-generation.md) — the image provider is Runpod serverless (ComfyUI worker + `char-vol`) since 2026-09-01: architecture, the 7-row roster + verified samplers, the volume layout, endpoint knobs, measured cold/warm timings, the licensing posture, what's still open
- [llm-prompt-flow-audit-and-optimization.md](roadmap/engineering/llm-prompt-flow-audit-and-optimization.md) — **the LLM prompt inventory**: every model call site and how its request is built, a flow-by-flow assessment with stable finding IDs (C1, F2, ST1…), the symptom→root-cause table, the plan (all shipped) and **§4.1 what is still open**; re-verified 2026-09-04
- [chat-room-design-audit-2026-09.md](roadmap/engineering/chat-room-design-audit-2026-09.md) — ✅ **SHIPPED (2026-09-15)**: every finding closed across execution sessions 1–9. The 2026-09-14 chat-room UI/UX review — the owner's nine points (zen hidden, no sheet door, two image behaviours, new-chat in the dropdown, ⓘ in the header, header vocabulary, tiny memory button, zen design, ⋯ menu) plus banner stacking, transcript density, mobile art crop and popover primitives; stable IDs (H1…A5), a suggested order, evidence screenshots beside it
- [discover-character-overlay-audit.md](roadmap/engineering/discover-character-overlay-audit.md) — **✅ shipped 2026-09-15**: the 2026-09-14 review of the Discover card → character sheet overlay (`@modal/(.)c/[id]`): three root causes (portal dialogs stack UNDER the `z-60` overlay, stacked Escape listeners close everything at once, links to other `(public)` pages navigate BEHIND the still-mounted slot) + F1–F18 with measurements, stable IDs, fix directions, a suggested order and the exact re-verify checks
- [discover-character-overlay-execution-sessions.md](roadmap/engineering/discover-character-overlay-execution-sessions.md) — the audit's execution log: a status board (six sessions, in order, each with model + effort + mode) and each session's paste-able prompt with its verify / commit / merge / push / tick footer, plus a Leftovers slot the agent fills; Session 6 numbered every leftover (L1–L28), triaged them and recorded the final §4 re-verify
- [chat-room-design-execution-sessions.md](roadmap/engineering/chat-room-design-execution-sessions.md) — the audit's execution log: a status board (sessions 1–9, all ✅) plus each session's paste-able `/feature` prompt with model + effort, the verify/commit/merge/tick footer, and a Leftovers slot the agent fills
- [platform-ux-audit-2026-09-21.md](roadmap/engineering/platform-ux-audit-2026-09-21.md) — ⚠ **OPEN**: the 2026-09-21 whole-product UX audit (guest + member, desktop + phone): the core loop is kept as-is; findings with stable IDs — N1–N3 sidebar taxonomy (15 rows, four image/feed nouns), C1–C3 creator-index vocabulary (mono status lines, "stalled", the priced deal chip), G1 consent wall, S1 Settings opens on Prompt, L1 the sidebar clips Settings at 896–1000 px (measured), K1–K3 card grammar (library vs Discover, raw tags, personas `confirm()`), T1 a 37-tag image prompt as public taxonomy + the stoplist gap; §0 file map with `file:line`, §5 eight ordered slices, §6 invariants, §7 verification recipe, §9 re-runnable queries, screenshots beside it
- [cast-page-ux-audit-2026-09-16.md](roadmap/engineering/cast-page-ux-audit-2026-09-16.md) — ⚠ **OPEN**: the 2026-09-16 cast-page (`/ideas/<ref>/cast`) UI/UX + bug audit — B1–B13 confirmed bugs (retired image model frozen on the build row makes portrait retry fail in <10 ms and unreported, a frozen seed above Venice's ceiling 400s forever, retry-navigates still live, two retry layouts, a stuck unborn draft, an open page never shows a new member, contradicting failure copy) with fix shapes validated live on the owner's rows (§9 repairs), two real builds filmed through every state (§3.4 timeline), §3 the owner's UX points verified on screen (no description on the Ready card, first message owns the card, three equal doors, amber "· draft" placeholder, breadcrumbs, hover-only portrait controls), §4 guideline hits, §5 the rework order, §6 re-runnable queries
- [creator-one-idea-page-2026-09-22.md](roadmap/engineering/creator-one-idea-page-2026-09-22.md) — **PROPOSAL, unbuilt**: fold the cast page into the idea page (one home per idea): the two-page problem, what main keeps (Ready card, filmstrip, one poller, `IdeaSentence`), what the parked `creator/takes-grid` branch built and why it missed (thin tile, one ragged grid), the two-section layout, what to salvage (lens label → migration 0092, Build-without-navigation + tests), the file list and owner decisions; wireframe linked
- [search-no-match-audit-2026-10-11.md](roadmap/engineering/search-no-match-audit-2026-10-11.md) — ⚠ **OPEN**: what every search box shows when nothing matches: S1 the chat Memory drawer shows nothing (confirmed bug), S2 seven list surfaces have no create action, S3 `/s` searches only on Enter, S4 `/studio` page ignores the finder query; the `/studio` finder is the pattern to copy
- [creator-flow-flaws-2026-09.md](roadmap/engineering/creator-flow-flaws-2026-09.md) — ⚠ **OPEN**: the 2026-09-04 character-creation flaw audit — angle-driven role/gender drift in the deal, prose-on-booru portraits, the Ready-card retry that navigates, SFW-erased cards; evidence queries + per-flaw fixes, the reference for the fix sessions
- [llm-audit-execution-sessions.md](roadmap/engineering/llm-audit-execution-sessions.md) — the audit's execution log: the status board (sessions 1–10c, all ✅) plus each session's paste-able prompt, measured results and leftovers
- [dependency-upgrades-phase-2.md](roadmap/engineering/dependency-upgrades-phase-2.md) — **unstarted**: the Phase 2 isolated leaf-major bumps (transformers, sharp, lucide, js-yaml, TS 6); re-check §2.5 toolchain compat against Next 16 first

### roadmap/monetization/ — pricing & monetization strategy *(none of it is built)*
- [pricing.md](roadmap/monetization/pricing.md) — the proposed pricing tiers & monetization model
- [tier-subscription-planning.md](roadmap/monetization/tier-subscription-planning.md) — the full planning reference for tiered-access + subscription billing (design only; no subscription code exists)
- [monetization-opportunities.md](roadmap/monetization/monetization-opportunities.md) — a brainstorm menu of *additional* monetization levers (image gen, voice, creator marketplace, …)
- [open-world-and-monetization-research.md](roadmap/monetization/open-world-and-monetization-research.md) — a research dossier: open-world roleplay + monetization strategy input (not a build plan)
- [signup-credit-and-onboarding-funnel.md](roadmap/monetization/signup-credit-and-onboarding-funnel.md) — recommended signup credit amount ($2) + a milestone-drip onboarding flow vs. a flat grant (design only)
- [paid-characters.md](roadmap/monetization/paid-characters.md) — **findings + proposal (2026-10-13); BUILT 2026-11-13 — as-built: `features/paid-characters.md`**: admin-priced one-time character unlocks — every door a non-owner uses to obtain a character today (one clone unlocks everything), the billing primitives an unlock reuses, what peers and asset marketplaces do (nobody in AI chat sells characters; Steam paid mods vs Creation Club), the three pre-existing bypasses to close first (imported avatars carry the full card), the wallet-funded design (`price_micro` + `character_unlock` + ONE predicate on four copy doors + lineage stamp for revocation), EU/UK withdrawal consent + AB 2426 "Unlock" wording, refund/chargeback revocation, the D1–D17 owner decisions, phases, the test plan, and §10 the self-review gaps (trial, ranking, off-sale state, re-clone bug, lorebooks, pay-twice copy, screen verdicts, price audit)
- [growth-funnels-2026-10-01.md](roadmap/monetization/growth-funnels-2026-10-01.md) — **findings, unbuilt**: the funnels NOT on the platform after the guest Studio shipped — ranked F1–F14 (guest chat, story continuation, organic-signup landing, first-chat credit, first top-up bonus, BYOK at failure, social-event + balance-exhausted + lapsed emails, referral credits, creator earnings loop, publish-at-success, the admin funnel view) with §0 the baseline of what exists and §6 the invariants every door must keep

### roadmap/sillytavern-parity/ — remaining behavioral gaps vs. SillyTavern
*(ST is already removed; these are feature-gap wishlists, not dependency work.)*
- [st-parity-plan.md](roadmap/sillytavern-parity/st-parity-plan.md) — the ranked plan to close the remaining parity gaps
- [st-feature-gaps.md](roadmap/sillytavern-parity/st-feature-gaps.md) — the checklist of ST features char still lacks

## design_handoff_*/ — design-tool artifacts *(reference; leave in place)*
Each folder is a self-contained package: `.dc.html` canvases plus the `support.js`
and `assets/` they need. **Open them in a browser, and keep each folder together —
moving the files breaks the canvases.** They are visual references, not production code.
- [design_handoff_hifi/](design_handoff_hifi/README.md) — the nine-surface hi-fi pack (community, character page, chat publishing, nav, moderation, personas, profile, retention, image studio) in the shipped dark theme
- [design_handoff_character_creator/](design_handoff_character_creator/README.md) — creator v2 wireframes + hi-fi. **Its own README flags that the URL scheme and screen flow were superseded** by the 2026-08-19 creator domain rework; the visual/copy specs still stand
- [design_handoff_image_studio/](design_handoff_image_studio/README.md) — the Image Generation Studio v2 wireframes + hi-fi (the layout of record for `/studio`)
- [design_handoff_image_entry_points/](design_handoff_image_entry_points/README.md) — how users find, see and return to the studio: chat filmstrip, sidebar, Discover cards, character page
- [design_handoff_lightbox/](design_handoff_lightbox/README.md) — the published-image lightbox redesign on the public character page

## archive/ — completed & historical *(NOT current truth)*
Finished audits, benchmarks, retros, executed migration plans, shipped-program
ledgers, and one-shot implementation prompts — kept **verbatim** for engineering
history, staleness included. **Full index: [archive/README.md](archive/README.md).**
