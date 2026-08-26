# Margin integrity — implementation prompts

> **2026-08-17 — simplified.** The margin subsystem was cut back by owner decision: the R2 auto-breaker, the daily catalog sweep (`margin-watch.ts`), price history (`provider_price_history`), the 1-day window, the trailing-median COGS baseline, the blind-streak/unresolved trackers and the promo-funded stamp were REMOVED (see git history). What runs now: the write-time price guard, the per-debit `negative-margin` / `wallet-went-negative` alerts, and ONE daily billing-watch tick (7d realized sweep + absolute $10/day platform-COGS cap + Monday heartbeat). Sections below describing removed machinery are historical.


> **How to use.** Six rounds, one per fresh agent session, in order — each round
> ends verified and committed. Paste one "PROMPT" block per session, verbatim.
> Do not merge rounds: the money-path changes (2 and 4) need a focused context.
>
> **These prompts are self-contained for a Claude Code session running in THIS
> repo** (they direct the agent to read the plan docs and code in-repo, and
> CLAUDE.md loads automatically). They are NOT usable in a chat without the
> repo checked out. A running dev stack (colima + postgres) is needed for the
> db-backed tests in rounds 2, 3, 5, 6.
>
> **Branch:** all rounds happen on ONE branch, `margin-integrity`, branched off
> `main` in Round 1 and reused by every later round. Each prompt states its
> preconditions — artifacts an earlier round must have landed. If a
> precondition is missing, the agent STOPS and reports instead of building on
> the wrong baseline.
>
> **Model / effort:** Opus 5. Effort **high** for rounds 1, 3, 5, 6; **xhigh**
> for rounds 2 and 4 (the promo-stamp ordering trap and the cross-producer type
> seam are the two places a subtle mistake silently corrupts margin data).
>
> **Plan mode: not needed.** The plan document IS the approved plan — every
> design decision is already made and owner-signed (§6, N1–N10); do not
> re-propose it. The only open design choices are small and named in their
> prompts (round 3: the tripped-state home; round 4: the exact seam
> signature) — for those, state the chosen shape in one paragraph and proceed;
> reserve a blocking question for a genuine conflict between the plan and the
> code as found.
>
> Source of truth for every round: `docs/archive/margin/margin-integrity-plan.md`
> (the plan, incl. amendments N1–N10 and the owner decisions in §6),
> `docs/operations/price-drift.md` (incl. §5a), and
> `docs/archive/margin/margin-plan-review.md`. The agent must re-verify cited
> line numbers — code may have moved since the plan was written.

---

## Round 1 — P0: the alert path (prove it, harden it, throttle it)

**Model: Opus 5 · effort: high · normal mode (no plan mode)**

```
Implement P0 of docs/archive/margin/margin-integrity-plan.md — the alert-path
hardening. Work on branch `margin-integrity` (create it off main; if it
already exists, use it). Read the plan's §4 P0 (all four numbered changes,
including N1 and N6), §3 (principles), and price-drift.md §4 "Verify the alert
path" FIRST, then read the current code before writing any:
src/lib/report-error.ts, src/lib/billing/margin-watch.ts,
scripts/check-env.mjs, scripts/deploy.sh, src/instrumentation-node.ts.

Build, in this order:

1. DISCORD_BILLING_WEBHOOK_URL becomes REQUIRED in production env validation
   (scripts/check-env.mjs): absent in a prod-mode env file = ERROR, malformed =
   ERROR (today absent is silent and malformed only warns — that inversion is
   the bug). Staging/dev: keep optional.
2. A live preflight (pattern: scripts/stripe-preflight.mjs, wired into
   deploy.sh the same way): POST a ping to the webhook. 401/404 = proven
   misconfig = BLOCK the deploy. Network error / 5xx / 429 = WARN and continue
   (a Discord outage must never block a security deploy).
3. N1 — throttle in alertPaymentAnomaly (src/lib/report-error.ts): at most one
   Discord POST + one Sentry event per (scope, dedup key) per ~10 minutes,
   in-process. The next allowed post carries a suppressedCount for what was
   dropped. console.error stays UNTHROTTLED (logs are the lossless record).
   Dedup key: derive per scope so distinct problems never suppress each other —
   negative-margin keys on the model (meta model/modelId), wallet-went-negative
   on userId, default = scope+refId. The throttle must never throw (same
   never-throw contract as the rest of the module).
4. N6 — detector-death alert: runCatalogMarginSweep returns pricingUnavailable
   and nothing watches it. Track consecutive unavailable sweeps; at >= 3, fire
   ONE alertPaymentAnomaly("margin-watch-blind", ...) (subject to the throttle).
5. Weekly heartbeat: one Discord message from the sweep scheduler — models
   checked, worst price/cost ratio + which model, priced-debit count trailing
   7d, and the pricing-fetch health (last success, unavailable streak). Reuse
   the existing Discord path in report-error.ts; do not build a new channel.

Constraints: no new infrastructure, no migration. Follow CLAUDE.md conventions
(env flags via env-flags.ts, single-source constants, never swallow the load
error). Do NOT deploy and do NOT touch prod.

Verify before reporting: npm run typecheck && npm run lint && npm run
test:guards all clean. Extend src/lib/report-error.test.ts for the throttle
(distinct scopes don't cross-suppress; same key suppresses; suppressedCount
carried; never throws) and add coverage for the streak logic. Run the
env-contract checks (npm run check:env against .env.production.example-shaped
input) proving absent-webhook-in-prod now fails. Then print, for the operator,
the exact prod verification steps from price-drift.md §4 (you cannot run them —
say so plainly).

Update docs in the same round: .env.production.example,
docs/operations/deployment.md §0 if the deploy gained a step,
billing-open-gaps.md §O1/§O8, and tick ONLY the fully-done items in the plan's
§8 checklist. Report honestly what is tested vs not, then commit via the
git-committer agent.
```

---

## Round 2 — P2 + P1: the policy constants and the realized-margin sweep

**Model: Opus 5 · effort: xhigh · normal mode** — the round with the promo-stamp ordering trap

```
Implement P2 and P1 of docs/archive/margin/margin-integrity-plan.md — the margin
policy module and the realized-margin sweep, INCLUDING the folded amendments
R1 (with N9), R3, R8, N3, N5, N8, N10, and the "alert carries its own remedy"
bullet. Work on branch `margin-integrity`. PRECONDITIONS (plan P0, an earlier
session): the throttle exists in src/lib/report-error.ts (alertPaymentAnomaly
dedupes per scope+key) and the weekly heartbeat is scheduled from the
margin-watch scheduler. Verify both in code before starting; if either is
missing, STOP and report — do not build the sweep against an unthrottled alert
path. Read the plan's §4 P1 + P2, §4b R1/R3/R8, §4c, and price-drift.md §5a
FIRST. Then read the code: src/lib/billing/margin-sql.ts, wallet.ts (applyLedger
+ consumePromoRemaining — READ THE ORDERING), wallet-analytics.ts,
margin-watch.ts, provider-snapshots.ts, instrumentation-node.ts, and every
debit producer's meta shape (chat-billing.ts, memory/chat-summarisation.ts,
entity-extraction/index.ts, prompts/task-executor.ts, characters/creator-deal.ts,
characters/creator-build.ts, images/generate.ts).

Build, in this order:

1. src/lib/billing/margin-policy.ts (pure, no db import — mirror ./timing):
   MARGIN_TARGET=2.0, MARGIN_WARN=1.5, MARGIN_FLOOR=1.0,
   BREAKER_LOSS_FLOOR_MICRO_PER_DAY=5_000_000, the volume-floor constant, and
   suggestedPriceMicro() = round-UP-to-a-dime(MARGIN_TARGET x list rate per 1M),
   per price-drift.md §5a. Drift-guard test pinning the constants (the
   SAFETY_MARGIN pattern) so a bare 1.5/2.0 literal can't reappear at consumers.
2. R1+N9 — the promo stamp. consumePromoRemaining (wallet.ts) returns the
   consumed µUSD; applyLedger then UPDATEs the just-inserted ledger row's meta
   (jsonb merge, promoFundedMicro) in the SAME transaction. DO NOT move
   consumePromoRemaining before the insert and DO NOT pass the value via
   opts.meta — the insert-first ordering IS the idempotency guard; reordering
   double-consumes promo on a replayed (source, refId) debit. Extend the
   existing promo/wallet test suites: stamped amount correct across multiple
   grants, zero when no promo, absent on replayed debit, replay does not
   re-consume.
3. P1 — src/lib/billing/realized-margin-watch.ts, shaped like
   provider-snapshots.ts (daily, advisory-locked, env-interval knob, scheduled
   in instrumentation-node.ts). Pure core findRealizedMarginRisks(rows) +
   impure runner. Spec, exactly:
   - Grouping (N8, verified shapes): product = COALESCE(meta->>'kind','chat');
     model = COALESCE(meta->>'model', meta->>'modelId'). Never group by ledger
     `source` (it is 'inference' for tasks/creator/images alike). Creator rows
     have NO model key — they group by kind only.
   - Two windows (R3): trailing 7d AND trailing 1d over the same SQL. 7d ratio
     vs thresholds catches erosion; 1d-far-below-7d divergence catches a step
     change in ~24h. EACH window applies its own volume floor.
   - Volume floor on max(revenue, cost) (R8), never revenue alone.
   - Blended ratio (revenue/cost over priced debits) DRIVES the alert severity
     (N3); cash-funded ratio (revenue minus promoFundedMicro) is REPORTED in
     the payload, never enforced on. Also report the estimated-COGS fraction
     (baseCostEstimated) and the promo fraction.
   - Alert once per (scope, group) per SWEEP RUN (N5) — no alerted-once-
     per-process set. Daily cadence = R6's daily re-alert for free. The
     alertPaymentAnomaly throttle (plan P0/N1) handles bursts.
   - Scopes: realized-margin-loss (< MARGIN_FLOOR, critical),
     realized-margin-thin (< MARGIN_WARN, warning).
   - The remedy in the payload: for token-catalog groups, compute
     suggestedPriceMicro from the pinned backend's live list rate (the sweep
     can reuse fetchOpenRouterPricing) and name the cheapest alternative
     configured backend. Flat products get the re-measure runbook pointer
     instead.
   - N10: note in a comment that refund rows are deliberately not netted
     (known small overstatement).
4. The existing weekly heartbeat (in the margin-watch scheduler, from P0)
   gains the unresolved count: "N groups still below floor, oldest X days"
   (R6).
5. Fix the stale margin-sql.ts:20 comment: image debits set baseCostMicro
   CONDITIONALLY (spread on costMicroPerImage != null) — say exactly that.

Verify: npm run typecheck && npm run lint && npm run test:guards. Vitest over
the pure core with fixtures: underwater, thin, healthy, below-volume-floor,
all-estimated, 1d/7d divergence, creator-group-without-model. The aggregation
SQL must be EXECUTED at least once against the dev DB (CLAUDE.md rule 15 — tsc
cannot validate raw SQL), via a db-backed test that seeds ledger rows and calls
wipeTestFootprint() in teardown (rule: never hand-rolled cleanup). Run npm run
db:explain on the new ledger aggregation at --rows 200000 (rule 14) and report
the verdict; if it seq-scans, say so and propose the index rather than shipping
one unreviewed. Run npm run test:billing. Update the plan checklist + report
honestly, then commit via git-committer.
```

---

## Round 3 — R2 + P8: the breaker and the platform-COGS alarm

**Model: Opus 5 · effort: high · normal mode**

```
Implement R2 (the circuit breaker — DECIDED: auto-trip, §6.7) and P8 (the
daily platform-COGS aggregate alarm) of docs/archive/margin/margin-integrity-plan.md.
Work on branch `margin-integrity`. PRECONDITIONS (plan P0–P2, earlier
sessions): src/lib/billing/realized-margin-watch.ts and
src/lib/billing/margin-policy.ts (incl. BREAKER_LOSS_FLOOR_MICRO_PER_DAY)
both exist. Verify before starting; if missing, STOP and report — the breaker
consumes the sweep's verdicts and cannot precede it. Read §4b R2 (the full N2
guardrail block), §6.7's decided parameters, §4b P8, and billing-open-gaps.md
§O2 FIRST. Then the code: realized-margin-watch.ts (the sweep whose verdicts
the breaker consumes), char-catalog.ts
(validateConfig, mutateCatalog, the enabled flag, loadCharConfig),
chat/prepare-chat-turn.ts:~210 (the 503 fail-closed path — verify it still
holds), scripts/catalog-seed.ts, billing/usage-log.ts + the usage_event schema,
and the extraction circuit-breaker (grep src/lib/memory + entity-extraction)
as the pattern precedent.

R2 — trip conditions, ALL required (this is the safety envelope, do not relax):
  - blended ratio < MARGIN_FLOOR on the 7d window, AND above the volume floor,
  - COGS non-estimated (estimated-fraction ~0 for the group),
  - absolute loss > BREAKER_LOSS_FLOOR_MICRO_PER_DAY ($5/day, from
    margin-policy.ts — never a bare literal),
  - the group maps to a catalog model with showToUsers: true, AND that model is
    NOT defaultModelId or extractionModelId.
Everything failing any condition = alert-only. Creator/build groups can never
auto-trip (no model key). Internal models: the alert links to /admin/prompts.

Trip mechanics:
  - Flip enabled: false through mutateCatalog ONLY (never a raw write — a raw
    write that skips validateConfig poisons every catalog load). Wrap in
    try/catch: a validation throw (e.g. the model IS the default) degrades to
    alert-only with a "wanted to trip, could not" alert.
  - An explicit, durable "breaker tripped" record (who/when/why/ratio) that
    survives restarts, is visible to an admin, and distinguishes breaker-
    disabled from admin-disabled. Choose the smallest durable home (a marker in
    the catalog doc vs a tiny table); if a table, that is a reviewed Drizzle
    migration per CLAUDE.md, and it is not user-keyed so test-cleanup.mjs is
    untouched — state that explicitly.
  - Trip alert: loud, un-suppressed by the alertPaymentAnomaly throttle
    (unique key), naming the model, the evidence, and the manual re-enable
    path.
  - Re-enable = the existing admin catalog editor; the tripped record is
    cleared when an admin re-enables.
  - catalog:seed --force clobbers admin state: make the seed path either warn
    when it would re-enable a breaker-tripped model, or trigger one immediate
    sweep after seeding (the cheaper of the two).

P8 — daily aggregate spend alarm on the existing daily-loop pattern: total
platform COGS per day = usage_event costUsd (screens/tasks) + ledger
baseCostMicro (priced debits); alert when today > ~3x the trailing median
(threshold via an env knob through env-flags.ts, default 3). One query, one
comparison, alertPaymentAnomaly("platform-cogs-spike", ...).

Verify: typecheck + lint + test:guards clean. Unit tests for the breaker's
guardrails — each ALL-conditions case: default-model group -> alert-only;
estimated COGS -> no trip; $4/day loss -> no trip; internal model -> no trip;
eligible model -> trips, record written, second sweep does not double-trip;
mutateCatalog throw -> degraded alert. A dev-DB integration test: seed an
underwater eligible model, run the sweep, assert the model 503s on a managed
turn afterwards (the prepare-chat-turn path) and disappears from clientCatalog.
P8: pure threshold test + one executed run against dev. Run npm run
test:billing and the catalog suites (scripts/billing-catalog-tests.ts family).
Update billing-open-gaps §O2/§O7 + the plan checklist, report honestly, commit
via git-committer.
```

---

## Round 4 — P3 + R4: COGS required at the debit seam

**Model: Opus 5 · effort: xhigh · normal mode** — a type-seam refactor across every money producer

```
Implement P3 (the DebitCogs union) and R4/N7 (image-COGS assertions) of
docs/archive/margin/margin-integrity-plan.md. Work on branch `margin-integrity`.
PRECONDITION (plan P1/R1, an earlier session): wallet.ts's applyLedger already
stamps promoFundedMicro onto debit rows (the consumePromoRemaining return-value
change). Verify before starting; if missing, STOP and report — this round
re-touches the same seam and must build on that state, not race it. Read §4
P3, §4b R4 + N7, and §1's G3 correction FIRST. Then the code: wallet.ts (settleTurn, debit,
recordSettleInputs, reconcileUnsettledReserves — note the reconcile REPLAYS
settle_meta from the DB, outside any compile-time seam), margin-sql.ts, and
all seven producers: chat-billing.ts, memory/chat-summarisation.ts,
entity-extraction/index.ts, prompts/task-executor.ts, creator-deal.ts,
creator-build.ts, images/generate.ts.

Build:

1. The union, exactly as the plan specifies:
     type DebitCogs =
       | { kind: "measured";  baseCostMicro: number }
       | { kind: "estimated"; baseCostMicro: number }
       | { kind: "none"; reason: string };
   Required at the debit seam: settleTurn / debit / recordSettleInputs take a
   cogs field; they merge it into the stored meta as the existing wire keys
   (baseCostMicro + baseCostEstimated — do NOT change the stored row shape;
   every SQL aggregate and historical row depends on those keys). "none" stores
   neither key plus a cogsNone reason for auditability. assertNever on the
   union. Every producer updated to pass its honest variant; the reconcile
   replay path keeps reading stored settle_meta as-is (document why it is
   exempt: it replays values already typed at record time).
2. Retire the three warning comments the type now enforces (creator-deal.ts,
   images/generate.ts, margin-sql.ts) — replace with one line pointing at
   DebitCogs.
3. Runtime assertion (cheap, in applyLedger or the seam): a "none" debit never
   carries baseCostMicro — keeps the analytics predicate and the type aligned.
4. R4 via P3: images/generate.ts must now CHOOSE — measured when
   costMicroPerImage != null, else an explicit {kind:"none", reason} — the
   silent spread is gone.
5. N7 — belt and braces at the catalog layer: image-catalog-seed.ts validation
   AND the boot-time image-catalog load both reject/flag a LIVE image model
   with null costMicroPerImage (dev fallback models may warn instead of fail —
   match the existing catalog validation posture).

Constraints: behavior-preserving for every existing priced debit — the stored
meta of a measured/estimated debit must be byte-identical to today's. tsc is
the primary test: the compile proves every producer chose a variant.

Verify: npm run typecheck && npm run lint && npm run test:guards. Run the FULL
money suites: npm test, npm run test:billing (all billing:* variants in
package.json), the creator + image suites. Add one test per union variant at
the seam (measured/estimated round-trip to the exact legacy keys; "none"
inserts cleanly, is excluded from pricedDebitPredicateSql, and trips the
runtime assertion if it smuggles a baseCostMicro). Diff a before/after settle
meta on a dev turn to prove byte-identity. Update the plan checklist +
billing-open-gaps §P5, report honestly, commit via git-committer.
```

---

## Round 5 — P4 + P5 + P6 + P7: the independent tail

**Model: Opus 5 · effort: high · normal mode**

```
Implement P4, P5, P6, P7 of docs/archive/margin/margin-integrity-plan.md — four
independent items. Work on branch `margin-integrity`. PRECONDITION (plan P2,
an earlier session): src/lib/billing/margin-policy.ts exists — P4's
--warn-below single-sources MARGIN_WARN from it. Verify before starting; if
missing, STOP and report. Read each item's section first, plus price-drift.md
§7 item 3 (P4's rationale) and docs/archive/benchmarks/glm-5.2-provider-benchmark.md
(P5's evidence). The four items share no state — build and verify in this
order:

P4 — split scripts/check-catalog.mjs exit behavior: a price below a DECLARED
cost: block (exit 1, ours, deterministic); below LIVE OpenRouter pricing only:
loud annotated WARN, exit 0 (a third party must not block main or a deploy —
the daily sweep owns live enforcement). Add --warn-below wired to MARGIN_WARN —
single-sourced from margin-policy.ts (the script loads TS via
scripts/ts-register.mjs like catalog-seed.ts does; if that is impractical, a
drift-guard test pins the duplicated literal — never an unguarded copy). Update
the CI workflow annotation if the job parses output.

P5 — pin OpenRouter routing, MANAGED CALLS ONLY: provider.order
["deepinfra","decart"], allow_fallbacks: true. CAUTION the plan does not spell
out: provider.ts serves BYOK users too — a BYOK user's own OpenRouter key must
NOT be routing-pinned by us. Thread the pin so only catalog-credential
(managed) calls get it. BEFORE relying on it: verify in the AI SDK OpenRouter
provider's current API where provider-routing options go, and verify whether
the SERVING host comes back in providerMetadata — if it does, record it into
settle meta beside realModel (servedHost); if it does not, say so and skip that
half rather than faking it. One live dev call (managed, cheap model) to prove
the pin + capture.

P6 — cost history: append-only table (observed_at, model_id, input_per_m,
output_per_m), one row per model per day, written from the daily sweep's
EXISTING /models fetch (no new fetch), pruned at ~1 year on the same loop.
Reviewed Drizzle migration per docs/operations/db-migrations.md; not
user-keyed, so test-cleanup is untouched — state it.

P7 — drift-guard test: committed snapshot of task -> pinned model id (the
prompt-task registry). On change, the failure message points at the flat-price
re-measure runbook (image-model-pricing.md pattern / creator-schema.ts) and the
price constants. Updating the snapshot is the deliberate unblock.

Verify: typecheck + lint + test:guards; run check-catalog against the example
YAML in both a declared-violation and a live-only-violation fixture and show
the exit codes; test:billing; the migration applied + rolled through npm run
db:setup on dev; P7's test red-then-green demo. Update deployment docs +
.env.production.example if anything operator-visible changed, tick the plan
checklist, report honestly, commit via git-committer.
```

---

## Round 6 — full verification and closeout

**Model: Opus 5 · effort: high · normal mode**

```
Verification round for the margin-integrity implementation. Work on branch
`margin-integrity`. PRECONDITIONS: the full delivery from earlier sessions —
src/lib/billing/margin-policy.ts, realized-margin-watch.ts, the breaker, the
DebitCogs union in wallet.ts, the check-catalog split, the cost-history table.
If any is missing, STOP and report which — this round verifies, it does not
backfill. Build nothing new unless a check below fails. Read
docs/archive/margin/margin-integrity-plan.md §8 (the checklist) and §4c, then
verify the WHOLE delivery adversarially:

1. Static: npm run typecheck && npm run lint && npm run test:guards, then npm
   test and every test:billing* suite, then npm run ci:local. All clean or
   explain exactly what is red and why.
2. Checklist audit: walk the plan's §8 item by item; for each ticked item find
   the code + its test and cite file:line. Untick anything you cannot prove.
   Items that are operator-only (prod env, prod sweep run, §6.4/§6.8 queries,
   staging live-fire) go into a final "operator actions" list — they are NOT
   yours to tick.
3. Live-fire on dev (never prod): with the dev stack up, under-price one
   catalog model via the admin editor, run the realized-margin path end to end
   with seeded ledger rows, and observe: the sweep alerts once per run with the
   suggested price in the payload; the throttle suppresses a synthetic flood of
   negative-margin anomalies without suppressing a distinct scope; the breaker
   trips an eligible model (and refuses an ineligible one), the model 503s and
   leaves the picker, admin re-enable clears the tripped record. Then REVERT
   the dev catalog edit.
4. Fault injection: point DISCORD_BILLING_WEBHOOK_URL at a 404 URL in a dev
   run — alerts must not throw and check-env/preflight must catch it per
   plan P0's preflight semantics (block 401/404, warn on network/5xx/429).
   Simulate pricingUnavailable 3x — the blind alert fires.
5. Docs closeout: plan §8 final state; billing-open-gaps.md ticks
   (O1/O2/O7/O8/P4/P5 as earned); price-drift.md status line; deployment.md §0
   and .env.production.example accuracy (npm run check:env passes).
6. Final report, honest: what is proven by execution vs by tests vs by reading;
   every deliberate deviation from the plan with one-line rationale; the
   remaining operator actions in a numbered list with exact commands. Do not
   claim "perfect". Commit any closeout edits via git-committer.
```

---

## Operator actions the agent cannot do (collected here for after Round 6)

- [ ] Set/verify `DISCORD_BILLING_WEBHOOK_URL` in `.env.production.enc`
      (billing-open-gaps operator section) — then the P0 preflight guards it
- [ ] Run the price-drift.md §4 alert-path verification ON PROD; confirm a
      human sees the message
- [ ] §6.4 query on prod: did `char-concept`'s real per-call cost move on
      2026-08-14? (`usage_event` either side of the date)
- [ ] §6.8 query on prod: top-up size distribution (`payment_topup`)
- [ ] Staging live-fire: temporarily under-price one model, watch alert +
      breaker, revert (price-drift.md §4 recipe)
- [ ] Tune after ~1 month of data: volume floor, MARGIN_WARN vs the measured
      fee bite, P8's 3x threshold (plan §6.1)
