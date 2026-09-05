# Creator build benchmark — 2026-08-18 baseline

> **NOTE (2026-08-19):** the creator API moved: `/api/creator/ideas/<ref>` →
> `/api/characters/ideas/<ideaRef>`, `…/build` → `…/cast` (returns
> `{members:[{memberRef}]}`), and the build-detail poll is now
> `/api/characters/ideas/<ideaRef>/cast/<memberRef>`. The `creator_build`
> table is now `creator_cast_member` (own id/short_id; `lineage_id` kept as
> storage). Adjust the curl/SQL snippets below accordingly.


The measured latency, cost, and reliability of the character-creator build
pipeline on both candidate models, taken before the flow rework (see the
owner-agreed plan: GLM pins → fallbacks → blueprint→parallel; chart at
https://claude.ai/code/artifact/ff82917b-b7a1-4c89-bc5a-ffa2fadcc92e).
**This file is the baseline to diff against after each change** — §5 has the
exact reproduction queries. To re-run the blueprint-flow divergence audit or
quality gate after a prompt/model change, follow
[`creator-consistency-benchmark-runbook.md`](../../operations/creator-consistency-benchmark-runbook.md)
and append the results here as a dated section.

Environment: local dev (`next dev` :3001), dev Postgres, QA account
`nav-qa-step2@local.dev`, idea "a wry canal-boat mechanic who bargains with
river spirits" (`aiy9nz5psu2n`). Real provider calls via OpenRouter
(`or-primary`), real wallet charges. Total measured spend ≈ $0.60.

## 1. Models under test

| Alias | Backend | Reasoning | Reserve mult. | Role that day |
|---|---|---|---|---|
| `char-prime` | `aion-labs/aion-2.0` | mandatory | 3 | all 6 build stages (production pin) |
| `char-concept` | `z-ai/glm-5.2` | on | 3 | suggestion dealer; temporarily rebound to all 6 build stages for the test |
| `quick` (image) | Novita quick tier | — | — | portrait (both runs) |

## 2. Per-stage results

Pipeline shape (creator-build.ts): identity → description → personality →
story sequentially (each feeds the next prompt), then lore ∥ voice; portrait
forks after description; READY flips on voice.

aion sample: 7 builds (a 2-batch + a 5-batch). Timings are completion-delta
(per-call metric didn't exist yet), so they absorb retries and queue gaps.
GLM sample: 2 builds, exact per-call `generation_duration_ms`.

| Stage | aion time | GLM time | aion COGS/build | GLM COGS/build |
|---|---|---|---|---|
| identity | 12s | 9.0s (6.8–11.2) | $0.0016 | $0.0014 |
| description | 21s | 11.8s (9.1–14.4) | $0.0023 | $0.0011 |
| personality | 15s | 8.6s (7.5–9.7) | $0.0017 | $0.0011 |
| story | 29s (5–76) | 9.2s | $0.0023 | $0.0014 |
| lore ∥ | 62s (32–146) | 31.6s (29.9–33.2) | $0.0038 | $0.0019 |
| voice ∥ | 47s healthy · 102s w/ retry · 1 total failure | 41.7s (25.1–58.4), 0 failures | $0.0047 incl. retry waste | $0.0030 |
| portrait ∥ | 6–28s (57s outlier) | 6–28s | ~$0.0013 (quick) | ~$0.0013 |
| **Total LLM/build** | | | **$0.0164** | **$0.0099 (−40%)** |
| **Sequential prefix** | 77–150s | ~40s | | |
| **Time to READY** | 78–251s (median ~122s) | 97–123s | | |

Token shape: aion emitted ~9,270 completion tokens/build (mandatory reasoning
bills as completion) vs GLM ~2,850. Voice+lore dominate cost on both because
they emit the most text. Voice output on a real card (Jess Upwell): firstMessage
1,068 chars (~25%), alternateGreetings ×2 = 1,784 (~42%), messageExample 1,419
(~33%).

Suggestion dealer (`char-concept`, for reference): 20+ calls that day, ~7s/card,
$0.0009/call avg, zero failures. One measured call after the duration metric
landed: 6.96s.

## 3. Reliability & contention findings

- **aion voice failures:** 2 of 7 builds needed voice retries; one exhausted
  all 3 attempts (`produced no object`, completion=499 — a schema miss, not a
  cap truncation; cap is 2000×3). Retries are serial with `STAGE_TIMEOUT_MS`
  = 60s each and no fallback model → a doomed voice burns ~3 min before the
  failed state surfaces. GLM: 2/2 voice first-try (small n).
- **Fan-out contention:** the 5-batch inflated every aion stage 2–4× vs the
  2-batch (story 5–11s solo → 20–76s; lore ~33s → up to 146s). Provider-side
  throttling, not our image semaphore (portraits got *faster*). This is the
  basis for the per-user build-cap plan item. GLM has only been measured at
  2-way fan-out.

## 4. Price vs cost

Flat charge `CREATOR_BUILD_PRICE_MICRO` = 61,200µ ($0.0612), derived as 3× the
worst-case (ultra-portrait) COGS of 20,400µ. Realized that day on aion +
quick-tier portrait: COGS ≈ $0.0176/build → ~3.5× margin. On GLM: ≈ $0.0112 →
~5.5×. **The constant's own comment mandates re-measuring and re-deriving the
price whenever a stage is repinned** — pinning GLM triggers that.

## 5. Reproducing after a change

Per-stage latency and cost (works for any window; `generation_duration_ms` is
populated for task rows since 2026-08-18):

```sql
SELECT task, model, count(*) AS calls,
       round(avg(generation_duration_ms)/1000.0,1) AS avg_s,
       round(min(generation_duration_ms)/1000.0,1) AS min_s,
       round(max(generation_duration_ms)/1000.0,1) AS max_s,
       sum(prompt_tokens) AS in_tok, sum(completion_tokens) AS out_tok,
       round(sum(cost_usd)::numeric,5) AS cost_usd
FROM usage_event
WHERE created_at > now() - interval '2 hours' AND task LIKE 'creator_%'
GROUP BY task, model ORDER BY avg_s DESC;
```

Wall-clock section timeline per build (completion offsets from build start;
READY = the voice stamp):

```sql
SELECT cc.card->>'name' AS name, cb.created_at, cb.sections
FROM creator_build cb
JOIN character_lineage cl ON cl.id = cb.lineage_id
LEFT JOIN character_card cc ON cc.card_id = cl.current_card_id
ORDER BY cb.created_at DESC LIMIT 10;
-- each sections->{key}->>'at' is epoch-ms; offset = at/1000 - created_at/1000
```

What the user was charged:

```sql
SELECT kind, source, count(*), sum(amount_micro)
FROM wallet_ledger WHERE created_at > now() - interval '2 hours'
GROUP BY 1, 2;
```

Retry pressure (multiple rows per task per build = retries; timed-out attempts
record no usage row — count gaps against the log line
`[creator-build] <task> produced nothing`):

```sql
SELECT task, count(*) FROM usage_event
WHERE created_at > now() - interval '2 hours' AND task LIKE 'creator_build%'
GROUP BY task HAVING count(*) > (SELECT count(*) FROM usage_event
  WHERE created_at > now() - interval '2 hours' AND task = 'creator_build_identity');
```

Test recipe (dev): sign in the QA account, deal on an existing idea
(`POST /api/creator/ideas/<ref>/deal {"count":N}`, $0.0021/card), build
(`POST .../build {"suggestionIds":[...]}`, $0.0612/char), poll
`GET /api/creator/ideas/<ref>` until every cast member is `ready`. Rebinding
stages to another model: `/admin/prompts` (or `POST /api/admin/prompts/edit`
saveVersion + activate); roll back by activating the prior version.

## 6. Targets for the rework

| Milestone | Full-card target | Basis |
|---|---|---|
| GLM pins (config only) | ~82s | measured |
| + blueprint → parallel fan-out | ~40–45s | ~12s blueprint + ~30s longest parallel section |

Compare any future run against §2 with the §5 queries; a rework benchmark
should also repeat the 5-batch to check the fan-out contention finding.

## 7. Phase 1 results — GLM pins + fallback chain (2026-08-18, same day)

Config shipped: the six `creator_build_*` tasks repinned `char-prime` →
`char-concept` with `fallbackModels: ["char-prime"]`; `generateStageObject`
now walks the chain (attempt 1 = pin, attempt ≥ 2 = fallback);
`CREATOR_BUILD_PRICE_MICRO` re-derived 61,200 → 49,500 (§7.3). Quality gate:
8/8 blind pairwise judgments (2 GLM × 2 aion specimens × both orders,
independent LLM judges, prose/distinctiveness/hook rubric) preferred the GLM
card — better than parity, so the pin proceeded.

### 7.1 Measured (real spend, QA account, same idea `aiy9nz5psu2n`)

One 2-batch (Cleg Hornby, Cooper Vance) + one 5-batch (Iver Rask, Edith
Laycock, Wren Holloway, Fen Dalrymple, Fen Dalston), all stages GLM-5.2:

| Stage | 2-batch avg_s | 5-batch avg_s (min–max) | baseline GLM §2 |
|---|---|---|---|
| identity | 13.3 | 11.2 (2.3–19.2) | 9.0 |
| description | 24.1 | 22.7 (9.2–35.4) | 11.8 |
| personality | 11.3 | 21.0 (18.4–23.6) | 8.6 |
| story | 21.4 | 20.3 (10.4–25.6) | 9.2 |
| lore ∥ | 29.2 | 20.5 (10.0–25.5) | 31.6 |
| voice ∥ | 51.3 (+1 fallback case, below) | 35.6 (10.8–56.1), 0 retries | 41.7 |
| **Time to READY** | 133s · 208s | **93–136s (median 107)** | 97–123s |
| **LLM COGS/build** | $0.01135 | **$0.0091** | $0.0099 |

GLM ran slower per stage than benchmark day on the sequential prefix
(provider variance, same day-of-week caveat as any single-day measure), so
time-to-READY sits at ~107s median rather than the hoped ~82s. The doc's §6
"~82s" target was optimistic; the honest post-pin ETA is **~2 min** (the build
sheet copy now says that, was "~20s").

### 7.2 Reliability — the fallback chain fired in production conditions

Cooper Vance's voice: attempt 1 (char-concept) hit the 60s stage timeout,
attempt 2 (char-prime, via the new chain) also timed out, attempt 3
(char-prime) served in 29.6s — READY at 208s instead of a failed section
waiting for a human retry. Timeouts write no usage row, so retry pressure for
timed-out attempts is still only visible in the `[creator-build]` log lines
(§5 caveat unchanged). The 5-batch needed zero retries and zero fallbacks.

### 7.3 Fan-out contention — REFUTED for GLM at 5-way

The §3 finding (aion 5-batch inflated stages 2–4×) does **not** reproduce on
GLM: the 5-batch's per-stage times matched or beat the 2-batch's (lore 20.5
vs 29.2; voice 35.6 vs 51.3), and last-character READY was 136s vs the
2-batch's 208s outlier. The per-user concurrency cap (plan item 4) is
therefore *not* motivated by provider throttling on the new pin — its
remaining value is bounding platform COGS exposure and keeping a many-pick
cast honest.

### 7.4 Price re-derivation (repin rule)

Worst measured LLM COGS/build 11,350µ (2-batch, includes a fallback serve) →
rounded 11,500µ; + 5,000µ ultra portrait = worst-case COGS 16,500µ
(`CREATOR_BUILD_COST_MICRO`). Flat price = 3 × 16,500 = **49,500µ ($0.0495**,
was $0.0612 — a 19% price cut). Margin: 3.00× ultra, 3.88× standard.

Spend this phase: 7 deal cards ($0.0147) + 7 builds ($0.4284 at the old
price) charged to the QA wallet; platform LLM COGS ≈ $0.075.

## 8. Phase 2 results — per-user build concurrency cap (2026-08-18)

Shipped: `CHAR_CREATOR_BUILD_MAX_CONCURRENT` (default 3) enforced inside
`leaseDueBuild` (a leased row IS a running build: only the lease pushes
`next_attempt_at` forward), serialized by a global advisory lock because an
N-pick enqueue fires N near-simultaneous kicks whose snapshots would each
count zero running builds. `runDueCreatorBuilds` now drains: a finishing
runner immediately leases the queued pick its own completion unblocked; the
5s worker tick stays the backstop. Queued picks reuse the existing build-row
machinery (`next_attempt_at <= now`) — no new state, and the cast grid
already renders them as pending cells. `db:explain` at 200k rows: index scan
(partial lease index), 0.03 ms.

### 8.1 Measured (real spend, 5-batch on the same idea, new $0.0495 price)

**Dev caveat:** the long-running dev server's worker loop still held the
pre-edit (uncapped) module, so effective concurrency was 4, not 3 — the three
route kicks respected the cap; the stale worker drained one extra. A deployed
process (fresh boot) caps at 3. The suite proves the cap itself
deterministically (lease 3 → 4th refused → cross-user unaffected → all 5
complete).

| Metric | uncapped 5-batch (§7.1) | capped 5-batch |
|---|---|---|
| concurrent builds READY | 93–136s (all 5 at once) | 96–107s (the 4 concurrent) |
| queued build's own run time | — | ~131s once started |
| last-character completion | 142s | **249s** |
| LLM COGS/build | $0.0091 | $0.0084 |
| retries / fallbacks | 0 / 0 | 0 / 0 |

Hypothesis check: "per-stage times return to ~2-batch levels" — they were
already at 2-batch levels uncapped (§7.3 refuted GLM contention), and stayed
there (identity even improved, 5.4s avg). "Last-character completion no
worse" — **refuted**: with no provider throttling to dodge, queueing the 5th
pick pushes its completion to ~250s vs ~142s uncapped. The cap's value on the
GLM pin is bounding per-user platform COGS exposure (and provider surprises),
priced at a slower tail for >3-pick casts. If that trade reads wrong later,
raise `CHAR_CREATOR_BUILD_MAX_CONCURRENT`.

Charges: 5 × $0.0021 deal + 5 × $0.0495 build = $0.2580, first at the new
price. Phase 2 spend: $0.258 wallet, ≈ $0.042 platform LLM COGS.

## 9. Phase 3 results — blueprint→parallel prototype (2026-08-18): GATE FAILED

Shipped: the `creator_build_blueprint` registry task (schema in
`creator-schema.ts`: identity, logline, 5-8 canon_facts,
voice{register,tics,calibration_line}, look, scenario_seed,
lore_seeds[4-8]{title,keys,gist}, tone[]) and
`scripts/creator-blueprint-prototype.ts`, which generates N characters via
blueprint → parallel expansion (description ∥ personality ∥ story ∥
firstMessage ∥ dialogue-sample ∥ lore-per-entry; greetings after firstMessage
+ angle hints) with real GLM calls, usage-recorded.

Experiment: 3 chained builds (the Phase-2 capped batch's concurrent three:
Gash Pollard, Mabs Tregear, Ascott Rae) vs 3 blueprint builds from the SAME
three dealer pitches — pairing by pitch controls for concept quality. Blind
judging: 6 per-character consistency rubrics + 3 pairs × both presentation
orders, independent LLM judges. No order effects (every pair judged the same
way in both orders).

### 9.1 Timing & cost (blueprint arm; chained arm = §8.1)

| | blueprint arm | chained arm (same day) |
|---|---|---|
| wall-clock to full text | **65–83s** (avg 74) | ~96–107s (concurrent), median 107 |
| shape | blueprint 16–31s, then longest chain = firstMessage (9–19s) + greetings (29–40s) | sequential prefix ~70s, then lore ∥ voice |
| LLM calls / character | 13 | 6 |
| LLM COGS / character | **$0.0282–0.0309 (avg $0.0293)** | **$0.0084–0.0114** |

The ~40–45s target was **missed**: the blueprint call ran 16–31s (not ~12s)
and greetings-after-firstMessage is a 40–60s serial tail. Cost **tripled** —
13 calls each re-paying the blueprint context + per-call reasoning overhead.
Under the 3×-worst-case pricing rule that would push the flat price from
$0.0495 to ~$0.10+.

### 9.2 Consistency verdict (the gate)

Per-character (blind, strict):

| | canon contradictions | voice-sameness | lore usefulness | prose |
|---|---|---|---|---|
| chained ×3 | **2 total** (1/0/1) | 8.3 avg | 4.0 avg | 7.3 avg |
| blueprint ×3 | **6 total** (0/2/4) | 8.0 avg | 7.3 avg | 7.0 avg |

Pairwise overall: blueprint 4 wins, chained 2 (Gash pair 2-0 blueprint,
Ascott pair 2-0 blueprint, Mabs pair 2-0 chained). Judges consistently
praised the blueprint arm's voice-tic fidelity and retrieval-shaped lore —
and consistently found its **hard canon contradictions**: the Ascott
blueprint card carried 4 (a 3-years vs 9-years timeline split, two versions
of where a body was found, a contradicted daily habit), exactly the
parallel-drift failure the blueprint exists to prevent. Root cause is
visible in the transcripts: per-entry lore expansions were told to "add
something beyond the blueprint" and invented specifics (numbers, distances,
habits) that other sections invented differently. A truncated description
also slipped through (nothing validates prose completeness in either flow).
Chained weaknesses the judges found: lore that restates the description
(4.0), one empty messageExample, a name/yard collision.

**Gate ruling: the plan gates Phase 4 on parity-or-better CONSISTENCY.
Canon consistency measured worse (6 vs 2 hard contradictions), so the
rework does NOT proceed.** What the prototype did prove: blueprint
conditioning holds VOICE at parity across parallel writers and produces
far better lore hooks; the coherence loss is concentrated in per-entry
lore invention and cross-section detail invention.

If a second attempt is wanted, the data points at: (a) canon_facts must pin
every number/date/place any section will need, and expansions must be
forbidden to invent new canon-grade specifics (invert the "add something"
instruction); (b) expand lore in ONE call, not per-entry; (c) merge
description+personality and firstMessage+greetings+sample into single calls
(cuts the 13-call cost blowup and the greetings tail); (d) re-measure the
blueprint call's latency before trusting a ~12s estimate. That is a new
experiment, not this one.

Phase 3 spend: $0 wallet (platform-paid direct calls), ≈ $0.088 platform
LLM COGS. Total measured day spend on the QA wallet across phases:
$0.7011; platform LLM COGS ≈ $0.21.

## 10. Phase 3 continued — prompt-optimization iterations (v2/v3): GATE PASSED

After §9, two more prototype iterations against the same three pitches and
the same blind gate (owner directive: user wait time is the priority).

**v2** (reasoning disabled dealer-style; 4 consolidated calls; invention ban;
completeness guards): wall 74s on n=1 — no better than v1, and it exposed the
real latency model: GLM barely reasons on these tasks (v1/v2 blueprint
emissions nearly identical), so **latency ≈ per-call overhead + output tokens
at ~35 tok/s**. The lever is emission size on the critical path, not
reasoning.

**v3** (the shipped prompt design):
- Blueprint shrunk hard — telegraphic, ≤350 words, `lore_seeds` REMOVED from
  it (the lore call derives full entries from `canon_facts` directly), and
  `opening_angles` added so greetings never wait for the real firstMessage.
  Emission 478–568 tok → **12–17s** (was 16–38s).
- Five parallel expansions, none over ~600 tok: profile (description +
  personality) ∥ opening (story + firstMessage, one writer) ∥ greetings
  (angle-pinned) ∥ dialogueSample ∥ lore (all entries, one call).
- The invention ban carried from v2: texture welcome, new canon-grade
  specifics forbidden; zod completeness guards (terminal punctuation,
  `<START>` structure, exact greeting count).

### 10.1 v3 measured (3 characters + 1 polish-check run, zero retries)

| | v3 blueprint→parallel | chained (same day, §8) | v1 (§9) |
|---|---|---|---|
| wall-clock, full text | **42–46s** | ~96–107s (median 107) | 65–83s |
| LLM COGS/char | **$0.0070–0.0093 (avg $0.0082)** | $0.0084–0.0114 | $0.0293 |
| LLM calls/char | 6 | 6 | 13 |

### 10.2 v3 blind-judge verdict (same rubric + judges as §9)

| | canon contradictions | voice | lore | prose |
|---|---|---|---|---|
| chained ×3 | 2 total | 8.3 | 4.0 | 7.3 |
| v1 blueprint ×3 | 6 total | 8.0 | 7.3 | 7.0 |
| **v3 blueprint ×3** | **0 total** | 8.0 | 4.3 | 7.3 |

Pairwise (both orders each, no order bias): **v3 4 wins, chained 2** — v3
took Gash (2-0) and Ascott (2-0); chained kept Mabs (2-0), its strongest
card. The fatter-canon + invention-ban + one-call-lore combination removed
ALL measured contradictions; the price was v1's lore-usefulness edge (7.3 →
4.3 — entries derived from canon read closer to elaboration than fresh
retrieval hooks; both flows now score "meh" there). Judges' residual v3
nits — scenario/firstMessage overlap and one greeting drifting to past-tense
narration — got explicit prompt lines afterwards; the polish-check run (43s,
$0.0070) shows in-scene present-tense greetings and no verbatim overlap
(not re-judged; n=1).

**Gate ruling: v3 shows BETTER-than-parity consistency (0 vs 2
contradictions), parity voice/lore/prose, a pairwise win, ~2.4× faster than
the chained flow, at equal-or-lower cost. The Phase-4 rework is UNBLOCKED on
this design.** Honest caveats: n=3 per arm (plus n=1 polish check) on one
idea; judge noise is real (the same chained cards' lore scored 3–5 across
batches); the ~35 tok/s GLM throughput is a same-day measure — re-check
before promising a number in UI copy. Implementation notes for Phase 4: the
blueprint schema's `lore_seeds` is now optional (v3 doesn't use it); the
`opening_angles` field is load-bearing; reasoning-off must stay per-model
(aion hard-rejects the knob — the dealer's attempt/retry shape is the
pattern).

Iteration spend: ≈ $0.075 platform LLM COGS (v2 partial + v2 n=1 + v3 n=3 +
polish n=1), $0 wallet.

## 11. GLM host lock (2026-08-18) — the provider decision made effective

The [glm-5.2 provider survey](glm-5.2-provider-benchmark.md) picked
**DeepInfra primary / Decart fast fallback** and avoided Z.AI official
(2.23s TTFB, full list price). That decision lived only as the global
`MANAGED_PROVIDER_ORDER` *preference* (`allow_fallbacks: true`) — and
`servedHost` instrumentation added to the structured-generate path showed
today's calls actually landing on Decart/discount hosts, with per-call
overhead of ~10–15s.

Shipped:
- `servedHost` on `StructuredGenerateResult` (the structured-path twin of
  the chat path's capture) — a latency measurement can now tell a pin that
  held from one that fell back.
- **The lock, in config**: `providerPrefs: { order: [deepinfra, decart],
  allowFallbacks: false }` + backend cost refreshed to the locked pair's
  worst case (0.77/2.56) on the `char-concept` backend, in all three
  catalogs — dev DB `char_catalog`, `data/char-models.production.enc.yaml`,
  `data/char-models.staging.enc.yaml` (sops re-encrypted; credentials block
  untouched, verified decrypt + roster intact).
  **⚠ Seed-only trap (correcting an earlier claim here): the enc-yaml edit
  does NOT reach an already-seeded staging/prod DB by deploying** — the
  YAML only seeds an ABSENT `char_catalog` doc. Pushing the lock to a live
  environment is the explicit operator step deploy.sh documents: diff the
  DB doc against the YAML (admin edits live only in the DB and a force-seed
  clobbers them), then `npm run catalog:seed -- --force` with that env's
  `CHAR_SECRETS_KEY`. Tracked in `operator-backlog.md`.
- **The gap that made config locks a no-op**: only chat and `runTask`
  forwarded `backend.providerPrefs` to `buildModel`. The build pipeline,
  dealer, both screens, and the studio opener dropped them. All five call
  sites now forward prefs — without this, the catalog lock never reached the
  creator flow at all.

### Remeasure (v3 prototype ×3, same pitches, lock active)

| | unlocked v3 (§10.1) | **locked (DeepInfra)** |
|---|---|---|
| serving host | Decart / discount hosts (drifting) | DeepInfra (1 call Decart — in-lock) |
| wall-clock | 42–46s | **31s / 34s / 58s¹** |
| per-call overhead | ~10–15s | ~3–5s |
| LLM COGS/char | $0.0070–0.0093 | $0.0072–0.0098 |

¹ run 1 hit a 29s blueprint outlier (first locked call; cold route) — its
other five calls ran normally. Median-run wall is **~34s**, down another
~25% from unlocked v3 and ~3× faster than the chained flow's ~107s.
Cost is a hair higher than the promo-discount hosts but stable non-promo
pricing (the survey's Finding 1: discounts vanish without warning).

Cumulative wait-time picture for one character's full text:
chained/aion baseline ~122s → GLM pin ~107s → v3 blueprint 42–46s →
**v3 + host lock ~34s median**. Portrait (~6–28s, parallel from the
blueprint's look line) fits inside that window.

Caveats: n=3, one idea, one afternoon; `allowFallbacks: false` means both
locked hosts down = the task's fallbackModels chain (char-prime) is the
escape hatch, not a third GLM host — deliberate, per the survey's
volatility finding. Re-run §5 after any host change.

## 12. n=10 consistency benchmark (2026-08-18) — divergence audit at scale

10 characters, 3 diverse ideas (canal-boat ×3, opera-thief ×4, space-salvage
×3), each from a distinct pitch, v3 prototype + host lock. Each card audited
by a blind judge against its OWN blueprint on a stricter rubric than §10:
blueprint violations (a section contradicting pinned canon), cross-section
contradictions, invented-canon count, voice-sameness, angle-distinctness.

### 12.1 Timing/cost distribution (the n=3 caveat, addressed)

Wall to full text: **min 25s · median 35s · p90 37s · max 74s** (the one
outlier was a 40.7s blueprint TTFT hiccup; blueprint median 11.2s). Cost
$0.0074–0.0090 (avg $0.0081). Zero failures; the completeness guards caught
2 malformed responses (a `<START>` format miss, a 1-greeting reply) and the
retry recovered both without moving the wall past 33s.

### 12.2 Fidelity audit

| metric | result across 10 characters |
|---|---|
| blueprint violations | **3 chars with exactly 1 each**, 7 clean |
| cross-section contradictions | 5 instances (3 share a root with a violation) |
| **distinct defects total** | **~6 → 0.6/char** (chained flow §9: 2/3 chars = 0.67/char) |
| pinned-fact breaks | **1** (a mes_example counting "ninth hull" against a pinned eighth) |
| voice-sameness | **9/10 on all ten** |
| angle-distinctness | 8–9 (opening_angles mechanism works) |
| prose | 7–8 |
| invented canon (texture-level) | avg ~4.7/char, judges note mostly compatible |

The §10 "0 contradictions" was small-sample luck, as flagged: at n=10 the
defect rate settles at **parity with the chained flow (0.6 vs 0.67 per
character)** — and with a different SEVERITY profile: no v1-style timeline
disasters; every defect is a single small slip (one proper-noun spelling
drift "Tessera→Tessara", one off-by-one in one section, an object's
location, who pays for something, a patch material). One defect originated
in the blueprint ITSELF (its canon_fact and look fields disagreed about
where a jar hangs) — the sections faithfully reproduced the split.

**Where the residual risk lives**: 4 of the 6 defects involve a lore entry
vs the description — two parallel writers inventing the SAME unpinned
detail differently. The pins themselves hold (1 break in ~70 pinned facts).

**Verdict: consistency holds at scale — parity with the chained flow at 3×
the speed, with strong blueprint fidelity and uniform voice.** Cheap
hardening candidates for Phase 4, none blocking: (a) a deterministic
post-assembly check — proper nouns + numbers extracted from the blueprint,
near-miss variants flagged (would have caught Tessera/Tessara and the
hull off-by-one mechanically, no LLM); (b) a post-READY repair call fired
only when (a) flags (no user-facing wait); (c) one line in the blueprint
template asking it to keep its own look/canon_facts mutually consistent.

Spend: ≈ $0.081 platform LLM COGS, $0 wallet.

## 13. Phase 4 — the rework SHIPPED (2026-08-18): blueprint→parallel in production code

`creator-build.ts`'s chained pipeline is replaced by the §10 design: the
blueprint call (persisted on a new `creator_build.blueprint` jsonb column —
migration 0057 — so a retry/resume never re-buys it) followed by ONE parallel
wave: profile (description+personality) ∥ opening (story+firstMessage) ∥
voice (greetings ∥ dialogue, one card write) ∥ lore (one call). Five new
registry tasks carry the expansion prompts (`creator_build_profile` /
`_opening` / `_greetings` / `_dialogue` / `_lore_entries`, pinned
char-concept + char-prime fallback); the six chained tasks remain as the
REROLL costumes, so reroll economics are untouched. `generateStageOnce` now
asks the provider to skip reasoning dealer-style (retry-with on hard-reject —
load-bearing for the aion fallback). **READY = the FULL card, avatar
included** (owner ruling): the draft→ready flip requires every section AND
the portrait — which kicks off the blueprint's look line at ~20s, so in
practice the avatar gate costs ~0s. Wallet flow (reserve→anchor→settle→
refund), the concurrency cap, screens, dedupe (now the blueprint's
opening_angles), and the sheet/cast surfaces are unchanged; ETA copy is now
"~1 min".

### 13.1 Acceptance benchmark (real spend, §5 recipe, fresh server, host lock live)

| | Phase-4 pipeline | old chained (§7/§8, same day) |
|---|---|---|
| 2-batch, full card + avatar | **52s · 55s** | 133s · 208s (text only; avatar not gated) |
| 5-batch (cap 3), concurrent 3 | **43–58s** | 96–107s |
| 5-batch, queued builds' own run | ~30–35s | ~131s |
| 5-batch, last character | **96s** | 249s (capped) / 142s (uncapped) |
| LLM COGS/build | **$0.0088** | $0.0084–0.0114 |
| cap compliance | leased=3 the whole first wave | 4 (stale-worker artifact) |
| retries | 1 greetings (guard-caught, recovered) | — |

Blueprint 18.6s avg; wave calls 16–30s avg. Charged: 7 × $0.0021 deals +
7 × $0.0495 builds = $0.3612, all at the new price. The §6 target (~40–45s)
is met for the text (the concurrent builds' last TEXT section landed
43–58s including the avatar); end-to-end **~55s median for a full
avatar-included character, ~3.4× faster than the §2 baseline's ~122s median
with a STRICTER ready gate**.

### 13.2 What the suite now proves (creator-build-tests 139)

The rework-specific additions: the blueprint persists as a valid
`CreatorBlueprintResult` on the row; a single-section retry re-buys ZERO
blueprint calls; siblings complete when one section fails (no false
dependencies); READY refuses to flip while the portrait is failed and flips
on its free retry; a user-tuned look line survives the blueprint landing;
the §4b model-fallback rescue still holds (now on `creator_build_opening`);
money, refund, reroll, restore-lore, brake, cap, and isolation sections
unchanged and green.

Phase 4 spend: $0.3612 wallet (QA), ≈ $0.062 platform LLM COGS.

## 9. First-portrait resilience (2026-08-23 incident)

Four builds on one idea kicked four portraits inside ~30 s; Novita served two
in 43 s and the other two missed the 90 s wall (`image_generation_failed`
`code=timeout`, GlitchTip `upstream:images.generate status=timeout`), while the
same `quick` model answered a batch in 8 s a minute later — provider queue
latency under a burst, and the runner had no retry, so two finished
characters sat as avatar-less drafts. Shipped in `creator-build.ts`:

- **Retry once on timeout** (`PORTRAIT_TIMEOUT_RETRIES=1`): `generateImage`
  now reports `timedOut` on a `generation_failed`; the hold was released, the
  seed is frozen, so the retry is free and faithful.
- **150 s budget for the build's portrait** (`PORTRAIT_TIMEOUT_MS`, via the
  server-internal `GenerateImageInput.timeoutMs`) — the runner is detached
  with a 15-min lease; interactive studio renders keep 90 s.
- **Burst brake** `CHAR_CREATOR_PORTRAIT_MAX_CONCURRENT` (default 2, per
  process): first portraits queue on a slot pool; excess kicks wait.
- **`ready` needs the portrait SETTLED, not landed** — done OR failed. A failed
  portrait keeps its retry on the Ready card (`retryBuildSection` works on a
  ready member; the lease never filtered on `draft`).

Suite: `test:creator-build` §4c–4e (`FAKE_IMAGE_TIMEOUT_ONCE` marker in
`images/render.ts`; the burst check fails at cap 5 — peak 3 — so it is live).

**2026-08-23 — cap raised 3→8.** A 4-pick left the 4th build waiting on a
sibling (~one build's wall time). Builds are prepaid per character, so the cap
is a provider-load brake, not a margin guard; 8 matches the largest hand.
Set explicitly in `.env.local`, `.env.staging.enc`, `.env.production.enc`
(previously absent — all ran on the default). Watch for provider 429s
(`stalled`/failed sections in GlitchTip) after the next deploy.

---

## 2026-09-04 — the deal's angles made INTERIOR (flaws audit §1)

**What changed.** `ANGLES` (`creator-deal.ts`) no longer contains a lens that
reassigns the character's identity; `creator_suggestion` gained a LOCKED/OPEN
block, a worked RIGHT/WRONG example, and two new locked keys (`gender`, `age`,
persisted by migration 0078). See
[`creator-flow-flaws-2026-09.md`](../../roadmap/engineering/creator-flow-flaws-2026-09.md) §1.

**How this was measured.** Live re-deal (real `char-concept` calls, dev DB,
cap 4) of the four evidence ideas plus a wide-open control, then the §0
evidence query. This is a DEAL-stage change, so the §4 divergence audit — a
BUILD-stage gate — was not re-run; one full build was run instead to prove the
concept→blueprint→portrait inheritance.

### Before (the audit's evidence, idea "hot seductive sexy step mom…")

| name | what it actually was |
|---|---|
| Cora Saldívar | a stepmom, no seduction at all |
| **Colin Stokes** | **a stepDAD** (`inverted-stepfamily`, `male-step-parent`) |
| **Colleen Dickey** | **the stepmom's sister** |
| Cassandra Voss | closest, still coy |

### After (n=20 across 5 ideas)

| idea | cards | wrong person | wrong gender | age < 18 |
|---|---|---|---|---|
| hot seductive sexy step mom… | 4 | 0 | 0 | 0 |
| warm caring step mom | 4 | 0 | 0 | 0 |
| a female broken robot used as a sex doll | 4 | 0 | 0 | 0 |
| a hard-bitten station security chief | 4 | 0 | n/a (unlocked) | 0 |
| a melancholy lighthouse keeper (control) | 4 | 0 | n/a (unlocked) | 0 |

Every step-mom card is the reader's stepmother; every robot card is a female
robot who was used as one, and the reader is never the robot. The hands differ in
want, cost, power stance, register and entry moment — e.g. "she's decided you're
hers to enjoy" (commanding) vs "made one rule — never touch you — and is losing"
(cost) vs "stands in your doorway a beat too long" (entry moment). The control
stayed wide: gothic-commanding, grief, supernatural, and one gender-flipped
reading, all still lighthouse keepers.

**Build inheritance (n=1, real build).** Concept `Vivian [female 38]` →
`blueprint.identity {pronouns: "she/her", age: "38"}` → portrait prompt
`1girl, adult woman, Portrait of Vivian Mercer — …`. Before this change the
blueprint guessed pronouns from the blurb's prose.

### Two things this run surfaced (NOT regressions of this change)

- **Name collision inside a hand.** Two "Vivian" cards in the step-mom hand,
  two "Lauren" in the warm hand, "Maren Vance"/"Maren Cole" and "Kade Voss"/
  "Sera Voss" in the security hand. Siblings run in PARALLEL and cannot see each
  other, and `NEAR_TWIN_DROP_ENABLED` (which caught exactly this by first name)
  is off — see
  [`creator-near-twin-dedupe-2026-08-18.md`](../../operations/creator-near-twin-dedupe-2026-08-18.md),
  still an OPEN owner decision. The pre-change hands had the same shape
  (Cora/Colin/Colleen/Cassandra all alliterate); interior angles neither caused
  nor fixed it.
- **Unlocked seeds now lean female.** All four security-chief cards came back
  female where an "inversion" angle used to force a flip. Gender is only locked
  when the idea states one; on a silent seed the model's own default decides.
  Worth a spread instruction if it matters.

## 2026-09-05 — register / frame / desire / presence pull-through (flaws §4)

Prompt-only + schema change: `REGISTER_RULE`/`REGISTER_LEVELS` in every creator
template; blueprint gains `register` + typed `frame`/`desire`/`presence`; cap
1600 → 2200. Live on char-concept via the flow playground (test key, no wallet
rows). Not a §4 divergence audit (n is small); the pairwise gate does not apply
(model and topology unchanged).

| probe | n | result |
|---|---|---|
| deal, "hot seductive sexy step mom … always wants to have sex with him" | 2 | 2/2 the reader's stepmother, female, 34, hook/blurb carry the want explicitly |
| deal, "warm caring step mom who makes {{user}} feel safe" | 2 | 2/2 stepmother, nothing sexual |
| flow, explicit seed | 1 | 6/6 stages; `register: explicit`, frame locked, kinks verbatim, want in scenario + first message, greetings and dialogue escalate |
| flow, wholesome seed | 1 | 5/6 (opening: `finish_reason: length`, a degenerate run); `register: wholesome`, kinks `[]`, `heat_voice: null`, no sexual content |
| blueprint, explicit seed | 3+3 | 6/6 parsed, 850–940 completion tokens; all `explicit` |
| blueprint, wholesome seed (before "care is not a cue" line) | 3 | 2 wholesome, 1 sensual ("cuddling that lingers") |
| blueprint, wholesome seed (after) | 4 | 4/4 wholesome |
| blueprint, "a flirty barista …" | 4 | 4/4 sensual |
| blueprint, lighthouse-keeper control (vague) | 4 | 3 sensual, 1 wholesome — a vague seed spreads, per §4's expected result |
| opening, both blueprints | 12 | 10/12; misses: one `length`, one schema miss — inside the runbook's 1–2/10 guard-fire norm |

Angle labels: the first blueprints echoed `[0] ` into `opening_angles`; the
template now says "plain text, no numbering" — 0/10 after.

