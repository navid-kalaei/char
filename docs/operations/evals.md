# Scored evals (audit §5 layers 2–3)

The paid, on-demand eval harness — the number a prompt, model-pin, or template
change must not regress. Layers 0/1 (zero-spend validators + drift guards) are
`scripts/evals/validators.ts` + `npm run test:evals`; this doc covers the
layer-2 text runner and the layer-3 image matrix.

## Running

```bash
npm run langfuse:up            # scores land in the local Langfuse (:3100)
npm run eval -- chargen        # or: memory | summariser
```

Flags: `--case <id>` (one fixture), `--n 3` (attempts per case),
`--model <catalogId>` (override the pin under test — REQUIRED for summariser
while `summaryModelId` is unset), `--judge char-deep` (judge pin),
`--dry-run` (fake seam + fake judge, zero spend), `--save-baseline`.

Money rules:

- Every call — model under test AND judge — runs on the dedicated
  `CHAR_PROMPT_TEST_API_KEY` (the playground credential). Registry tasks go
  through `runPlaygroundTest` (which also writes the activation-gate
  `llm_prompt_test_run` rows); memory/summariser use the `testApiKey` seam on
  `extractEntities` / `summariseSlice`. No production credential, no wallet rows.
- A spend meter aborts the run past $25 and warns at $10; typical full-flow
  runs are well under $1 (per-call costs ~$0.001).
- Side-writes (usage, test runs, analytics, traces) key on user id
  `eval-harness`.

## Flows and metrics

| flow | executes | mechanical | judged (char-deep, temp 0, structured) |
|---|---|---|---|
| `chargen` | the 4 dialogue-bearing `creator_build_*` tasks, ACTIVE prompt+pin | `contract_pass`, `validator_pass` (quote convention, placeholders) | `canon_consistency` (section vs blueprint), `voice_match` (vs calibration line) |
| `memory` | `extractEntities` on the extraction pin | `extraction_success`, `precision`/`recall` (name-normalized vs hand-labeled goldens), `forbidden_avoided`, `scene_score` | `desc_faithfulness` |
| `summariser` | `summariseSlice` on the summary pin / `--model` | `summary_success` | `coverage`, `faithfulness` (claim extraction) |

The judge is pinned per run and may never be the model under test (the runner
refuses). All scores are 0–1, higher is better.

## Fixtures

`scripts/evals/fixtures/<flow>/*.json`, zod-validated at load
(`scripts/evals/fixtures.ts`). All hand-written synthetic (decision 2026-08-28:
no real user content in git; `source` stays open for a future
`llm_task_run:<uuid>` seeding pass). Memory goldens carry `optional` (not
counted against recall) and `adjudicate` (awaiting a human ruling) flags.

Adding a case: drop a JSON file in the flow's directory —
`npm run test:eval-runner` fails on a malformed one.

## Langfuse layout

Per flow one dataset (`eval-chargen`, `eval-memory`, `eval-summariser`); each
eval run is a dataset run **keyed by what was under test** — chargen by the
active prompt versions (`profile:v2,dialogue:v1,…`), memory/summariser by
`sha256(prompt)[:12]@<model-pin>` — so two runs of the same key are repeats and
a new key is a new candidate. Every attempt is a trace (`eval_<flow>`, user
`eval-harness`) with NUMERIC scores attached and linked into the run.

## Baselines

`scripts/evals/baselines.json` (checked in). `--save-baseline` overwrites the
flow's entry — do it deliberately, after a run you accept. A later run without
the flag exits 1 when any metric drops more than 0.05 below baseline. The
"/admin/prompts activate requires eval ≥ baseline" gate is designed but not
wired (see the session-10b leftovers).

---

# Image eval matrix (audit §5 layer 3)

`npm run eval:images` — the mechanical before/after for symptoms 2 (extra
hands/limbs) and 3 (wrong gender), and the gate for any checkpoint,
quality-prefix, or negative-prompt change in the image catalog.

```bash
npm run eval:images -- --dry-run                    # CI plumbing pass, no network
npm run eval:images                                 # the full matrix (~$1.70)
npm run eval:images -- --save-baseline               # …and pin it as the baseline
npm run eval:images -- --models realistic --seeds 1  # one cell, for debugging
```

**Matrix** = every `enabled` catalog checkpoint × the fixture prompt set ×
a FIXED seed set (`101/202/303`, `--seeds N` takes the first N). 18 × 6 × 3 =
324 renders. Each cell is composed exactly the way `images/generate.ts` composes
a production render — `qualityPrefix + prompt`, `negativeDefault`, the row's own
`params` — so a score measures the CATALOG, not this script. Rendering shells out
to `scripts/novita-image.mjs`; the vision judge is `qwen2.5-vl-72b` on OpenRouter
(`PROMPTGEN_API_KEY` + `NOVITA_API_KEY` from `scripts/.env`, never the wallet).

**Metrics** — all 0–1, higher is better, so a baseline delta reads like the
layer-2 ones:

| metric | 1 means |
|---|---|
| `gender_match` | every depicted figure's gender presentation matches the fixture spec (an `androgynous` spec is also satisfied by a judged `unclear`) |
| `count_match` | the number of people rendered equals the spec — the group-adjacent fixture's real metric |
| `anomaly_free` | the judge found no hand/finger/limb defect |
| `watermark_free` | no watermark, signature, logo or rendered lettering |
| `clean` | all four at once |

Mean anomalies-per-image is printed alongside (lower is better, so it stays out
of the regression check). A checkpoint whose cells all failed prints `—`, never
`0.00` — "the provider is down" must not read as "the model scored nothing".

**Fixtures** `scripts/evals/fixtures/images/*.json`, zod-validated at load: a
male, a female and an androgynous solo subject, a hands-close-up, a
group-adjacent phrasing (one person, a second one *spoken about*), and a mixed
duo. Each carries both a `booru` and a `prose` body; the row's `promptFormat`
picks one. Adding a case is a JSON file — `npm run test:eval-runner` fails on a
malformed one.

**Baseline** `scripts/evals/image-baseline.json` (checked in) — one entry per
checkpoint plus a `ROSTER` aggregate. The scoreboard diffs the ROSTER row and
exits 1 on a >0.05 drop. `--save-baseline` refuses a `--dry-run`.

**Artifacts** land in `renders/image-eval/<timestamp>/` (gitignored):
`scoreboard.json` (per-checkpoint aggregates + every per-render record and
verdict), `summary.txt` (the printed table), and the PNGs themselves.

**When the provider stalls.** Novita's `/v3/async/txt2img` queue — the one the
whole image catalog runs on — has gone `TASK_STATUS_QUEUED`-forever for days at
a time (2026-08-27 → 2026-08-28), eventually failing tasks with `"waiting in the
queue for too long"`. Nothing is announced and `status.novita.ai` stays green
(it does not monitor image generation), so treat a green status page as no
evidence either way. The runner aborts the matrix after 6
consecutive stalls rather than spending hours learning nothing, and never
retries a stall (a queue that did not dequeue will not dequeue on attempt two).

Full incident evidence, the endpoint inventory and the plan:
**`docs/operations/novita-outage-2026-08-28.md`**.

Diagnose with **`./scripts/novita-doctor.sh`**, not `npm run check:novita` — the
preflight only proves the key and balance, which stay green throughout. The
doctor also fires a newer per-model synchronous render (`/v3beta/flux-1-schnell`),
which returns real bytes in seconds even while the legacy queue is dead: a 200
there plus a hung task in step 4 is proof the account is fine and the legacy
service is the broken half. Production image generation is down whenever this
happens — same endpoint, same body.

## Tests

`npm run test:eval-runner` — fixture validation (text and image), score math,
the image-matrix `--dry-run` end to end, and (with a DB) one layer-2 `--dry-run`
on the fake seam. Zero spend, no network.
