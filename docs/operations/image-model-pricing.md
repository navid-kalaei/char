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

Margin at these prices is exactly 2/3 of the sell price by construction (3×
cost). History: launch (2026-07-26) seeded a flat $0.02 (~2–3× an *estimated*
$0.006–0.01 COGS that measurement later showed was ~40% too high); superseded by
the 2× rule (2026-08-03), which was itself raised to 3× on 2026-08-16.
**Do not hand-edit these numbers** — run
`npm run catalog:reprice` for the token catalogs, and for images derive
`priceMicroPerImage = ceil(costMicroPerImage × MARGIN_TARGET)`; the write-path
assertion rejects anything below it.

## Where prices live in the code

- `data/image-models.yaml` — the seed. `costMicroPerImage` = measured cost,
  `priceMicroPerImage` = `ceil(cost × MARGIN_TARGET)`. **Seed-only**: the `image_catalog` DB doc wins
  after boot; publish YAML edits with `npm run image-catalog:seed -- --force`
  (replicas converge within `CHAR_IMAGE_MODELS_RELOAD_TTL_MS`, default 5 s).
- `src/components/images/price.ts` — `usdFromMicro` renders whole-cent prices
  with two decimals and sub-cent prices (quick's $0.0025) with up to four,
  trailing zeros trimmed — without this, quick would display a lying "$0.00".
- The user is charged `priceMicroPerImage` per image at reserve time
  (`src/lib/images/generate.ts`); margin analytics read `costMicroPerImage`
  from the catalog. Users only ever see the public projection (name, hint tag,
  price) — never checkpoint, provider, or params.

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
   `priceMicroPerImage` = 2×), then `npm run image-catalog:seed -- --force`.
6. Sanity-check `/api/images/generate` returns the new `priceMicroPerImage`
   values and the picker modal renders them (sub-cent prices need
   `usdFromMicro`, which already handles four decimals).
