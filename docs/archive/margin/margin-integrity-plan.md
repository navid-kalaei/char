# Margin integrity — the plan to stop losing money quietly

> **2026-08-17 — simplified.** The margin subsystem was cut back by owner decision: the R2 auto-breaker, the daily catalog sweep (`margin-watch.ts`), price history (`provider_price_history`), the 1-day window, the trailing-median COGS baseline, the blind-streak/unresolved trackers and the promo-funded stamp were REMOVED (see git history). What runs now: the write-time price guard, the per-debit `negative-margin` / `wallet-went-negative` alerts, and ONE daily billing-watch tick (7d realized sweep + absolute $10/day platform-COGS cap + Monday heartbeat). Sections below describing removed machinery are historical.


> **Status: partly SHIPPED (2026-08-16).** The §6 decisions were answered by the
> owner 2026-08-16 (§6.3 uniform target, §6.6 NO to cost-plus, §6.7 AUTO-trip
> breaker with a $5/day loss floor). Landed: **P0 (code half), P1, P2, P3, P4,
> P5, P6, P7, P8, R1–R8**. P0's one irreducibly-manual half (observe an alert
> reach a human ON PROD) has not been run. Still open: **that P0 operator step**,
> the fees-aware number R5 asked for (§O2's other half), and the three §6
> questions that are answerable only from real data (§6.4 from `usage_event`,
> §6.8 from `payment_topup`, and the §6.1 volume-floor tuning). Every code item
> in §4 is now shipped. See the §8 checklist for the per-item state.
>
> **Verification round 2026-08-16 — the delivery was re-checked adversarially,
> nothing was untucked.** Static gates green on the branch: `npm run typecheck`,
> `npm run lint`, `npm run test:guards`, `npm test` (687/687), every
> `test:billing*` suite incl. `test:billing:breaker`, and `npm run ci:local`.
> Every ticked item in §8 was traced to its code AND its test. Four things were
> additionally proven **by execution** rather than by reading — see §8's
> "Verified by execution" note: the breaker chain against the REAL dev catalog
> through the admin-editor write path, the suggested price arriving on the alert
> payload, the N1 throttle collapsing a 25-alert flood to one Discord post while
> a distinct model and a distinct scope both got through, and P0's preflight
> semantics against a dead webhook (404 → blocks) and an unreachable host
> (→ warns). One deliberate deviation from the plan text is recorded in §8.
>
> Written 2026-08-15 as the answer to
> [`price-drift.md`](../../operations/price-drift.md) §7 ("decisions waiting on an owner") and
> [`glm-5.2-provider-benchmark.md`](../benchmarks/glm-5.2-provider-benchmark.md). Nothing here
> is scheduled. Read §1 and §2 first — they change what the rest of the work
> should be, and about half the effort in the existing docs stops being worth
> doing once you accept them.
>
> **Scope, stated honestly (review R5): this plan governs *unit COGS margin* —
> inference revenue against provider cost.** That is necessary for profit and not
> sufficient for it. Stripe fees (~2.9% + 30¢, ≈4.4% on the $2 minimum top-up),
> refunds, chargebacks, promo grants, and fixed infrastructure are all real
> margin leaks this plan does not model. A group sitting at `MARGIN_WARN` can
> still be a net loss.
>
> **Reviewed 2026-08-15** — [`margin-plan-review.md`](margin-plan-review.md)
> found two verified defects in the claims below (R1, R4) and four structural
> gaps (R2, R3, R5, R6). The actionable items are folded in as **R1–R8** in §4
> and reflected in §7's sequencing; read the review for the evidence.
>
> **Re-verified against code 2026-08-16 (second review).** Every load-bearing
> claim in this plan AND the first review was re-checked in source — all held
> (R1's mechanics, R4's conditional spread, the check-env webhook gap, the
> missing `provider.order`, the exposure map, every debit producer's meta
> shape). The check also surfaced ten implementation-level corrections, folded
> in as **N1–N10** (§4c). The three that change outcomes: the alert channel
> itself floods and silently rate-limits during the exact incident it exists
> for (N1), the R2 breaker as specified can reject its own trip or take down
> internal products (N2), and platform-paid COGS (screens/openers) is invisible
> to every item in this plan — new **P8** (N4).

**Everything still to do — config, ops, code, tests — is collected in
[`margin-integrity-remaining-work.md`](../../operations/margin-integrity-remaining-work.md).**
That is the working to-do list; this document stays the design and the
rationale.

Companion reading: [`margin-plan-review.md`](margin-plan-review.md) (the
adversarial read of this plan), [`price-drift.md`](../../operations/price-drift.md) (the incident
and the gap list G1–G10), [`billing-open-gaps.md`](../../operations/billing-open-gaps.md)
(§O1/§O2/§O7, §P4), [`image-model-pricing.md`](../../operations/image-model-pricing.md),
[`ai-spend-tracking.md`](../../operations/ai-spend-tracking.md).

---

## 0. TL;DR

Six sentences:

1. Every guard we have compares a **hand-set price** against a **published
   headline cost**. Both sides are proxies for the thing we actually care about.
2. The real numbers are already in the ledger: every debit row records revenue
   (`amount_micro`) and true COGS (`meta.baseCostMicro`, provider-reported where
   available). We are guarding on the estimate while sitting on the measurement.
3. So: **make realized margin the enforcement layer, and demote published-price
   comparison to an advisory early warning.** One new daily sweep, reusing
   `margin-sql.ts` and the `provider-snapshots.ts` scheduling pattern, subsumes
   four of the seven gaps in `price-drift.md` (G2, G3, G4, G7).
4. Before any of that, **prove an alert reaches a human** (G1) — every other
   item in both documents is worth zero until that is true, and it is currently
   unproven in production.
5. The one structural change worth making: `meta.baseCostMicro` is a
   **convention, not a constraint** — three separate call sites carry
   hand-written comments begging future authors not to forget it. Make it
   required by the type system at the debit seam.
6. Stop blocking `main` on a third party's pricing page.

Two more, added by the review:

7. **This plan detects; it does not act.** Every item ends in "tell a human", so
   total loss is `detection_time + human_response_time` and only the first term
   is designed for. A circuit breaker that *disables* a proven-underwater model
   (never one that *reprices* it) is the missing half — **R2**.
8. **The sweep as specified reads green during a promo campaign**, because
   revenue counts promo-funded spend at face value — **R1**. Fix before P1
   ships, or the guard lies at the exact moment it matters most.

Three more, from the 2026-08-16 code verification (§4c):

9. **The alert path has no throttle and swallows Discord failures** — a real
   underwater model with traffic floods the webhook into rate-limit and every
   OTHER alert (including R2's breaker-trip) gets dropped silently — **N1**.
   Ships with P0: proving delivery when calm is not the same as keeping
   delivery alive during the flood.
10. **The R2 breaker needs guardrails or it becomes the outage** — catalog
    validation throws on a disabled `defaultModelId`/`extractionModelId`, and
    disabling an internal pin takes down fail-closed products platform-wide
    over sub-cent losses — **N2**.
11. **Screens and openers are platform-paid COGS with $0 revenue** — they live
    in `usage_event`, not the ledger, so no item here can ever see them. The
    §O2 aggregate daily-COGS alarm stops being a footnote and becomes **P8** —
    **N4**.

---

## 1. The reframe — guard on realized margin, not on published price

This is the load-bearing idea. Everything in §4 follows from it.

### What we guard on today

All four existing layers (`price-drift.md` §4) ask one question:

```
is catalog price < published/declared cost, per leg?
```

Layers 1–3 answer it against numbers **nobody was actually billed**. Layer 4
(the per-debit `negative-margin` anomaly, `wallet.ts:226`) is the only one that
looks at real money, and it fires per-row, after the fact, only below
break-even.

### Why published price is the wrong side of the comparison

Three independent reasons, each already documented but never connected:

- **It is not what we pay** (G7). We send no `provider.order`, so OpenRouter
  picks the host; a model id spans ~30 hosts at different prices. The benchmark
  found the cheap quotes are mostly the *same* $1.40/M list price with a
  promotional discount attached — and watched two discounts move inside 20
  minutes.
- **It cannot see the fixed-price products at all.** `SUGGESTION_PRICE_MICRO`
  (1,400µ), `CREATOR_BUILD_PRICE_MICRO` (34,000µ) and `priceMicroPerImage` are
  charged per action. No token-rate comparison touches them. Today they are
  guarded by a one-off measurement from 2026-08-12 and nothing else (G4).
- **It cannot see images at all** (G3). Novita publishes no price feed.

### What we already have and are not using

`margin-sql.ts` is already the single definition of revenue / cost / margin over
priced debit rows, and every debit producer writes into that subset:

| Producer | File | Records COGS |
|---|---|---|
| Managed chat | `chat-billing.ts:185` | ✅ provider-reported → declared → table |
| Summarisation | `chat-summarisation.ts:266` | ✅ |
| Entity extraction | `entity-extraction/index.ts:1028` | ✅ |
| Prompt tasks | `prompts/task-executor.ts:517` | ✅ |
| Creator suggestion | `creator-deal.ts:590` | ✅ |
| Creator build | `creator-build.ts:909` | ✅ |
| Images | `images/generate.ts` | ✅ since P3 — an explicit `measured`, or a `none` the catalog now refuses to configure |

**That table is the whole argument.** Realized margin per model, per product,
per day is a `GROUP BY` away — `marginMicroSql()` already exists and
`wallet-analytics.ts` already groups by model for the admin dashboard. The
measurement is there; nothing *watches* it.

> **Finding — a stale comment.** `margin-sql.ts:20` says "IMAGE debits still omit
> [`baseCostMicro`]". `images/generate.ts:389` sets it. The comment predates that
> change and should be corrected, because it currently tells a reader that image
> spend is invisible to margin analytics when it is not.
>
> **Amended (review R4):** the replacement must say **conditionally** — the call
> site is a spread guarded on `costMicroPerImage != null`. "Images set it" is as
> misleading as "images omit it", just in the other direction, and it is the
> version that would make a reader trust the G3 row above.

### What this buys

| Gap | Closed by realized margin? |
|---|---|
| G2 — erosion invisible between 2× and 1× | ✅ ratio is a continuous number; pick any threshold |
| G3 — images have no price feed | ✅ since 2026-08-16 (P3 + R4 both shipped) — see the correction below |
| G4 — flat prices anchored to one dated run | ✅ measured continuously instead of once |
| G7 — headline ≠ routed price | ✅ ledger holds the actually-billed cost |
| G6 — no cost history | ➖ partly: margin history, not per-host price history |
| G1 — alert may reach nobody | ❌ orthogonal — fix separately, fix first |
| G5 — CI red from a third party | ❌ orthogonal — policy change, §4 P4 |

Four of seven, from one sweep that reuses code we already wrote — with the G3
caveat below.

> **Correction (review R4) — G3 is not closed by P1 alone.**
> `images/generate.ts:389` writes COGS through a **conditional spread**: if
> `model.costMicroPerImage` is null the row inserts cleanly with no
> `baseCostMicro`, and `pricedDebitPredicateSql` (`meta ? 'baseCostMicro'`)
> then excludes it from **both** legs. So the one product with no published
> price feed — exactly what G3 is about — can drop out of the guard via a null
> config field, silently. G3 closes only when every live image model has a
> measured cost, and nothing checks that today. Either promote **P3** (which
> makes the silence structurally impossible) or add the `check:catalog`
> assertion in **R4**.
>
> **RESOLVED 2026-08-16 — both, not either.** P3 shipped (`DebitCogs` is a
> required argument at the debit seam, so the image call site must state
> `measured` or `none`-with-a-reason) *and* the catalog now refuses to seed an
> **enabled** image model with no `costMicroPerImage`. The `"none"` branch in
> `images/generate.ts` is therefore unreachable outside a dev fallback roster.
> See the §8 checklist entries for the exact split of warn-on-load vs
> throw-on-write.

### The exposure map (checked in code, 2026-08-15)

Worth stating plainly because it sizes the problem:

- **`commissionPercent` is 0 at every live call site** (`chat-billing.ts:189`,
  `chat-summarisation.ts:268`, `entity-extraction/index.ts:1030`). The cost-plus
  regime — where a percentage markup on provider-reported cost would make margin
  *structurally* drift-proof — exists in `usage-pricing.ts` but is not in use.
- Therefore **every managed revenue surface is fixed-price**: branded catalog
  chat (`quoteFromTokensPriceMicro(charModel.price, …)`), the two creator flat
  prices, and per-image price.
- **BYOK is not exposed** — the user pays their own provider.

So drift exposure is not a corner case confined to one internal model. It is
100% of managed revenue. That is the reason to make this a watched, continuous
number rather than a periodic manual re-measure.

---

## 2. What is already good — do not rebuild it

Being honest about this matters, because the temptation with a document like
this is to propose a system that already exists.

- **The money math is sound.** `quoteBaseCostMicro` (`usage-pricing.ts:310`) is a
  single, well-ordered resolution: provider-reported → operator-declared →
  segment-safe table, with `priceKnown` distinguishing a quote from a guess. The
  charge basis is independent of which backend served. This is the hard part and
  it is correct.
- **`margin-sql.ts` already solved the drift-across-call-sites problem** — one
  definition, four consumers, with the historical bug documented in its header.
- **The alert plumbing is complete in code.** `alertPaymentAnomaly`
  (`report-error.ts:65`) fans out to container log + Sentry/GlitchTip + Discord,
  never throws, and is unit-tested (`report-error.test.ts`).
- **The scheduling pattern exists.** `provider-snapshots.ts` is a daily,
  advisory-locked, windowed, alert-once-per-process sweep. Any new sweep should
  be a copy of its shape, not a new invention.
- **Reserve→settle→reconcile is durable.** `recordSettleInputs` anchors before
  debiting so a lost settle is finished by `reconcileUnsettledReserves`.

The gap is not measurement and it is not correctness. **The gap is that nobody
is watching, and nothing proves anyone would notice.**

---

## 3. Principles for the work

1. **Measure, don't predict.** Prefer a number from the ledger over a number
   from a vendor's marketing page. Published prices become a leading indicator,
   never the enforcement threshold.
2. **Never auto-reprice.** `price-drift.md` §2 is right and this plan does not
   revisit it. Prices quoted in the UI cannot float mid-flow, and a provider
   doubling its price is *information* we want a human to see.
3. **An alert that fires on nothing but failure is indistinguishable from a
   broken alert.** Add a heartbeat, or you will not know the channel died.
4. **Noise is the enemy of G1.** An alert that pages on a $0.003 rounding error
   trains people to ignore the channel, which un-fixes the only gap that
   matters. Every threshold gets a volume floor.
5. **Do not let a third party block our deploys.** A vendor's price change must
   not be able to prevent shipping a security fix.
6. **Conventions that three comments beg you to follow should be types.**

---

## 4. The plan

Ordered by leverage, not by effort. P0 is a prerequisite for everything.

---

### P0 — Prove the alert path, then make it un-unset-able  *(G1 · highest value)*

> **Status 2026-08-16: changes 2, 3 and 4 SHIPPED** (branch `margin-integrity`).
> Change 1 — the production observation — is untouched and is what still blocks
> "P0 done": no code change can prove a human read a message. Run
> `price-drift.md` §4 on prod, then tick it.

**Problem.** The daily sweep runs on prod. Whether its output reaches a person
has never been confirmed. `billing-open-gaps.md` §O1 says the Discord path was
live-verified *in dev* and that setting the prod env remains open. Until this is
closed, every other guard in this document is a no-op with extra steps.

**Changes:**

1. **Run the verification in `price-drift.md` §4** ("Verify the alert path") on
   production. It is read-only and never throws. Confirm a `catalog-margin-risk`
   lands in a channel a human reads. If `risks` is empty, prove it on staging by
   temporarily under-pricing one model via the admin catalog editor.

2. **Make the delivery channel a required, validated secret in prod.** Today
   `scripts/check-env.mjs:204` only warns when `DISCORD_BILLING_WEBHOOK_URL` is
   *malformed*; an entirely absent value is silent. That inverts the intent —
   the dangerous state (no channel at all) passes quietly while the less
   dangerous one (typo'd channel) warns. Add it to the prod-required list, and
   add a live preflight that POSTs a startup ping to the webhook, per the
   project's own rule that a new secret ships with its validation
   (`CLAUDE.md` §6, `deploy.sh` / `stripe-preflight.mjs` pattern).

3. **Add a weekly heartbeat.** One Discord message: `margin watch OK — N models
   checked, worst ratio X.XX (model), M priced debits in 7d`. ~10 lines reusing
   the existing Discord path. This is the difference between "no alerts because
   everything is fine" and "no alerts because the webhook was rotated in March".
   **(N6)** The heartbeat must also carry the sweep's own health: last
   successful run, and whether the OpenRouter pricing fetch is failing.
   `runCatalogMarginSweep` returns `pricingUnavailable` and nothing ever alerts
   on it — a fetch that fails every day (API shape change, auth break) leaves
   layer 3 silently blind forever, and the `-1` dynamic-pricing sentinel
   silently drops a model from coverage the same way. Alert after ~3
   consecutive unavailable days; count it in the heartbeat.

4. **(N1) Throttle `alertPaymentAnomaly` per (scope, dedup-key).** Verified
   2026-08-16: it has NO throttling (`report-error.ts:65`), the per-debit
   `negative-margin` anomaly fires once per debit (`wallet.ts:226`), and the
   Discord POST swallows failures (`.catch(() => {})`) — a rate-limited 429 is
   indistinguishable from success. So the moment a traffic-bearing model goes
   underwater, the channel floods, Discord rate-limits the webhook, and every
   OTHER alert — including R2's breaker-trip — is silently dropped. This
   un-fixes G1 during the exact incident the plan exists for. Cheapest fix: an
   in-process throttle in `alertPaymentAnomaly` — at most one Discord/Sentry
   post per (scope + caller-supplied key, e.g. the model id) per ~10 minutes,
   with a suppressed-count stamped on the next post so volume stays visible.
   `console.error` stays unthrottled (logs are cheap and lossless). This is
   alert-path work and belongs IN P0, not after it.

**Why lazy:** no new infrastructure. One env-check rule, one preflight, one
scheduled message, one small throttle map — all on plumbing that already
exists and is already tested.

**Preflight semantics (per the project's own rule — block on proven misconfig,
warn on unreachable):** a webhook POST answering 401/404 is a deleted/rotated
webhook — block the deploy; a network error / 5xx / 429 is Discord having a
bad minute — warn and continue. A vendor outage must not block a security
deploy (same principle as P4).

**Verification:** rotate the webhook to a bad URL on staging and confirm
`check:env` fails the deploy.

---

### P1 — The realized-margin sweep  *(G2, G4, G7, and G3 only with P3/R4 · the core change)*

> **Status 2026-08-16: SHIPPED** (branch `margin-integrity`), together with P2,
> R1/N9, R3, R8 and R6's heartbeat line. `src/lib/billing/realized-margin-watch.ts`
> + `src/lib/billing/margin-policy.ts`; suites `test:billing:margin` (DB) and the
> two vitest files. **Measured time-to-detect** (the number R3 asked this
> document to write down): a step change large enough to drop the 1-day ratio
> below a threshold is caught within **one sweep of the day it happens** (≤ ~24 h
> of sweep latency); slow erosion is caught on the 7-day leg. Two things
> deliberately NOT built here: the R2 breaker (the sweep only reports), and any
> netting of refund rows (N10).
>
> One behaviour worth knowing operationally: the catalog read and the OpenRouter
> pricing fetch are isolated in their own try/catch. If either fails the alert
> still fires, carrying the re-measure runbook instead of a suggested price. This
> was found by running the sweep in an environment with no `CHAR_SECRETS_KEY`,
> where the throw had been swallowing the entire sweep — three underwater groups
> and zero alerts.

**Problem.** Nothing watches actual margin. The per-debit `negative-margin`
anomaly is per-row and break-even-only, so a product sliding from 2× to 1.01×
across thousands of rows is completely silent, and one that goes underwater
generates one alert *per debit* — a flood, not a signal.

**Change.** A new daily sweep, `src/lib/billing/realized-margin-watch.ts`,
shaped exactly like `provider-snapshots.ts`:

```
For each (product, model) over the trailing 7 days:
  revenue = revenueMicroSql()      -- already exists
  cost    = costMicroSql()         -- already exists
  ratio   = revenue / cost
  n, revenueMicro                  -- for the volume floor

Alert when ratio < MARGIN_FLOOR (1.0)  → scope `realized-margin-loss`   (critical)
Alert when ratio < MARGIN_WARN  (1.5)  → scope `realized-margin-thin`   (warning)
Skip entirely when revenueMicro < MIN_ALERT_REVENUE_MICRO (~$1 trailing 7d)
```

Design notes that matter:

- **The volume floor is not optional.** Without it this pages on a model that
  served three turns, and principle 4 kicks in. `$1` is a starting guess; tune
  from the first month of real data. **(R3 amendment)** The 1-day leg gets the
  SAME floor evaluated over ITS OWN window — a single low-volume day must not
  fire the divergence alert on three cheap turns.
- **(N8) The grouping keys, exactly — verified against every producer
  2026-08-16.** The meta shapes differ and the SQL must absorb that, or the
  sweep silently drops products:
  `product = COALESCE(meta->>'kind', 'chat')` — chat's settle meta carries NO
  `kind` key; summary/extraction/tasks/creator/build/images each carry theirs.
  `model = COALESCE(meta->>'model', meta->>'modelId')` — chat/summary/
  extraction/tasks write `model` (the BRANDED catalog id, which is what R2
  needs); images write `modelId`; **creator deal/build rows carry NO model key
  at all** — they group by kind only, and can never be auto-mapped to a
  catalog model (consequence in N2). Do not group by ledger `source`: it is
  hardcoded `'inference'` for everything that settles through `settleTurn`
  (tasks, creator, images included) — `meta.kind` is the real discriminator.
- **Weight by `baseCostEstimated`.** Rows where COGS came from the substring
  table are guesses. Report the estimated fraction in the payload so a human can
  discount an alert built on estimates.
- **(N5, supersedes the earlier "once per process" spec)** Alert once per
  (scope, group) **per sweep run** — the daily cadence gives R6's daily
  re-alert for free, and `margin-watch.ts` already works exactly this way (it
  has no `alerted` set). Do NOT copy `provider-snapshots.ts`'s
  once-per-process set here: on a long-lived process it turns one unread
  message into a permanently missed alert, which is R6's whole finding. The
  N1 throttle handles burst dedup; the sweep handles cadence.
- **7-day trailing, not daily.** A single day is noisy at our volume; 7 days is
  responsive enough for a problem whose loss window is currently *months*.
- **(N10, known small bias — accept and label it.)** Refund rows are not
  netted: the extraction refund-on-refusal (and any future product refund)
  reverses revenue AFTER the COGS was spent, but the revenue leg counts only
  debit rows, so blended margin reads slightly better than reality. Bounded
  and small at current refund volume; if it ever matters, stamp refund rows
  with the same `meta.kind` and net them — don't build it now.
- **The alert carries its own remedy.** At alert time the sweep holds every
  input the repricing formula (`price-drift.md` §5a, P2's
  `suggestedPriceMicro`) needs: the catalog price, the live `/models` rates,
  and the model's other configured backends. Compute and include in the
  payload: the suggested per-leg price AND the cheapest alternative backend —
  *"suggested: in $2.40/M (2× deepinfra list $1.19) — or repin: novita lists
  $0.55"*. This attacks the `human_response_time` term R2 identified from the
  other side: the breaker bounds the bleed, the suggestion collapses the
  admin's decision to picking a lever. For token-catalog models only — the
  flat products need a re-measure (P7), which no payload can shortcut.

**Why lazy:** `revenueMicroSql`, `costMicroSql`, `marginMicroSql` and the
per-model grouping already exist in `margin-sql.ts` / `wallet-analytics.ts`. The
sweep is a query, three comparisons, and a copy of an existing scheduler. No new
table, no migration.

**Verification:** a vitest over `findRealizedMarginRisks()` as a **pure**
function (same split as `findMarginRisks`) with fixture rows: underwater, thin,
healthy, below-volume-floor, all-estimated. Plus one live run against dev.

> **Three review amendments ship WITH this item, not after it:**
> **R1** (promo-funded spend inflates the revenue leg — without it the sweep
> reads green during a campaign), **R3** (add a 1-day leg so a step change is
> caught in ~24h instead of 3–6 days), **R8** (floor on `max(revenue, cost)`).
> Full statements below.

---

### P2 — Single-source the margin policy  *(supports P1)*

> **Status 2026-08-16: SHIPPED.** `src/lib/billing/margin-policy.ts` (pure — no
> db import, mirrors `timing.ts`) + `margin-policy.test.ts`. Consumed by P1's
> sweep today; `check-catalog.mjs --warn-below` (P4) and the R2 breaker are still
> to come and must import from here rather than re-type a threshold — the
> drift-guard test scans the sweep's source for a bare `1.5`/`2.0` and should be
> extended to each new consumer.

**Problem.** The "2× house rule" exists only in prose across three documents.
Guards hard-code break-even. There is no single place that states what margin we
intend to run at, so the guards and the policy cannot be checked against each
other.

**Change.** Add to `src/lib/billing/timing.ts`'s sibling — a small
`src/lib/billing/margin-policy.ts`:

```ts
export const MARGIN_TARGET = 2.0;  // the house rule: sell at 2× measured cost
export const MARGIN_WARN   = 1.5;  // below this, tell someone
export const MARGIN_FLOOR  = 1.0;  // below this, we are losing money
```

Consumed by P1's sweep, by `check-catalog.mjs`'s new `--warn-below`, and by the
admin analytics view. Pinned with a drift-guard test that fails if a bare `1.5`
or `2.0` literal reappears at those call sites — the enforcement pattern
`CLAUDE.md` rule 3 already prescribes for `SAFETY_MARGIN` and `billing/timing.ts`.

**Also home to the repricing formula** (2026-08-16 — the answer to "the alert
fired, what price do I set?", written out in `price-drift.md` §5a): a pure
`suggestedPriceMicro(costLeg) = roundUpToTidyStep(MARGIN_TARGET × costLeg)` —
2× the pinned backend's undiscounted list rate, per leg, rounded UP to a dime.
The policy around it: hysteresis (reprice only on a `MARGIN_WARN` breach,
reset to `MARGIN_TARGET`, never chase inside the band), list rate not
discounted realized cost (discounts are the most volatile component — priced
for the stable worst case, validated by the ledger), and repin-before-reprice
(the §5 ladder). Putting the formula here means P1's alert can COMPUTE the
suggested price instead of asking a human to derive it at 11pm.

**Why lazy:** three constants, one pure function, and a test. It exists so that
"what margin do we run at" — and "what price do we set when it breaks" — has
exactly one answer, in code, forever.

---

### P3 — Make COGS structurally required at the debit seam  *(the architecture change)*

> **SHIPPED 2026-08-16.** Details + what was verified: §8 checklist.

**Problem.** `meta.baseCostMicro` is a convention. `margin-sql.ts:15` says so
outright. Three call sites carry comments pleading with future authors:

- `creator-deal.ts:584` — *"`baseCostMicro` is not optional in practice: without
  it this spend is invisible to margin analytics even though the row inserts
  cleanly."*
- `images/generate.ts:380` — a conditional spread; if `costMicroPerImage` is
  null the row inserts fine and vanishes from every margin guard.
- `margin-sql.ts:22` — *"A future producer that omits it type-checks and inserts
  cleanly … that spend is silently invisible to margin analytics."*

Every guard proposed in this document reads that subset. **A debit producer that
forgets the key defeats all of them at once, silently, while `tsc` stays green.**
This is the same failure class as the fragility-audit items in `CLAUDE.md`
(rule 10: a value that leaks in unchecked poisons everything derived from it).

**Change.** Give the debit path a typed shape instead of a free-form `meta` bag:

```ts
type DebitCogs =
  | { kind: "measured";  baseCostMicro: number }   // provider-reported / declared
  | { kind: "estimated"; baseCostMicro: number }   // substring-table guess
  | { kind: "none"; reason: string };              // deliberate + explained

// applyLedger's debit branch takes DebitCogs as a REQUIRED field
```

The union preserves the honest cases (an estimate is still an estimate; a
genuinely cost-free debit stays possible) while making *silence* impossible: you
cannot write a debit without saying something about its cost, and `"none"` has to
be justified in one line at the call site. `assertNever` on the union means a
future variant is a compile error (`CLAUDE.md` rule 1).

**Why this one is worth the diff.** It is the only change here that prevents the
next gap rather than detecting it. Everything else in this plan watches; this
makes the thing being watched impossible to opt out of by accident. It also
retires three hand-written warning comments.

**Verification:** the type change is its own test — every existing producer must
compile. Add one runtime assertion that a `"none"` debit is never in the priced
subset, so the analytics predicate and the type stay aligned.

---

### P4 — Stop letting a vendor block `main`  *(G5)*

**Problem.** `check-catalog.mjs` fails the build on live-pricing violations, so
z-ai raising a price turns `main` red with no commit — and the failure is
indistinguishable from a code regression. This is what happened on 2026-08-14.

**Recommendation — split the check** (`price-drift.md` §7 item 3 lists three
options; this is the answer):

| Violation source | CI behavior | Rationale |
|---|---|---|
| Declared `cost:` block | **FAIL** | Deterministic and ours. A price below a cost we declared is our bug. |
| Live OpenRouter pricing | **WARN** (loud, annotated) | A third party moved. Not a regression. |

Enforcement for live-pricing drift moves to the daily sweeps, which is where
`price-drift.md` §4 already says the real protection lives ("This is the layer
that matters in production").

**The argument the existing doc does not quite make:** blocking `main` on a
vendor's pricing page is an availability problem with a supply-chain shape. It
means any OpenRouter host can, unilaterally and without notice, prevent us from
shipping — including a security fix. That is too much authority to hand a third
party in exchange for a check that a daily sweep performs anyway.

**Also add** `--warn-below <multiplier>` wired to `MARGIN_WARN` from P2, so the
template check reports erosion, not just loss. Note honestly what this does and
does not buy: the 2026-08-14 jump (+138%) cleared the band in one step, so the
warning band catches **creep, not jumps**. Whether creep is a real risk for our
backends is an open question (§6).

**Why lazy:** an exit-code branch and a flag in a script that already computes
both numbers.

---

### P5 — Pin OpenRouter routing — but for latency, not price  *(G7)*

**Problem.** No `provider.order` in `provider.ts:133`, so OpenRouter chooses the
serving host per request from ~30 candidates.

**What the benchmark recommends:** pin `["deepinfra", "decart"]` with
`allow_fallbacks: true`.

**Do it — but the benchmark's stated reason is the weaker one.** Its case is
price. Yet we charge off `usage: { include: true }`'s provider-reported cost and
(after P1) guard on realized margin, so an unexpectedly expensive host shows up
in the ledger and gets caught. Cost is the *self-correcting* dimension.

The dimension that does **not** self-correct is latency. The benchmark's own
finding 2 measured a **12× spread at an identical price** — 0.33s (Friendli) to
4.02s (Venice) within the single $1.40/M tier. Unpinned, every user's response
time is a lottery draw across that spread, and nothing in our billing or alerting
would ever tell us. That is a product-quality regression that is invisible to
every guard in this plan.

So: **pin for predictable latency; treat the price stability as a bonus.**
DeepInfra remains the right primary for an additional reason the benchmark
flagged but under-weighted — it is at **0% discount**, so its price cannot move
when a promotion lapses, which is precisely the failure mode finding 1 observed
live (Novita 47.1% → 0% mid-session).

**Two caveats to handle:**

- `allow_fallbacks: true` is correct — a two-host pin without fallback is an
  availability risk for a 99.3%-uptime host. But a silent fallback re-opens G7.
  **Record which host actually served** each call (OpenRouter returns the serving
  provider; verify the field is present in `providerMetadata` before relying on
  it) into the settle meta beside `realModel`. Then realized margin and latency
  can both be attributed per host, and "we quietly ran on the fallback for three
  weeks" becomes visible.
- The benchmark is **n=1 per host at one moment**, and it says so. Do not treat
  its latency column as a p50. Re-measure before changing the pin; a 5–10 sample
  run across a few hours is the cheap version, and it only needs doing when the
  pin is actually in question.

**Why lazy:** one options object in one call site, plus one field in settle meta.

---

### P6 — Cost history  *(G6)*

**Problem.** No record of what a backend cost last week, so "creep or jump?" is
answered by archaeology — §1 of `price-drift.md` was reconstructed by
back-solving from a comment in `creator-schema.ts`.

**Change.** The daily sweep already fetches OpenRouter's full `/models` payload
and throws it away. Persist the rows it used: `(observed_at, model_id, input_per_m,
output_per_m)`, append-only, one row per model per day. Prune at a year.

Reuse `provider-snapshots.ts` wholesale — it is the same shape (daily, windowed,
advisory-locked, append-only observations from a provider API), which is why this
is a small diff rather than a new subsystem.

**Why lazy, and why it ranks last:** it costs almost nothing (one table, one
insert on a fetch that already happens) but it answers a *diagnostic* question,
not a *protective* one. It makes the next incident faster to understand; it does
not make it less likely. Ship it when P0–P3 are done, not before.

---

### P7 — Link a model repin to a flat-price re-measure  *(G4 residual)*

**Problem.** `SUGGESTION_PRICE_MICRO` and `CREATOR_BUILD_PRICE_MICRO` were each
derived from one dated run. Repinning a task's model silently invalidates the
measurement.

**Change.** A drift-guard test holding a committed snapshot of `task → pinned
model id`. When a task's model changes, the test fails with a message pointing at
the re-measure runbook and the price constant. Unblocking it means either
re-measuring or explicitly updating the snapshot.

**Why it ranks below P1:** realized margin already catches this *after* it
bleeds, which for internal low-volume tasks is a rounding error. The test catches
it *before*, for free, using the drift-guard convention the codebase already
uses. Cheap, but no longer urgent once P1 lands.

---

## 4b. Review items (R1–R8)

From [`margin-plan-review.md`](margin-plan-review.md), 2026-08-15. R1 and R4 are
**verified defects** in the claims above; the rest are gaps P0–P7 leave open.
Evidence and confidence levels are in the review; the work is here.

---

### R1 — Promo-funded spend counts as full revenue  *(ships with P1)*

`revenueMicroSql` (`margin-sql.ts:55`) filters on *what the wallet was charged*
and says nothing about **how that wallet was funded**, while `wallet.ts:193`
spends promo credit **first** on every plain debit. So during a campaign the
sweep reports revenue $X, cost $X/2, ratio **2.0× — healthy** — on turns that
brought in **$0 cash** and cost real money.

The platform-level split already exists (`topupsMicroSql`,
`promoGrantedMicroSql` at `margin-sql.ts:96`), but **the debit row records no
funding split**, so it cannot be applied at P1's `(product, model)` grain.

**Change.** `consumePromoRemaining` (`wallet.ts:132`) already computes the
promo-funded portion of each debit — `spentMicro - left` after its loop — and
discards it. Stamp it onto the debit meta beside `baseCostMicro`; have P1 report
cash-funded margin alongside blended.

**(N9) The stamp's ordering trap — verified 2026-08-16.** `applyLedger` inserts
the ledger row FIRST, then calls `consumePromoRemaining` only when the insert
actually applied (`wallet.ts:184-195`) — that ordering IS the idempotency
guard: a replayed (source, refId) debit returns early and must not re-consume
promo. So the stamp cannot be passed in via `opts.meta` and must NOT be
implemented by reordering (a replay would then double-consume promo). Correct
shape: have `consumePromoRemaining` return the consumed µUSD, then
`UPDATE wallet_ledger SET meta = COALESCE(meta,'{}') ||
jsonb_build_object('promoFundedMicro', consumed) WHERE id = <inserted id>` in
the SAME transaction. Two consequences to note, not fix: rows predating the
stamp read as fully cash-funded (the 1-/7-day windows age that out within a
week of shipping), and admin-comp credits count as "cash" in this split (only
promo is marked; acceptable — comps are rare).

**(N3) Which ratio drives enforcement — decide it here, not in the breaker's
code review.** Two different questions hide in "margin": *(a)* is the product
priced above its cost — the drift question this plan exists for — and *(b)*
how much cash the platform actually nets. **Blended ratio answers (a) and
drives the alerts and the R2 breaker**: promo-funded turns still debit the
wallet at the branded price, so blended correctly detects a provider reprice
even mid-campaign. Cash-funded ratio answers (b) and is REPORTING — the
campaign-burn view in the payload and heartbeat. Wire the breaker to the cash
ratio and it trips during every promo; that inversion is cheap to prevent in
prose and expensive to debug in production.

**If deferred:** P1 must at minimum carry the platform-level promo fraction in
the alert payload, like `baseCostEstimated`. An unlabelled 2.0× issued during a
campaign is a lie.

---

### R2 — A circuit breaker: bound the loss, don't just report it  *(rank second, after P0)*

Every item in P0–P7 terminates in a Discord message. Nothing stops a loss in
progress, so total loss is `detection_time + human_response_time` — and the
second term is unbounded, unmeasured, and unmentioned. On a weekend that is 48h
of uncapped bleed *after* a correct, well-delivered alert.

**The distinction §3 principle 2 misses:**

| | Changes what a user is charged? | Rejected by principle 2? |
|---|---|---|
| Auto-**reprice** | **Yes** — silently, mid-flow | Yes, correctly |
| Auto-**disable** a proven-underwater model | **No** — it stops being offered | **Not considered** |

**Change.** On a confirmed `realized-margin-loss` (below floor, above the volume
floor, non-estimated COGS), flip that catalog model to unavailable and alert that
it was flipped. Manual override + an explicit "breaker tripped" state so it can
neither fail silently nor fail permanently.

**(N2) Guardrails — verified in code 2026-08-16; without these the breaker IS
the outage:**

- **The trip mechanism exists and fails closed for users.** `CharModel.enabled`
  already gates everything: `resolveCatalogModel` returns null for a disabled
  model, a managed turn 503s with `managed_model_unavailable`
  (`prepare-chat-turn.ts:217`), and the model vanishes from the picker
  (`clientCatalog` filters `enabled && showToUsers`). No new flag needed.
- **But catalog validation will REJECT some trips.** `validateConfig` throws
  when `defaultModelId` or `extractionModelId` references a non-enabled model
  (`char-catalog.ts:295,303`), and `mutateCatalog` validates before persisting.
  An auto-trip on either of those models fails — the breaker must catch that
  throw and degrade to alert-only ("wanted to trip, couldn't: it is the
  default/extraction model"), never write around `mutateCatalog` (a raw write
  would poison every subsequent catalog load).
- **Scope the AUTO-trip to user-facing chat models only** (`showToUsers: true`,
  not the default model). Internal pins are where auto-disable does maximum
  damage for minimum savings: killing the `publish_screen` pin takes down
  publishing platform-wide (it is fail-closed by design), the screen pin kills
  image generation, and the creator pins kill the creator — each over losses
  that are fractions of a cent per action. For internal models the alert links
  to `/admin/prompts` (repin) instead; that decoupling exists for exactly this.
- **Add an absolute-loss floor beside the ratio**: trip only when the group is
  also losing more than ~$X/day in absolute terms. A ratio of 0.9× on $0.40 of
  weekly volume is a Discord message, not an outage-grade automatic action.
- **Creator/build products cannot auto-trip at all** — their debit rows carry
  no model key (N8), so a losing flat-price product cannot be mapped to a
  catalog model mechanically. Alert + the repin/re-measure runbook is the whole
  response there.
- **`catalog:seed --force` silently un-trips the breaker.** Deploys do NOT
  touch the DB catalog (verified: `deploy.sh` never runs the seed; the P2 note
  in `billing-open-gaps.md` depends on that), but the manual force-seed
  clobbers admin state — including a tripped breaker, silently re-enabling a
  still-underwater model. The seed script must warn when it would overwrite a
  disabled-by-breaker model, or the sweep must re-run immediately after any
  seed. Cheapest: run the sweep after seeding; it re-trips within a day at
  worst, and the seed is rare and operator-driven.

**Why lazy:** the codebase already has this pattern — the per-chat extraction
circuit-breaker. Reuse, not invention.

**Decided 2026-08-16 (owner, §6.7): AUTO-TRIP.** The breaker trips
automatically when ALL hold: ratio below `MARGIN_FLOOR` on the blended leg
(N3), above the volume floor, non-estimated COGS, a user-facing chat model
per the guardrails above, **and absolute loss above $5/day**
(`BREAKER_LOSS_FLOOR_MICRO_PER_DAY`). Below the $5/day floor — and for every
internal/creator/image surface — it is alert-only. (The N1 throttle still
lands first regardless: a trip notification inside a flood-dropped channel is
a trip nobody hears about.)

---

### R3 — State (and shorten) time-to-detect  *(ships with P1)*

P1's 7-day trailing window **dilutes a step change**: a jump from 2.0× to ~0.84×
needs ~3 days of bad data to drag the blended ratio under 1.5×, ~5–6 under 1.0×.
"How fast do we hear about it" is this plan's central metric (§1's lesson, P0's
justification, §5's rejection of bigger buffers) and the plan never computes it
for its own design.

**Change.** Run the same SQL over **two** windows and alert on divergence — a
trailing-1-day ratio far below the trailing-7-day one is a step change, caught in
~24h, while the 7-day leg still handles noise and remains the threshold for slow
erosion. One extra window parameter.

**Also:** write the expected time-to-detect into this document, and re-derive it
when the volume floor is tuned from real data (§6.1).

---

### R4 — Close G3 for real: image COGS is conditional  *(promotes P3)*

> **SHIPPED 2026-08-16** — via P3 *and* the catalog assertion. Details: §8 checklist.

See the correction in §1. `images/generate.ts:389` spreads `baseCostMicro` only
when `costMicroPerImage != null`; a null field silently removes that spend from
both legs of every margin guard.

**Change.** Either promote **P3** (structurally impossible to omit), or — as the
cheap interim — assert in `check:catalog` that every live image model has a
non-null `costMicroPerImage`. Also correct `margin-sql.ts:20` to say
*conditionally*, per the amended finding in §1.

**(N7) The interim assertion has no home yet — verified 2026-08-16:**
`check-catalog.mjs` reads only `data/char-models.yaml`; there is no
check-image-catalog script at all. Put the assertion where the image catalog
is actually validated: in `image-catalog-seed.ts`'s validation (so a null-cost
model can't be seeded) AND as a boot-time check where the image catalog loads
(so an admin edit can't reintroduce it) — or extend `check-catalog.mjs` to
also read the image catalog file when present. Whichever is chosen, the deploy
path must run it, or it guards nothing.

---

### R5 — Say what this plan does not measure  *(documentation, do now)*

Gross margin is not profit. Unmodelled: Stripe (~2.9% + 30¢ — ≈4.4% on the $2
minimum top-up, and it worsens as top-ups get smaller), refunds/chargebacks/EFW
auto-refunds (which reverse revenue *after* the COGS is spent), promo grants
(R1), and fixed infrastructure.

**Change.** Two cheap, honest moves — no P&L:
1. Scope this document's claim (done: see the header).
2. **Set `MARGIN_WARN` with the fee bite in mind.** If ~4–5% goes to Stripe on
   small top-ups, effective break-even is *above* 1.0× and the floor should say
   so instead of implying 1.0× is safe.

Connects to `billing-open-gaps.md` §O2 (no aggregate spend alarm) — the
daily-COGS threshold proposed there is the natural home for a fees-aware number.

---

### R6 — Prove receipt, not just delivery  *(small; after P3)*

P0 proves a message is *sent*; the heartbeat proves the *channel is alive*.
Neither proves a human **read** it. Combined with P1's "alert once per (scope,
group) **per process**", one unnoticed message on a long-lived process means **no
further alert for that group, ever** — G1 reintroduced one layer up.

**Change.** Re-alert a still-failing group daily while it is underwater (not once
per process lifetime), and put the unresolved count in the weekly heartbeat —
*"3 groups still below floor, oldest 6 days"* — so an unread alert surfaces
inside the message designed to be routine. Reuses P0's heartbeat; no new channel.

---

### R7 — Decide the cost-plus question in writing  *(add to §6)*

§1 establishes that `usage-pricing.ts` supports cost-plus via
`commissionPercent`, that it would make margin **structurally** drift-proof, and
that it is `0` everywhere — then never returns to it. Given that this plan's own
exposure map says drift exposure is **100% of managed revenue**, the one
available structural fix deserves an explicit decision.

It may well be "no": it cannot apply to the flat per-action prices (quoted in the
UI before the user commits), and a floating per-token price has its own trust
cost. But token-metered managed chat is where the whole exposure lives, and the
nearest comparable resellers do exactly this — CLōD's flat 1.05×, OpenRouter's
1.0× pass-through (`docs/product/clod-llm-pricing.md`). Deciding "no" in writing
is a complete answer; not asking is not. **Added as §6.6.**

---

### R8 — Floor on `max(revenue, cost)`  *(ships with P1)*

P1 skips a group below `MIN_ALERT_REVENUE_MICRO` *revenue*. But a product selling
below cost accrues revenue slowly and **loss** quickly — the worse the
mispricing, the longer it hides under a revenue-denominated floor. Floor on
`max(revenue, cost)`. One expression.

---

### P8 — Watch platform-paid COGS (the spend with $0 revenue)  *(N4 · promotes billing-open-gaps §O2)*

**Problem — verified 2026-08-16.** Screens (`image_screen`, `publish_screen`,
managed card-moderation per §S1), the studio LLM opener, and any future
platform-paid call are recorded in **`usage_event`** (`kind='screen'`/`'task'`,
with `costUsd`) — **not** in the wallet ledger. Decided policy: they are
platform COGS, never wallet-charged. Two consequences no other item covers:

1. **P1 can never see them.** `pricedDebitPredicateSql` reads ledger debits;
   these rows aren't ledger rows. Revenue is $0 by design, so "realized margin"
   doesn't even apply — this is pure spend, and NOTHING in P0–P7/R1–R8 watches
   its volume. If the screen pin's backend reprices 10×, the catalog sweep
   catches the *rate* (internal models have branded prices and are compared
   daily), but no guard sees the realized aggregate bleed.
2. **P1's image margin is overstated by the screen cost.** The image price's 2×
   markup explicitly covers its screen (decided policy), but P1's cost leg
   records only the Novita render cost — so an image group can read healthy
   while the true all-in margin is thinner. Set image thresholds knowing this,
   or add the screen's measured cost into the image debit's `baseCostMicro`
   when P3 restructures the seam.

**Change.** The daily aggregate spend alarm `billing-open-gaps.md` §O2 already
specifies: one query over `usage_event` COGS + ledger COGS per day, alert when
today exceeds ~3× the trailing median. Runs on the existing daily-loop pattern,
uses the same alert path, and is the natural home for R5's fees-aware number.
This was a footnote in three documents; it is the ONLY watcher platform-paid
spend has, so it is now a plan item.

**Why lazy:** one query, one comparison, an existing scheduler, an existing
alert channel.

---

## 4c. Second review (2026-08-16) — code-verified corrections N1–N10

A second adversarial pass, verifying this plan AND `margin-plan-review.md`
line-by-line against source. **Everything load-bearing in both documents held**
— including R1's exact mechanics (`wallet.ts:132,184-195`), R4's conditional
spread, P0's check-env claim (absent webhook = warn-only, `check-env.mjs:204`),
G7's missing `provider.order` (`provider.ts` openrouter branch), the
`commissionPercent = 0` exposure map, and every debit producer's meta shape.
The corrections below are folded into their items above; this is the index.

| | Finding | Folded into | Class |
|---|---|---|---|
| **N1** | `alertPaymentAnomaly` has no throttle; per-debit `negative-margin` floods Discord into rate-limit; failures swallowed — the channel dies during the incident | P0 change 4 | verified defect |
| **N2** | Breaker guardrails: validation throws on default/extraction pins; internal pins = platform outage over sub-cent losses; creator rows unmappable; `catalog:seed --force` un-trips | R2 | verified constraints |
| **N3** | Blended ratio drives alerts/breaker; cash ratio is reporting — the inverse trips during every promo | R1 | design decision |
| **N4** | Platform-paid COGS (`usage_event` screens/openers) invisible to the whole plan; image margin overstated by screen cost | new P8 | structural gap |
| **N5** | P1's "alert once per process" bullet contradicted R6 after folding; correct spec is once per sweep run (margin-watch's existing posture) | P1 | internal contradiction |
| **N6** | `pricingUnavailable` is returned and never alerted — a permanently failing pricing fetch blinds layer 3 silently; `-1` sentinel drops models the same way | P0 change 3 | detector-death mode |
| **N7** | R4's interim image-COGS assertion has no home — no image-catalog check script exists | R4 | implementation gap |
| **N8** | Exact grouping keys verified: `COALESCE(meta->>'kind','chat')` / `COALESCE(meta->>'model', meta->>'modelId')`; creator rows carry no model; ledger `source` is not a discriminator | P1 | implementation spec |
| **N9** | R1's stamp must be a same-tx UPDATE of the inserted row — reordering `consumePromoRemaining` before the insert double-consumes promo on replayed debits | R1 | implementation trap |
| **N10** | Refund rows aren't netted from the revenue leg — small known overstatement, labeled not fixed | P1 | accepted bias |

Still unverified (unchanged from the first review's list): whether the daily
sweep currently completes on prod, whether OpenRouter's serving host is
present in `providerMetadata` (P5's own caveat — note `servedBackend` in
`chat-inference.ts` is OUR failover pick, not OpenRouter's host choice), and
the real top-up size distribution (§6.8).

---

## 5. What NOT to build

Recording these so the next reader does not re-derive them:

- **Auto-repricing off live costs.** `price-drift.md` §2 settles this. Prices are
  quoted in the UI before the user commits; they cannot float. And drift is a
  signal we want to see, not smooth away.
- **A bigger safety buffer.** §1's own lesson: the +138% jump cleared a full 2×
  buffer in one step. No practical multiplier survives that. Detection speed and
  repin cost are the levers, not headroom.
- **A maintained multi-host benchmark pipeline.** The n=1 survey was the right
  amount of rigor for a one-time pinning decision. Once routing is pinned (P5)
  and realized margin is watched (P1), a recurring benchmark measures something
  the ledger already tells us. Re-run it manually when the pin is in question.
- **A margin dashboard v2.** `/admin/analytics` and `wallet-analytics.ts` already
  render this. The gap is a *push* channel, not another page to remember to open.
- **Per-request dynamic host selection.** Routing heuristics in our code, for a
  problem OpenRouter exists to solve, with a spend-guard seam running through
  it. Pin two hosts and move on.
- **A separate alerting service.** `alertPaymentAnomaly` already fans out to
  three channels and is tested. It needs to be *configured*, not replaced.

---

## 6. Open questions for the owner

1. **Volume floor and warn threshold.** `$1` trailing-7d and `1.5×` are guesses.
   Both should be set from one month of real ledger data. Ship with the guesses,
   tune once.
2. **Is creep a real risk?** The warning band (P2/P4) only helps for gradual
   erosion. Our one observed event was a jump. If every backend move is a jump,
   the band is noise and P1's floor alone is enough.
3. **Should `MARGIN_TARGET` be per-product?** A 2× rule on internal tooling and
   on user-facing chat may not be the same business decision.
   **Decided 2026-08-16 (by default): uniform 2.0× across products.** Revisit
   only if a product's data argues for it.
4. **Was 2026-08-14 even a real cost increase?** Still unanswered, and still the
   cheapest thing on this list: compare provider-reported cost on `usage_event`
   rows for `char-concept` either side of the date. If the real per-call cost
   never moved, the headline did — which would be the strongest possible
   evidence for this document's entire thesis.
5. **Does the immediate §8 follow-up in `price-drift.md` still matter?** Raising
   `char-concept` to ~2.40 unblocks CI today. Under P4 it stops being a blocker
   at all. Do the cheap edit now; do not treat it as urgent after P4 lands.
6. **Should token-metered managed chat move to cost-plus?** (review R7.) The
   `commissionPercent` machinery exists and is `0` everywhere; a percentage
   markup on provider-reported cost makes drift *structurally* impossible rather
   than monitored, on the surface where 100% of the exposure lives. Constraints:
   it cannot apply to the flat per-action prices, and a floating per-token price
   carries its own trust cost. **Decide it either way, in writing.**
   **DECIDED 2026-08-16 (owner): NO — keep fixed branded prices.** Rationale:
   stable, quotable prices users can trust; P1+R2 make drift detected-and-
   bounded rather than impossible; and for internal models the distinction is
   cosmetic anyway (the price is bookkeeping and the §5a formula runs
   mechanically there). Revisit only if P1's first months show drift events
   frequent enough that the repricing cadence itself becomes a burden.
7. **Should the R2 breaker trip automatically, or be one click in the alert?**
   Auto-trip bounds the weekend case; one-click keeps a human in every loop.
   Either bounds loss far better than "edit YAML and redeploy".
   **DECIDED 2026-08-16 (owner): AUTO-TRIP**, with the N2 guardrails as the
   blast-radius bound (user-facing chat models only; never the default/
   extraction pins; non-estimated COGS; volume floor) **plus an absolute-loss
   floor of $5/day** — below that bleed rate it is alert-only, never an
   automatic action. The floor is a `margin-policy.ts` constant
   (`BREAKER_LOSS_FLOOR_MICRO_PER_DAY = 5_000_000`), drift-guarded like the
   rest.
8. **How small are top-ups actually?** R5's fee bite scales inversely with
   top-up size, so this decides whether Stripe fees are a rounding error or a
   real bite out of `MARGIN_WARN`. Answerable from `payment_topup` today.

---

## 7. Sequencing

Revised 2026-08-15 to fold in the review. The order changed in two places: **R2
now ranks second** (bounding the loss beats detecting it faster), and **P3 is
promoted** (R4 showed P1's G3 claim depends on it).

| | Item | Gap | Rough size | Blocking? |
|---|---|---|---|---|
| **P0** | Prove alert path + require the webhook + heartbeat **+ N1 throttle + N6 fetch-death alert** | G1 | S | **yes — do first** |
| **R2** | Circuit breaker on proven-underwater models **with the N2 guardrails** | G8 | S | no — but rank it second |
| **P1** | Realized-margin sweep **incl. R1 + R3 + R8, per N3/N5/N8/N9** | G2 G4 G7 G9 | M | no |
| **P2** | Single-source margin policy constants (set `MARGIN_WARN` per R5) | — | XS | feeds P1, P4 |
| **P3** | Required COGS at the debit seam | structural, G3 | M | no — **promoted, R4 depends on it** |
| **R4** | Image-COGS assertion at the image catalog's seed + boot (N7) — interim if P3 slips | G3 | XS | alternative to P3 |
| **P8** | Daily platform-COGS aggregate alarm (§O2; fees-aware per R5) | N4 | S | no — the ONLY watcher screens/openers have |
| **R5** | Scope the claim + fee-aware `MARGIN_WARN` | G10 | XS | docs, do now |
| **R6** | Re-alert while unresolved + unresolved count in heartbeat | G1 | XS | folded into P1 via N5 |
| **P4** | Split CI: declared FAIL / live WARN | G5 | S | no |
| **P5** | Pin routing + record served host | G7 | S | no |
| **P6** | Cost history table | G6 | S | no |
| **P7** | Repin → re-measure drift test | G4 | XS | no |

P0 first and alone — and P0 now includes the N1 throttle, because a channel
that rate-limits itself during the incident un-proves everything else P0
proved. **Then R2** with the N2 guardrails — a guard that detects in days and
then waits an unbounded time for a human has only measured half the loss, but
an unguarded breaker converts a margin problem into an availability problem.
Then P1+P2 together, with R1/R3/R8 folded in (P1 without R1 is a guard that
reads green during a campaign; the breaker keys on the BLENDED ratio per N3).
Then P3, or R4 as the cheap interim. P8 lands anytime after P0 — it is
independent and it is the only coverage platform-paid spend gets. P4–P7 are
independent and can land in any order. R5 is documentation and costs nothing —
do it now.

**If only one thing ever gets done: P0.** A guard nobody hears is not a guard.
**If two: P0 and R2.** A guard nobody can act on fast enough is barely better.

---

## 8. Checklist

> **Verified by execution, 2026-08-16 (verification round).** Reading code and
> passing unit tests are two kinds of evidence; running the thing is a third,
> and these four were run:
>
> 1. **The breaker chain on the REAL dev catalog** — `char-rp` under-priced
>    through the admin-editor write path (`adminSetModelFields`), a losing 7-day
>    window seeded in the ledger, then `runRealizedMarginSweep()`. Observed: one
>    `realized-margin-loss` alert for the group **plus** a separate
>    `margin-breaker-tripped` under its own scope (so an N1 flood can never
>    suppress the "model went dark" message); `breaker: "tripped"` on the
>    payload; `resolveCatalogModel` → null; gone from `getPublicCatalog`; a
>    durable `breakerTrip` marker with its evidence line in the catalog doc; the
>    internal model (`char-screen`) held with
>    `internal-model-repin-at-/admin/prompts` and kept serving; a second sweep
>    tripping nothing (`already-disabled`); the admin Enable button clearing the
>    marker and restoring the model. The whole `char_catalog` doc was restored
>    afterwards and re-read from Postgres to confirm it.
> 2. **The suggested price reaches the alert** — the payload's `remedy` read
>    *"suggested: in $1.60/M · out $3.20/M (2× aion-labs/aion-rp-llama-3.1-8b
>    openrouter pricing …; catalog is in $0.1/M · out $0.1/M)"*.
> 3. **The N1 throttle** — 25 synthetic `negative-margin` alerts for one model
>    produced **one** Discord post; a different model on the same scope and a
>    different scope entirely both got through in the same window; all 25 still
>    hit `console.error` unthrottled.
> 4. **P0's preflight semantics, fault-injected** — a well-formed but DEAD
>    webhook passes `check-env` (correct: that is a live-only fact) and
>    `discord-preflight.mjs` exits **1** on the 404; an unreachable host warns
>    and exits **0**; a blank or malformed value is an ERROR once
>    `CHAR_ENV=production` and only a warning otherwise. With the dead webhook
>    configured, `alertPaymentAnomaly`/`postDiscordBilling` neither threw nor
>    leaked an unhandled rejection, and three consecutive `pricingUnavailable`
>    sweeps fired `margin-watch-blind` on the third (N6), not the second.
>
> **Deliberate deviation from the plan text (one).** The item below asking to
> reword `margin-sql.ts:20` to say image debits set `baseCostMicro`
> *conditionally* was satisfied differently: **P3 removed the conditionality**,
> so the header now states that `DebitCogs` is the required union every debit
> entry point takes and the predicate's subset is a type-enforced property. That
> is the stronger true statement; "conditionally" would now itself be stale.
>
> The three unticked boxes below are **operator actions**, not engineering — see
> the numbered list at the end of this section.

- [ ] **OPERATOR** — Run `runCatalogMarginSweep()` on prod; confirm the alert
      reaches a human
      *(the one P0 item code cannot close — operator step, §4 of `price-drift.md`)*
- [x] `DISCORD_BILLING_WEBHOOK_URL` required + live preflight in `check-env.mjs`
      (block on 401/404, warn on network/5xx/429) — **done 2026-08-16**: blank
      OR malformed is an ERROR once `CHAR_ENV=production`;
      `scripts/discord-preflight.mjs` POSTs a ping from `deploy.sh` step 2/8
      (401/403/404 → exit 1; 429/5xx/network → warn)
- [x] **N1** — throttle `alertPaymentAnomaly` per (scope, key), ~10 min, with a
      suppressed-count; `console.error` stays unthrottled — **done 2026-08-16**
      (`report-error.ts`; the key is per-scope so a margin flood can never
      suppress a breaker trip, and `negative-margin` now stamps `model` so it
      has an axis to dedup on)
- [x] Weekly margin heartbeat to Discord — incl. sweep health + **N6**: alert
      after ~3 consecutive `pricingUnavailable` days — **done 2026-08-16**
      (`marginHeartbeatMessage` + `noteSweepHealth` in `margin-watch.ts`, posted
      from the existing margin-watch tick; in-process cadence, so a restart
      re-arms it)
- [x] **R2** — circuit breaker (**decided: AUTO-TRIP**, §6.7): disable a
      proven-underwater model + alert the trip — with the **N2** guardrails:
      auto-trip only `showToUsers` chat models, never the default/extraction
      pins (catch the `mutateCatalog` validation throw → alert-only);
      absolute-loss floor **$5/day** beside the ratio; re-run the sweep after
      any `catalog:seed --force` — **done 2026-08-16**. `breakerDecision()` is
      PURE (catalog passed in), so every guardrail is a unit test; it requires
      ALL of: the **7-day** leg below `MARGIN_FLOOR` and over its volume floor
      (the 1-day leg alerts per R3 but never trips — one bad day is a message,
      not an outage), zero estimated COGS, a `showToUsers` catalog model that is
      neither pin, and loss/day over `BREAKER_LOSS_FLOOR_MICRO_PER_DAY`.
      Everything else is alert-only carrying the binding reason on the payload's
      `breaker` field. The write is `breakerDisableModel` → `mutateCatalog`
      ONLY, and it deliberately does NOT repoint `defaultModelId` the way
      `adminSetModelEnabled` does — if this somehow IS the default,
      `validateConfig` must throw so we degrade rather than silently repoint.
      The durable record is a `breakerTrip {at, ratio, why}` marker on the model
      **in the catalog doc** — not a new table: it is one row per tripped model,
      it must be written in the SAME advisory-locked transaction as the
      `enabled: false` it explains, and the admin view already reads that doc.
      (No migration, therefore nothing to add to `test-cleanup.mjs` — the doc is
      not user-keyed.) Parsed leniently so a malformed marker can never refuse a
      catalog load. Re-enable in `/admin/char-models` clears it. `catalog:seed
      --force` runs one sweep immediately after importing (the cheaper of the
      two N2 options). `npm run test:billing:breaker` proves the whole chain
      against Postgres — trip → doc written → `resolveCatalogModel` null →
      gone from the public catalog → no double-trip → re-enable resets → seed
      re-trips → a refused write degrades loudly without poisoning the catalog.
- [x] `margin-policy.ts` constants + drift-guard test (**R5**: set `MARGIN_WARN`
      above 1.0× by the payment-fee bite, not at break-even) — **done
      2026-08-16**: `MARGIN_TARGET`/`MARGIN_WARN`/`MARGIN_FLOOR`,
      `MIN_ALERT_VOLUME_MICRO` ($1/window) and
      `BREAKER_LOSS_FLOOR_MICRO_PER_DAY` ($5/day, for R2), pure (no db import,
      mirrors `timing.ts`); `margin-policy.test.ts` pins the values, the
      ordering, and scans the sweep's source so a bare `1.5`/`2.0` can't
      reappear at a consumer
- [x] `suggestedPriceMicro()` in `margin-policy.ts` (the §5a formula: round-up
      2× list rate); sweep alerts carry the suggested price + cheapest
      alternative backend — **done 2026-08-16** (`remedyFor()`; declared cost
      wins over live pricing via the SAME `resolveBackendCost` the catalog
      watch uses; flat-price products get the re-measure runbook instead)
- [x] `realized-margin-watch.ts` sweep + pure-function vitest — grouping per
      **N8** (`COALESCE(meta->>'kind','chat')` / `COALESCE(meta->>'model',
      meta->>'modelId')`); alert once per sweep run per **N5**; blended ratio
      drives, cash ratio reports per **N3** — **done 2026-08-16**. Daily
      advisory-locked loop (`CHAR_REALIZED_MARGIN_INTERVAL_MS`, warmup 6 min).
      At most ONE risk per group, so N5 needs no bookkeeping and there is no
      alerted-once set. `npm run test:billing:margin` EXECUTES the aggregation
      against Postgres (rule 15) and is wired into the CI DB suite list.
      Note: `alertPaymentAnomaly`'s throttle key gained a `group` fallback —
      creator/flat rows carry no model, so they all shared one throttle slot.
- [x] **R1** — stamp the promo-funded portion on the debit meta via a same-tx
      UPDATE of the inserted row (**N9** — never by reordering
      `consumePromoRemaining`); report cash-funded margin — **done 2026-08-16**
      (`PROMO_FUNDED_KEY` in `margin-sql.ts`; the UPDATE is skipped when nothing
      promo-funded, so absent and 0 read identically; replay coverage in
      `test:billing:promo`)
- [x] **R3** — 1-day leg alongside the 7-day; alert on divergence; write the
      expected time-to-detect into §4 P1 — **done 2026-08-16**: both windows run
      the same SQL and are judged against the same thresholds with their OWN
      volume floor; the group reports whichever breaches worse. Expected
      time-to-detect: **≤ ~1 day** for a step change big enough to push the
      1-day ratio under a threshold (vs ~3 days to `MARGIN_WARN` / ~5–6 to
      `MARGIN_FLOOR` on the 7-day leg alone), plus up to 24 h of sweep latency.
      Deliberately NOT alerted: a 1d-below-7d divergence where both legs stay
      above `MARGIN_WARN` — that is a shape, not yet a money problem (§3
      principle 4).
- [x] **R8** — volume floor on `max(revenue, cost)`, not revenue — **done
      2026-08-16**
- [x] `DebitCogs` union required at the debit seam; retire the three warning
      comments — **done 2026-08-16**. `settleTurn` / `debit` /
      `recordSettleInputs` all take a REQUIRED `cogs: DebitCogs`
      (`measured` | `estimated` | `none` + reason); one private `cogsMeta` is now
      the ONLY writer of `baseCostMicro` + `baseCostEstimated`, so the stored row
      shape is unchanged and every historical row and SQL aggregate still reads.
      All seven producers updated; `cogsFromQuote(costMicro, priceKnown)` is the
      single place "priceKnown false ⇒ estimated" is decided. `assertNever` on
      the union. The **reconcile replay is exempt by construction** and says so
      in code: `settleTurn` is a thin wrapper over an internal `settleWithMeta`,
      and `reconcileUnsettledReserves` calls that directly — the `settle_meta` it
      replays was produced by `cogsMeta` at `recordSettleInputs` time, so
      re-deriving a `DebitCogs` from it could only ever disagree with what the
      anchor recorded. Runtime assertion: a `"none"` carrying `baseCostMicro` in
      `meta` THROWS (that row would otherwise count as priced with a free cost
      leg — margin overstated). Byte-identity proven by running the real
      `settleMeteredTurn` on the dev DB before and after the change across all
      three COGS sources (provider-reported / operator-declared / table
      estimate): `settle_meta` and `wallet_ledger.meta` diffed IDENTICAL. Seam
      coverage in `npm run test:billing:wallet` (one case per variant, incl. the
      `"none"` row's exclusion from `pricedDebitPredicateSql` run as real SQL).
- [x] **R4** — assert every live image model has a non-null `costMicroPerImage`
      — **done 2026-08-16 via P3 plus the catalog assertion**. `images/generate.ts`
      now CHOOSES (`measured` when `costMicroPerImage != null`, else an explicit
      `{kind:"none", reason}`) — the silent conditional spread is gone. **N7**'s
      homeless assertion landed in `images/image-catalog.ts`, split the way
      char-catalog splits `assertPriceCoversDeclaredCosts`: `validateConfig`
      WARNS on every load (including the boot-time DB read, so a replica that
      only reads is still loud), and `assertLiveCostsMeasured` THROWS on the two
      WRITE paths — `seedImageCatalogIfAbsent` and `reimportImageCatalogFromFile`
      — both of which the deploy path runs. An existing doc therefore keeps
      booting; only a new roster is refused. Disabled models are exempt (they
      bill nothing). Covered in `npm run test:images`.
- [x] **P8** — daily platform-COGS aggregate alarm over `usage_event` + ledger
      (billing-open-gaps §O2), fees-aware threshold per R5 — **done 2026-08-16**
      (`platform-cogs-watch.ts`): one UNION query per trailing **24h bucket**
      (not calendar days — a partial current day hides a spike until it is
      nearly over), alerting `platform-cogs-spike` above
      `CHAR_PLATFORM_COGS_SPIKE_X` (default 3) × the trailing **median** (a mean
      would let one prior spike hide the next). Rides the realized-margin tick
      and its advisory lock — no new scheduler, lock key or warmup. Silent under
      5 days of history or a median below `MIN_ALERT_VOLUME_MICRO`/day
      (principle 4). The legs are kept DISJOINT by `dedup_key IS NULL` on the
      `kind='task'` leg: the task executor's metered rows are already in the
      ledger leg, the studio opener's are not. **The fees-aware number (R5) is
      NOT in this**: the threshold is a relative multiple, so Stripe fees,
      refunds and promo grants don't enter it — that half of §O2 stays open.
- [x] Fix the stale `margin-sql.ts:20` comment — say image debits set it
      **conditionally** (R4), not simply that they set it — **done 2026-08-16**
- [x] **R6** — re-alert while unresolved; unresolved count in the heartbeat —
      **done 2026-08-16**: the daily cadence IS the re-alert (no alerted-once
      set anywhere), and the sweep pushes its still-below-floor summary into
      `noteUnresolvedBelowFloor` so the weekly heartbeat carries *"N group(s)
      still below floor, oldest Xd"*. Before the realized sweep has reported in
      a process the heartbeat says **unknown**, never a reassuring 0
      (fragility rule 7). In-process, like the rest of the heartbeat's state —
      a multi-instance fleet would report "unknown" on an instance that never
      ran the sweep.
- [x] **P4** — Split `check-catalog.mjs` exit codes; add `--warn-below` — **done
      2026-08-16**. A price below a **declared** `backends[].cost` still exits 1
      (ours, deterministic, the same rule `mutateCatalog` enforces). A price
      below only **live OpenRouter pricing** prints `⚠️ MARGIN:` + a GitHub
      `::warning::` annotation and exits **0** — a vendor cannot block `main` or
      a deploy any more; the daily sweep owns live enforcement. `--warn-below`
      defaults to `MARGIN_WARN`, **single-sourced** from `margin-policy.ts`: the
      script now `register()`s `ts-resolve-hook.mjs` and dynamically imports the
      real module, so there is no duplicated literal and no drift-guard needed
      (the four invocation sites gained
      `--disable-warning=MODULE_TYPELESS_PACKAGE_JSON`, matching every other
      TS-loading script here). `--warn-below=0` turns the erosion band off. The
      band catches **creep, not jumps** — the 2026-08-14 +138% step cleared it in
      one move; that limitation is written into the script header and
      deployment.md §8.
- [x] **P5** — Pin `provider.order` (managed only); record the served host —
      **done 2026-08-16**. `MANAGED_PROVIDER_ORDER = ["deepinfra","decart"]` with
      `allow_fallbacks: true`, applied in `buildModel`'s openrouter branch behind
      a new **`BuildModelOptions.managed`** opt-in threaded through
      `streamNativeGenerate` / `nonStreamNativeGenerate` / `structuredGenerate`
      and set at the eleven catalog-credential call sites (chat, summariser,
      task executor, extraction, and the five direct `buildModel` screens/creator
      paths). **BYOK is deliberately NOT pinned** — `provider.ts` serves a user's
      own OpenRouter key too, and constraining their routing is not ours to do.
      Verified live on dev: three managed calls → `DeepInfra` every time; three
      BYOK-shaped calls on the same key → `Together`, `Baidu`, `Baidu`.
      The serving host **is** in `providerMetadata` (`openrouter.provider`,
      confirmed in @openrouter/ai-sdk-provider v2.9.1's own dist on both the
      streaming and non-streaming paths), so it is captured: `ProviderUsage.
      servedHost` → the SSE `usage.provider` field → `settleMeta.servedHost`
      beside `realModel` on the CHAT settle. **Scope, honestly:** only the chat
      settle carries it. The non-stream producers (summariser, task executor,
      extraction) and the structured screens take the PIN but do not yet record
      the host — they are low-volume and platform-paid, and threading it through
      three more usage parsers bought nothing this slice.
- [x] **P6** — Cost-history table on the existing daily fetch — **done
      2026-08-16**. `provider_price_history (observed_at date, model_id,
      input_per_m_micro, output_per_m_micro)`, PK `(observed_at, model_id)` so
      "one row per model per day" is a database fact and a same-day re-run is a
      no-op that never rewrites history. Written by `recordPriceHistory()` from
      `runCatalogMarginSweep`'s **existing** `/models` fetch — no new fetch, no
      new scheduler, no new lock — and only for the ~10 backends our catalog
      references, not the ~400 OpenRouter lists. Pruned at
      `PRICE_HISTORY_RETENTION_DAYS` (365) on the same tick. Migration 0052 +
      its `down/` inverse, applied and rolled through `db:setup` on dev.
      **Not user-keyed, so `scripts/lib/test-cleanup.mjs` is untouched by
      design** (nothing here references a user; `test:db-residue` has nothing to
      find). `npm run test:billing:history` EXECUTES the writes (rule 15) and is
      wired into the CI DB suite list — it immediately caught that
      `current_date - ${n}` fails in Postgres when drizzle binds `n` as a
      parameter; the shipped prune uses `make_interval(days => …)`. EXPLAINed at
      200k rows (rule 14): Index Scan on the PK, 0.14 ms.
- [x] **P7** — Repin → re-measure drift-guard test — **done 2026-08-16**
      (`src/lib/prompts/task-model-pins.test.ts`): a committed snapshot of
      task → pinned model over the whole `TASK_DEFS` registry. A changed pin
      fails with the §"Re-measure runbook" pointer from `image-model-pricing.md`
      and **the specific constant that just went stale** —
      `SUGGESTION_PRICE_MICRO` for `creator_suggestion`,
      `CREATOR_BUILD_PRICE_MICRO` for the six `creator_build_*` stages *and*
      `image_screen` (one screen is inside the measured build cost). A task with
      no flat price says so and points at its output cap instead. A second case
      fails when a task is ADDED without a snapshot entry, which the value
      comparison alone would sail past. Guards the code-shipped seed pin only —
      a repin at `/admin/prompts` needs no deploy and no committed test can see
      it; that door is covered by the constants' own doc comments.
- [ ] **OPERATOR** — Answer §6.4 from `usage_event`: did the real per-call cost
      actually move?
- [x] **R7** — decide the cost-plus question (§6.6) in writing, either way —
      **decided 2026-08-16: NO, keep fixed branded prices** (rationale in §6.6)
- [ ] **OPERATOR** — Answer §6.8 from `payment_topup`: how small are top-ups
      really?

### Operator actions — everything left, with the exact command

None of these is code. They are ordered by value; **(1) is still the single
highest-value item in this document** (§7: "if only one thing ever gets done").

1. **Prove an alert reaches a human ON PROD (G1's last half, P0).** On the prod
   host, after a deploy that carries a real `DISCORD_BILLING_WEBHOOK_URL`:
   ```bash
   npm run check:discord                    # POSTs a ping; must print "✓ webhook accepted"
   docker compose -f docker-compose.prod.yml logs char | grep -E 'realized-margin|margin-watch|payment-anomaly'
   ```
   Then watch the channel for the **weekly heartbeat** and confirm a human is
   actually notified by it (channel notification settings, not just delivery).
   Until someone has *seen* one, every other item here is worth zero.
2. **Confirm the sweeps are running on prod.** The daily realized-margin tick
   and the margin watch are opt-out via `CHAR_REALIZED_MARGIN_INTERVAL_MS=0` /
   `CHAR_MARGIN_WATCH_INTERVAL_MS=0`; confirm neither is set to 0 in the prod
   env and that the log shows a tick:
   ```bash
   npm run env:edit -- .env.production.enc   # inspect the two interval vars
   ```
3. **Answer §6.4 — was 2026-08-14 a real cost increase?** Compare
   provider-reported cost per call on `usage_event` for `char-concept` either
   side of the date. If the real per-call cost never moved, only the headline
   did — the strongest possible evidence for this document's thesis.
4. **Answer §6.8 — how small are top-ups really?** `SELECT` the amount
   distribution from `payment_topup`. This decides whether Stripe's ~4.4% bite
   on a $2 top-up is a rounding error or a real chunk of `MARGIN_WARN`, which is
   the input item 5 needs.
5. **Set the fee-aware `MARGIN_WARN` (R5 / §O2's other half).** Needs item 4.
   Today's 1.5× is a stand-in chosen to leave room for fees, not a number
   derived from them.
6. **Tune the guesses from one month of real data (§6.1).**
   `MIN_ALERT_VOLUME_MICRO` ($1/window) and the warn threshold are both starting
   guesses in `margin-policy.ts`.
7. **Staging live-fire of the whole path.** Deploy to staging, under-price one
   catalog model at `/admin/char-models`, and let a real sweep trip it. The dev
   equivalent is proven (see "Verified by execution" above); what staging adds is
   the real scheduler, the real Discord channel, and a real multi-container boot.
8. **Re-run `check:catalog` after any prod catalog edit** — and remember
   `npm run catalog:seed -- --force` RE-ENABLES a breaker-tripped model (it runs
   one sweep immediately afterwards, which re-trips it if it is still
   underwater — but diff the DB doc against the YAML first: a force seed
   clobbers admin edits).
