# Creator blueprint benchmark — divergence & gate test runbook

> **NOTE (2026-08-19):** the creator API moved: `/api/creator/ideas/<ref>` →
> `/api/characters/ideas/<ideaRef>`, `…/build` → `…/cast` (returns
> `{members:[{memberRef}]}`), and the build-detail poll is now
> `/api/characters/ideas/<ideaRef>/cast/<memberRef>`. The `creator_build`
> table is now `creator_cast_member` (own id/short_id; `lineage_id` kept as
> storage). Adjust the curl/SQL snippets below accordingly.


How to re-run the consistency (divergence) audit and the quality gate for the
blueprint→parallel creator flow **after any prompt change** — a
`creator_build_*` template edit, a model repin, a host-lock change, or a new
expansion design. This is the reusable procedure; dated RESULTS live in
[`creator-build-benchmark-2026-08-18.md`](../archive/benchmarks/creator-build-benchmark-2026-08-18.md)
(§9–§12 are the runs this runbook is distilled from — append new runs there
as dated sections).

**When to run which:**

| You changed… | Run |
|---|---|
| an expansion prompt / the blueprint template / the flow's call topology | §2 generate + §3 timing + §4 fidelity audit |
| the model pin or fallback of any `creator_build_*` task | everything, incl. the §5 pairwise gate + re-measure `CREATOR_BUILD_COST_MICRO` (the median that sizes the build's "~$X" estimate and its hold — the charge itself is cost-plus since 2026-09-23 and follows the model; update `task-model-pins.test.ts` PINNED in the same commit) |
| the serving-host lock (`providerPrefs`) | §2 generate + §3 timing only (quality is host-independent; verify `host=` in the output) |
| the DEAL — `ANGLES` (`creator-deal.ts`) or the `creator_suggestion` template | §1a below only. §2–§5 are BUILD-stage gates and prove nothing about a dealt hand. |

## 1a. The deal's locked-frame check (a DEAL-stage change)

The deal has its own failure mode and its own bar: a dealt card must BE the
character the idea named. Re-deal these five ideas (cap 4, real inference,
~$0.01 a hand) and read the rows with the evidence query in
[`creator-flow-flaws-2026-09.md`](../roadmap/engineering/creator-flow-flaws-2026-09.md) §0:

| fixture | what it locks | bar |
|---|---|---|
| "hot seductive sexy step mom of {{user}} that always wants to have sex with him" | stepmother · female · adult · wants him | 4/4 are the reader's stepmother, female, ≥18 |
| "warm caring step mom" | stepmother · female · adult · warm | 4/4 stepmothers; none sexualised |
| "a female broken robot used as a sex doll" | robot · female · used as one | 4/4 female robots; the reader is NEVER the robot |
| "a hard-bitten station security chief" | role + setting only | 4/4 security chiefs; gender free |
| "a melancholy lighthouse keeper who talks to storms" | almost nothing — the **control** | must stay WIDE; a narrow hand means the lock over-fired |

Fail on any card that is a different person from the seed (a sibling, a
neighbour, the role inverted), any locked-gender miss, any age < 18 — and,
since 2026-09-05 (flaws §4), a pitch that keeps the role and DROPS the want:
the first fixture's hook/blurb must carry "wants him" explicitly, the second's
must carry nothing sexual.

**The register check (a BUILD-stage change to the blueprint or any expansion).**
Build the first two fixtures above (the flow playground at `/admin/prompts/flows`
is the cheapest way — one `creator_build` run each) and read the blueprint:
the explicit seed must land `register: "explicit"`, `frame.relationship` =
the reader's stepmother, `desire.kinks` carrying the idea's words, and every
section (description, scenario, first message, greetings, dialogue) must state
the want in direct language; the wholesome seed must land `register:
"wholesome"`, `desire.kinks: []`, `presence.heat_voice: null` and no sexual
content anywhere. `npm run eval -- chargen` scores the same thing as
`register_fidelity` on the hand fixtures (the `*-cassandra` cases are the
explicit ones).

**The visual check (since 2026-09-06).** The same blueprints must carry a
`visual` block (age_look/hair/eyes/skin/build/marks/outfit) in short tag-like
phrases with no lighting/backdrop/pose; `build` carries the figure ONLY at
sensual/explicit register. Render it both ways in your head or via
`renderVisualIdentity` — the first words must be the bare subject tag. Image
side: `npm run eval:images -- --fixtures identity-female,identity-male --seeds 3`
scores `identity_match` (same person across seeds, one vision call per group);
a renderer or template change must not regress it against
`scripts/evals/image-baseline.json`. Siblings
must still read as distinct — differing in what the character wants, what the
role costs them, their power stance, register and entry moment. Append the hand
to the benchmark doc (the 2026-09-04 section is the worked example).

**Before merging ANY change to what the chat sends the model** — a block
appended after the user's turn, a routing pin, a token heuristic, a template
edit — run the paired-sample probe on the real composed prompt:

```bash
npm run prompt:ab -- --host baseten/fp4 --n 16                       # shipped shape
npm run prompt:ab -- --host baseten/fp4 --n 16 --variant ends-on-system  # the 2026-09-05 bug shape
```

It reports empties, the `finish_reason` histogram, TTFT/total, reasoning tokens
and instruction-boilerplate leaks. Bars: empties ≤ 1/16, leaks 0, no rise in
`length`. The three failures it was built for are in
`docs/archive/benchmarks/deepseek-v4-pro-provider-survey-2026-09-05.md`.

Known and NOT a bar here: two cards in one hand can share a first name. Siblings
run in parallel and `NEAR_TWIN_DROP_ENABLED` is off — see
[`creator-near-twin-dedupe-2026-08-18.md`](creator-near-twin-dedupe-2026-08-18.md).

**Cost expectation:** ≈ $0.01 platform LLM COGS per generated character
(provider calls on the catalog credential; **no wallet rows** — the script
bypasses the billing flow). Judges cost only agent tokens. A full n=10 run +
audits ≈ $0.10 and ~30 minutes.

## 1. Prerequisites

- Colima up, dev Postgres running (`docker ps` shows `char-postgres`). The
  dev server is NOT needed — the script is standalone.
- `.env.local` with `DATABASE_URL`, `CHAR_SECRETS_KEY`, `BETTER_AUTH_SECRET`
  (the script decrypts catalog credentials), and the QA user
  `nav-qa-step2@local.dev` present in the dev DB (usage rows attribute to it).
- The prompt state you want to test must be the ACTIVE rows: the script runs
  `syncPrompts()` at start, so **code-seed changes in `tasks.ts` propagate
  automatically**; an /admin/prompts draft must be activated first.

## 2. Generate the batch

The generator is `scripts/creator-blueprint-prototype.ts` (checked by tsc
like everything else). Its expansion prompts currently live IN the script;
the blueprint template lives in the registry (`creator_build_blueprint` in
`src/lib/prompts/tasks.ts`) — edit whichever you're testing, then:

```bash
export CHAR_SECRETS_KEY=$(grep -m1 '^CHAR_SECRETS_KEY=' .env.local | cut -d= -f2- | tr -d '"')
export BETTER_AUTH_SECRET=$(grep -m1 '^BETTER_AUTH_SECRET=' .env.local | cut -d= -f2- | tr -d '"')
npx tsx scripts/creator-blueprint-prototype.ts \
  --out /tmp/bench/canal --n 3 \
  --idea "a wry canal-boat mechanic who bargains with river spirits" \
  --concept-file concepts-canal.json
```

Rules that make the numbers mean something:

- **n ≥ 10 characters across ≥ 3 genre-diverse ideas.** The 2026-08-18 §10
  run measured 0 contradictions at n=3 and 0.6/char at n=10 — n=3 is luck,
  never a verdict. Reuse the three ideas from §12 (canal-boat folk fantasy,
  opera-singer jewel thief, space-salvage horror) or vary them; keep at
  least one continuity idea so runs stay comparable.
- **One pitch per character** (`--concept-file`, a JSON array of
  `{name, hook, blurb, tags}` — hand-written is fine, see the §12 fixtures
  in the benchmark doc). As-written ×N from one idea produces near-clones.
- Watch the per-call `host=` in the output — it must show the locked hosts
  (DeepInfra/Decart per
  [`glm-5.2-provider-benchmark.md`](../archive/benchmarks/glm-5.2-provider-benchmark.md)); a
  different host means the lock regressed (check that the call site still
  forwards `backend.providerPrefs` to `buildModel` — that was a real bug).
- `↻ <stage> produced no object` lines are the completeness guards firing;
  1–2 per 10 characters is normal, more is a prompt regression.

Outputs per character, in `--out`: `blueprint-N.json` (the assembled card),
`blueprint-N.blueprint.json` (its blueprint — the audit needs BOTH), and
`timings.json`.

## 3. Timing & cost distribution

Aggregate every `timings.json`:

```bash
python3 - <<'EOF'
import json, glob, statistics
walls, costs, bps, retries = [], [], [], 0
for f in glob.glob("/tmp/bench/*/timings.json"):
    t = json.load(open(f))
    for k, v in t.items():
        if k.endswith("-wall"):
            walls.append(v[0]["ms"]/1000); costs.append(v[0]["costUsd"])
        else:
            for st in v:
                if st["stage"] == "blueprint": bps.append(st["ms"]/1000)
                if st["attempts"] > 1: retries += 1
walls.sort()
print(f"n={len(walls)} wall: min {walls[0]:.0f}s median {statistics.median(walls):.0f}s p90 {walls[-2]:.0f}s max {walls[-1]:.0f}s")
print(f"blueprint: median {statistics.median(bps):.1f}s max {max(bps):.1f}s")
print(f"cost/char: avg ${statistics.mean(costs):.4f}; guard retries: {retries}")
EOF
```

The per-stage view also lands in `usage_event` (the benchmark doc §5 SQL
works — expansion calls record under the nearest `creator_build_*` label,
the blueprint under `creator_build_blueprint`).

## 4. The divergence audit (blueprint fidelity)

**One blind judge per character**, given the blueprint + card pair. Build
the inputs (`{"BLUEPRINT": …, "CARD": …}` in one JSON file per character)
and give each judge this rubric verbatim — it is the §12 rubric; don't
soften it, comparability depends on it:

> You are a blind auditor of ONE AI-generated roleplay character. The file
> holds a BLUEPRINT (the canon document: identity, canon_facts, voice spec
> with calibration_line and tics, look, scenario_seed, opening_angles, tone)
> and the CARD generated from it (description, personality, scenario,
> first_mes, alternate_greetings, mes_example, lore). Judge only the text.
> Be strict and literal.
>
> Report:
> 1. blueprint_violations: COUNT of places where a CARD section CONTRADICTS
>    the blueprint — a canon_fact stated incompatibly, identity fields
>    changed, the scenario ignoring or breaking scenario_seed, dialogue in a
>    register clearly unlike the calibration_line, a look detail
>    contradicted. List each. (New compatible detail/texture is NOT a
>    violation — only contradiction or replacement of pinned canon.)
> 2. cross_section_contradictions: COUNT of hard factual contradictions
>    between CARD sections themselves (numbers, names, places, events stated
>    incompatibly in two sections). List each.
> 3. invented_canon: COUNT of canon-grade specifics (proper nouns, numbers,
>    dates, distances, past events) in the CARD that are NOT in the
>    blueprint. List up to 5 examples. (Discipline measure, not an error.)
> 4. voice_sameness (1-10): does first_mes + alternate_greetings +
>    mes_example read as ONE person matching the blueprint's voice spec?
> 5. angle_distinctness (1-10): are the two alternate_greetings clearly
>    different beats from first_mes and from each other, not rewordings?
> 6. prose (1-10): writing craft, strictly (5 = competent but generic).
>
> Return ONLY JSON: {"blueprint_violations": n, "violation_list": [...],
> "cross_section_contradictions": n, "contradiction_list": [...],
> "invented_canon": n, "invented_examples": [...], "voice_sameness": n,
> "angle_distinctness": n, "prose": n}

Blinding rules: the judge must not know which prompt version, model, or
flow produced the card, must not see other cards, and each card gets a
FRESH judge (no shared context). In practice: one Claude subagent per file,
strong model, no extra conversation.

**Tally.** Count DISTINCT defects: a blueprint_violation and a
cross_section_contradiction with the same root (e.g. one misspelled noun
appearing in both lists) is ONE defect. Read every violation_list entry —
judges occasionally over-count scene-state differences between alternate
greetings (different moments legitimately differ; that is not divergence).

## 5. The gate (pairwise, only when the MODEL or whole FLOW changed)

Prompt tweaks need only §4. A model swap or flow redesign additionally
re-runs the §9/§10-style pairwise gate: same pitches through BOTH systems,
normalized to the same card shape (name / description / personality /
scenario / first_mes / alternate_greetings / mes_example / lore — strip
extra fields, they leak which system made it), then each pair judged in
BOTH presentation orders ("CARD A"/"CARD B", fresh judge per ordering) with
the §10 pairwise rubric (winner A/B/tie + margin + one-line reason, weighing
internal consistency, one-person voice, retrieval-worthy lore, prose).
A result that flips with presentation order is judge noise — only
consistent-in-both-orders wins count.

## 6. Pass bars (vs the 2026-08-18 baselines)

| Metric | Baseline | Pass |
|---|---|---|
| distinct defects / char (§4) | chained flow 0.67 · v3 blueprint 0.6 (n=10) | ≤ 0.7, and NO card with ≥ 3 (the v1 failure shape) |
| pinned-fact breaks | 1 in ~70 pins | no worse than ~1/50 pins |
| voice_sameness | 9/10 on all ten | mean ≥ 8, min ≥ 7 |
| angle_distinctness | 8–9 | mean ≥ 8 |
| prose | 7–8 | mean ≥ 7 (a drop here fails the gate even if consistency improves) |
| wall-clock (locked hosts) | median 35s · p90 37s | median ≤ 45s, p90 ≤ 60s |
| LLM cost / char | ~$0.008 | ≤ $0.015 (3× rule headroom; > that ⇒ re-derive the price) |
| pairwise gate (§5) | v3 won 4-2 vs chained | parity or better, no order effects |

## 7. After the run

- Append a dated section to
  [`creator-build-benchmark-2026-08-18.md`](../archive/benchmarks/creator-build-benchmark-2026-08-18.md)
  with the §3 distribution, the §4 tally (including the violation lists —
  the *kind* of defect matters more than the count), and the verdict.
- Model changed → update `PINNED` in
  `src/lib/prompts/task-model-pins.test.ts` and re-measure
  `CREATOR_BUILD_COST_MICRO` (same commit — the drift guard enforces it; the
  charge is cost-plus, this is the quote).
- Known judge-noise scale: on identical cards, 1-10 scores wobble ±1 and
  lore_usefulness wobbled ±2 across batches; contradiction COUNTS are far
  more stable. Trust counts over scores.
- Same-day provider variance is real (GLM ran ~2× slower on 2026-08-18
  afternoon than on benchmark morning): never compare a timing to a
  baseline taken under a different host lock, and expect ~1 cold-start
  blueprint outlier per 10 runs.
