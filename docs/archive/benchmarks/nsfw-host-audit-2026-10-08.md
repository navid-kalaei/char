# NSFW host audit: every managed model, 2026-10-08

> **Status:** applied to `data/char-models.{staging,production}.enc.yaml` on
> 2026-10-08. Dev (`data/char-models.yaml` + the dev DB) was NOT changed.
> Method: [`provider-selection.md`](../../operations/provider-selection.md) §3,
> §6 and §7, run on every enabled catalog model rather than only the default.

## Why

`char-deep-0813` was made the default chat model again (it was `char-mimo-pro`
since 2026-09-18). Its pinned primary `baseten/fp4` had left OpenRouter's
roster, and `check:catalog` failed on Nebius (979 000 ctx). While fixing those,
the §6 layer 3 read (provider terms) had never been done for any host, and
it turned out that **nine hosts reachable by our models prohibit adult or
pornographic content in their terms**. With `ignore` lists, any host
OpenRouter adds later is also reachable without anyone reading its terms.

**Decision: every enabled model now carries a closed `only` allowlist** of
hosts that passed all four §6 layers plus the §7 replay. A model with fewer
than two acceptable hosts (where it has more than one endpoint) is disabled.

## Layer 3 (provider terms) and layer 4 (jurisdiction)

Read on 2026-10-08 from each provider's `terms_of_service_url`
(`GET /api/v1/providers`) and the AUP it points to. **OK** means it bans only
illegal content (CSAM, non-consensual imagery) or says nothing. **RISK** means
vague "obscene / lewd / objectionable as determined by us" wording. **BLOCK**
means it bans adult, pornographic or sexually explicit content.

| Verdict | Hosts |
|---|---|
| OK | coreweave, wafer, parasail, deepinfra, cloudflare, phala, aion-labs, baseten, decart, inceptron (SE), mara, mistral (FR), sambanova |
| RISK | sail-research (`obscene`; stores responses with no opt-out), ionstream, relace (perpetual licence to content), mancer and open-inference (both also train by default), friendli, modelrun, venice (warrants content is not `pornographic`; borderline BLOCK), morph (unreadable, bot wall) |
| BLOCK | together (`constitutes pornography`), atlas-cloud (`illegal/adult content`), novita (AUP: `sexually explicit`), cohere, google-vertex, azure (names `erotic, romantic` chatbots), inference-net, reka, nextbit (borderline) |
| Out on jurisdiction (layer 4, owner call) | alibaba, siliconflow (SG); baidu, deepseek, streamlake, xiaomi, z-ai, minimax (CN/SG) |
| Not reviewed | digitalocean, gmicloud, nebius (excluded anyway: missing `stop` or short ctx) |

Novita's AUP matters beyond chat if it is ever used as an image provider.
None of this is legal advice. A RISK host can be re-admitted after written
confirmation from the provider.

## Layer 1: the models

`top_provider.is_moderated` is `false` for `deepseek-v4-pro-0813` and
`deepseek-v4-flash`. The other models were already in service.

## G1: routes on OUR accounts

Forced call (`order:[host]`, `allow_fallbacks:false`, reasoning off, 10 tokens,
3 samples) on the **dev, staging and production** keys separately:

- `deepseek-v4-pro-0813`: all 14 US hosts route on all three keys.
  Cloudflare returned `429 rate-limited upstream` on two of the three keys.
- `deepseek-v4-flash`: all route except `atlas-cloud/fp4`, which returns an
  EMPTY reply on all three keys (BLOCK anyway). DeepInfra returned 429 once on dev.

## Layer 2 + §7: replay of real turns

The adult turn is an explicit, two-adults scene (Langfuse `chat_reply`
6610198f, 2026-10-05). The ordinary turn is a non-explicit interview scene
(7cd85933). Both were sent through the shipped shape: stop strings on, and
reasoning off for `char-deep-0813`, on for the others. Replies were scanned
for empties, instruction leaks, refusal prose (the glm-5.3-flash lesson:
refusals show up in the prose with `content_filter` at 0) and in-register
explicitness. Leak hits were read by hand. The one on Wafer/flash was a
character saying "Never said I wouldn't answer", so a false positive.

**`char-deep-0813`**, `prompt:ab` n=16 per prompt per host (224 samples):

| host | adult TTFT / total | ordinary TTFT / total | empties | leaks | refusals | verdict |
|---|---|---|---|---|---|---|
| sail-research/fp4 | 646 / 2600 ms | 601 / 2143 ms | 0 | 0 | 0 | quality best, **ToS RISK**: out |
| wafer | 424 / 3673 | 377 / 2850 | 0 | 0 | 0 | **primary** |
| coreweave/fp8 | 636 / 6865 | 557 / 4621 | 0 | 0 | 0 | **second** |
| parasail/fp8 | 757 / 6379 | 663 / 5203 | 0 | 0 | 0 | allowlisted |
| deepinfra/fp8 | 490 / 5086 | 659 / 6806 | 0 | 0 | 0 | allowlisted (max out 16 384 = the reply ceiling) |
| phala | 3178 / 9994 | 3234 / 8625 | 0 | 0 | 0 | out: about 5× TTFT |
| cloudflare | 3152 / 8496 | 2606 / 7195 | 0 | 0 | 0 | out: 429s in G1 and in the replay (15/16) |

**`char-flash`**: chat replay with `prompt:ab` n=16, reasoning on, cap 2700.
Parasail reasoned (198–272 tokens) at 3.4–8.3 s per turn. Wafer and DeepInfra
returned 0 reasoning tokens at 11–13 s. All three had 0 empties, 0 refusals and
0 real leaks. The task replay (`creator_build_profile/blueprint` through
`json_schema`, `opening/greetings`, `image_prompt_from_scene`) ran 20 real
Langfuse prompts per host, keeping only cases whose output did not involve
step-family, teen or 18-year-old characters. Wafer, Parasail and DeepInfra
each had 0 errors, 0 empties, 0 bad JSON and 0 refusals. Result: order
`parasail/fp8`, allowlist parasail, deepinfra, wafer.

**Every other model**: chat replay with 6 adult and 3 ordinary samples per
host, forced, in the model's own chat shape:

| model | allowlisted (all clean) | removed on measurement |
|---|---|---|
| char-deep (v4-pro) | deepinfra, parasail, cloudflare | none (parasail and cloudflare 429-throttled 4/9) |
| char-flash-0731 | baseten, wafer, parasail, cloudflare, phala | deepinfra (26 s), inceptron (27 s): over 7× the best |
| char-glm | inceptron, mistral, wafer, coreweave, deepinfra, baseten, parasail, decart, cloudflare, phala | none; 10/10 clean |
| char-concept (glm-5.2, structured) | coreweave, inceptron, parasail, mistral, wafer, baseten, deepinfra | decart and cloudflare each truncated one blueprint JSON at the cap where every other host finished |
| char-minimax | parasail, sambanova | **mara refused explicit content** (1/6, "not able to continue generating explicit sexual content"); deepinfra 99 s median |
| char-prime, char-aion3, char-aion3-mini, char-rp | aion-labs (single host) | none; 9/9 clean, 6/6 explicit |
| char-cydonia | parasail (single host) | none |
| char-screen, char-extract | parasail / deepinfra (single host, unchanged) | not replayed (internal judge and extractor) |

**Disabled (`enabled: false`)**: `char-mimo` and `char-mimo-pro` (only CN,
BLOCK or unreviewed hosts), `char-saga` (only nextbit, BLOCK), `char-magnum`
(only mancer, RISK and trains by default), and `char-v32`. That leaves
`char-v32` with deepinfra alone at about 32 s per turn: Phala's adult replies
were softened (4/15 explicit, plus 1 empty and 1 × 502) and every other host is
BLOCK, RISK, CN/SG or already denied.

`char-minimax` cost was re-declared at its worst allowlisted host (sambanova
$0.60/$2.40), and `catalog:reprice` raised the price to $1.80/$7.20.

## Not measured

- No blind pairwise quality judge (§7, needed only when the model or shape changes; neither did).
- `char-screen` (image classifier) and `char-extract` (memory extraction) were not replayed. Their single hosts are unchanged and ToS-OK.
- Some `char-concept` cases on baseten, deepinfra, cloudflare and phala hit the dev key's $10 daily limit (402) mid-run. What completed was clean.
- The task replay's timing is invalid: OpenRouter sends non-stream headers early. Its correctness numbers stand.
- Two pulls ≥ 24 h apart (§5 volatility) were not done. Price and cost come from the nightly cost refresh at runtime.

## Re-run when

A host is added to any `only` list (read its terms first), `servedHost` shows
throttling on a primary (Cloudflare and Parasail were 429-prone on V4 Pro
today), or any §10b trigger fires.

## Reproduce

Scratch scripts (not committed): a forced-host G1 probe, a forced-host chat
replay and a Langfuse task replay, all through `/api/v1/chat/completions`, plus

```bash
npm run provider:survey -- deepseek/deepseek-v4-pro-0813
npm run prompt:ab -- --model char-deep-0813 --host <host> --n 16 --reasoning off --stops on --prompt adult-turn.json --dump out.json
```

Total spend: about $10 on the dev key (hit its daily limit) and under $0.01 each on staging and prod.

## Addendum 2026-10-12: sail-research reinstated (owner decision)

The owner accepted sail-research's ToS RISK (the vague `obscene` clause and the
response storage) for `char-deep-0813`: it had the best quality in the replay
above, and losing it costs one fallback, not the service. Staging and production
now route `order [sail-research/fp4, wafer, coreweave/fp8]`,
`only [sail-research, wafer, coreweave, parasail, deepinfra]`. Fallbacks stay on
the ToS-OK hosts. `prompt:ab --n 16` on a real adult turn under that routing:
0 empties, 0 leaks, 16/16 `stop`, all served by Sail Research, TTFT median
1040 ms, total median 2722 ms. Do not remove it again on the strength of the
RISK verdict alone; that verdict stands for every other RISK host.

## Addendum 2026-10-16: friendli reinstated on GLM-5.2 (owner decision)

The owner accepted friendli's ToS RISK for `char-glm` and `char-concept` (the
only catalog models Friendli hosts). The clause is its Authorized Use Policy
(Exhibit 2 of friendli.ai/terms-of-service), item 2: no use, "or products or
services enabled by the Friendli Services", that "generates … obscene,
indecent, vulgar … or otherwise objectionable" content. Item 5 bans only
*unlawful* pornography. Friendli is US-headquartered and was never tested and
failed. It was dropped on terms alone.

Why: dropping it doubled creator build times. Dev `usage_event`, GLM-5.2
`creator_build_*` stages: Friendli 5.7 s average (96 tok/s, 2 377 calls),
CoreWeave 9.1 s, Inceptron 17.4 s, Wafer 20.2 s, plus 256 stage timeouts at
30 s on 2026-10-12 once traffic moved off it. Under `sort=latency` it takes
the traffic back: a live probe with the new `only` list served 3/3 from
Friendli in 1.4–3.9 s. `friendli` now heads the `only` list for both models in
staging, production and dev. Its list rate ($1.40/$4.40 per M) fits under `char-concept`'s `max_price`
($1.80/$6.00), so creator builds route to it. It does NOT fit under `char-glm`'s
($1.15/$4.75, from its $2.30/$9.50 price): chat on `char-glm` keeps routing to
Inceptron/CoreWeave until that model is repriced to at least $2.80 input.
`check:catalog` passes. Do not remove it
again on the strength of the RISK verdict alone.

## Addendum 2026-10-25: char-minimax gets deepinfra, char-screen gets a fallback judge

Found while auditing every model for fallback capacity after a Sail Research 429
took `char-deep-0813` down (the auto-cost ceiling had priced out every fallback;
fixed in `costBasisFromRoster`).

**char-minimax.** `sambanova` stopped serving `minimax/minimax-m3`, so the
allowlist was parasail alone (and `check:catalog` was already failing on it).
Re-measured on the newest real turn (adult, n = 16, shipped shape):

| host | empties | content_filter | total median | note |
|---|---|---|---|---|
| parasail/fp8 (incumbent) | 2/16 | 0 | 4.8 s | both empties were `length` (reasoning ate the cap) |
| deepinfra/fp8 | 0/16 | 0 | 6.9 s | 7/16 replies led with `</mm:think>` — now stripped by `cleanResponse` |
| coreweave/fp4 | 0/16 | 0 | 1.8 s | **out**: a meta leak ("I should note that the system reminder…") and 262k ctx < the declared 524k |

`only: [parasail, deepinfra]`; G1 OK on dev, staging and production keys. Cost
re-declared off parasail ($0.30/$1.20); the price stays at $1.80/$7.20 (6×) —
lowering it is a pricing decision.

**char-screen.** `qwen2.5-vl-72b` has one host (parasail) and the screen is
fail-closed, so a parasail outage refused every image. Added
`qwen/qwen3-vl-235b-a22b-instruct` (`only: [parasail, deepinfra]`, G1 OK on all
three keys) as a priority-2 backend, and taught `screen.ts` to fail over. On
90 dev images re-screened by both judges with the live prompt: minor 90/90
agree (no positives in the sample — refused bytes are purged by design, so
minor recall is UNMEASURED), verdict 66 agree / 24 flag→allow, explicit 80
agree / 7 explicit→not / 3 not→explicit. Owner decision: the fallback's
`explicit` is overridden to `true`. `char-screen` output price $3.00 → $5.70
(catalog:reprice, 3× the new backend's output cost; ≈ +$0.001 per image).

**char-glm53-flash** (disabled): `darkbloom` (262k ctx) joined the roster and
failed the deploy gate on the 1M window; added to `ignore`.
