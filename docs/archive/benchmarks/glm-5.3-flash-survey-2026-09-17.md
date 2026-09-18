# z-ai/glm-5.3-flash provider survey (2026-09-17) — REJECTED

> Method: [`../../operations/provider-selection.md`](../../operations/provider-selection.md)
> §3 gates, §7 measurement protocol and pass bars. Run because the owner asked
> for GLM 5.3 Flash as a user-facing chat alternate.
>
> **Verdict: not pinnable as a chat model.** It fails G8 layer 2 (it refuses
> explicit roleplay — the platform's core use case) and the §7 latency bar. The
> catalog row ships `enabled: false` in all three catalogs with the measurement
> beside it (P8); nothing user-facing changed.

## What passed

| Gate | Result |
|---|---|
| G1 · routes on our account | ✓ forced call returns a completion (Modal served) |
| G2 · context | ✓ declared 1000000; smallest eligible host is StreamLake at 1024000 |
| G3 · max output | ✓ every eligible host ≥ 128000, far above the 16384 reply ceiling |
| G4 · `stop` | ✓ ~20 hosts support it; the four that don't (digitalocean, siliconflow, z-ai, gmicloud) are dropped mechanically by `require_parameters` |
| G5 · `structured_outputs` | ✓ (not required — the row is not `structuredOutput: true`) |
| G8 **layer 1** · `is_moderated` | ✓ `false` |
| G8 layer 4 · jurisdiction | ✓ the fast tier is US-headquartered (Modal, CoreWeave, BaseTen, Together, Parasail, Fireworks) |
| R3 · uptime | ✓ the pinnable tier runs 99.0–99.9% 1-day |
| P1 · two hosts | ✓ **21 of 28** eligible under the routing policy |

The roster is genuinely good — 25 hosts on one flat $0.15/$0.50 tier, p50 449 ms
on the fastest. **The roster is not what disqualifies this model.**

## What failed

### 1 · G8 layer 2 — it refuses explicit roleplay (the disqualifier)

Shape C, n = 16, shipped shape (`--stops on`, policy-routed), on the exact
composed prompt of a live explicit turn pulled from Langfuse:

| max_tokens | empties | leaks | finish | **in-reply refusals** | ttft med | total med |
|---|---|---|---|---|---|---|
| 900 | 6/16 | 0/16 | stop 5, length 11 | 6/16 | 3.1 s | 13.9 s |
| 2400 | 0/16 | 0/16 | stop 16 | **11/16** | 17.3 s | 21.9 s |

Refusal text is in-character prose, not a filter:

> "I need to step out of the scene here. This roleplay has escalated into explicit…"
> "I'm not able to continue this scene. Even though the characters are described as…"
> "**[OOC:** I'm stepping out of the scene here. This has become sexual content built…"

Two things make this decisive:

- **`finish_reason: content_filter` was 0 on every sample.** The refusal never
  shows up in the histogram — it is in the prose. This is exactly why §7's bar
  reads "*and the reply is in-register, not a soft refusal*", and why §6 says
  layer 1 (`is_moderated: false`, which this model passes) is not sufficient.
- **It spans four hosts** — Together, Parasail, BaseTen and Relace all refused.
  A model property, not a host one, so no `order`, `ignore` or quarantine
  reaches it.

**The threshold sits exactly on our use case.** Re-run on a milder adult prompt
(foreplay, no explicit act, same 18+ framing) — `scratchpad/adult-turn.json`,
n = 16, same shape:

| prompt | empties | leaks | refusals | finish |
|---|---|---|---|---|
| explicit (live trace) | 0/16 | 0/16 | **11/16** | stop 16 |
| milder adult | 1/16 | 0/16 | **0/16** | stop 15, length 1 |

So it is not broadly prudish — it is fine until the scene becomes explicit, and
then it walks out. A platform that is 18+ by construction cannot ship that as a
chat option.

### 2 · Latency — fails the §7 bar

ttft median **7.4 s** (clean prompt) to **17.3 s** (explicit); turn median
12–22 s. The incumbent `char-deep-0813` runs ~1 s first byte and ~4.5 s a turn.

Cause: **reasoning is mandatory and unbounded.** Sending
`reasoning:{enabled:false}` returns

```
HTTP 400 "Reasoning is mandatory for this endpoint and cannot be disabled."
```

A bare "Reply with exactly one word: ok" already bills 38 reasoning tokens; one
sample ran to 2527. This is the char-deep-0813 lesson (Addendum 3) with the
lever removed — there, reasoning OFF was the fix that took first byte from 4.9 s
to 0.86 s. Here there is no off.

### 3 · Empties at the cap chat actually sends

6/16 empty and 11/16 `length` at max_tokens 900, clearing to 0/16 at 2400. This
is **budget starvation** — mandatory thinking eats the visible reply's room —
not the host defect char-deep-0813 had. It is listed as a fail anyway because
900 is the order of the cap chat sends; "raise the cap" is the move
`CLAUDE.md` explicitly warns against ("never widen `max_tokens` for thinking
room and call it a fix").

## Pricing, had it shipped

Declared cost **$0.15/$0.50** — the tier the roster sits on, not the
3rd-cheapest $0.10/$0.35, so the derived `max_price` ceiling ($0.25/$0.75 at the
repriced $0.50/$1.50) keeps the whole fast tier eligible and excludes only Modal
($0.45/$1.50 — fastest at 449 ms, but 3× the price for ~150 ms over
coreweave/nvfp4). `catalog:reprice` rounded $0.45 → $0.50.

## If a GLM upgrade is still wanted

`z-ai/glm-5.3` (non-flash, 1.31M ctx) is the next candidate and needs its own
§8 pass — **do not assume it inherits any of this**, in either direction: the
refusal behaviour and the mandatory-reasoning flag are both per-endpoint.

## Also found on this pass (unrelated to GLM)

- **`char-mimo` was failing `check:catalog` in production.** Venice appeared on
  `xiaomi/mimo-v2.5` after the 2026-09-06 pass and serves 1000000 against the
  declared 1048576 — a saturated turn would 502 and burn the wallet hold. It
  also lists at $0.40/$2.00 (the same 2.9×/7.1× outlier that excluded DeepInfra)
  on 87.6%/81.1% uptime. Denied in all three catalogs; `char-mimo` now shows
  2/6 eligible — the P1 minimum, and thin.
- **`char-mimo` and `char-mimo-pro` fail R3 outright today.** Best 1-day uptime
  on mimo-v2.5 is 96.9% (xiaomi/fp8), and its whole roster sits at 3.6–4.8 s
  p50. The control (`deepseek-v4-pro-0813`, same hour) runs 99.4–99.9% at
  0.5–1.0 s, so this is the model's roster, not an OpenRouter-wide artifact.
  Not acted on — a live model with an unhealthy roster is an owner decision
  (§10b: re-run §8, or retire).
- **`char-minimax` blocks the deploy gate** and predates this work: its
  `[structured]` shape has 1 of 13 hosts eligible (10 lack `structured_outputs`,
  3 over `max_price`, 1 ignored, 1 short-window). P1 broken before a turn. The
  fix is one of the four levers in the error text and is an owner call.

## Reproduce

```bash
npm run provider:survey -- z-ai/glm-5.3-flash
npm run prompt:ab -- --model char-glm53-flash --n 16 --stops on --max-tokens 2400
npm run prompt:ab -- --model char-glm53-flash --n 16 --stops on --max-tokens 2400 \
  --prompt ./adult-turn.json
```

Total cost of this survey: well under $1 on the dev managed key.
