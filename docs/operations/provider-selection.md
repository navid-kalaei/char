# Choosing OpenRouter providers for a managed model — the reference

> **Status: current truth. The reference for every provider (host) selection
> from 2026-09-06 on.** Written from the two surveys that preceded it
> ([glm-5.2, 2026-08-14](../archive/benchmarks/glm-5.2-provider-benchmark.md) and
> [DeepSeek V4 Pro, 2026-09-05](../archive/benchmarks/deepseek-v4-pro-provider-survey-2026-09-05.md)),
> from the incidents in [`price-drift.md`](price-drift.md), and from a live pull
> of OpenRouter's endpoint and provider metadata on 2026-09-06. Every number
> quoted here was measured; nothing is inferred from a pricing page.
>
> **How to use it.** §1 is the principles — read them once. §3–§7 are the gates
> and rules — the checklist. §8 is the runbook — the commands, in order. §9 is
> what to do after. If a rule here and a catalog comment disagree, this file
> wins and the comment is stale.
>
> Companions: [`price-drift.md`](price-drift.md) §5/§5a (what to do when a
> price moves; the repricing formula), [`evals.md`](evals.md) (scored evals),
> [`legal-risk-and-content-compliance.md`](legal-risk-and-content-compliance.md)
> (the adult-content posture),
> [`../architecture/billing-reserve-and-reasoning.md`](../architecture/billing-reserve-and-reasoning.md).

---

## 1. The principles — each one is a scar

**P1 · Two hosts, always. A primary and a fallback, and BOTH must pass every gate.**
A single-host pin makes that host's outage a total outage of the model. A
fallback that was never measured is not a fallback — it is a different set of
defects waiting for the primary to blink. The fallback must clear the same
gates, and the model must be priced so a turn served by the fallback still
clears the margin floor (§5). Today `char-magnum`, `char-aion3`,
`char-aion3-mini` and — through a dead pin — `char-mimo` violate this.

**P2 · A host's price is a variable; our sell price is a constant. Treat cost as a pin, never a truth.**
z-ai raised glm-5.2's input rate **$0.50 → $1.19/M (+138%) inside two days**
(2026-08-14) — the full 2× buffer we had was cleared in one step — then dropped
it to $0.308 two days later. The same week a host's promotional discount went
**47.1% → 0% inside one session**. And DeepSeek's own endpoint prices by UTC
hour: **$0.66 ↔ $1.32/M**, a 2× swing that the base price field never shows.
No multiplier survives a jump; what limits damage is how fast we hear
(§5, the ledger sweeps) and how cheaply we can repin (this document). The cost
we declare is the **worst case** across every host that may serve, undiscounted,
at its worst time slot — and it is re-pulled every time we re-pin.

**P3 · NSFW tolerance is a gate, not a hope.**
The platform is 18+ by construction. A host that filters, refuses, or — worse —
whose terms of service prohibit adult content is a host that fails silently
today and gets the account terminated tomorrow. There are FOUR layers to check
(§6): the model, the host's runtime behaviour on an adult prompt, the provider's
terms, and the provider's jurisdiction. `check:catalog` verifies only the
source-level `contentPolicy` — the other three are this document's job.

**P4 · Latency and output quality are measured on the real prompt, in the shape the app really sends. Never on a 10-token "ok".**
The two fastest hosts by the 10-token probe (Sail Research, CoreWeave) were the
two that **regurgitated instruction boilerplate** instead of a reply on the
real composed prompt — 4/8 leaks each. A latency-only pick was made and
reversed within the hour. Then, when chat switched to reasoning OFF, the ranking
changed again and Sail became clean. The shape (reasoning on/off, stop strings,
the tail blocks, the reply cap) *is* part of what you measured; change it and
the measurement is void (§7, §10).

**P5 · A pin is a preference until the ledger says otherwise.**
`order: [deepseek, alibaba]` sat in production for eleven days. `deepseek` was
unroutable on our account (a data-policy guardrail no static check can see) and
`alibaba` served **24 of 24** turns as the slowest host measured — while
`check:catalog` reported a clean 3.03× throughout. `servedHost` on the settle
ledger is the only truth about who serves (§9).

**P6 · A green check is not evidence. Know what each guard cannot see.**
`check:catalog` cannot see an account guardrail, does not enumerate hosts
against the price, does not read time-of-day overrides, does not check
`max_completion_tokens`, and matches pins by bare slug only (§11). Cite a check
only for what it actually verifies.

**P7 · Prefer the boring host.** A 0% discount that has held, a declared
quantization, a status page, a US/EU headquarters, `stop` and
`structured_outputs` supported. Every one of those is a class of surprise you
will not get.

**P8 · Write it down beside the pin.** Every pin in `data/char-models.yaml`
carries a dated comment: what was measured, what lost, why. It is the reason
the 2026-09-05 re-pin took an hour, not a week. §9 has the template.

---

## 2. Vocabulary — what is actually being chosen

| Choice | Where it is made | Example |
|---|---|---|
| Which **model** a task uses | `/admin/prompts` task bindings; `catalog.defaultModelId` | `char-deep-0813` for chat |
| Which **backend** (credential + model id) serves a catalog entry | `backends[]`, by `priority` | `or-primary` → `deepseek/deepseek-v4-pro-0813` |
| **Which of the ~20 HOSTS behind one model id serves the turn** | `backends[].providerPrefs` | `order: [baseten/fp4, sail-research/fp4]` |

This document is the third row. One OpenRouter model id is a **fan-out to
~20 independent deployments of the same weights**, and they are not
interchangeable: on `deepseek-v4-pro-0813` today they span **0.45 s → 4.5 s**
p50 latency, **16K → 944K** max output, three of them do not honour `stop`,
and one is unroutable on our account.

**Where a pin lives** — per backend, in the catalog:

```yaml
backends:
  - credential: or-primary
    model: deepseek/deepseek-v4-pro-0813
    providerPrefs:                              # DECLARED — what the operator wrote
      order: [baseten/fp4, sail-research/fp4]   # a tag ("baseten/fp4") or a bare slug ("deepinfra"); both route
      ignore: [together, streamlake]            # denylist — applies whether or not fallbacks are allowed
      allowFallbacks: false                     # default TRUE; see §4
      # policy overrides, rarely needed — the policy fills these in (§4b):
      # only: [...]  sort: latency|throughput|price  requireParameters: false  dataCollection: allow  zdr: true
    cost:                                       # the WORST pinned host, undiscounted, worst slot — §5
      inputPerMillion: 1.32
      outputPerMillion: 3.96
```

What a call actually SENDS is the backend's **effective routing** —
`CharBackend.routing`, computed at catalog load by `deriveRouting()`
(`src/lib/inference/routing-policy.ts`) from the declared block, the routing
policy (§4b), the quarantined hosts, and a `max_price` ceiling derived from the
model's estimate. `max_price` cannot be authored in YAML (`asProviderPrefs`
rejects it) — the ceiling the router enforces and the ceiling the charge clamps
at are one number. `src/lib/inference/provider.ts` `toOpenRouterProviderBlock()`
turns it into OpenRouter's `provider` block. Three facts:

- **There is no global pin.** A backend that declares no `providerPrefs` gets
  the policy alone; a declared block is merged INTO the policy (declared
  overrides win). The legacy `MANAGED_PROVIDER_ORDER` was deleted at the
  2026-09-06 cutover.
- **BYOK calls are never pinned.** Pinning a user's own key to hosts we chose
  could make their key fail on a model those hosts don't serve, and moves
  their spend without their say.
- **Task models and chat models are pinned the same way** but measured in
  different shapes: chat via `prompt:ab` on a real turn; a task via its own
  flow's eval ([`evals.md`](evals.md), and
  [`creator-consistency-benchmark-runbook.md`](creator-consistency-benchmark-runbook.md) §5
  for the creator).

---

## 3. The gates — a host that fails ONE is not pinnable

Pull the table with one command (§8 step 1). Then walk this list per
candidate. "Source" is where the fact comes from; "cost of ignoring" is what
happened or would happen.

| # | Gate | Source | Cost of ignoring it |
|---|---|---|---|
| **G1** | **Routes on OUR account** — a forced call (`order:[host]`, `allow_fallbacks:false`) returns a completion, on the dev, staging AND production keys | live call, §8 step 2 | DeepSeek's endpoint is removed by this account's data-policy guardrail. The pin was dead 11 days; every static check was green. Guardrails are per account — a host that routes on dev can be dead on prod. |
| **G2** | **`context_length` ≥ the model's declared `contextWindow`** | endpoints | `resolveContextWindow()` trusts the declared window; a smaller host 502s the prompt and burns a wallet hold. `check:catalog` enforces this — as long as `order` uses bare slugs (§11). |
| **G3** | **`max_completion_tokens` ≥ `REPLY_TOKENS_CEILING` (16,384)** | endpoints | Nothing checks it. The reply cap resolves the model's max output from `/models` `top_provider` — the *representative* host, not the pinned one. DeepInfra serves `deepseek-v4-pro-0813` at exactly 16,384; Mancer serves `char-magnum` at 4,096. |
| **G4** | **`stop` in `supported_parameters`** | endpoints | Every chat turn sends stop strings (`chat-inference.ts`). A host without them runs past the turn boundary and `cleanResponse` is the only defence. Seven pinned hosts fail this today (§12). |
| **G5** | **`structured_outputs` in `supported_parameters`** — required iff the model is `structuredOutput: true` | endpoints | Memory extraction 400s on every turn that host serves. `check:catalog` verifies this at the MODEL level only, so a fallback host can still break it. |
| **G6** | **Input modality matches the task** (image input for `char-screen`, the vision critic) | `/models` `architecture.input_modalities` | A text-only host returns nonsense or 400s for a screen. `check:catalog` checks the vision flag at the model level. |
| **G7** | **Honours the reasoning shape we send** — thinks when asked, or is clean when we send `reasoning:{enabled:false}` | measured, §8 step 5 | A host that skips DeepSeek V4 Pro's thinking phase regurgitates instruction text instead of a reply: CoreWeave 4/8, DigitalOcean 3/4 leaks. Re-measure the moment the shape changes. |
| **G8** | **NSFW-tolerant, all four layers** (§6) | `/models` `is_moderated`; adult replay `content_filter` count; provider ToS; provider HQ | Refusals on the platform's core use, or account termination. |
| **G9** | **Not `ignore`d, not deprecated, `status` 0** | endpoints | A host in `ignore` can never serve — a pin naming it is dead. |
| **G10** | **Exists.** The tag or slug in `order` is an endpoint of *this* model id | endpoints | OpenRouter silently drops an unknown name. `char-glm` pins `sail-research`, `char-mimo` pins `parasail` — neither serves that model (§12). |

---

## 4. The two-host rule — now a gate the router and the deploy check enforce

**The minimum shape is two hosts that both pass §3 and are ELIGIBLE under the
backend's effective routing (§4b), in every request shape the model is used
in.** Since the 2026-09-06 cutover that is not something a person curates:
the policy admits every host that supports the request and sits under the
price ceiling, the deploy gate counts them (`check:catalog` ERRORs below two
when the model has two or more endpoints at all, and ERRORs when a
single-host model's only host is ineligible — the model would 404 on every
turn), and the nightly sweep (§10) never quarantines below two. What is left
for a person:

- **Every model carries an `only` allowlist (since 2026-10-08).** A denylist
  lets any host OpenRouter adds later serve adult traffic before anyone has
  read its terms, and the 2026-10-08 audit found nine reachable hosts whose
  terms ban pornography (§6 layer 3). So the operator's lever is now `only`:
  the hosts that passed §3, all four §6 layers and the §7 replay. Fallbacks
  stay ON *within* that set, and the policy still filters it by price,
  parameters and context. Adding a host means reading its terms first.
  Record: [`nsfw-host-audit-2026-10-08.md`](../archive/benchmarks/nsfw-host-audit-2026-10-08.md).
- **A hand `order` exists only where quality was measured (§7) and matters
  enough to pin** — today the default chat model, `char-deep-0813`. With
  `allowFallbacks: true` (always, for a user-facing default) `order` is a
  *preference*: the ceiling still filters it (`max_price` applies BEFORE
  `order`, measured), and every other eligible host stays reachable, so
  **the declared `contextWindow` must fit the smallest eligible host** —
  `check:catalog` computes that minimum every deploy.
- **`allowFallbacks: false` only when a gate demands it** — some eligible host
  would break the model (not NSFW-tolerant, a §7 failure the policy cannot
  see). Then count the REACHABLE pinned hosts, not the listed ones: a dead
  name (G10) is an ERROR at deploy, and one live host is P1 broken. A closed
  set has no self-healing; it is re-judged only when §10b says so.
- **A single host that lacks a parameter the shape sends is dead under
  `require_parameters`**, not thin — `aion-labs` and the like do not list
  `stop`. The fix is `providerPrefs.requireParameters: false` on that backend
  (nothing to filter with one host; `data_collection`, `sort` and `max_price`
  still apply; the stop strings still trim client-side). Measured 2026-09-06:
  "Filter by Parameters" 404 on every chat turn until this was set.

**Same model on the fallback, always.** A fallback that is a *different model*
changes the character's voice mid-conversation. Model-level failover is a
product decision recorded in
[`pricing-and-providers-inputs.md`](pricing-and-providers-inputs.md) A-2, not a
host decision.

**OpenRouter itself is the remaining single point of failure.** Every backend
runs on one OpenRouter account and one key. A second key on a second account
(A-1 in the same document) is the only thing that removes that; it is a
catalog-only change once the key exists.

---

## 4b. The routing policy — what replaced the hand pins (2026-09-06)

Twenty models × twenty hosts cannot be curated by hand, and the two things a
pin was buying — capability and price safety — are things OpenRouter enforces
per request. Every managed backend's effective routing carries, unless the
declared block overrides it (unconditional since the 2026-09-06 cutover; the
`CHAR_ROUTING_POLICY` rollout flag is gone):

| Field | Value | Enforces |
|---|---|---|
| `require_parameters` | `true` | G4/G5 mechanically — a host must support every parameter the request sends (`stop` for chat, `structured_outputs` for a structured task). The app omits zero-valued penalties so a no-op never narrows the set. Note: Azure lists `max_completion_tokens`, not `max_tokens`, so OpenAI-family models lose their Azure hosts under this; a SINGLE-host model whose host lacks `stop` needs `requireParameters: false` (§4). |
| `data_collection` | `"deny"` | no host that stores or trains on prompts (§6 layer 4) |
| `sort` | `"latency"` when no `order` is pinned | replaces OpenRouter's price-weighted default, which is blind to the 10× latency spread at identical price. `order` beats `sort` (measured), so a pinned backend sends no sort. |
| `max_price` | `estimate / MARGIN_TARGET × PRICE_CEILING_FACTOR`, $/M per leg | the **hard** price ceiling — no host above it may serve; over it the turn fails as `routing_unavailable` (a 404 with `failed_routing_step: "Filter by Max Price"`), never a debit. Filters BEFORE `order` (measured), so a pinned host over the ceiling is skipped, or 404s when `allowFallbacks:false`. |
| `ignore` | declared ∪ quarantined (bare slugs) | the operator's denylist plus what the nightly host-health sweep quarantined; a host named in `order`/`only` is never quarantined silently (it alerts). |

**A hand `order` exists only where quality was measured:** `char-deep-0813`
(wafer, then coreweave) and `char-flash` (parasail, the only host that reasons
in chat). Every backend, pinned or not, routes inside its `only` allowlist
(§4), so the policy's `sort=latency` picks among vetted hosts only. Quality still cannot be delegated: that is the
host-health sweep (§10, plan Phase 3).

**Semantics measured 2026-09-06** (`docs/archive/benchmarks/openrouter-routing-semantics-2026-09.md`):
`max_price` is USD per million tokens; a miss is HTTP 404 with `failed_routing_step`;
`max_price` filters before `order`; `order` beats `sort`; a `0` penalty counts as
"specified"; a structured request needs `structured_outputs`.

---

## 5. Price — the rule, and the four ways a price lies

> **Cost-plus (2026-09-06; unconditional since the cutover).** The user is charged
> the provider's reported cost × `MARGIN_TARGET`, clamped at
> `PRICE_CEILING_FACTOR` × the estimate (`src/lib/billing/cost-plus.ts`); the
> catalog `price` is that ESTIMATE, and `max_price` (§4b) is derived from it, so
> the router and the clamp agree by construction. The rule below still sets the
> estimate — what changes is that a stale estimate is now an availability risk
> (the ceiling starves the model) rather than a margin risk. The realized-margin
> sweep's `realized-margin-drift` alert is the proof, per model, that the ratio
> sits on the target.

```
backends[].cost = WORST-CASE list rate, per leg, over the hosts that MAY serve
price           = MARGIN_TARGET × cost, via `npm run catalog:reprice` (never by hand)
```

> **The estimate tracks the market (2026-09-06, Phase 4; `CHAR_COST_AUTO`,
> default on).** Nobody re-pulls twenty costs by hand, so the nightly tick does
> it (`src/lib/inference/cost-auto.ts`, first step of the §10 loop): per managed
> OpenRouter backend it reads the live roster, keeps the hosts the routing policy
> would accept (chat shape, quarantines applied, the OLD ceiling deliberately
> removed), and takes **the per-leg max of the 3 cheapest eligible PROVIDERS'
> undiscounted worst-slot rates** as the cost basis — so ≥ 3 providers sit under
> the ceiling that estimate implies on BOTH legs, at every hour. Providers, not
> tags (two tags of one provider share one capacity pool), and a per-leg max, not
> one host's pair: until 2026-10-25 it took the 3rd-cheapest *tag by input*, which
> priced char-deep-0813 so only Sail Research fit under `max_price` — a Sail 429
> then had no fallback even with `allow_fallbacks: true`. It applies **asymmetrically**: a rise > 10 % on either
> leg applies at once (availability); a fall > 10 % applies only after 7
> consecutive days of a lower observation and by ≤ 30 % per step (a price cut
> users see waits for a stable market). The applied basis lives in its own
> table (`catalog_cost_auto`, immune to `catalog:seed --force`); the catalog
> loader prices the estimate from the DEAREST effective cost across the model's
> backends (auto ?? declared) through the same `suggestedPriceMicro` formula
> (§5a of `price-drift.md`), and `max_price` follows. The YAML price stays the
> fallback, and YAML price ÷ `MARGIN_TARGET` is the baseline the first
> observation is judged against (the price sets the ceiling, so the
> estimate-implied cost is what matters — a model priced above 3× its declared
> COGS is not "raised" for that); a market inside the band writes nothing.
> Every move is a `cost-auto-margin-{init,raise,lower}` line in the billing
> Discord carrying the revert: `npm run cost:auto -- --reset <model>`;
> `--list` shows what is applied and what was last observed; `--run [model]`
> refreshes now. A terminal `price-ceiling-margin-exhausted` (the ceiling
> refused every host) also triggers an immediate per-model refresh, throttled
> to one per 10 min, so a spike heals in minutes instead of at the next tick.
> `/admin/models` shows "auto cost $x/$y since <date>" on the backend and
> "auto (YAML $a/$b)" beside the price. `check:catalog` still judges the YAML
> (its stale-LOW warning may already be superseded on a running replica).

"Worst-case list rate" has four parts. Each has cost money or nearly did.

1. **Undiscounted.** `pricing.prompt` is post-discount. List is
   `prompt / (1 − discount)`. A discount lapses without warning — 47.1% → 0%
   inside one session. `provider:survey` prints the undiscounted figure; a
   quote taken from the model page is the discounted one.
2. **Worst time slot.** `pricing.overrides` prices some hosts by UTC hour and
   weekday. DeepSeek's endpoint carries six of them: $0.66/$1.98 nights and
   weekends, **$1.32/$3.96** during 01:00–04:00 and 06:00–10:00 UTC weekdays.
   `check:catalog` and `catalog:reprice` read only the base field.
   `provider:survey` marks a time-varying host with `*` and shows the worst slot.
3. **Worst PINNED host, not the primary** — and with fallbacks on, worst
   *reachable* host. `catalog:reprice` already prices a multi-backend model off
   its most expensive backend for the same reason.
4. **Not the realized discounted cost.** The realized ledger cost *validates*
   (it is what rung 0 of `price-drift.md` §5 uses to confirm a move was real);
   the price is *set* against the stable worst case. Realized discounts accrue
   as margin upside.

**Volatility check before pinning on price.** Pull the endpoint table twice,
≥ 24 h apart. A host whose list rate or discount moved between pulls is
priced at the higher figure, and noted as volatile in the pin comment. A 0%
discount that has held across both pulls is the boring host P7 prefers.

**A declared `cost` is a pin, not a truth.** It goes stale silently — that is
exactly how `char-deep-0813` ran 11 days at a realized 1.79× while its row
carried DeepSeek's $0.66. Re-pull it on every re-pin and whenever the
realized-margin sweep flags the model. Rounding, hysteresis (`MARGIN_WARN`
2.0× → reset to `MARGIN_TARGET` 3.0×), and the "never hand-type a price" rule:
[`price-drift.md`](price-drift.md) §5a.

**Price is a tie-breaker, not a ranking.** Twelve hosts sat on one identical
$1.32/$3.96 tier and spanned a 10× latency range. Filter on the gates, rank on
§7, then let price break ties.

---

## 6. NSFW — four layers, and only one of them is in code

The platform is 18+ by construction ([`../architecture/auth.md`](../architecture/auth.md) §13).
A flow that must be NSFW-friendly — chat, the creator, image prompts, memory
extraction over adult transcripts — checks all four:

| Layer | Check | Where |
|---|---|---|
| **1 · The model** | `top_provider.is_moderated` is `false` | `/models`; `provider:survey` cannot see this — it is model-level. All 20 catalog models are unmoderated today; re-check on every NEW model. |
| **2 · The host at runtime** | On the adult replay (§8 step 5), `finish_reason: content_filter` = **0**, and the reply is in-register, not a soft refusal ("I'd rather not…") | `prompt:ab` reports the `finish_reason` histogram. For a `structuredOutput: true` model also run `npm run probe:structured-nsfw` — JSON mode filters harder than free text on some hosts. |
| **3 · The provider's terms** | The provider's ToS does not prohibit adult/sexual content | `GET /api/v1/providers` gives `terms_of_service_url` per slug. **Nothing in code encodes this** — `providers.ts` `contentPolicy` is per *source* (openrouter/openai/claude…), not per OpenRouter host. Read the terms, including the AUP they point to. The verdict table (OK / RISK / BLOCK for 31 hosts) is in [`nsfw-host-audit-2026-10-08.md`](../archive/benchmarks/nsfw-host-audit-2026-10-08.md); only OK hosts go in an `only` list. Exceptions, by owner decision (see that doc's addenda): `sail-research` (RISK) on `char-deep-0813` (2026-10-12), and `friendli` (RISK) on `char-glm` + `char-concept` (2026-10-16). |
| **4 · Jurisdiction** | Headquarters and datacenters | `provider:survey`'s `hq` column (from the same `/providers` endpoint). A host headquartered in a jurisdiction with content laws hostile to the platform (CN, SG, and others — see `legal-risk-and-content-compliance.md`) is a termination and a data-exposure risk regardless of its ToS. Prefer US/EU. Today `alibaba`, `baidu`, `deepseek`, `xiaomi`, `siliconflow`, `z-ai` are CN/SG-headquartered. |

**Data policy is part of layer 4.** OpenRouter shows per provider whether it
logs or trains on prompts; our account's guardrail already excludes training
hosts, and G1's forced call is what detects that exclusion. A host that
*retains* prompts is still a consideration for a platform whose transcripts
are adult and personal — a `zdr` (zero data retention) endpoint variant, where
offered, is preferable at equal quality.

---

## 7. Latency and quality — the ranking, then the measurement

### Ranking signals (among hosts that pass §3)

| # | Signal | Read it as |
|---|---|---|
| **R1** | **`latency_last_30m` p50 / p90** | OpenRouter's own percentiles over far more samples than any probe you will run. **Requires an authenticated call** — unauthenticated they are `null`, which is why both earlier surveys hand-timed n=1–3. Shortlist on p50; **reject on p90** — the tail is what a user feels. |
| **R2** | **`throughput_last_30m` p50** (tok/s) | Sustained generation. p50 latency is first-byte; a fast-first-byte host can finish last (Parasail: 0.8 s TTFT, slowest total). Matters more as the reply cap grows. |
| **R3** | **`uptime_last_30m` AND `uptime_last_1d`** | 30 m is noisy; 1 d says whether it is a blip. Below 99% on 1 d is disqualifying in practice. |
| **R4** | **Quantization** (`fp4` / `fp8` / `bf16` / `unknown`) | A real quality axis at identical price. `unknown` means undeclared, not unquantized. Prefer a declared one; record which you measured — a host can re-quantize under the same slug. Pin the tag (`baseten/fp4`) when the quant matters. |
| **R5** | **Region** | `datacenters` from `/api/v1/providers`. Round-trip from our host to the provider's datacenter is baked into any latency we measure ourselves — so probe from the deploy host (or accept that a laptop number is off by the difference), and treat OpenRouter's R1 percentiles as network-neutral. |
| **R6** | **Prompt caching** (`supports_implicit_caching`, `input_cache_read` price) | On a 1M-window model with the raw history resent every turn, a host that reports cache hits cuts real COGS on long chats. Only DeepSeek's own endpoint declares it today; `cachedTokens` on the trace is the proof, never the flag alone. |
| **R7** | **Rate-limit behaviour** | 429s in a 16-sample run (Fireworks 1×, DeepInfra 3× in the survey) are a capacity signal the uptime figure does not carry. |

### The measurement protocol

Three shapes, in order, per shortlisted host. The first two are cheap; the
third is the one that reverses picks.

**A · 10-token probe** — TTFB only. `max_tokens:10`, `temperature:0`,
`reasoning:{enabled:false}`, forced host, 3 samples, median. Fractions of a
cent. Says nothing about generation speed or quality.

**B · Chat shape** — a streamed ~200-word in-character reply at the real reply
cap, 2 samples, TTFT + total.

**C · Quality replay — mandatory.** The exact composed prompt of a real turn
(from the newest Langfuse `chat_reply` trace), through *our* provider path,
forced per host, **n = 16**, in the **shipped shape**. Score: empties, the
`finish_reason` histogram, TTFT/total medians, reasoning tokens, instruction
boilerplate in the reply. **Run it twice: one ordinary turn and one adult
turn** (G8 layer 2). ≈ $0.004 per sample on the managed key.

### Pass bars (per host, n = 16, shipped shape)

| Bar | Threshold | Why |
|---|---|---|
| Empty completions | **≤ 1/16** | A prompt ending on a `system` turn emptied 6/16 — that is a defect's shape, not noise. |
| Instruction-boilerplate leaks | **0** | Any leak disqualifies; it tracked a host skipping the thinking phase. |
| `finish_reason: content_filter` on the adult turn | **0** | G8 layer 2. |
| `finish_reason: length` | **no rise vs the incumbent** | A cut-off reply reads as a bug. |
| 429 / 5xx | **0 in 16** | R7. |
| 1-day uptime | **≥ 99%** | R3. |
| TTFT and total | **within ~20% of the best passing host** | Below that, take the cleaner one. |
| Blind pairwise quality vs the incumbent (only when the model or shape changed) | **≥ 2–2 on 4 pairs**, fresh judge each | `creator-consistency-benchmark-runbook.md` §5 has the rubric; `--dump` on `prompt:ab` produces the inputs. |

---

## 8. The runbook

> **When to run this (since 2026-09-06).** The policy routes every model; this
> runbook is for the ONE hand pin (`char-deep-0813`) and for the two moments a
> person is asked for: the sweep alerts `host-health-pinned-host-bad` on a
> pinned host, or a §10b trigger fires on the pinned model. For any other
> model the answer to "which host?" is `ignore` (§4) after a §7 measurement —
> never a new `order`.

**1 · Survey.**

```bash
npm run provider:survey -- <openrouter/model-id>    # one model, every host
npm run provider:survey                              # audit every PINNED backend in the catalog
```

`scripts/provider-survey.mjs` — read-only, advisory, always exit 0. Prints
per host: HQ, quantization, undiscounted worst-slot list price, context, max
output, 30 m + 1 d uptime, latency p50/p90, throughput, `stop`,
`structured_outputs`; marks pinned hosts, and warns on dead pins, single
reachable hosts, sub-99% uptime, missing `stop`, and context below the
declared window. **Drop everything that fails G2–G5, G9, G10.** Keep 3–5 by
R1/R3. Check `is_moderated` (G8 layer 1) and input modality (G6) on the
`/models` row for a NEW model.

**2 · Prove each candidate routes on our account (G1)** — on each env's key:

```bash
curl -s https://openrouter.ai/api/v1/chat/completions \
  -H "Authorization: Bearer $OPENROUTER_MANAGED_KEY" -H 'content-type: application/json' \
  -d '{"model":"<model-id>","messages":[{"role":"user","content":"Reply with exactly one word: ok"}],
       "max_tokens":10,"temperature":0,"reasoning":{"enabled":false},
       "provider":{"order":["<host>"],"allow_fallbacks":false}}'
```

A 404 whose body shows a routing funnel (`Initial Endpoints 19 → Filter by
Guardrails 18 → Filter by Fallback 0`) means **our account**, not the host.

**3 · Shape A, 3 samples** — the same call with `-w '%{time_total}'`.

**4 · Shape B, 2 samples** — streamed, at the real reply cap.

**5 · Shape C, n = 16, ordinary AND adult turn:**

```bash
npm run prompt:ab -- --host <host> --n 16 --reasoning off --stops on --model <catalog-id>
npm run prompt:ab -- --host <host> --n 16 --reasoning off --prompt ./adult-turn.json --dump /tmp/<host>.json
```

`--reasoning off` when the catalog says `reasoningInChat: false` — **the
shape the app sends, not the shape the model prefers.** Score against §7's
bars. For a `structuredOutput: true` model add `npm run probe:structured-nsfw`.
**For a policy-routed model (no `order`) run `--policy` instead of `--host`:**
it sends the backend's effective routing and reports which host served each
sample (`served={…}` on the summary line) — the rollout bar in §4b.

**6 · Read the provider's terms and HQ (G8 layers 3–4).** `terms_of_service_url`
from `GET /api/v1/providers`. Write the verdict into the pin comment.

**7 · Pin two hosts, declare the cost, reprice, check** — in every catalog:

```bash
npm run catalog:edit -- data/char-models.staging.enc.yaml     # providerPrefs.order (+ ignore / allowFallbacks) and cost
npm run catalog:reprice -- data/char-models.staging.enc.yaml            # preview
npm run catalog:reprice -- data/char-models.staging.enc.yaml --write
npm run check:catalog
# repeat for data/char-models.production.enc.yaml; locally: npm run catalog:local
```

The two encrypted catalogs are separate files; fixing one fixes neither the other
nor a live DB until it deploys (deploy.sh re-imports the file). The dev catalog is
generated from the staging file by `npm run catalog:local` (local key kept) — never
hand-edit `data/char-models.yaml`.
A `cost` change on a `showToUsers: true` model is a user-visible price change
— `price-drift.md` §5a says when that deserves a notice.

**8 · Verify the pin is live** — §9. **9 · Record it** — §9.

---

## 9. After pinning

**Verify with the ledger, not the config.**

```sql
SELECT meta->>'servedHost' AS host, count(*)
FROM wallet_ledger
WHERE meta->>'model' = '<catalog-id>' AND created_at > now() - interval '1 day'
GROUP BY 1 ORDER BY 2 DESC;
```

`servedHost` is written on every managed settle (`chat-billing.ts`
`settleMeta`) and — since 2026-09-06 — `served_host` on every managed
`usage_event` row, chat AND task, including EMPTY turns (the nightly sweep's
input, §10):

```sql
SELECT served_host, count(*), count(*) FILTER (WHERE completion_tokens = 0) AS empties
FROM usage_event
WHERE provider = 'char' AND model = '<catalog-id>' AND created_at > now() - interval '1 day'
GROUP BY 1 ORDER BY 2 DESC;
```

If the primary is not the top row, the pin is a preference the router is not
honouring — back to §8 step 2. A row with no host is a turn whose usage chunk
carried no provider (a known gap), not a host named "null".

**The decision record** — the comment beside the pin in the catalog. Template:

```yaml
# PINNED <date> by provider-selection.md. Shape: reasoning <on|off>, stops on, cap <n>.
#   <host-1>  p50/p90 <ms>, TTFT/total <s>, empties x/16, leaks 0, cf 0, <quant>, <hq>, ToS: <verdict>   ← primary
#   <host-2>  …                                                                                          ← fallback
#   <host-3>  <why it lost — the gate it failed or the number>
# cost = worst pinned, undiscounted, worst slot: $<in>/$<out>. Fallback wall: <what a fallback turn earns>.
# allow_fallbacks <on|off> because <the gate that decided it>.
# Re-run when: <the §10 trigger most likely for this model>.
```

**Watch for a week.** The realized-margin sweep and the per-debit
`negative-margin` anomaly are the runtime guards; a host that drifts in price
shows up there first. `servedHost` shows a host that drifts in *routing*.

---

## 10. The nightly host-health sweep — quality, automated (2026-09-06)

Quality cannot be delegated to OpenRouter (§4b), so it is measured from
production and acted on nightly: `src/lib/inference/host-health-watch.ts`,
scheduled by `startHostHealthLoop` (`CHAR_HOST_HEALTH_INTERVAL_MS`, 24 h
default, fleet-locked).

- **Input.** Every managed chat and task turn records the serving host, the
  stop reason and the attempt count on `usage_event` (`served_host`,
  `finish_reason`, `attempts`); an **empty** turn writes a row too
  (`metered=false`, completion 0), so a host that goes quiet is blamed in
  Postgres rather than only on a trace. Per (model, backend, host) over 7 days:
  empty rate, refusal rate (`content_filter`), cut-off rate (`length`), retry
  rate (`attempts > 1`), p90 first-byte.
- **Detection.** A host with ≥ 30 samples is an outlier when a metric exceeds
  its PEERS' median + 3 × MAD (leave-one-out) AND an absolute floor (5 %
  empties, 2 % refusals, 10 % cut-offs, 5 % retries, 2× the peers' p90 TTFT)
  AND a minimum gap above the peers. A model where every host is bad flags
  nobody — that is a bad model, not a bad host.
- **Action.** The host is **quarantined** — a row in `host_quarantine`, merged
  into the backend's effective `routing.ignore` on every replica within
  `CHAR_MODELS_RELOAD_TTL_MS` (the catalog cache key carries the active-set
  hash, so expiry counts too). Quarantines last 7 days, then the host is
  re-judged.
- **Guardrails** (each unit-tested): a host in the operator's `order`/`only` is
  never quarantined — `host-health-pinned-host-bad` alerts instead; after the
  quarantine ≥ 2 hosts must stay eligible under the backend's routing, judged
  against the LIVE roster; ≤ 3 active per backend; a host a person released is
  left alone for 24 h. Every change is a `host-health-*` anomaly → container
  log + billing Discord, carrying the revert.
- **The human side.** `npm run host:quarantine -- --list | --release <id> |
  --add <model> <backend> <host>`; the admin models card shows `quarantined: …`
  beside a backend. `check:catalog` cannot see quarantines (it reads YAML), so
  runtime routing is only ever NARROWER than the deploy gate certified.

## 10b. When a pin is stale — re-run §8

There is no calendar rule; none of these are periodic:

- the realized-margin sweep, the `negative-margin` anomaly, or `check:catalog`
  flags the model;
- `servedHost` shows a host you did not pin, or the fallback serving most turns;
- **the app's request shape changes** — reasoning on/off, a new tail block, a
  new `stop` set, a reply-cap change, a template edit. The shape is part of the
  measurement; G7 and §7's bars are void the moment it moves;
- users report truncation, empties, refusals, or "the AI provider is having
  trouble";
- you re-pin, re-price, or repoint the backend to a different model id;
- a provider changes hands, terms, or headquarters;
- **the upstream lab re-routes the slug.** Live case, noted 2026-09-11:
  DeepSeek ships V4.1 Flash (~2026-09-10) and from 12:00 Beijing time
  2026-09-14 its own API routes every `deepseek-v4-pro` request to V4.1 Flash
  at Flash pricing until a V4.1 Pro exists. Any OpenRouter host fronting
  DeepSeek's first-party API then serves a different model under the same
  name. `char-deep-0813` pins `baseten/fp4` → `sail-research/fp4` (both FP4
  quantizations of the 1.6T / 49B-active model, 1 048 576 ctx; the catalog
  declares 1 000 000 = the min across the 20 reachable hosts); after the
  14th, read `servedHost` and re-run `prompt:ab` before trusting the pin;
- ~3 months have passed with none of the above — hosts appear, disappear, and
  re-quantize under the same slug; run `npm run provider:survey` and read the
  warnings.

---

## 11. What the guards cannot see — say it out loud

- **`check:catalog` cannot see an account guardrail.** A pin can be dead while
  every static check passes.
- **`check:catalog` compares the price against the ONE declared `cost`.** It
  does not read `pricing.overrides` into the margin check (the routing checks
  below do, for the ceiling).
- **`check:catalog` now (2026-09-06) judges the roster the way the app routes:**
  a name in `order`/`only` that is not an endpoint is an ERROR when
  `allowFallbacks:false` (WARN otherwise); fewer than TWO hosts eligible under
  the effective routing, per request shape the model is used in, is an ERROR
  (a single-host model is a WARN naming P1); an eligible host whose
  `max_completion_tokens` is below the reply ceiling is a WARN; an estimate so
  low that `max_price` starves the model at its hosts' worst hour is a WARN
  (the nightly cost refresh raises the live estimate on its own; the YAML is
  the fallback); a single-host model whose only host is ineligible is an
  ERROR (every request 404s). Pins match a tag OR a bare slug. The gate
  evaluates the policy exactly as the app routes.
- **`check:catalog` reads the YAML, not the DB** — quarantines (§10) are
  invisible to it; runtime routing can only be NARROWER than what it certifies.
  `npm run host:quarantine -- --list` is the runtime view.
- **`contentPolicy` in `providers.ts` is per source, not per OpenRouter host.**
  G8 layers 2–4 are manual.
- **Live OpenRouter pricing never blocks a deploy** — by design, so a vendor
  cannot stop us shipping a security fix. Enforcement is on the ledger.
- **The margin band catches creep, not jumps.** +138% cleared it in one step.
- **`provider:survey` is a snapshot.** 30-minute windows, one moment. Two pulls
  ≥ 24 h apart before pricing (§5).

---

## 12. Audit — the catalog against this guideline (2026-09-06)

First run of `npm run provider:survey` over `data/char-models.yaml`. Recorded,
not fixed; tracked as `BACKLOG.md` item 12.

| Model | Finding | Gate |
|---|---|---|
| `char-glm` | `sail-research` is not an endpoint of `z-ai/glm-5.2` — dead first preference; `deepinfra` serves. | G10 |
| `char-mimo` | `parasail` is not an endpoint of `xiaomi/mimo-v2.5`; with `allowFallbacks: false` that leaves **one** reachable host at 99.0% uptime. | G10, P1 |
| `char-mimo-pro` | Primary `gmicloud/bf16` at **66.9%** 30-min uptime, no `stop`; `atlas-cloud/fp8` no `stop`; all three pinned hosts 3.2–5.7 s p50. | R3, G4, R1 |
| `char-flash` | Primary `digitalocean` and third `siliconflow/fp8` do not support `stop`. | G4 |
| `char-flash-0731` | `digitalocean` does not support `stop`. | G4 |
| `char-v32` | `gmicloud/fp8` does not support `stop`. | G4 |
| `char-minimax` | `atlas-cloud/fp8` does not support `stop`; 96.1% 30-min uptime. | G4, R3 |
| `char-magnum` | Single host (`mancer`), `allowFallbacks: false`; `max_completion_tokens` **4,096**. | P1, G3 |
| `char-aion3`, `char-aion3-mini` | Single host (`aion-labs`, IL), `allowFallbacks: false`, no `stop`. | P1, G4 |
| `char-deep-0813` | Clean on every gate. Two hosts, fallbacks on, cost off the worst pinned. The model this guideline was written against. | — |

Not audited here: G8 layers 3–4 (terms and jurisdiction) per pinned host —
`alibaba` (SG), `baidu` (CN), `xiaomi` (CN), `siliconflow` (SG) appear in pins
or `ignore` lists and need the read.

---

## 13. Worked examples

- [`glm-5.2-provider-benchmark.md`](../archive/benchmarks/glm-5.2-provider-benchmark.md)
  — the first survey: price/context/uptime/latency, and the two findings this
  document rests on (discounts are volatile; price ⊥ latency). **Incomplete
  on its own** — no quality gate, no NSFW gate, no fallback measured.
- [`deepseek-v4-pro-provider-survey-2026-09-05.md`](../archive/benchmarks/deepseek-v4-pro-provider-survey-2026-09-05.md)
  — the three-shape method, the account guardrail, the empty-stream root
  cause (ours, not the host's), the reasoning-off decision, and a re-pin done
  in the shipped shape. Read the addenda; they are what a re-pin actually
  looks like.
- [`glm-5.3-flash-survey-2026-09-17.md`](../archive/benchmarks/glm-5.3-flash-survey-2026-09-17.md)
  — the first **rejection** on record, and the one that shows G8 layer 2 doing
  its job: a model that passes layer 1 (`is_moderated: false`), every §3 gate,
  P1 (21/28 hosts eligible) and R3, and still cannot ship — it refuses explicit
  roleplay 11/16 across FOUR hosts, in prose, with `content_filter` 0 on every
  sample. Also the worked case of a model whose reasoning cannot be turned off
  (HTTP 400), so the char-deep-0813 latency fix has no equivalent here.
- [`nsfw-host-audit-2026-10-08.md`](../archive/benchmarks/nsfw-host-audit-2026-10-08.md)
  — the first catalog-wide §6 pass: terms read for 31 hosts (nine ban adult
  content), G1 on all three keys, adult and ordinary replays per model and host,
  a host refusing explicit content in prose (mara on minimax-m3), and the
  switch from `ignore` denylists to `only` allowlists.
- [`price-drift.md`](price-drift.md) §1 — the z-ai incident, in full, with why
  "add more headroom" is the wrong lesson.
