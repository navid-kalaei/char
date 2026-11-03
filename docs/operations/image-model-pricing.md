# Image model pricing — the Novita cost & pricing reference

Everything known about what our image roster really costs at Novita and how the
sell prices derive from it. Written 2026-08-03 after an empirical measurement
session so the tests and research never have to be repeated — if you're about
to reprice, add a model, or wonder "what do we actually pay per image", start
and end here.

**The pricing rule: sell price = `MARGIN_TARGET` × the real per-image cost we
pay Novita, per model.** Owner call 2026-08-03 set it at 2×; **raised to 3× on
2026-08-16**. The multiplier is NOT a number in this document — it is
`MARGIN_TARGET` in `src/lib/billing/margin-policy.ts`, the same constant the
token catalogs price off, and `assertLiveCostsMeasured` now **refuses to write**
an image catalog selling under it. Before that assertion existed the rule lived
only in this prose, so images would have quietly stayed at 2× when the house
margin moved.

The catalog (`data/image-models.yaml`, seeded into the `image_catalog` Postgres
doc) must agree with the tables below; after editing the YAML run
`npm run image-catalog:seed -- --force` — the DB doc is authoritative after
first boot, so a YAML edit alone changes nothing.

## Venice rows track Venice's published price automatically (2026-11-02)

Venice, unlike Novita, **publishes** its per-image price: the public
`GET https://api.venice.ai/api/v1/models?type=image` returns
`model_spec.pricing.generation.usd` per model (flat per image; steps and size
don't move it). So enabled Venice rows are no longer hand-priced after seed:

- **Nightly** (the host-health tick, right after the chat cost refresh;
  `CHAR_COST_AUTO=off` turns both off), `src/lib/images/image-cost-auto.ts`
  reads that price per row's `checkpoint` and applies the chat rules
  (`decideAutoCost`): a rise > 10 % applies at once; a fall > 10 % waits 7
  days and steps ≤ 30 %.
- The applied cost lives in the `image_catalog` table's **`cost_auto`** row
  (not `global`), so the deploy's `image-catalog:seed --force` cannot undo it.
  The loader overlays it: `costMicroPerImage` = applied cost,
  `priceMicroPerImage` = `ceil(cost × MARGIN_TARGET)`, then the screen share on
  top — the hold, settle, buttons and margin-sweep COGS all move together.
- A row whose `checkpoint` changed since ignores its stale applied cost.
- A model Venice no longer lists (or prices by tier instead of flat), or an
  unreadable feed, changes **nothing** and raises an `image-cost-auto-*`
  anomaly (log + billing Discord). So does every applied change, with its revert.
- Ops: `npm run cost:auto -- --list | --run | --reset [model]` covers image
  rows too. Suite: `npm run test:image-cost-auto` (DB) + `image-cost-auto.test.ts`.
- The YAML `costMicroPerImage` / `priceMicroPerImage` stay the seed and the
  baseline the first observation is judged against (market == YAML → no row).

Not covered: Runpod / fal / Novita rows (no price feed; all dormant) — they
remain hand-measured per the runbook below.

## The provider: what Novita is, and what it hides

- Our whole roster runs on Novita's **legacy custom-checkpoint txt2img API**
  (async v3, `.safetensors` checkpoints by `model_name`) — the API
  `scripts/novita-image.mjs` drives. Auth: `Authorization: Bearer $NOVITA_API_KEY`
  (key in `scripts/.env`, and encrypted in the catalog doc for the app).
- **Novita publishes NO price for this API.** As of 2026-08-03:
  - `novita.ai/pricing` lists only flagship models (Flux Kontext, Qwen-Image,
    Seedream…) — no SDXL checkpoint / txt2img row at all.
  - The docs pages for txt2img (`/docs/api-reference/model-apis-txt2img`) are
    **dead 404s** even though `novita.ai/docs/llms.txt` (the docs index) still
    links them. Older third-party quotes ("$0.0015 at 512×512/20 steps") are
    stale and don't match measurement.
  - Docs pages that DO exist serve markdown at `<url>.md` or with
    `Accept: text/markdown`.
- Therefore **the only source of truth for cost is measurement** (protocol
  below). Re-measure rather than trusting anything published.

## Novita billing API facts (verified 2026-08-03)

| fact | detail |
| --- | --- |
| Balance endpoint | `GET https://api.novita.ai/v3/user` → `{"credit_balance": 73900, …}` |
| Balance detail | `GET https://api.novita.ai/openapi/v1/billing/balance/detail` → `availableBalance`, `pendingCharges`, … |
| Monthly bills | `GET https://api.novita.ai/openapi/v1/billing/monthly/bill?startMonth=YYYY-MM` (monthly aggregates only — no per-task itemization exists) |
| **Balance unit** | **1/10000 USD** (documented on the balance-detail API page: `10000` = $1.00) |
| Charge posting | **Batched and lagged** — a task's charge can land minutes late, and small charges appear to accumulate before posting. Single-image balance-delta reads are unreliable; `pendingCharges` stayed `0` even with charges in flight. |
| Billing driver | Cost depended on **step count only** for our roster — same charge across checkpoints, samplers, and prompt families at the same steps; all our models render 832×1216 SDXL. |

## Measured real cost (2026-08-03)

Method: batches of N identical generations against the production render
params, balance read before/after, waited for settlement. The batch sizes make
the per-image figure exact despite the posting lag.

| render config | measurement | real cost / image |
| --- | --- | --- |
| 32 steps (pony family) | 4-image batch → 200 units | **$0.005** (5 000 µUSD) |
| 30 steps (Illustrious + prose families) | 1 image → 50 units | **$0.005** (5 000 µUSD) |
| 28 steps (`anime-classic`) | not measured in isolation — 30 and 32 billed identically, same tier assumed | **$0.005** (assumed) |
| 6 steps (`quick`, Lightning distill) | 8-image batch → 100 units | **$0.00125** (1 250 µUSD) |

Cross-check: the session's 16 measurement images predict 425 units by this
table; 400 were charged (batch-posting rounding). Total measurement spend:
$0.05, ending balance $7.35.

Raw log (for comparing a future re-measure):

| run | config | balance before → after | delta |
| --- | --- | --- | --- |
| 1×32-step + 1×30-step (sequential, lag merged them) | pony / Illustrious | 73900 → 73800 | 100 |
| 2×6-step | quick | 73800 → 73800 | 0 (folded into later posting) |
| 4×32-step, one task | pony | 73800 → 73600 | 200 |
| 8×6-step, one task | quick | 73600 → 73500 | 100 |

## Catalog prices (sell = `MARGIN_TARGET` × cost — 3× since 2026-08-16)

| models | steps | `costMicroPerImage` | `priceMicroPerImage` | shown as |
| --- | --- | --- | --- | --- |
| `realistic`, `realistic-soft`, `glamour`, `fantasy`, `stylized`, `anime-bold`, `anime-detailed`, `anime-adult` (pony) | 32 | 5 000 | 15 000 | $0.015 / image |
| `anime`, `anime-soft`, `anime-ink`, `anthro` (Illustrious) · `cinematic`, `photo`, `natural`, `intimate` (prose) | 30 | 5 000 | 15 000 | $0.015 / image |
| `anime-classic` | 28 | 5 000 | 15 000 | $0.015 / image |
| `quick` | 6 | 1 250 | 3 750 | $0.00375 / image |
| `lustify-v8`, `wai-illustrious` (Venice, hosted — **primary txt2img since 2026-09-11**) | 30 / 28 | 10 000 | 30 000 | $0.03 / image |

The two Venice rows are the only rows whose cost is a **published per-image
price** rather than GPU-seconds: $0.0100 exactly, reconciled against the account
balance over 146 renders and re-confirmed at 8/8 on 2026-09-11
(`docs/operations/image-provider-options.md` §3a/§4). Nothing about them varies
with load, so there is no cold/warm mix to re-measure — re-check only when
Venice reprices (`curl` in §5 of that doc). They shipped at 20 000 (2×) while
the house margin was already 3×; the catalog write path rejected that at the
flip, which is what the assertion is for.

Margin at these prices is exactly 2/3 of the sell price by construction (3×
cost). History: launch (2026-07-26) seeded a flat $0.02 (~2–3× an *estimated*
$0.006–0.01 COGS that measurement later showed was ~40% too high); superseded by
the 2× rule (2026-08-03), which was itself raised to 3× on 2026-08-16.
**Do not hand-edit these numbers** — run
`npm run catalog:reprice` for the token catalogs, and for images derive
`priceMicroPerImage = ceil(costMicroPerImage × MARGIN_TARGET)`; the write-path
assertion rejects anything below it.

## Runpod rows (2026-09-01) — planning figures, re-measure from billing

The seven `provider: runpod` rows render on our ComfyUI serverless endpoint
(`runpod-image-generation.md`), billed by Runpod per GPU-second, not per image:
RTX 4090 secure serverless = **$1.10/hr = 305.6 µUSD/s**, charged for the
worker's execution time (`executionTime` on the job status; `delayTime` — queue
+ cold boot — is billed too once a worker is up). So cost/image = GPU seconds ×
rate, and the seconds depend on cold vs warm and on **checkpoint swaps** (a
worker holding another row's model reloads yours off the volume, ~15–20 s).

Endpoint smoke, 2026-09-01, 832×1216 (`executionTime`):

| Family | Cold (boot + load) | Warm (same model) | Warm after a model swap |
|---|---|---|---|
| sdxl (CyberRealistic, 30 steps) | 30.2 s | 6.1 s (img2img) | 21.6 s |
| anima (Real Dream, 30 steps) | 28.7 s | 9.8 s | — |
| krea2 (LUSTIFY, 30 steps) | 90.9 s | 54.2 s | — |

Planning mix at launch (1 cold : 9 warm, half of warms after a swap):
sdxl ≈ 15 s → **4 600 µUSD**, anima ≈ 15 s → **4 600 µUSD**, krea2 ≈ 65 s →
**19 900 µUSD**; `priceMicroPerImage = ceil(cost × MARGIN_TARGET)` → 13 800 /
13 800 / 59 700. These are what the catalog rows carry now. **`photo-real` (krea2) is parked**
(`enabled: false`, 2026-09-02): it OOMs the 38 GB serverless worker; its price
stands until it ships on its own endpoint (runpod-image-generation.md).

Bench 2026-09-03 (`npm run bench:images`, `renders/bench/2026-09-03T06-48_*` +
`T07-4*`, 26 renders, `realistic-v2` + `anime-soft-v2`, both SDXL 832×1216):

| Event | exec | $/img (GPU only, exec × rate) |
|---|---:|---:|
| warm, same checkpoint (p50 / p95) | 4.9 s / 5.2 s | **$0.0015 / $0.0016** |
| A↔B checkpoint swap once both are loaded | 4.5–4.7 s | $0.0014 |
| first load of a checkpoint on a warm worker | 22.6–25.3 s | $0.0069–0.0077 |
| fresh worker (boot + first load) | 28.9–30.7 s exec + 11–53 s delay | $0.012–0.026 |

Two SDXL checkpoints stay resident on one worker, so at a 2–3-row roster the
cost driver is the cold start, not swapping. The 4 600 µUSD planning cost above
is ~3× the warm figure; it stands until Phase 2 of the 2026-09-03 plan
re-measures against real traffic with the raised `idleTimeout`. Runpod's
`feeAmount` (~1/3 on the prod endpoint's 2026-09-02 buckets) is NOT in the
exec×rate column — the actual-bill line from `bench:images cost <dir>` is
the number to price from once the hourly bucket posts.

**Re-measure runbook (before repricing):** two sources, use both.
1. **Production actuals:** Runpod → Billing → the endpoint's spend over a day ÷
   delivered images (`generated_image` rows with a runpod `model_id` that day),
   per family — the only number that includes the real cold/warm mix.
2. **Controlled per-GPU bench:** `npm run bench:images` (`scripts/bench-images.ts`)
   spins up a throwaway endpoint on any pool (`endpoint up --gpu ADA_24|AMPERE_48|…`)
   or a pod on any GPU, renders the catalog rows (`--flows catalog:realistic-v2,…`)
   or the volume's exported ComfyUI workflows with your prompts, and writes
   `renders/bench/<local stamp>_<pod|sls>_<gpu>_<flows>/summary.md`: cold /
   warm p50 / p95 exec time, a low–high $/image bound per render (exec-only vs.
   delay+exec at the pool rate), the catalog price + cost beside it, and — after
   `bench:images cost <run-dir>` — the actual Runpod bill for that resource ÷
   images. `endpoint down` / `pod down` when done.
Set `costMicroPerImage` to the measured figure, price at `MARGIN_TARGET`,
`npm run image-catalog:seed -- --force`. Levers if krea2
stays 4× the others: 20 steps looked identical in the sweep (−33 %), the Krea 2
turbo distill LoRA (4–8 steps), or a `workersMin: 1` during peak to kill cold
starts (~$1.10/hr).

## Where prices live in the code

- `data/image-models.yaml` — the seed. `costMicroPerImage` = measured cost,
  `priceMicroPerImage` = `ceil(cost × MARGIN_TARGET)`. **Seed-only**: the `image_catalog` DB doc wins
  after boot; publish YAML edits with `npm run image-catalog:seed -- --force`
  (replicas converge within `CHAR_IMAGE_MODELS_RELOAD_TTL_MS`, default 5 s).
- `src/components/images/price.ts` — `usdFromMicro` renders whole-cent prices
  with two decimals and sub-cent prices (quick's $0.0025) with up to four,
  trailing zeros trimmed — without this, quick would display a lying "$0.00".
- **The catalog's `priceMicroPerImage` is the RENDER price; what the app serves
  and charges is all-in.** Since 2026-10-14 (billing audit F2) the loader
  (`loadImageCatalog`) returns every row with `priceMicroPerImage` = render
  price + `imageScreenPriceMicro()` (`src/lib/images/screen-price.ts`): the
  active `image_screen` pin's branded catalog price at the measured screen
  token shape (~3,500 prompt tokens → ≈8 800 µ on `char-screen`). Nothing is
  hand-typed — a repin at /admin/prompts or a `char-screen` price edit moves
  the image price with it, and the screen's share is 0 when the screen is off.
  The user is charged that all-in number at reserve time
  (`src/lib/images/generate.ts`); the settle stamps `costMicroPerImage` + the
  screen's ACTUAL reported cost as the debit's COGS (`deliver.ts`), so the
  realized-margin sweep judges the true all-in ratio. `assertLiveCostsMeasured`
  and the 3× table above are about the RENDER half only — the screen's half is
  3× by construction (its catalog price is `MARGIN_TARGET` × its backend cost).
  Users only ever see the public projection (name, hint tag, all-in price) —
  never checkpoint, provider, or params.

## Re-measure runbook (~10 min, ~$0.05)

Re-run whenever Novita reprices, a model's `steps`/resolution change, or a new
family joins the roster:

1. `export $(grep NOVITA_API_KEY scripts/.env | head -1)`
2. Read the balance:
   `curl -s -H "Authorization: Bearer $NOVITA_API_KEY" https://api.novita.ai/v3/user`
3. One batch per render config — **N≥4 images in a single task** (the posting
   lag makes single-image deltas ambiguous):
   `node scripts/novita-image.mjs --model <checkpoint> --width 832 --height 1216 --steps <n> --guidance <g> --sampler "<s>" --num 4 --prompt "a red apple on a wooden table"`
4. Poll the balance until the charge posts (allow ~5 min; expect it batched).
   Real cost/image = delta ÷ N ÷ 10 000 USD.
5. Update this doc's tables + the YAML (`costMicroPerImage` = measured,
   `priceMicroPerImage` = `MARGIN_TARGET`×), then `npm run image-catalog:seed -- --force`.
6. Sanity-check `POST /api/images` returns the new `priceMicroPerImage`
   values and the picker modal renders them (sub-cent prices need
   `usdFromMicro`, which already handles four decimals).
