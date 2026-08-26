# Review — is the margin integrity plan complete?

> **2026-08-17 — simplified.** The margin subsystem was cut back by owner decision: the R2 auto-breaker, the daily catalog sweep (`margin-watch.ts`), price history (`provider_price_history`), the 1-day window, the trailing-median COGS baseline, the blind-streak/unresolved trackers and the promo-funded stamp were REMOVED (see git history). What runs now: the write-time price guard, the per-debit `negative-margin` / `wallet-went-negative` alerts, and ONE daily billing-watch tick (7d realized sweep + absolute $10/day platform-COGS cap + Monday heartbeat). Sections below describing removed machinery are historical.


> **Status: review, 2026-08-15.** An adversarial read of
> [`margin-integrity-plan.md`](margin-integrity-plan.md) against the actual
> billing code, answering one question: *if this plan shipped exactly as
> written, would profit and the platform be safe?*
>
> **Verdict: no — solid plan, wrong title.** It reliably detects broken unit
> economics, which is a large improvement over today. It does not keep profit
> safe on its own, because it cannot see promo-funded spend, cannot see payment
> fees, and cannot act. Findings R1–R8 below; the actionable ones are folded
> into the plan's §4 and §7.

Companion reading: [`margin-integrity-plan.md`](margin-integrity-plan.md) (the
plan under review), [`price-drift.md`](../../operations/price-drift.md) (gaps G1–G10),
[`billing-open-gaps.md`](../../operations/billing-open-gaps.md) (the open-gaps register).

> **Superseded in part, 2026-08-16.** A second code-verified review confirmed
> every finding here and added ten more (N1–N10, incl. the alert-flood defect
> this review missed and guardrails R2 needs to not become an outage). See the
> plan's §4c — the plan is the living document; this file is the dated record.

---

## 0. TL;DR

1. **The reframe is right.** Guarding on a published price while sitting on
   measured ledger COGS is backwards, and the plan's §1 proves it. Nothing below
   argues against P0–P7; the findings are what P0–P7 leave uncovered.
2. **R1 and R4 are verified defects in the plan's own claims**, not opinions —
   both were checked in code and are cited line-by-line.
3. **The largest structural omission is R2: the plan is 100% detection and 0%
   mitigation.** Every item ends in "tell a human." Total loss is therefore
   bounded by human response time, which the plan never bounds, measures, or
   mentions.
4. **The second largest is R5: gross margin is not profit.** The plan measures
   inference COGS and nothing else — not Stripe fees, not refunds, not
   chargebacks, not fixed infra.
5. Revised sequencing in §3: **P0 → R2 (breaker) → P1 (with R1 + R3) → P3.**

---

## 1. What holds — do not relitigate

Stated first because the findings below are additive, not a rebuttal.

- **The core reframe (plan §1) is correct.** Every debit producer already writes
  provider COGS into the ledger; realized margin is a `GROUP BY` away. Measuring
  beats predicting, and the four gaps it closes (G2, G3, G4, G7) are real.
- **P0 first is correct and rare.** Most plans of this shape lead with the
  clever sweep. Leading with "prove the alert reaches a human" — and catching
  that `check-env.mjs` warns on a *malformed* webhook while an *absent* one
  passes silently — is the highest-value observation in the document.
- **P3 is correctly identified as the only preventive item.** Everything else
  watches; P3 makes the watched thing impossible to opt out of by accident.
- **§5 "what NOT to build" is disciplined** — the rejections of auto-repricing,
  bigger buffers, a maintained benchmark pipeline, and a dashboard v2 are all
  correctly argued and should stand.
- **The plan is honest about its own limits** (the warning band catches creep
  not jumps; the benchmark is n=1; P6 is diagnostic not protective). That
  honesty is why the findings below are additions rather than corrections.

---

## 2. Findings

Ranked by what they cost if ignored. Each one states the cheapest fix, because a
finding without one is just criticism.

---

### R1 — Promo-funded spend counts as full revenue *(VERIFIED · blocks P1)*

**The defect.** P1's sweep computes `ratio = revenueMicroSql() / costMicroSql()`.
`revenueMicroSql` (`margin-sql.ts:55`) is:

```sql
COALESCE(-SUM(amount_micro) FILTER (WHERE kind = 'debit' AND meta ? 'baseCostMicro'), 0)
```

It filters on *what the wallet was charged*, with no reference to **how that
wallet was funded**. And `wallet.ts:193` runs `consumePromoRemaining` on every
plain debit — promo credit is spent **first**, soonest-expiry first
(`wallet.ts:124`).

**Why it matters.** During a promo campaign nearly every turn is grant-funded.
The sweep then reports revenue $X, cost $X/2, ratio **2.0× — healthy** — while
you collected **$0 cash** and paid the provider real money. The guard reads
green at exactly the moment the platform is burning the most cash, which is the
precise failure mode the whole plan exists to prevent.

**Why it is not already solved.** The codebase *can* tell the difference at
platform level — `topupsMicroSql` (real money in) and `promoGrantedMicroSql`
(`margin-sql.ts:96`) both exist. But **the debit row itself records no funding
split**, so the correction cannot be applied per `(product, model)`, which is
exactly the grain P1 alerts on.

**Cheapest fix.** `consumePromoRemaining` (`wallet.ts:132`) already computes the
promo-funded portion of each debit — it is `spentMicro - left` after the loop —
and then throws it away. Stamp it onto the debit meta beside `baseCostMicro`,
and have P1 report cash-funded margin alongside blended. One value that already
exists, carried instead of discarded.

**Ship-without-it option.** If the meta stamp is deferred, P1 must at minimum
carry the platform-level promo fraction in the alert payload — the same way it
already plans to carry `baseCostEstimated` — so a human can discount an alert
issued during a campaign. An unlabelled 2.0× during a promo is a lie.

---

### R2 — The plan is 100% detection, 0% mitigation *(the structural omission)*

**The defect.** Every item in P0–P7 terminates in a Discord message. Nothing
stops a loss in progress. If `realized-margin-loss` fires on a Saturday night,
the platform keeps selling below cost until a human wakes up, reads the channel,
and hand-edits a price.

**Why it matters.** The plan's own §1 lesson is that *detection speed* is the
lever, because no practical buffer survives a +138% jump. But total loss is
`detection_time + human_response_time`, and the plan optimizes the first term
while leaving the second unbounded, unmeasured, and unmentioned. For a
single-operator platform, human response time is plausibly the **dominant**
term — a weekend is 48 hours of uncapped bleed after a correct, well-delivered
alert.

**The distinction the plan misses.** §3 principle 2 and §5 reject auto-repricing,
correctly and for good reasons (users were quoted a price before committing).
But auto-**repricing** and auto-**disabling** are different actions:

| | Changes what a user is charged? | Rejected by §3 principle 2? |
|---|---|---|
| Auto-reprice | **Yes** — silently, mid-flow | Yes, correctly |
| Auto-disable a proven-underwater model | **No** — it stops being offered | **Not considered** |

A circuit breaker changes nobody's bill. It stops offering a product that is
provably losing money until a human decides what to do. That is entirely
consistent with every principle the plan states.

**Cheapest fix.** On a confirmed `realized-margin-loss` (below 1.0×, above the
volume floor, non-estimated COGS), flip that catalog model to unavailable and
alert that it was flipped. The codebase already has this pattern — the per-chat
extraction circuit-breaker — so this is a reuse, not an invention. Guard it with
a manual override and an explicit "breaker tripped" state so it can never fail
silently or fail permanently.

**Open for the owner:** whether the breaker should trip automatically or merely
be a one-click action in the alert. Even the manual version bounds the loss far
better than "edit YAML and redeploy", and is a smaller diff.

---

### R3 — The plan never states its own time-to-detect *(blocks P1's premise)*

**The defect.** P1 specifies a **7-day trailing** window evaluated daily. A step
change is therefore *diluted*: a jump that takes margin from 2.0× to ~0.84× has
to accumulate enough bad days to drag the blended 7-day ratio under a threshold.
Crossing 1.5× takes roughly 3 days; crossing 1.0× takes roughly 5–6.

**Why it matters.** "How fast do we hear about it" is the plan's stated central
metric — §1's lesson, P0's justification, and the §5 rejection of bigger buffers
all rest on it. The plan then never computes the number for its own design. A
7-day window is defensible (the doc's reason — daily is noisy at current volume —
is real), but choosing it silently trades away most of the speed the plan is
built to buy.

**Cheapest fix.** Run the same SQL over **two** windows and alert on the
divergence: a trailing-1-day ratio far below the trailing-7-day ratio is a step
change, detectable in ~24h, while the 7-day leg keeps handling noise and stays
the threshold for slow erosion. Same query, same grouping, one extra window
parameter.

**Also:** state the expected time-to-detect in the plan, and re-derive it once
the volume floor is tuned from real data (§6.1). A detection system whose
latency is unknown cannot be compared against the loss it is meant to prevent.

---

### R4 — G3 is not actually closed *(VERIFIED · P1 depends on P3)*

**The defect.** The plan's §1 table claims image debits close G3 ("image debits
carry their COGS; no feed needed"), flagged only with a soft ⚠️. In fact
`images/generate.ts:389` writes COGS through a **conditional spread**:

```ts
...(model.costMicroPerImage != null
  ? { baseCostMicro: model.costMicroPerImage, baseCostEstimated: false }
  : {}),
```

If `costMicroPerImage` is null the row inserts cleanly with no `baseCostMicro`,
and `pricedDebitPredicateSql` (`margin-sql.ts:50`, `meta ? 'baseCostMicro'`)
excludes it from **both** legs — revenue and cost alike.

**Why it matters.** The product with **no published price feed at all** — the one
G3 is about — is the one that can silently drop out of the guard, via a null
config field, with no error anywhere. G3 is closed only if every live image model
has a measured cost, and **nothing checks that**.

**Cheapest fix.** Either promote P3 (the `DebitCogs` union makes the silence
impossible by construction) or add a startup/`check:catalog` assertion that every
live image model has a non-null `costMicroPerImage`. The plan currently ranks P3
"whenever there is appetite" while claiming a gap that only P3 closes.

**Related — the stale comment is stale in a second way.** The plan's §1 finding
notes `margin-sql.ts:20` wrongly says "IMAGE debits still omit `baseCostMicro`".
Correct, but the plan's replacement ("`images/generate.ts` sets it") is *also*
imprecise: it sets it **conditionally**. Whatever replaces that comment should
say so, or the next reader inherits the same wrong mental model in the other
direction.

---

### R5 — Gross margin is not profit *(the "is it complete" answer)*

**The defect.** The plan measures inference COGS against inference revenue and
nothing else. Real margin leaks it does not model:

- **Payment processing.** Stripe takes roughly 2.9% + 30¢. On the **$2 minimum
  top-up** (studio slice 1) that is ~4.4% off the top — a meaningful bite out of
  a 2× gross margin, and it scales inversely with top-up size, so a shift toward
  small top-ups quietly erodes net margin with every catalog ratio still green.
- **Refunds, chargebacks, and EFW auto-refunds.** Already handled in billing, and
  they reverse purchased money *after* the COGS was spent — an irreversible cost
  against reversed revenue.
- **Promo grants** — see R1.
- **Fixed infrastructure** — the host, R2, Postgres, GlitchTip. Not per-call, but
  they set the floor a gross margin has to clear to be a business.

**Why it matters.** A model sitting at exactly `MARGIN_WARN` (1.5×) can still be
a **net loss** after processing fees and a refund or two. The plan's framing
("stop losing money quietly") promises more than the measurement delivers.

**Cheapest fix.** Do not build a P&L. Two honest, cheap moves:
1. **Scope the title.** State plainly that this plan governs *unit COGS margin*,
   which is necessary and not sufficient for profit.
2. **Set `MARGIN_WARN` with fees in mind.** If ~4–5% goes to Stripe on small
   top-ups, then the effective break-even is above 1.0×, and the floor should say
   so rather than pretending 1.0× is safe.

The aggregate view is separately tracked as `billing-open-gaps.md` §O2 ("no
aggregate spend alarm") — worth connecting, since the daily-COGS threshold it
proposes is the natural home for a fees-aware number.

---

### R6 — The alert path proves delivery, never receipt

**The defect.** P0 proves a message is *sent* and the weekly heartbeat proves the
*channel is alive*. Neither proves a human **read** it. There is no
acknowledgment, no escalation, and no repeat.

Combined with P1's "alert once per (scope, group) **per process**", the failure
mode is concrete: one message is posted, nobody is looking, the process lives on,
and **no further alert is ever sent for that group**. A single missed message
becomes a permanently missed message — which is precisely the G1 failure the
plan opens by calling fatal, reintroduced one layer up.

**Cheapest fix.** Re-alert a still-failing group on a cadence (daily while
underwater, not once per process lifetime), and put an explicit unresolved count
in the weekly heartbeat — *"3 groups still below floor, oldest 6 days"* — so an
unread alert becomes visible in the message that is *designed* to be routine.
That reuses P0's heartbeat rather than adding a channel.

---

### R7 — §6 omits the one structural fix available

**The defect.** The plan's §1 establishes that `usage-pricing.ts` supports
cost-plus pricing via `commissionPercent`, that a percentage markup on
provider-reported cost would make margin **structurally drift-proof**, and that
it is `0` at every live call site — then never returns to it. §6's five open
questions do not include it.

**Why it matters.** The plan's own exposure map says drift exposure is **100% of
managed revenue**, because everything is fixed-price. Cost-plus is the only
available change that makes that exposure *impossible* rather than *monitored* —
and it is what the nearest comparable resellers actually do (CLōD's flat 1.05×,
OpenRouter's 1.0× pass-through; see `docs/product/clod-llm-pricing.md`).

It may well be the wrong call — it cannot apply to the flat per-action prices,
which are quoted in the UI before the user commits (§3 principle 2), and a
floating per-token price has its own trust cost. But **token-metered managed
chat is where the entire drift exposure lives**, and a plan about margin
integrity should record the decision rather than leave the reader to notice the
gap.

**Cheapest fix.** Add it to §6 as an open question, with the constraint (flat
prices cannot float) and the scope (token-metered chat only) stated. Deciding
"no" in writing is a complete answer; not asking is not.

---

### R8 — The volume floor should be `max(revenue, cost)` *(minor)*

**The defect.** P1 skips a group when `revenueMicro < MIN_ALERT_REVENUE_MICRO`.
But a product selling **below cost** accumulates revenue slowly while
accumulating *loss* quickly — the worse the mispricing, the longer it hides
under a revenue-denominated floor.

**Cheapest fix.** Floor on `max(revenue, cost)` instead. One expression, removes
the perverse case, changes nothing else about the design.

---

## 3. Revised sequencing

The plan's own order, with the findings inserted:

| | Item | Source | Why here |
|---|---|---|---|
| **1** | **P0** — prove the alert path, require the webhook, heartbeat | plan | Unchanged. A guard nobody hears is not a guard. |
| **2** | **R2** — circuit breaker on proven-underwater models | review | Bounds the loss. Ranks *above* the sweep: detecting in days and then waiting an unbounded time for a human still measures only half the loss. |
| **3** | **P1 + P2** — realized-margin sweep + policy constants, **including R1, R3, R8** | plan + review | The sweep is correct, but shipping it without the promo split (R1) means shipping a guard that reads green during a campaign. |
| **4** | **P3** — required COGS at the debit seam | plan | Promoted from "whenever there is appetite" — R4 shows P1's G3 claim depends on it. |
| **5** | **R6** — re-alert while unresolved + unresolved count in the heartbeat | review | Small, and it closes the reintroduced G1. |
| **6** | P4–P7 | plan | Independent, any order, unchanged. |

`MARGIN_WARN` should be set with R5's fee bite in mind whenever P2 lands.

**If only one thing ever gets done, it is still P0.** If two: P0 and R2.

---

## 4. Confidence — what was verified vs. what is analysis

Stated explicitly, because a review that does not separate these is asking to be
trusted rather than checked.

**Verified in code (2026-08-15):**

- **R1** — `margin-sql.ts:50,55` (revenue filters on the debit, not its funding),
  `wallet.ts:124,193` (promo consumed first, in the same tx, unmarked on the row),
  `margin-sql.ts:93,96` (`PROMO_SOURCE` / `promoGrantedMicroSql` exist at platform
  level only).
- **R4** — `images/generate.ts:389` (conditional spread), `margin-sql.ts:50`
  (`meta ? 'baseCostMicro'` excludes from both legs).
- **R8** — floor is revenue-denominated per the plan's own P1 spec.

**Analysis of the plan and its stated design, not of runtime behavior:**

- **R2** (no mitigation), **R3** (time-to-detect arithmetic — modelled, not
  measured against real traffic), **R5** (fee arithmetic from published Stripe
  rates and the known $2 minimum, not from settlement data), **R6**, **R7**.

**Not checked at all:** whether the daily sweep currently runs successfully on
prod; whether `providerMetadata` actually carries the serving host (P5's own
caveat); the real distribution of top-up sizes, which is what decides how much
R5's fee bite actually costs.
