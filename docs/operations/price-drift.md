# Price drift — when a provider reprices under us

> **2026-08-17 — simplified.** The margin subsystem was cut back by owner decision: the R2 auto-breaker, the daily catalog sweep (`margin-watch.ts`), price history (`provider_price_history`), the 1-day window, the trailing-median COGS baseline, the blind-streak/unresolved trackers and the promo-funded stamp were REMOVED (see git history). What runs now: the write-time price guard, the per-debit `negative-margin` / `wallet-went-negative` alerts, and ONE daily billing-watch tick (7d realized sweep + absolute $10/day platform-COGS cap + Monday heartbeat). Sections below describing removed machinery are historical.


> **Status: mostly ANSWERED (2026-08-16) — this is now the incident record and
> the runbook, not a backlog.** Written 2026-08-14 after the first real
> occurrence (§1). The gap list in §6 was taken up wholesale by
> [`margin-integrity-plan.md`](../archive/margin/margin-integrity-plan.md), whose code items all
> shipped: **G2, G3, G4, G5, G6, G8, G9 are closed, G1 is closed on the code
> side, G7 is narrowed (routing pinned, not eliminated) and G10 is partly
> closed** — each carries its own note in §6. The §7 decisions were
> answered by the owner on 2026-08-16 (see that section). **What is still open
> is operator work, not engineering:** run the sweep once on prod and watch an
> alert reach a human (§4 "Verify the alert path", = G1's last half), answer
> §7's two data questions, and the fee-aware margin number (G10). §5's runbook
> is live and unchanged — read it when the alarm fires.

Our **cost** floats (a provider changes its price whenever it likes) and our
**price** is a hand-set constant in the repo. Those two facts guarantee drift.
This document is what that means, what already protects us, what the gaps are,
and what to do the next time the alarm goes off.

Related: [`image-model-pricing.md`](image-model-pricing.md) (the Novita/image
half, measured rather than published), [`billing-open-gaps.md`](billing-open-gaps.md)
(§O1 — does anomaly alerting reach a human), and
[`../architecture/billing-reserve-and-reasoning.md`](../architecture/billing-reserve-and-reasoning.md).

---

## 1. The incident that prompted this (2026-08-14)

CI went red on `main` at 17:56 UTC. The failing step was
`node scripts/check-catalog.mjs data/char-models.example.yaml`:

```
✗ "char-concept" branded price (in $1/M, out $6.3/M) is BELOW backend cost for
  [z-ai/glm-5.2 (OpenRouter pricing: in $1.19/M, out $3.74/M)]
```

- **No commit caused it.** Zero files under `data/` changed in the seven commits
  pushed that afternoon, and the identical file passed at 13:23 the same day.
- **The input to the check moved.** `check-catalog.mjs` reads OpenRouter's live
  `/models` pricing, so a third party can turn the build red with no push.
- **The old number was right when written.** Back-solving from the measurement in
  `creator-schema.ts:89` ($0.000688/card at 546 prompt + 113 completion tokens,
  2026-08-12) against the *unchanged* output price of $3.74/M puts glm-5.2's
  input price then at ≈$0.50/M. Branded $1.00 was exactly the 2× house rule.
  z-ai raised input roughly 2.4× ($0.50 → $1.19) inside two days.
- **Impact was small and bounded.** `char-concept` is internal (Character Creator
  suggestion writer, `showToUsers: false`); users pay a flat
  `SUGGESTION_PRICE_MICRO` = 1,400µ per surviving card, not these token rates. At
  ~546 input tokens/card the unpriced overrun is ≈$0.0001/card — real margin per
  card fell from ~2× to ~1.85×, never below 1×. **Nothing was sold at a loss.**

### The lesson that is NOT "add more headroom"

The obvious reading — "price with a bigger buffer" — does not survive contact
with the numbers. We *had* the full 2× buffer and it was cleared in one step,
because the upstream move (+138%) was larger than the buffer. No practical
multiplier survives that. What limits damage is **how fast we hear about it** and
**how cheaply we can repin the backend**, not the size of the margin.

---

## 2. Why the FLAT prices are constants — and why the token estimate is not

> **2026-09-06 — per-token managed turns are COST-PLUS (owner decision;
> unconditional since the cutover).** A chat/task/summary/extraction turn is
> charged the provider's OWN reported cost × `MARGIN_TARGET` (3×), clamped at
> `PRICE_CEILING_FACTOR` (1.5×) × the estimate; the catalog `price` is the
> published **estimate**, the basis of the hold and of OpenRouter's `max_price`
> ceiling, no longer the charge (`src/lib/billing/cost-plus.ts`;
> [`provider-selection.md`](provider-selection.md) §4b/§5). The margin is then
> exact on every host by construction, and the estimate **tracks the market
> nightly** (§5a note; `provider-selection.md` §5) — a stale estimate is an
> availability risk, not a margin one, so it is allowed to move where the
> charge is not. Everything below about the FLAT prices (creator, images) is
> unchanged — they remain product prices quoted before commit, and the
> arguments that follow are about THEM.

Auto-repricing off live provider costs is the tempting fix and the wrong one:

- What users are charged would change silently whenever a provider moves, which
  is a billing-trust problem, not an engineering win.
- The flat per-action prices (`priceMicroPerImage`; dealt suggestions and
  character builds were flat until they went cost-plus on 2026-09-17 (B13)
  and 2026-09-23) are product prices, quoted in the UI before the user
  commits. They cannot float mid-flow. (A cost-plus job quotes an ESTIMATE
  and, for a build, a hold it can never exceed — the charge follows the
  provider, the quote is what goes stale.)
- Drift is the *signal we want*. A provider doubling its price is information
  about whether that backend is still the right pick — automation would hide it.

So the guards' job is not to keep price and cost in sync. It is to **tell us the
moment they diverge**, and hand the decision (raise price / repin backend /
accept thinner margin) to a human.

> **One distinction this section did not draw** (added 2026-08-15,
> [`margin-plan-review.md`](../archive/margin/margin-plan-review.md) R2). "Never auto-reprice" is
> about **what a user is charged**. It does not settle whether a model proven to
> be underwater should keep being *offered*. Auto-**disabling** a losing model
> changes nobody's bill — it stops selling the thing until a human decides — and
> is consistent with every argument above. Without something in that slot, total
> loss is `detection_time + human_response_time` and only the first term is
> designed for: a correct alert delivered Saturday night still bleeds until
> Monday. See G8.

---

## 3. Where the fixed numbers live

| Number | Where | Set by |
|---|---|---|
| Branded token rates per catalog model | `data/char-models.{example,prod,staging}.enc.yaml` → imported into `char_catalog` (Postgres, source of truth) | hand-edited, or `/admin/prompts`-adjacent catalog admin |
| Backend `cost:` block (optional, per backend) | same catalog files | hand-declared; omitted → live OpenRouter pricing is used instead |
| Suggestion card charge | `src/lib/characters/creator-deal-price.ts` (`dealCardQuote`) + `managedChargeMicro` | cost-plus since 2026-09-17 (B13); was the flat `SUGGESTION_PRICE_MICRO = 2_100`, which undercharged once the prompt grew 4.35× |
| Build charge | `src/lib/characters/creator-build.ts` (`settleOrRelease`) + `managedCappedChargeMicro` (`cost-plus.ts`); quote `CREATOR_BUILD_ESTIMATE_MICRO` and hold/cap `CREATOR_BUILD_HOLD_MICRO` in `creator-schema.ts` | cost-plus since 2026-09-23: summed COGS of what landed × `MARGIN_TARGET`, capped at the hold. Was the flat `CREATOR_BUILD_PRICE_MICRO = 50_000`, which sat at 1.8× once prompts grew 1.8× and latency-first routing put 60 % of GLM-5.2 calls on the priciest host |
| Image price per render | `priceMicroPerImage` in the image catalog | Venice rows: Venice's published price × `MARGIN_TARGET`, refreshed nightly (`image-cost-auto.ts`); others: measured cost × `MARGIN_TARGET` — see `image-model-pricing.md` |

**Note the asymmetry.** For OpenRouter-backed text models the *cost* is
discoverable live, so drift is detectable automatically. For Novita images there
is no published price feed at all — the cost is only known by re-measuring, so
image drift is **invisible to every guard below** and surfaces only as a
negative-margin anomaly per debit, or not at all.

---

## 4. What already protects us

Four layers, in order of when they fire:

1. **Admin write-time** — `mutateCatalog` → `assertPriceCoversDeclaredCosts`
   (`char-catalog.ts`) rejects a price below a backend's *declared* cost.
   Deterministic, but only sees `cost:` blocks, not live pricing.
2. **CI / deploy** — `npm run check:catalog` (`scripts/check-catalog.mjs`), run in
   the `static` CI job and by `deploy.sh`. Compares each model's branded price
   against declared cost, else **live OpenRouter pricing**. Since 2026-08-16 (P4)
   it **fails the build only on the DECLARED-cost half**; a live-pricing
   violation, and a thin-but-positive margin under `--warn-below`, are loud
   non-blocking warnings (`⚠️ MARGIN:` + a GitHub `::warning::` annotation).
   *Only guards the committed YAML, and only when something is pushed or
   deployed.*
3. **Per-debit detector** (2026-08-17: promoted to primary) — the
   `negative-margin` payment anomaly in `wallet.ts`, fired the moment a charge
   lands below its own recorded provider COGS. Real numbers, instant latency —
   an upstream reprice alerts on the first affected turn.
4. **Daily realized-margin sweep** — `runRealizedMarginSweep()`
   (`src/lib/billing/realized-margin-watch.ts`), scheduled in
   `instrumentation-node.ts` (default every 24 h, fleet-locked;
   `CHAR_REALIZED_MARGIN_INTERVAL_MS=0` disables). Groups the ledger's priced
   debits per (product, model) over 7 days and alerts `realized-margin-thin`/
   `-loss` — the slow-erosion catcher no single turn trips. **Since 2026-09-06
   it also alerts `realized-margin-drift`** for a cost-plus group (≥ 90 % of
   its debits carry `chargeBasis` provider_cost/ceiling) whose blended ratio
   leaves `[MARGIN_TARGET − 0.2, MARGIN_TARGET + 0.3]` — the standing proof,
   model by model, that cost-plus is charging what it says.
5. **The price ceiling, per request (2026-09-06)** — OpenRouter `max_price`
   (`deriveRouting`, `src/lib/inference/routing-policy.ts`) refuses any host
   dearer than `estimate / MARGIN_TARGET × PRICE_CEILING_FACTOR`, so a z-ai-style
   reprice cannot serve a turn above the ceiling at all: the turn fails as
   `routing_unavailable` (no debit) and `price-ceiling-margin-exhausted` alerts.
   Per debit, `cost-plus-margin-clamped` / `-no-provider-cost` name the two ways
   a charge can land off the cost × 3 line.

All alerts route through `alertPaymentAnomaly()` (`report-error.ts:65`): a
container `console.error` always, plus a Sentry/GlitchTip event tagged
`kind=payment_anomaly` when a DSN is configured.

### What is actually true on production today (checked 2026-08-14)

The layers above are code. Whether they *reach you* is a separate question, and
this is the honest state of it:

| | Status | How it was checked |
|---|---|---|
| Daily sweep enabled | ✅ on | `CHAR_MARGIN_WATCH_INTERVAL_MS` is absent from `.env.production.enc`, so the 24 h default applies (`=0` would disable it) |
| Sentry/GlitchTip DSN configured | ⚠️ name present, value unverified | `SENTRY_DSN=` appears in `.env.production.enc` (SOPS keeps names in plaintext); the value was not decrypted |
| Discord billing channel | ⚠️ name present, value unverified | `DISCORD_BILLING_WEBHOOK_URL=` appears in the same file, but `billing-open-gaps.md` still lists getting it *into* the prod env as an open checkbox — it may be blank |
| An alert has ever reached a human | ❌ never confirmed | this is `billing-open-gaps.md` §O1 |

**So the realistic failure mode is not "no detection".** It is an alert firing
into a container log and a GlitchTip project nobody watches, while production
keeps selling at the old price until a person happens to notice. The loss window
is bounded by *attention*, not by any guard.

### Verify the alert path (do this before trusting any of the above)

Nothing else in this document matters until one real alert is observed
end-to-end. The sweep is read-only and never throws, so this is safe to run
against production:

```bash
# On the prod host, inside the app container (node with the app's env loaded):
#   fires the real code path — no fake events, no DB writes.
node -e '
  const { runCatalogMarginSweep } = require("./dist/lib/billing/margin-watch");
  runCatalogMarginSweep().then(r => console.log(JSON.stringify(r)));
'
```

Expected: a `MarginSweepResult` on stdout. If `risks` is non-empty you should
ALSO see, within seconds:

1. `[payment-anomaly] catalog-margin-risk {…}` in `docker logs`, and
2. an event tagged `kind=payment_anomaly` in GlitchTip, and
3. whatever notification rule that project has — **this is the step that has
   never been proven**.

If `risks` is empty (nothing is currently underwater), the alert path is still
untested. To prove it without waiting for a real reprice, temporarily set one
catalog model's `inputPerMillion` below its backend cost via the admin catalog
editor, run the sweep, watch for the alert, then revert. Do it on **staging**
first; on prod, revert immediately — the per-debit `negative-margin` backstop
would otherwise fire on every real turn that model serves.

### The comparison rule, exactly

`findMarginRisks()` and `check-catalog.mjs` both flag a (model, backend) pair when

```
priceIn < costIn || priceOut < costOut
```

Per leg, and only at **break-even** — not at the house rule (2× when this was
written, **3× since 2026-08-16**). So a model can
fall from target to 1.01× margin with no alert at all; the guards only speak when a
leg goes underwater. That is a deliberate floor, but it means the guards are a
*loss* detector, not a *margin* detector. See §7.

---

## 5. Runbook — the alarm just fired

**Symptom A: CI `static` job fails on "Catalog template check".**
The committed template is now underwater. Read the `✗` line for the model,
backend and both price pairs.

**Symptom B: a `catalog-margin-risk` anomaly in GlitchTip / the container log.**
Same condition, but against the live production catalog — this one is costing
money right now.

Then:

1. **Confirm it is a reprice, not an edit.** `git log -p -- data/` around the
   window. If nothing changed on our side, the provider moved.
2. **Size the bleed before reacting.** Underwater on the *input* leg of an
   internal, low-volume model is a rounding error; underwater on a user-facing
   chat model is not. Multiply the overrun by realistic token volume for that
   model before deciding anything.
3. **Pick one — in THIS order** (the ladder; repricing is the third rung, not
   the first — see §5a for the formula and why):
   - **Repin the backend** — the how-to is
     [`provider-selection.md`](provider-selection.md) (the gates, the survey
     command, the pass bars). `char-concept` and every other internal task model
     are repinnable from `/admin/prompts` without touching the chat catalog —
     that decoupling exists for exactly this. A backend that doubled its price
     may simply no longer be the value pick — a model id spans ~30 hosts and
     the benchmark found many at the same list price. Zero user impact.
   - **Raise the branded price** to the §5a formula's number (restores the
     rule; for internal models this is bookkeeping only and invisible to
     users — apply it mechanically, there is nothing to deliberate).
   - **Retire the model** if the formula's price is unsellable — running thin
     "temporarily" is how a loss becomes a policy.
   - **Declare an explicit `cost:` block** for that backend if you want the
     deterministic layer-1 guard instead of live lookup (trade-off: a declared
     cost goes stale silently — it is a pin, not a truth).
4. **Re-measure the build QUOTE if the model feeds it.**
   `creator-schema.ts` says to re-measure whenever the task is repinned; an
   upstream reprice is the same event by a different route. A ~20% cost move does
   not move `CREATOR_BUILD_COST_MICRO` (the measured median that sizes the
   "~$X" estimate and the hold), but three of them do. The CHARGE itself is
   cost-plus (suggestions since 2026-09-17, builds since 2026-09-23) and
   follows the provider automatically — a stale quote under-promises or
   over-holds, it never under-charges.
5. **Apply to every environment.** The example template, `prod` and `staging`
   catalogs are separate encrypted files — fixing one does not fix the others
   (`npm run catalog:edit -- data/char-models.<env>.enc.yaml`).

### 5a. The repricing formula — what number to actually set

Added 2026-08-16, answering the question §5 left open: the alert fired, repin
was considered and rejected — what is the logical price?

```
new_price_leg = round_UP_to_a_tidy_step( MARGIN_TARGET × list_rate_leg(pinned backend) )
```

i.e. **`MARGIN_TARGET` × the pinned host's UNDISCOUNTED list rate, per leg,
rounded up** (to a dime for $/M token rates). The multiplier is the constant,
never a number typed here: it was 2× when this was written and is **3× since
2026-08-16**, so the worked example moved with it — cost $1.19/M → 3 × 1.19 =
3.57 → **$3.60** (it was 2 × 1.19 = 2.38 → $2.40). Three choices inside it, each
deliberate:

0. **Worst SLOT, not the current one.** `pricing.overrides` prices some hosts
   by UTC hour and day of week — DeepSeek's own endpoint swings $0.66 ↔ $1.32/M
   across six of them. `pricing.prompt` shows only what this minute costs.
   `npm run provider:survey` reports the worst slot; nothing else does
   (`provider-selection.md` §5).
1. **List rate, not realized discounted cost.** Not a contradiction of
   "measure, don't predict": the realized ledger cost *validates* (it tells
   you what you actually pay, and rung 0 of §5 uses it to confirm the move was
   real), but the price is *set* against the stable worst case — discounts are
   the single most volatile component (the benchmark watched 47.1% → 0%
   mid-session), and a price must hold for weeks. Realized discounts then
   accrue as margin upside. (Practical corollary: OpenRouter reports ONE
   scalar `usage.cost` per call — a per-leg split can't be derived from the
   measurement anyway.)
2. **Round up, never to nearest.** The rounding error is our margin, not the
   user's.
3. **Hysteresis, not tracking.** Reprice only when measured margin breaches
   `MARGIN_WARN` (2.0×); when repricing, reset to `MARGIN_TARGET` (3.0×).
   Both raised 2026-08-16 (from 1.5×/2.0×) — never hand-type either number, and
   never hand-edit a catalog price: `npm run catalog:reprice -- <catalog> --write`
   recomputes every leg from `MARGIN_TARGET` and the same cost resolver.
   Inside the band the price does NOT move. A thermostat, not a tracker —
   this is what makes "never auto-reprice" (§2) livable: interventions stay
   rare, chunky, and explainable instead of chasing every discount flip. A
   cost *drop* triggers nothing (cutting price is a competitive decision, not
   a safety one).

> **Token catalog models are auto-tracked since 2026-09-06.** Under cost-plus
> the catalog price is an ESTIMATE (§2), and `src/lib/inference/cost-auto.ts`
> applies exactly this formula nightly from the live roster (the per-leg max
> of the 3 cheapest eligible providers' undiscounted worst-slot rates →
> `suggestedPriceMicro`), with
> the thermostat above turned into an asymmetric one: raise at once on a >10 %
> rise, lower only after 7 stable days and ≤30 %/step. The hand runbook here
> still applies to the FLAT prices and to the YAML fallback —
> `provider-selection.md` §5 has the mechanism and the revert.

Floor: never below ~1.2× — the fees-adjusted break-even (`MARGIN_WARN`
rationale, plan R5). If 2× the new cost is unsellable against the market,
retire the model (§5 rung 3); do not run it thin.

Per surface:

| Surface | Formula input | Note |
|---|---|---|
| Token catalog models | `MARGIN_TARGET` × pinned backend's list rate, per leg | Internal (`showToUsers: false`): apply mechanically — the price is bookkeeping. User-facing: the formula is the default AND the floor; competition may argue higher, never below the fees floor. A large user-visible raise deserves a notice. |
| Cost-plus job QUOTES (`CREATOR_BUILD_COST_MICRO` → `CREATOR_BUILD_ESTIMATE_MICRO` + `CREATOR_BUILD_HOLD_MICRO`; suggestions' `dealCardQuote`) | estimate = `MARGIN_TARGET` × the re-measured MEDIAN per-action cost; hold = `MARGIN_TARGET` × the WORST observed, rounded to a figure that reads as a price | The charge follows the provider; only the quote goes stale. `creator-schema.test.ts` pins the estimate as DERIVED from the cost and the hold ≥ the estimate — the guard that caught flat prices being left behind by a repricing pass (2026-08-16) |
| Images (`priceMicroPerImage`) | `MARGIN_TARGET` × (measured render + screen) cost | The screen is part of all-in COGS (plan N4) — "the markup covers the screen" stays true only if it is in the multiplicand |

**Because the number is mechanical, the alert should carry it** — the sweep
holds every input (catalog price, live `/models` rates, the other configured
backends) at the moment it alerts. Payload: the suggested per-leg price AND
the cheapest alternative backend, e.g. *"suggested: in $2.40/M (2× deepinfra
list $1.19) — or repin: novita lists $0.55"*. The admin's job collapses to
choosing a lever, not running an investigation. Plan P1/P2 own this
(`margin-integrity-plan.md` §4).

---

## 6. Known gaps

> **Closure state (2026-08-16).** Every gap below was taken up by
> [`margin-integrity-plan.md`](../archive/margin/margin-integrity-plan.md) and its code half
> shipped. Each item now carries a `→ CLOSED` / `→ OPEN` line naming what closed
> it, so this section stays readable as the original diagnosis rather than being
> rewritten. Only **G1's last half** (observe an alert on prod) and **G10's
> fee-aware number** are still open, and both are operator/decision work.

- **G1 — The margin alert may reach nobody.** Layer 3 is the only thing standing
  between an upstream reprice and a month of quiet bleed, and whether its
  GlitchTip event actually emails a human is untested. This is the same item as
  `billing-open-gaps.md` §O1 and it is the highest-value fix in this document.
  > **→ CLOSED on the code side 2026-08-16** (plan **P0** + **N1** + **N6**).
  > The webhook is REQUIRED in a `CHAR_ENV=production` env file (`check-env.mjs`
  > errors on blank *or* malformed), `deploy.sh` step 2/8 runs
  > `scripts/discord-preflight.mjs` which POSTs a real ping and blocks on
  > 401/403/404, a **weekly heartbeat** proves the channel alive between
  > incidents, the alert path is throttled per (scope, model) so a flood cannot
  > take the channel down, and three consecutive failed pricing fetches raise
  > `margin-watch-blind`. **→ OPEN:** the one half no code can close — run the
  > sweep on prod and watch a message land (§4 "Verify the alert path").
- **G2 — Guards detect loss, not margin erosion.** Break-even is the only
  threshold (§4). Everything between "2× as intended" and "1.00×" is silent.
  > **→ CLOSED 2026-08-16** (plan **P1** + **P2**). Realized margin is a
  > continuous ratio judged against `MARGIN_FLOOR`/`MARGIN_WARN`/`MARGIN_TARGET`
  > in `margin-policy.ts`, and `check-catalog.mjs --warn-below` reports the
  > erosion band on the published side. Caveat kept honest: the band catches
  > **creep, not jumps** — the 2026-08-14 step cleared it in one move.
- **G3 — Image pricing has no live feed.** Novita publishes no pricing API, so
  §4's layers 2 and 3 are blind to it. Only a manual re-measure
  (`image-model-pricing.md` §"Re-measure runbook", ~10 min, ~$0.05) can detect
  drift there.
  > **→ CLOSED 2026-08-16** (plan **P3** + **R4/N7**) — not by finding a feed,
  > but by making the *measurement* mandatory: `DebitCogs` is required at the
  > debit seam, and `assertLiveCostsMeasured` refuses to seed or reimport an
  > **enabled** image model with no `costMicroPerImage`. Image spend can no
  > longer fall silently out of both legs of `pricedDebitPredicateSql`.
  > **2026-11-02 — Venice rows now track the market.** Venice publishes per-image
  > prices, so the nightly tick re-prices enabled Venice rows from it
  > (`src/lib/images/image-cost-auto.ts`; `image-model-pricing.md` §"Venice rows
  > track Venice's published price automatically"). Rows on providers without a
  > feed (Runpod, fal, Novita) are still hand-measured.
- **G4 — Flat per-action prices are anchored to one-off measurements.**
  `SUGGESTION_PRICE_MICRO` and `CREATOR_BUILD_PRICE_MICRO` were each derived from
  a single dated run. Nothing re-checks them, and nothing links a repin of the
  underlying task model to a re-measure of the price it implies.
  > **→ CLOSED 2026-08-16** (plan **P1** + **P7**). The sweep measures flat-price
  > products continuously from the ledger (they group by `kind` — those rows
  > carry no model key), and `task-model-pins.test.ts` fails a repin with the
  > name of the constant that just went stale. Residual: an `/admin/prompts`
  > repin needs no deploy, so no committed test can see it.
- **G5 — CI red is indistinguishable from "we broke something".** An upstream
  reprice blocks every merge to `main` until a human edits a price, and the
  failure looks identical to a code regression. There is no "known pricing drift"
  state.
  > **→ CLOSED 2026-08-16** (plan **P4**). `check-catalog.mjs` split its exit
  > codes: below a **declared** backend cost still exits 1; below only **live**
  > OpenRouter pricing prints `⚠️ MARGIN:` + a GitHub `::warning::` and exits 0.
  > A vendor can no longer block `main` or a deploy; the daily sweep owns live
  > enforcement.
- **G6 — No history.** We keep no record of what a backend cost last week, so
  "did this creep or jump?" can only be answered by back-solving from an old
  measurement comment, which is how §1 was reconstructed.
  > **→ CLOSED 2026-08-16** (plan **P6**). `provider_price_history
  > (observed_at, model_id, input_per_m_micro, output_per_m_micro)`, PK
  > `(observed_at, model_id)`, written from the margin sweep's existing
  > `/models` fetch for the ~10 backends the catalog references and pruned at a
  > year. History starts accruing the day it deploys — it cannot reconstruct
  > anything before that.
- **G7 — The guards check ONE published price; OpenRouter routing is dynamic.**
  *(NARROWED 2026-08-16 by plan P5 — see the note after this item.)*
  We pin the backend *model id* (`z-ai/glm-5.2`) in the catalog, but we sent no
  provider-routing options — `provider.ts:133` was
  `createOpenRouter(...).chat(modelId, { usage: { include: true } })`, with no
  `provider.order` and no `allow_fallbacks: false`. OpenRouter therefore chose
  which upstream host served each request by its own rules, and a model id can
  have several hosts at different prices. Both `check-catalog.mjs` and
  `margin-watch` compare against the single figure in `/models`, which is a point
  estimate of a spread.

  Two consequences, pulling opposite ways:
  - The guards can cry wolf (routing may land on a cheaper host than the
    published price) **or** miss a real loss (a pricier host than published).
  - It barely matters for the actual money, because `usage: { include: true }`
    makes OpenRouter return the **truly billed cost** per call, and the billing
    path prefers that provider-reported figure over any estimate. What we charge
    is settled against real cost; the catalog rates are bookkeeping and guard
    input only.

  Open question: was the 2026-08-14 alarm even a real per-request cost increase,
  or a change in the published headline for a model whose routing still lands
  cheaper? Answerable from `usage_event` rows for `char-concept` before and after
  — provider-reported cost per call is recorded there. Worth checking before
  repricing on the strength of a published number.

  A one-off survey of every OpenRouter host serving `z-ai/glm-5.2` (price,
  discount, uptime, and measured latency) is in
  [`glm-5.2-provider-benchmark.md`](../archive/benchmarks/glm-5.2-provider-benchmark.md) — it found
  price and latency are uncorrelated (a 12× latency spread within the single
  $1.40/M list-price tier), and caught a host's `pricing.discount` changing
  mid-session, a live example of this doc's thesis.

  > **NARROWED 2026-08-16 (plan P5) — and REPLACED 2026-09-06** by the routing
  > policy (`provider-selection.md` §4b); the global pin is gone. As written then:
  > `MANAGED_PROVIDER_ORDER = ["deepinfra",
  > "decart"]` with `allow_fallbacks: true` rode every **managed** call
  > (`BuildModelOptions.managed`; a BYOK user's own OpenRouter key is
  > deliberately left unpinned — their routing is not ours to constrain).
  > Verified live: three managed calls all served by DeepInfra, three unpinned
  > ones by Together/Baidu/Baidu. The published figure the guards compare against
  > is therefore no longer a point estimate of a ~30-host spread; it is the
  > price of the host we asked for. **What remains** is the fallback: `true` is
  > correct for availability, so the pin is a preference, not a guarantee. That
  > residual is now *observable* rather than silent — the serving host comes back
  > in `providerMetadata.openrouter.provider` and is recorded as
  > `servedHost` on the chat settle meta, so "we quietly ran on the fallback for
  > three weeks" is a query, not a discovery. (The pin was taken for **latency**,
  > not price: cost self-corrects through provider-reported billing and the
  > realized-margin sweep, response time does not.)

Three more, found 2026-08-15 while reviewing the response plan
([`margin-plan-review.md`](../archive/margin/margin-plan-review.md)). These are gaps in the
*response*, not in detection — G1–G7 are all about noticing, and none of them
is about stopping or about what "margin" even counts.

- **G8 — Nothing bounds the loss once we notice.** Every guard here and every
  item in [`margin-integrity-plan.md`](../archive/margin/margin-integrity-plan.md) terminates in a
  message to a human. Total loss is therefore `detection_time +
  human_response_time`, and the second term is unbounded, unmeasured, and
  undesigned — a correct alert on a Friday night bleeds all weekend. A circuit
  breaker that *disables* a proven-underwater model (never one that *reprices*
  it — see §2) is the missing half. Plan item **R2**.
  > **→ CLOSED 2026-08-16** (plan **R2**, owner decided AUTO-TRIP in §6.7).
  > `breakerDecision()` is pure and requires ALL of: the 7-day leg below
  > `MARGIN_FLOOR` and over its volume floor, zero estimated COGS, a
  > `showToUsers` catalog model that is neither the default nor the extraction
  > pin, and bleed over `BREAKER_LOSS_FLOOR_MICRO_PER_DAY` ($5/day). The write
  > goes through `breakerDisableModel` → `mutateCatalog` only. Everything else
  > is alert-only carrying the binding reason. **Residual:** creator/flat-price
  > products and internal pins can never auto-trip, so `human_response_time`
  > stays unbounded there — alert + this runbook is the whole response.
- **G9 — Promo-funded spend counts as full revenue in every margin figure.**
  `revenueMicroSql` (`margin-sql.ts:55`) filters on what the wallet was charged
  and says nothing about how it was funded, while `wallet.ts:193` spends promo
  credit first on every debit. During a campaign the margin dashboards and the
  planned sweep all read a healthy 2× on turns that brought in **$0 cash** and
  cost real money. The platform-level split exists
  (`topupsMicroSql` / `promoGrantedMicroSql`) but the debit row carries no
  funding marker, so it cannot be applied per model or per product. Plan item
  **R1**.
  > **→ CLOSED 2026-08-16** (plan **R1**, per **N9**). `consumePromoRemaining`'s
  > result is stamped onto the inserted debit by a **same-transaction UPDATE**
  > (`PROMO_FUNDED_KEY` in `margin-sql.ts`; reordering it before the insert would
  > double-consume promo on a replayed debit). The sweep reports `cashRatio` and
  > `promoFraction` beside the blended ratio, and per **N3** the *blended* ratio
  > is what drives alerts and the breaker — the cash one inverts during every
  > campaign. **Residual:** `/admin/analytics` still renders the blended figure
  > only; the marker is there, the dashboard does not split on it yet.
- **G10 — "Margin" here means COGS margin only.** Stripe fees (~2.9% + 30¢ —
  ≈4.4% on the $2 minimum top-up), refunds, chargebacks/EFW auto-refunds, promo
  grants (G9), and fixed infrastructure are all outside every number in this
  document. A model at 1.5× can still be a net loss, and break-even is really
  *above* 1.0×. Plan item **R5**; the aggregate half is
  `billing-open-gaps.md` §O2.
  > **→ PARTLY closed 2026-08-16** (plan **R5**). The *scope* is now stated
  > wherever the numbers are (this doc, the plan's header, `margin-policy.ts`),
  > and `MARGIN_WARN` sits above break-even (2.0× since the 2026-08-16 3×
  > repricing — the code in `margin-policy.ts` is authoritative) specifically to
  > leave room for the fee bite. **→ OPEN:** the actual fee-aware number. It needs
  > §7's top-up size distribution, and P8's spike alarm deliberately does not
  > carry it (its threshold is a relative multiple, so fees never enter).

---

## 7. Decisions waiting on an owner

Resume here.

> **These five were answered 2026-08-15** in
> [`margin-integrity-plan.md`](../archive/margin/margin-integrity-plan.md): 1 → P0, 2 → P2/P4,
> 3 → P4 (split the check: declared FAIL, live WARN), 4 → P6, 5 → P7. That plan
> was then reviewed in [`margin-plan-review.md`](../archive/margin/margin-plan-review.md), which
> added G8–G10 above and items R1–R8. **Start from the plan's §7 sequencing**,
> not from this list — it is kept below for the reasoning behind each decision.
>
> **SHIPPED 2026-08-16 — 2, 3, 4 and 5 are now code**, so read the list below as
> the rationale, not as work:
> - **2 → G2 closed** by `--warn-below` (defaults to `MARGIN_WARN`, single-sourced
>   from `src/lib/billing/margin-policy.ts`) plus the realized sweep's own thin
>   band. The creep-not-jumps caveat below survived the build and is written into
>   the script header — it is a real limitation, not a solved one.
> - **3 → G5 closed** the split way: `check-catalog.mjs` exits 1 only on a
>   **declared**-cost violation; a live-pricing one is a loud annotated warning at
>   exit 0. No third party can block `main` or a deploy again.
> - **4 → G6 closed** by `provider_price_history` (migration 0052), written from
>   the daily sweep's existing `/models` fetch and pruned at a year.
> - **5 → G4 residual closed** by `src/lib/prompts/task-model-pins.test.ts`, which
>   fails on a repin and names the stale price constant. It guards the committed
>   seed pin only; a repin at `/admin/prompts` still needs the human.
>
> **1 (G1) is still the open one** — the code half shipped, but nobody has yet
> watched an alert reach a human on prod, and it remains worth more than
> everything above.

1. **Fix G1 first, and prove it.** Run the alert-path verification in §4 and
   confirm a `catalog-margin-risk` lands somewhere a human actually reads.
   Everything else in this doc is worth less than this one check — the code that
   detects a reprice already runs daily on prod; what has never been shown is
   that anyone hears it.
2. **Add a warning band?** A `--warn-below <multiplier>` in `check-catalog.mjs`
   and a second anomaly scope (`catalog-margin-thin`) at, say, <1.5× would turn
   G2 from silent into noisy-but-known. Counter-argument: the §1 jump skipped the
   band entirely, so this buys early warning for *creep*, not for *jumps*.
   Decide whether creep is a real risk for our backends.
3. **Should an upstream reprice block `main`?** Options: keep it blocking
   (honest, occasionally annoying); downgrade the live-pricing comparison to a
   warning in CI and rely on the daily sweep for enforcement; or split the check
   so declared-cost violations fail and live-pricing violations warn. G5 is the
   cost of the status quo.
4. **Record cost history?** A tiny append-only table (or a nightly JSON artifact)
   of observed backend prices would answer G6 and make the "creep vs jump"
   question mechanical rather than archaeological.
5. **Link repins to re-measurement.** Anything that changes a task's pinned model
   should prompt for the flat-price re-measure (G4) — a checklist line in the
   admin UI, or a test that fails when a task's model changes without its price
   constant being touched.

---

## 8. The immediate follow-up from §1

- [ ] Raise `char-concept` `inputPerMillion` from `1.00` to ~`2.40` in
      `data/char-models.example.yaml:203` (restores 2× against $1.19/M) — this is
      what unblocks CI on `main`.
- [ ] Check whether `data/char-models.prod.enc.yaml` and
      `char-models.staging.enc.yaml` pin the same backend at the same price; if
      so, production is currently running at ~1.85× on that model.
- [ ] Decide whether glm-5.2 is still the right pin for `creator_deal` at its new
      price, or whether the 2026-08-12 bake-off should be re-run.
- [ ] **Before repricing on a published number, check what we were actually
      billed** (G7): compare provider-reported cost on `usage_event` rows for
      `char-concept` either side of 2026-08-14. If the real per-call cost didn't
      move, the headline did and the catalog edit is cosmetic.
