# glm-5.2 OpenRouter provider survey (2026-08-14)

> **The maintained method now lives in [`../../operations/provider-selection.md`](../../operations/provider-selection.md)**
> (added 2026-09-06). This survey is a worked example; its method is INCOMPLETE
> on its own — it has no output-quality gate. Read the guideline first.

> One-off measurement, not a maintained pipeline. See
> [`price-drift.md`](../../operations/price-drift.md) §6 G7 for why this exists: we pin the
> model id (`z-ai/glm-5.2`) but not the upstream host, so `check-catalog.mjs`
> and `margin-watch` compare against whichever single figure OpenRouter's
> `/models` endpoint happens to surface — a point estimate of a price *and
> latency* spread across ~30 hosts. This snapshot is that spread, taken once,
> to inform picking (and optionally pinning) a host for `char-concept`
> (`z-ai/glm-5.2` backend).

## Method

- Prices/discount/uptime/context: `GET /api/v1/models/z-ai/glm-5.2-20260616/endpoints`
  (unauthenticated).
- Latency: one live chat completion per host, forced via
  `provider: { order: ["<tag>"], allow_fallbacks: false }`, prompt "Reply
  with exactly one word: ok", `max_tokens: 10`, `temperature: 0`,
  **`reasoning: { enabled: false }`** (glm-5.2 defaults to high-effort
  reasoning; leaving it on burns hidden tokens before ever reaching
  `max_tokens` and makes every call look ~10–20s+ slow — that is a reasoning
  artifact, not host latency). Timed with `curl -w %{time_total}`, single
  sample per host, real `OPENROUTER_MANAGED_KEY` from `.env.local`. Total
  cost: a few thousandths of a cent.
- n=1 per host — this measures one round-trip at one moment, not a
  distribution. Two calls errored on the first pass (Sail Research,
  Fireworks/fast) — treat as noise, not a verdict on those hosts.

## Findings

**1. Discount fields are live and moved during this session.** Two hosts'
`pricing.discount` changed between two pulls taken ~20 minutes apart:
Novita 47.1% → 0%, DigitalOcean 0% → 60%. Most hosts converge on the same
$1.40/M-in / $4.40/M-out **list** price once you back out the discount —
the cheap quotes ($0.49–$1.26/M) are that list price with a promotional
discount applied, not a structurally cheaper host. A promo discount can
lapse without warning, which is the exact failure mode `price-drift.md` §1
describes, just observed live instead of reconstructed after the fact.

**2. Price and latency are uncorrelated.** The single $1.40/M list-price tier
alone spans 0.33s (Friendli) to 4.02s (Venice) — a 12× latency range at an
*identical* price. The cheapest host (Baidu, $0.49/M) sits mid-pack at
0.86s, faster than several $1.40 hosts. Cheap-and-fast combinations exist
(Decart, AkashML), so price and speed aren't a real trade-off here — they're
independent per-host properties, driven by each provider's own infra, not
by what they charge.

## Full table (sorted by input price)

| Provider | Tag | In $/M | Out $/M | Discount | List price | Ctx | Uptime (30m) | Latency (s) |
|---|---|---|---|---|---|---|---|---|
| Baidu | `baidu/fp8` | 0.49 | 1.54 | 65% | 1.40/4.40 | 1.05M | 99.99% | 0.86 |
| Sail Research | `sail-research/fp8` | 0.50 | 3.15 | 0% | — | 1.05M | 99.92% | error (n=1 noise) |
| DigitalOcean | `digitalocean` | 0.63 | 1.98 | 0%→60%* | — | 262K | 100% | 0.56 |
| Novita | `novita/fp8` | 0.74 | 2.33 | 47.1%→0%* | 1.40/4.40 | 1.05M | 99.20% | 0.80 |
| GMICloud | `gmicloud/fp8` | 0.74 | 2.33 | 47% | 1.40/4.40 | 1.05M | 99.46% | 0.98 |
| **DeepInfra** | `deepinfra/fp4` | **0.75** | **2.40** | **0%** | — | **1.05M** | **99.32%** | **0.68** |
| Inceptron | `inceptron/fp4` | 0.75 | 2.90 | 0% | — | 1.05M | 94.55% ⚠️ | 0.80 |
| StreamLake | `streamlake/fp8` | 0.75 | 2.37 | 46.2% | 1.40/4.40 | 1.02M | 99.94% | 0.96 |
| CoreWeave | `coreweave/fp4` | 0.76 | 2.42 | 0% | — | 262K | 99.99% | 2.08 |
| Decart | `decart/fp4` | 0.77 | 2.56 | 36% | 1.20/4.00 | 1.05M | 99.73% | **0.35** |
| AkashML | `akashml/fp8` | 0.77 | 2.42 | 45% | 1.40/4.40 | 97K | 99.81% | **0.47** |
| Alibaba | `alibaba/fp8` | 0.97 | 3.04 | 0% | — | 1.05M | 99.98% | 0.65 |
| Ambient | `ambient/fp8` | 1.05 | 4.40 | 0% | — | 203K | 100% | 1.50 |
| Morph | `morph/fp4` | 1.10 | 4.10 | 0% | — | 1.05M | 99.10% | 0.90 |
| Phala | `phala/fp8` | 1.13 | 3.00 | 0% | — | 1.05M | 99.90% | 1.29 |
| SiliconFlow | `siliconflow/fp8` | 1.19 | 3.74 | 15% | 1.40/4.40 | 1.05M | 100% | 0.92 |
| Wafer | `wafer` | 1.26 | 3.96 | 0% | — | 1.05M | 98.84% | 0.55 |
| AtlasCloud | `atlas-cloud/fp8` | 1.26 | 3.96 | 10% | 1.40/4.40 | 1.05M | 100% | 1.46 |
| Z.AI (official) | `z-ai/fp8` | 1.40 | 4.40 | 0% | — | 1.05M | 99.86% | 2.23 |
| Fireworks | `fireworks` | 1.40 | 4.40 | 0% | — | 1.05M | 99.64% | 0.59 |
| Cloudflare | `cloudflare` | 1.40 | 4.40 | 0% | — | 262K | 100% | 1.70 |
| Friendli | `friendli` | 1.40 | 4.40 | 0% | — | 1.05M | 99.67% | **0.33 (fastest)** |
| Parasail | `parasail/fp4` | 1.40 | 4.40 | 0% | — | 262K | 100% | 0.43 |
| Venice | `venice/fp8` | 1.40 | 4.40 | 0% | — | 1.00M | 100% | **4.02 (slowest)** |
| Together | `together` | 1.40 | 4.40 | 0% | — | 512K | 98.94% | 1.02 |
| Crusoe | `crusoe/fp8` | 1.40 | 4.40 | 0% | — | 1.05M | 99.21% | 0.97 |
| BaseTen | `baseten/fp8` | 1.40 | 4.40 | 0% | — | 1.05M | 100% | 1.01 |
| Wafer (2nd tier) | `wafer/fast` | 2.10 | 6.60 | 0% | — | 1.05M | — | 0.57 |
| Fireworks (2nd tier) | `fireworks/fast` | 2.10 | 6.60 | 0% | — | 1.05M | 99.76% | error (n=1 noise) |
| Cloudflare (2nd tier) | `cloudflare/fast` | 2.10 | 6.60 | 0% | — | 262K | 100% | 1.15 |
| BaseTen (2nd tier) | `baseten/fast` | 2.10 | 6.60 | 0% | — | 1.05M | 99.59% | 1.15 |
| ModelRun | `modelrun/fp4` | 2.20 | 6.80 | 0% | — | 164K | 84.87% ⚠️ | 0.29 |
| Alibaba (2nd tier) | `alibaba/fast` | 2.31 | 7.26 | 0% | — | 1.05M | 99.96% | 1.01 |

\* Discount observed to change mid-session — see Finding 1. Don't treat a
single pull as stable.

## Recommendation

**Primary: DeepInfra** (`deepinfra/fp4`). $0.75/M in, full 1.05M context,
0.68s, 0% discount (so the price won't move without a real upstream change,
unlike the promo-subsidized quotes), 99.3% uptime. No weak dimension.

**Fast fallback: Decart** (`decart/fp4`). $0.77/M in, 0.35s, full context —
if latency matters more than shaving the last cent, though its 36% discount
makes it more exposed to the same volatility as Finding 1.

**Avoid pinning Novita right now** — its discount vanished mid-session
(47.1% → 0%); its effective price may already be back near the $1.40/M list
rate.

**Acted on 2026-08-16** (margin-integrity-plan.md P5). `MANAGED_PROVIDER_ORDER
= ["deepinfra", "decart"]` with `allow_fallbacks: true` lives in
`src/lib/inference/provider.ts` and is applied in the openrouter branch of
`buildModel` — but **only when `BuildModelOptions.managed` is set**, i.e. only
for calls on our own catalog credential. `provider.ts` also serves BYOK users,
and pinning a user's own OpenRouter key to two hosts is not ours to do (it could
make their key fail on a model those hosts don't serve, or move their spend
without their say). Verified live on dev: three managed calls → DeepInfra every
time; three unpinned ones on the same key → Together, Baidu, Baidu.

This narrows (does not close) G7 in `price-drift.md`: `allow_fallbacks: true`
keeps the pin a preference. The residual is made observable instead —
OpenRouter returns the serving host in
`providerMetadata.openrouter.provider` (confirmed in
@openrouter/ai-sdk-provider v2.9.1's dist, both stream and non-stream paths),
and it is recorded as `servedHost` on the chat settle meta beside `realModel`.

**The reason we took the pin is latency, not price.** Cost self-corrects — we
charge off `usage: { include: true }`'s provider-reported figure and the
realized-margin sweep catches an expensive host. Finding 2's 12× spread at an
identical price does not self-correct and no guard would ever have reported it.

## Caveats

- n=1 per host. A real p50/p95 needs 5–10 samples per host across a few
  hours (latency and discount both move); not done here.
- Latency measured for a 10-token completion — dominated by
  connection/TTFB, not sustained throughput. Says nothing about
  tokens/sec on longer generations.
- Discount volatility (Finding 1) means the price columns are a snapshot,
  not a contract. Re-pull before actually repricing anything off this table.
