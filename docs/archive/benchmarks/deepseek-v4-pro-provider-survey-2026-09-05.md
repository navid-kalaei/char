# deepseek-v4-pro-0813 OpenRouter provider survey (2026-09-05)

> **The maintained method now lives in [`../../operations/provider-selection.md`](../../operations/provider-selection.md)**
> (added 2026-09-06). This survey is the worked example it was distilled from.

Same method as [`glm-5.2-provider-benchmark.md`](glm-5.2-provider-benchmark.md)
(undiscounted list price, full declared context, uptime, and — decisive — live
latency), applied to the DEFAULT chat model `char-deep-0813`. Prompted by a
truncated-reply investigation that showed every turn served by one slow host.

## Why the previous pin was wrong

`order: [deepseek, alibaba]` (pinned 2026-08-25 on price shape, never
latency-probed):

- **`deepseek` is unroutable on this account.** Forcing `order:["deepseek"]`
  (`allow_fallbacks:false`) 404s in every spelling. OpenRouter's routing funnel
  in the error body: `Initial Endpoints 19 → Filter by Guardrails 18 → Filter by
  Fallback 0`. All 18 other hosts route when forced, so the endpoint removed by
  the account's guardrails is DeepSeek's own (its data policy trains on inputs).
  **Identical on the dev, staging and production keys.** No catalog check can
  see an account guardrail; `check:catalog` reported a clean 3.03× throughout.
- **`alibaba` served 100% of real traffic** (ledger: 24/24 turns) and was the
  slowest host measured in chat shape. It had also drifted from $0.58/$1.74
  (08-25) to $1.12/$3.37 — at the $2/$6 sell price that is a 1.79× list-rate
  margin, under the 2× `MARGIN_WARN` floor, invisible to `check:catalog`
  because the row's `cost` still carried DeepSeek's $0.66/$1.98.

## Method

- Table: `GET /api/v1/models/deepseek/deepseek-v4-pro-0813/endpoints` (unauthenticated).
- Latency A (the glm method): one-word reply, `max_tokens:10`, `temperature:0`,
  `reasoning:{enabled:false}`, forced host, **3 samples**, median.
- Latency B (chat shape): streamed ~200-word in-character reply, `max_tokens:900`,
  **`reasoning:{max_tokens:600}`**, forced host, 2 samples; TTFT = first content
  delta.
- **Quality C (the gate the glm method lacked):** the EXACT composed prompt of a
  real chat turn (13 messages, 8.7k chars, pulled from the Langfuse `chat_reply`
  trace input), forced per host, 4–8 samples, in two shapes — with a reasoning
  bound and with **no `reasoning` field at all (the app's current shape)** —
  scored for instruction boilerplate in the reply (`Do not…`, `Never…`,
  `Use *asterisks*…`, "point of view", …). Total survey cost ≈ $0.60 on the
  dev key.

## Table (sorted by chat-shape TTFT)

| Host | Tag | In/Out $/M | Disc | Ctx | Max out | Uptime 30m | A: 10-tok median | B: TTFT / total |
|---|---|---|---|---|---|---|---|---|
| Sail Research | `sail-research/fp4` | 1.32 / 3.96 | 0% | 1.05M | 384K | 100% | 0.61 s | **0.93–1.01 / 1.9 s** |
| CoreWeave | `coreweave/fp8` | 1.31 / 3.96 | 0% | 1.05M | 944K | 99.84% | **0.38 s** | 1.02–1.09 / 2.6–3.4 s |
| **BaseTen** | `baseten/fp4` | 1.32 / 3.96 | 0% | 1.05M | 262K | 100% | 0.59–0.63 s | 1.27–2.22 / 2.9–3.1 s |
| DigitalOcean | `digitalocean` | 1.32 / 3.96 | 0% | 1.05M | 944K | 100% | 0.60 s | 1.55–5.01 / 3.1–8.0 s |
| **Parasail** | `parasail/fp8` | 1.32 / 3.96 | 0% | 1.05M | 944K | 99.52% | 0.60 s | 1.70–1.88 / 3.2–3.6 s |
| Together | `together` | 1.32 / 3.96 | 0% | 1.05M | 944K | 97.36% ⚠️ | 0.67 s | 1.56–2.40 / 4.3–5.2 s |
| Cloudflare | `cloudflare` | 1.32 / 3.96 | 0% | 1.05M | 944K | 100% | 0.82 s | 2.65–4.22 / 4.1–5.7 s |
| Fireworks | `fireworks` | 1.32 / 3.96 | 0% | 1.05M | 944K | 100% | 0.67 s | 2.85 / 6.1 s (+1× 429) |
| **Alibaba (old pin)** | `alibaba` | 1.12 / 3.37 | 0% | 1.00M | 393K | 100% | 1.22 s | **2.41–3.10 / 6.3–6.4 s** |
| Baidu | `baidu/fp8` | 1.32 / 3.96 | 0% | 1.05M | 393K | 100% | 1.07 s | — |
| SiliconFlow | `siliconflow/fp8` | 1.32 / 3.96 | 0% | 1.05M | 393K | 100% | 1.44 s | — |
| StreamLake | `streamlake` | 1.12 / 3.36 | 15% | 1.02M | 384K | 99.94% | 1.69 s | — |
| Novita | `novita/fp8` | 1.11 / 3.33 | 16% | 1.05M | 393K | 100% | 1.71 s | — |
| Phala | `phala` | 1.45 / 4.36 | 0% | 1.05M | 393K | 100% | 1.42 s | — |
| GMICloud | `gmicloud/fp8` | 1.12 / 3.37 | 15% | 1.05M | 944K | 99.93% | 2.56 s | — |
| NextBit | `nextbit/fp8` | 1.32 / 3.96 | 0% | 1.05M | 944K | 100% | 2.70 s | — |
| DeepInfra | `deepinfra/fp8` | 1.30 / 2.60 | 0% | 1.05M | **16K** | 99.52% | 429 ×3 | — |
| DeepSeek (old primary) | `deepseek` | 0.66 / 1.98 | 0% | 1.05M | 384K | 99.99% | **404 — guardrail** | — |

## Findings

1. **Price is flat, latency is not.** Twelve hosts sit on one undiscounted
   $1.32/$3.96 tier and span 0.38–2.70 s on the 10-token probe and 0.9–4.2 s
   TTFT in chat shape — the glm survey's Finding 2, again.
2. **Latency alone picks broken hosts.** The two fastest hosts by A/B —
   Sail Research and CoreWeave — failed Quality C. Replaying the real prompt:

   | host | reasoning tokens (no field / bounded) | boilerplate leak (no field) | leak (bounded) |
   |---|---|---|---|
   | sail-research/fp4 | 0 / 46–80 | **4/8** | 0/12 |
   | coreweave/fp8 | 0 / 0 (ignores the request) | **4/8** (+1 `length`) | 1/4 |
   | digitalocean | 0 / 0 | — | **3/4** |
   | **parasail/fp8** | 48 / 64 | 0/4 | 0/12 |
   | **baseten/fp4** | 17 / 40–48 | 0/8 | 0/12 |
   | alibaba (old) | 250–500 / 345 | 0/4 | 0/4 |

   The pattern: a host that skips DeepSeek V4 Pro's thinking phase regurgitates
   instruction-style text ("Do not narrate User's actions…", "Use *asterisks*
   for actions…", most of it not even in our prompt) instead of a reply. Sail
   only reasons when asked; CoreWeave and DigitalOcean never do. **A pinnable
   host must honour the reasoning request** — that column is now part of the
   method.
3. **The reasoning bound works on every honouring host.** With
   `reasoning:{max_tokens:600}` every such host finished `stop` with full text
   at 40–90 reasoning tokens instead of the 333–1397 measured unbounded. This is
   the shape of the reply-truncation fix (`reply-cap.ts`), and it is what makes
   Sail a candidate again — re-run Quality C before pinning it.
4. **The account guardrail is the failure `check:catalog` cannot see.** A pin
   can be silently dead while every static check passes; `servedHost` on the
   settle ledger is the only record of who really serves.

## Acted on 2026-09-05

`order: [parasail/fp8, baseten/fp4]` — the two hosts that passed all three
gates in BOTH shapes — `allow_fallbacks` on, `cost` $1.32/$3.96 (worst pinned,
undiscounted), price **$4.00/$11.90** via `npm run catalog:reprice` (house 3×).
(A first pick of sail-research → coreweave, made on latency alone, was reversed
the same hour by Quality C before any deploy.) Applied to `data/char-models.yaml` (dev,
seeded with `catalog:seed --force`), and to the staging + production encrypted
catalogs (ships on the next deploy of each). Verified with each env's key:
unforced production-shape call → the pinned host in ~0.6 s; a live turn through the dev app persisted a clean in-character reply.

Not done here: the two pre-existing THIN rows the reprice tool also wants to
raise (`char-screen` 1.00×, `char-concept` 1.95×) and five stale declared costs
it flagged — separate decisions, left as reported.

## Caveats

- 2–3 samples per host at one hour on one day; uptime is OpenRouter's 30-minute
  window. Re-probe before treating any single number as a contract.
- `deepseek` could not be timed (guardrail). If the account setting is changed,
  re-run Latency A/B on it before considering it — it is the cheapest host but
  an unmeasured one.
- The dev managed key carries a **$2/day** OpenRouter spend limit (seen on
  `/api/v1/auth/key`); not a survey concern, but a dev-env ceiling to know.

## Addendum (same day): the empty-stream root cause was OURS, not the host's

Chasing the "provider is not responding" turns through the new diagnostics
(`finish_reason` now flows from the SSE synthesizer; `servedHost` and
`attempts` land on every trace) led away from the hosts entirely:

- Through the app, empties appeared on Alibaba, Parasail AND BaseTen; direct
  raw probes never showed them — until the prompt was the app's real one.
- Paired 16×16 on the exact composed prompt of a live turn: **ending on a
  `system` message empties 6/16 (BaseTen) and 5/16 (Parasail); the same blocks
  moved to just before the final `user` message empties 1/16 and 0/16.** The
  composer pushed memory-recall, scene and continuity as trailing `system`
  messages, so every card without post-history instructions ended on `system`
  — and DeepSeek V4 Pro then thinks and emits EOS with no content ~1/3 of the
  time. (A prior 0/7 "direct is clean" sample was noise; 12×12 paired showed
  5/12 vs 3/12.)
- Fix: `prompt-composer.ts` `pushTail()` slots those three blocks before the
  user's newest message when the prompt ends on a user turn. Live through the
  app afterwards: 8/8 turns, 0 errors, 1 retry.

**Reply-cap partition (the half-finished reply):** `reply-cap.ts` now returns
`reasoningBudget = provider − visible`, sent as OpenRouter `reasoning.max_tokens`
on managed calls; the wallet hold is untouched (`provider` unchanged — pinned by
a drift-guard test). At the 300-token setting that cut 43 tokens of reply,
thinking is now bounded to 600 and every reply finished (`stop`, or `length`
with the reply's own room used up — which now surfaces as a **reply-cut
notice** on the chip instead of a silently trimmed sentence). Below the
picker's smallest step (a legacy 64-token override) the whole pot can still go
to thinking: that turn is no longer retried (deterministic) and the error
channel says `reply_budget_exhausted` with the fix in the copy.

**Retry gates:** the empty-stream retry runs once, never over `content_filter`
(a refusal) or `length` (budget), never under a diagnosed mid-stream error or a
gone client, and meters exactly one turn.

## Addendum 2: the two THIN rows, repriced (same day, owner decision)

`catalog:reprice` had flagged `char-screen` (1.00×) and `char-concept` (1.95×).
Root cause on both was the cost basis, not the price: `char-concept` carried
Decart's *promo* rate ($0.77/$2.56) as its declared cost — the price-drift.md
failure mode, a discount baked into cost — and `char-screen` declared none, so
the guard compared against OpenRouter's live figure. Per the header rule (worst
PINNED host, UNDISCOUNTED): `char-concept` cost → $1.20/$4.00 (Decart's list;
DeepInfra is $0.75/$2.40 — dropping Decart from the pin would price at
$2.30/$7.20, a pin decision left open), price → **$3.60/$12.00**;
`char-screen` cost declared $0.80/$1.00 (its one host), price → **$2.40/$3.00**.
Applied to dev (seeded), staging and production catalogs; `check:catalog` now
99/99 with 0 MARGIN warnings.

Both models are `showToUsers: false`. The creator's flat card/build prices are
pinned to their own MEASURED per-card COGS (`SUGGESTION_COST_MICRO`,
`creator-schema.test.ts`), not to these rows, so they did not move — but a
higher cost basis means the 2026-08-12 measurement (688 µUSD/card) is due for
the documented re-measure (one real deal, provider-reported cost). Pending the
managed dev key's daily limit.

`catalog:reprice --write` had a bug that aborted every run in which any row
needed raising ("could not rewrite the price block for char-deep" while
char-deep was untouched): it read an unchanged block as an unmatched one. Fixed
to test the match, not the text change.

## Addendum 3: the reasoning bound is a nudge; chat now runs with reasoning OFF

Phase 3 of the follow-up plan set out to lower `reasoning.max_tokens` 600 → 300.
It does not do what the partition assumed:

| host | `reasoning.max_tokens` | thinking tokens (4 samples) | median |
|---|---|---|---|
| BaseTen | 100 | 220, 546, 231, 625 | 388 |
| BaseTen | 2000 | 528, 501, 308, 404 | 452 |
| BaseTen | none | 577, 223, 612, 564 | 570 |
| Parasail | 100 | 636, 304, 297, 380 | 342 |
| Parasail | none | 289, 356, 768, 940 | 562 |

`effort` low / medium / high: 383 / 420 / 465 — noise. `effort` + `max_tokens`
together: HTTP 400. **`reasoning:{enabled:false}`: 0 thinking tokens, every
reply `stop`.** The only lever that moves DeepSeek V4 Pro's thinking through
OpenRouter is off/on.

Harness, n=16, shipped pin, stops on:

| | reasoning ON (bound 600) | reasoning OFF |
|---|---|---|
| long-answer prompt, BaseTen — `length` / empties / leaks | 13/16 / 0 / 0 | **0/16** / 0 / 0 |
| long-answer prompt, BaseTen — TTFT / total | 4.9 s / 8.3 s | **0.86 s / 4.6 s** |
| normal prompt, BaseTen — TTFT / total / reply chars | 4.1 s / 7.5 s / 1289 | **0.95 s / 4.5 s** / 1195 |
| long-answer prompt, Parasail — TTFT / total | 7.8 s / 13.6 s | **1.0 s / 6.4 s** |

Quality (runbook §5 pairwise gate, 4 blinded pairs on the normal prompt, fresh
judge each, order randomised): **2–2**, margins 2–3 both ways — no detectable
difference; both losing replies in each direction were continuity slips, not
prose. Owner decision: chat turns on `char-deep-0813` run with reasoning OFF.

Shipped: catalog `reasoningInChat: false` (dev, staging, production); the chat
route derives `forChatTurn(model)` — reasoning false, multiplier 1 — and hands
that ONE view to the reply cap, the hold and the timeout, and sends
`reasoning:{enabled:false}`. Task paths (creator, studio, screens) unchanged.
Live through the app, 8 turns: `cap=768/768`, thinking 0, `stop` 8/8, 0 errors,
0 retries, first byte 1.1–2.0 s (was 4–8 s), turn 4.4–6.4 s (was 7–18 s), and
no thinking tokens billed to the user.

The partition (`reasoningBudget` → `reasoning.max_tokens`) stays in for models
that keep reasoning on; its comment now says what it is — a nudge — and the
reply-cut notice is what tells the user when the pot still ran out.

## Addendum 4: second re-pin, in the shipped shape (reasoning OFF)

Turning chat reasoning off changed the host question: the earlier gate had
rejected Sail Research because it *skipped* reasoning the app was asking for.
With the app no longer asking, all three candidates were re-run in the shipped
shape (`--reasoning off`, stops on, n=16, two prompts):

| host | long prompt: TTFT / total / leaks | normal prompt: TTFT / total / leaks | uptime 30m |
|---|---|---|---|
| **baseten/fp4** | **0.86 s** / 4.6 s / 0 | **0.95 s** / 4.5 s / 0 | 100% |
| **sail-research/fp4** | 1.23 s / **4.2 s** / 0 | 1.28 s / **4.3 s** / 0 | 100% |
| parasail/fp8 (was primary) | 1.00 s / 6.4 s / 0 | 0.81 s / 5.4 s / **1** | 99.5% |

Parasail is the slowest to finish and the only host to leak boilerplate in the
shipped shape; Sail is clean and fastest to finish but 0.3–0.4 s behind BaseTen
to first token. Pin → `[baseten/fp4, sail-research/fp4]` (dev, staging,
production), price unchanged (same $1.32/$3.96 tier). Live through the app:
4/4 turns 3.7–4.7 s, first byte 1.0–1.8 s, `servedHost` BaseTen on every turn
that reported one (one turn's usage chunk carried no provider — a known gap).

## Addendum 5: the other tail blocks, ablated (Phase 5)

`npm run prompt:ab --drop-system '<regex>'` removes one composer block from
the real prompt. Normal-length turn, BaseTen, reasoning off, stops on, n=16:

| prompt | empties | leaks | finish | TTFT / total | reply chars |
|---|---|---|---|---|---|
| as composed (scene + continuity) | 0/16 | 0/16 | stop 16 | 0.95 s / 4.5 s | 1195 |
| without `[Scene state]` | 0/16 | 0/16 | stop 16 | 0.71 s / 3.9 s | 1184 |
| without `[Continuity]` | 0/16 | 0/16 | stop 16 | 0.76 s / 4.2 s | 1279 |

Neither block raises empties, leaks or cut-offs; removing one saves ~0.2–0.3 s
of input processing. Both stay — they carry a product purpose (scene tracking,
anti-reset) that this harness does not score, and they cost nothing it does.
The memory-recall block (`Relevant earlier moments`) was not present on this
turn and is untested; ablate it the same way on a chat that has recalled
memories before touching it.

