# Pricing and profit — how the money is computed (as of 2026-09-06)

The one-page answer to "what does a user pay, what do we keep, and what tells us
when that stops being true". Every number here is a constant in code; the file
names the constant so the doc cannot drift silently. Deeper dives:
[`price-drift.md`](price-drift.md) (why the flat prices are constants),
[`provider-selection.md`](provider-selection.md) §4b/§5 (routing ceiling, the
market-tracking estimate), [`billing-reserve-and-reasoning.md`](../architecture/billing-reserve-and-reasoning.md)
(reserve → settle mechanics), [`platform-cost-breakdown.md`](platform-cost-breakdown.md)
(the dollar view of running the platform).

---

## 1. One knob

**`MARGIN_TARGET = 3.0`** (`src/lib/billing/margin-policy.ts`). Everything sells
at 3× cost. Two guard bands hang off it: `MARGIN_WARN = 2.0` (thin) and
`MARGIN_FLOOR = 1.0` (loss). No other multiplier exists in the codebase; every
price below is derived from this one, and tests fail if a bare `3` returns.

---

## 2. Per-token managed turns — cost-plus

Chat replies, LLM tasks (`runTask`), rolling summaries and memory extraction on a
**managed** connection. BYOK turns bill nothing (the user's key, the user's spend).

### The charge — `src/lib/billing/cost-plus.ts`, called by all four charge sites

```
charge = min( provider_cost × MARGIN_TARGET ,  estimate(tokens) × PRICE_CEILING_FACTOR )
```

- **`provider_cost`** is OpenRouter's own `usage.cost` for that call — what we
  actually paid, on whatever host served it, after discounts, at that hour. So
  the margin on a normal turn is **exactly 3× by construction**, whichever host
  the router picked and whatever it charges this week.
- **`PRICE_CEILING_FACTOR = 1.5`** × the estimate is the most a user can ever pay
  for a turn. The router enforces the same number from the other side:
  `max_price = estimate ÷ MARGIN_TARGET × PRICE_CEILING_FACTOR` per leg
  (`routing-policy.ts maxPriceFor`), so a host dearer than 1.5× the estimate's
  cost basis is refused before the call (`routing_unavailable`, **no debit**)
  rather than served and clamped.
- **No provider cost reported** (null or $0 on a paid model): charge the
  estimate × tokens, basis `estimate`, alert `cost-plus-margin-no-provider-cost`.
  A free turn is never assumed.
- Every debit records its **`chargeBasis`** in the ledger meta
  (`provider_cost` | `ceiling` | `estimate`; rows from before the cutover say
  `fixed`) — that is what the realized-margin sweep judges against (§5).
- A debit that spent promo credit also records **`promoFundedMicro`** (the µUSD
  taken from grants; absent = all cash, since 2026-10-14). `/admin/billing`
  subtracts it, so its margin is CASH margin; the sweep ignores it.

### The hold — what is reserved before the call

```
hold = reserveMicro(estimate, promptTokens, maxCompletionTokens) × PRICE_CEILING_FACTOR
reserveMicro = estimate-priced max cost × RESERVE_PAD (1.3)
```

(`managedReserveMicro`; reasoning models widen `maxCompletionTokens` by their
`reasoningReserveMultiplier` first.) Settlement debits the real charge and
releases the rest; a turn that fails or returns empty never debits. A hold that
does not clear the wallet is the 402 the credit gate returns.

### The estimate — the catalog `price`

Shown as **"~$x in / $y out per 1M · est."** It is no longer the charge; it only
sizes the hold and bounds the charge. It is priced by ONE formula,
`suggestedPriceMicro(cost basis)` = `MARGIN_TARGET` × basis, rounded **up** to a
dime (`PRICE_STEP_MICRO`), and since 2026-09-06 the basis **tracks the market**
(`src/lib/inference/cost-auto.ts`, nightly): the per-leg max of the 3 cheapest eligible
providers' undiscounted worst-time-slot rates — so at least three providers sit
under the ceiling on both legs at every hour. A rise > 10 % applies at once (availability); a fall
> 10 % applies only after 7 consecutive days and by ≤ 30 % per step (a visible
price cut waits for a stable market). The YAML `price` is the fallback and the
baseline; `npm run cost:auto -- --list | --run | --reset [model]` is the human
side; `/admin/models` shows "auto cost … since <date>".

### Worked example

A `char-deep-0813` turn, 8 000 prompt + 600 completion tokens, estimate
$4 / $11.9 per M, served by BaseTen at $1.32 / $3.96 per M:

| | |
|---|---|
| provider cost | 8 000 × 1.32 + 600 × 3.96 = **$0.01294** |
| charge | × 3 = **$0.0388** (basis `provider_cost`) |
| profit on the turn | $0.0259 (exactly 2× cost = 3× − 1×) |
| ceiling | (8 000 × 4 + 600 × 11.9) × 1.5 / 1M = $0.0587 — not binding |
| hold before the call | ≈ estimate at the reply cap × 1.3 × 1.5, released down to $0.0388 at settle |

Had the same turn landed on a host at $3/$9 per M (≈ 2.3× the basis), the router
would have refused it: the ceiling per leg is 4 ÷ 3 × 1.5 = $2.00 in, $5.95 out.

---

## 3. Flat-priced products — constants, not cost-plus

These are quoted in the UI before the user commits, so they cannot float
(`price-drift.md` §2). Each is `MARGIN_TARGET` × a **measured** cost at a high
percentile of usage, re-measured by runbook, and pinned by a test that fails
when the multiplier and the constant disagree.

| Product | Price | Where |
|---|---|---|
| Creator suggestion | cost-plus per dealt card (provider cost × 3, `managedChargeMicro`); est. ≈ $0.005/card — B13, 2026-09-17 | `src/lib/characters/creator-deal-price.ts` |
| Creator build | cost-plus per build (summed provider cost of every stage + portrait that LANDED × 3, `managedCappedChargeMicro`), capped at the hold `CREATOR_BUILD_HOLD_MICRO` = $0.12; the button quotes `CREATOR_BUILD_ESTIMATE_MICRO` ≈ $0.078 (3 × the 26,000 µ measured median) — 2026-09-23. Was the flat `CREATOR_BUILD_PRICE_MICRO` = $0.05, which had drifted to 1.8× once prompts grew and latency-first routing landed builds on the pricier GLM hosts | `src/lib/characters/creator-schema.ts` (quote + hold), `creator-build.ts` (settle) |
| Generated image | catalog `priceMicroPerImage` (3 × measured RENDER cost) **+ the screen's share**, derived live from the active `image_screen` pin's catalog price at the measured screen token shape (`imageScreenPriceMicro()`, `src/lib/images/screen-price.ts`) and folded into every loaded row by the image-catalog loader — one all-in number for the hold, the settle, every gate and every button (billing audit 2026-10-11 F2, shipped 2026-10-14). Venice today: 30 000 + ≈8 800 µ ≈ $0.039 | image catalog (`data/image-models.<env>.enc.yaml`) + `screen-price.ts` |
| Studio turns | ride `runTask` → cost-plus (§2) | `src/lib/studio/` |
| Studio free grant | a gift sized on the plain estimate (`reserveMicro`), not a hold | `src/lib/billing/promo/studio-free-grant.ts` |
| Safety screens on FREE actions (`publish_screen`, `card_screen`) + `studio_opener` | platform-paid, never billed — there is no billed action to attach them to | `cogsClass: "platform"` |
| `image_screen` | no wallet row of its own; priced into the image (row above) and its ACTUAL cost stamped into the image debit's `baseCostMicro` (`deliver.ts`). A REFUSED image releases its hold, so that screen stays platform-paid (bounded by the refusal strikes) | `cogsClass: "ledger"` |

---

## 4. Where the money is recorded

`wallet_ledger` is the truth for revenue: every debit carries the charge, the
provider cost (`cogsMeta`), the model, and the `chargeBasis`. `usage_event`
carries the per-turn facts the sweeps need (tokens, `served_host`,
`finish_reason`, `attempts`, `cost_usd`; empty turns as unmetered rows).
Profit is always computed from the ledger — never from the catalog's declared
cost, which is only a fallback and a baseline.

---

## 5. The guards — what tells us when 3× stops being true

| Guard | Where | Fires when |
|---|---|---|
| `negative-margin` | `wallet.ts`, per debit | a single charge lands below its own cost (throttled per model) |
| `cost-plus-margin-clamped` | `cost-plus.ts`, per turn | the ceiling bound — informational: cache-write premiums and reasoning overage are the legitimate causes; a `max_price` not enforced would be the bad one |
| `cost-plus-margin-no-provider-cost` | `cost-plus.ts`, per turn | the provider sent no cost; the estimate was charged |
| **Realized-margin sweep** — `loss` / `thin` / **`drift`** | `realized-margin-watch.ts`, daily, per (product, model) over a trailing **7-day** window, volume floor `MIN_ALERT_VOLUME_MICRO` = $1 | ratio < 1.0 / < 2.0 / — for a group ≥ 90 % cost-plus — outside **[2.8×, 3.3×]** (`COST_PLUS_DRIFT_LOW/HIGH`). Drift is the standing proof, model by model, that cost-plus delivers 3×; it should only ever move on clamped or no-cost turns. |
| `platform-cogs` cap | `platform-cogs-watch`, daily | platform-paid screen spend over 24 h crosses `PLATFORM_COGS_DAILY_CAP_MICRO` = $10 |
| `price-ceiling-margin-exhausted` | `chat-inference.ts` | the ceiling refused every host for a model — triggers an immediate estimate refresh (throttled 10 min) |
| Host-health sweep (`host-health-*`) | `host-health-watch.ts`, nightly | a host is a quality outlier (empties, refusals, cut-offs, retries, TTFT) — quarantined; **never on price** (the ceiling handles price) |
| `check:catalog` at deploy | `scripts/check-catalog.mjs` | YAML price below declared cost (ERROR); estimate stale-low vs the live roster (WARN — the nightly refresh supersedes it on a running replica) |

All push to the container log, GlitchTip, and the billing Discord webhook
(`DISCORD_BILLING_WEBHOOK_URL` — blank means nobody is told; `check:env` warns).

---

## 6. What can still eat margin — the honest list

- **The clamp binding.** The user pays at most 1.5× the estimate even when the
  host cost more (cache writes, reasoning overage on a reasoning-on turn, a
  `max_price` OpenRouter did not enforce). Bounded loss per turn, alerted.
- **Reasoning overage beyond the hold** — pre-existing; the hold widens by the
  model's multiplier, the charge is what it is
  (`billing-reserve-and-reasoning.md` §4).
- **A wrong `usage.cost` from the provider.** We bill 3× whatever is reported;
  the `drift` band is the only detector.
- **Payment-rail fees.** Stripe ≈ 2.9 % + 30¢ per top-up (≈ 4.4 % of the $2
  minimum) — the reason `MARGIN_WARN` sits at 2.0×, not at break-even.
- **Refunds are not netted from revenue** in the sweep (open item C6 in
  `docs/BACKLOG.md` §3).
- **Flat prices go stale** the same way the old token prices did — re-measure
  when the underlying model or prompt changes (`price-drift.md` §5a table).

---

## 7. Levers, in order of how often you should touch them

1. **Nothing.** The estimate follows the market, the router enforces the
   ceiling, the sweep proves the ratio. Read the Discord channel.
2. `npm run cost:auto -- --reset <model>` — put a model back on its YAML price
   (then fix the YAML with `npm run provider:survey` + `catalog:reprice`).
3. `ignore` a bad host on a backend (`provider-selection.md` §4) after a §7
   measurement; `npm run host:quarantine -- --release <id>` to undo the sweep.
4. Re-measure and reset a flat price (`price-drift.md` §5a).
5. Change `MARGIN_TARGET` — one constant; every token estimate, flat price
   test, ceiling and drift band moves with it. Prices are never hand-typed.
