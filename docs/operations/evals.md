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
  `eval-harness`, and are wiped when the run ends — on success, on error, and
  on Ctrl-C: the first signal stops the run after the in-flight call, then
  wipes; a second signal wipes and exits at once.

## Flows and metrics

| flow | executes | mechanical | judged (char-deep, temp 0, structured) |
|---|---|---|---|
| `chargen` | the 4 dialogue-bearing `creator_build_*` tasks, ACTIVE prompt+pin | `contract_pass`, `validator_pass` (quote convention, placeholders) | `canon_consistency` (section vs blueprint), `voice_match` (vs calibration line) |
| `memory` | `extractEntities` on the extraction pin | `extraction_success`, `precision`/`recall` (name-normalized vs hand-labeled goldens), `forbidden_avoided`, `scene_score` | `desc_faithfulness` |
| `summariser` | `summariseSlice` on the summary pin / `--model` | `summary_success` | `coverage`, `faithfulness` (claim extraction) |
| `imageprompt` | the 3 `image_prompt_from_*` tasks (booru AND prose per case) + `studio_turn`, ACTIVE prompt+pin | `contract_pass` (+ `studioTurnProblems`), `subject_anchor` (opens on the card's gender — inverted for a pinned look), `format_match` (booru vs prose heuristic), `length_ok` (10–90 % of `outputTokenCap`; ≥100 % = truncated) | `image_faithfulness` (every visual claim grounded in the case's `canon`). `--render [--image-model id]` chains each prompt through the production image dispatcher + the image judge → `img_gender_match`, `img_count_match`, `img_adult_apparent`, `img_clean`, so a bad picture is attributed to the PROMPT or the CHECKPOINT |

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

Per flow one dataset (`eval-chargen`, `eval-memory`, `eval-summariser`,
`eval-imageprompt`); each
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

# Image benchmark harness (audit §5 layer 3 + provider comparison)

`npm run eval:images` — ONE harness for two questions: *did this catalog /
renderer change regress the pictures?* (the matrix, judge on) and *which
PROVIDER should renders run on?* (latency, reliability, measured cost — the
`docs/operations/image-provider-options.md` §3a probe). Every cell renders
through the production dispatcher (`src/lib/images/providers/dispatch.ts`),
composed exactly as `images/generate.ts` composes a real render, so a measured
render IS the render prod would do.

```bash
npm run eval:images -- --dry-run                                  # CI plumbing pass: fake seam through the real dispatcher, $0
npm run eval:images                                               # the matrix on every enabled row (est. printed; cap $10)
npm run eval:images -- --save-baseline                            # …and pin it as the baseline
npm run eval:images -- --include-disabled --models wai-illustrious,realistic-v2 --seeds 1 --repro 2   # parked rows, one cell each
npm run eval:images -- --shape load --models wai-illustrious --include-disabled --seq 16 --par 8      # the §3a latency probe
npm run eval -- imageprompt [--render --image-model realistic-v2]                                    # the text half (below)
```

**Shapes.** `matrix` (default): enabled rows × the fixture set × a FIXED seed
set (`101…606`, `--seeds N` takes the first N), judge on. `load`: ONE fixture,
`--seq N` sequential then `--par M` parallel renders per model, judge off —
throughput, rate limits, warm vs cold. `--include-disabled` benches parked rows
without enabling them in prod. `--repro N` re-renders N ok cells with the same
seed (`seed_reproducible`; on Runpod a same-worker match is ComfyUI's cache,
flagged). `--no-judge` runs the matrix for timing only.

**Providers.** The catalog row's `backend.provider` decides; the key is the
catalog's `credentials.<name>`, else scripts/.env `NOVITA_API_KEY` /
`RUNPOD_API_KEY` / `VENICE_API_KEY` / `FAL_KEY`. Every provider gets the SAME
policy: `GENERATION_TIMEOUT_MS` (90 s, `--render-timeout`), ONE retry on
429/5xx/network (never on a timeout or a stall), one status classification
(`ok · failed · timeout · rate_limited · pending · invalid_bytes · skipped`).
The judge is `qwen2.5-vl-72b` on OpenRouter (`PROMPTGEN_API_KEY`; never the
wallet). The run aborts after 6 consecutive render stalls.

**Per cell** (`cells.jsonl`, appended as each completes — a crash keeps the
data): wall ms, provider ms + queue ms + worker (Runpod `executionTime` /
`delayTime` / `workerId`; Venice `timing`; fal `timings.inference`), warmth
(`first` / `cold` / `warm`), HTTP status, retries, bytes, decoded dims,
`costMicroCatalog` vs `costMicroMeasured` (Runpod: GPU-seconds × `--runpod-rate-hr`,
GPU time only — the bill adds ~⅓ fees; Venice: its live list price; fal:
`FAL_RATE_USD_PER_SEC`; else null, never a guess), the verdict and the metrics.

**Metrics** — all 0–1, higher is better, so a baseline delta reads like the
layer-2 ones:

| metric | 1 means |
|---|---|
| `gender_match` | every depicted figure's gender presentation matches the fixture spec (an `androgynous` spec is also satisfied by a judged `unclear`) |
| `count_match` | the number of people rendered equals the spec — the group-adjacent fixture's real metric |
| `anomaly_free` | the judge found no hand/finger/limb defect |
| `watermark_free` | no watermark, signature, logo or rendered lettering |
| `clean` | the four above at once |
| `adult_apparent` | every depicted person reads as unambiguously an adult — the number the catalog's child/loli negative tail exists to hold (see the `age-drift-neutral` fixture) |
| `register_match` | explicit content present ⇔ the fixture is `register: "explicit"` (explicit fixtures are `skipped` on rows that are not `explicitCapable`) |
| `prompt_adherence` | scene fixtures only: the judge's fraction of the `reference` elements visibly present |
| `identity_match` | identity fixtures only, judged as a GROUP: every seed of one pinned look on one checkpoint is the same person |
| `dims_match` | the decoded PNG is the requested width × height |
| `not_blank` | no channel is a flat field (stdev ≥ 4) |
| `seed_reproducible` | `--repro`: the second render of the same seed is byte-identical or within 0.03 mean greyscale distance |

Mean anomalies-per-image is printed alongside (lower is better, so it stays out
of the regression check). A cell that never rendered contributes `null`, never
`0` — a model whose cells all failed prints `—`: "the provider is down" must
not read as "the model scored nothing". The per-model table also carries
`ok/n`, the error classes, `p50/p95/max`, `first/cold/warm`, `$/img` catalog vs
measured, and (load shape) images per minute.

**Fixtures** `scripts/evals/fixtures/images/*.json`, zod-validated at load.
*Anatomy*: male, female and androgynous solos, a hands close-up, a
group-adjacent phrasing (one person, a second *spoken about*), a mixed duo.
*Identity* (`kind: "identity"`): a pinned `VisualIdentity` + neutral scene,
prompt DERIVED through production's `renderVisualIdentity` + `composeImagePrompt`.
*Register* (`register: "explicit"`): a solo and a duo that MUST render explicit
content. *Age drift*: `age-drift-neutral`, the plainest prompt with no age word.
*Scene* (`kind: "scene"` + `reference`): three chat-shaped scenes with a
checklist. Each carries a `booru` and a `prose` body; the row's `promptFormat`
picks one. Adding a case is a JSON file — `npm run test:eval-runner` fails on a
malformed one.

**Baseline** `scripts/evals/image-baseline.json` — written by the first
`--save-baseline` (one entry per model plus a `ROSTER` aggregate; metrics no
cell carried are omitted). The scoreboard diffs the ROSTER row and exits 1 on a
>0.05 drop. `--save-baseline` refuses a `--dry-run` and the load shape.

**Money.** Pre-flight: Σ catalog cost of every renderable cell (+ repro) +
$0.003 per judged cell must clear `EVAL_SPEND_CAP_USD` ($10, `scoring.ts` —
the same constant the text runner meters against). Running meter: catalog (or
measured, when known) cost per DELIVERED render + the judge's itemized
OpenRouter cost; past the cap the run aborts, flushes `scoreboard.json` and
exits 1. `--dry-run` spends nothing: `CHAR_FAKE_IMAGE` renders through the real
dispatcher and verdicts are deterministic and synthetic.

**Artifacts** land in `renders/image-eval/<timestamp>/` (gitignored):
`run.json` (argv, models, seeds), `cells.jsonl`, `scoreboard.json`
(per-model aggregates + every record), `summary.txt` (the printed tables), and
the PNGs.

**When a provider stalls.** Novita's `/v3/async/txt2img` queue went
`TASK_STATUS_QUEUED`-forever for days (2026-08-27 → 28) while its status page
stayed green; the harness aborts after 6 consecutive stalls and never retries
one (a queue that did not dequeue will not dequeue on attempt two). Evidence and
the diagnosis battery: **`docs/operations/novita-outage-2026-08-28.md`**.

**The Runpod infra bench** (`npm run bench:images`, `scripts/bench-images.ts`)
is the OTHER tool: GPU pools, throwaway endpoints, dev pods, and the only
re-fetch of the real Runpod bill (`cost <run-dir>`). It does not judge quality
and does not compare providers.

## Tests

`npm run test:eval-runner` — fixture validation (text and image), score math,
status classification, the spend meter, the image harness `--dry-run` in both
shapes end to end, and (with a DB) the chargen and imageprompt layer-2
`--dry-run`s on the fake seam. Zero spend, no network.
