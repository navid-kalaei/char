# Image-provider options — the reference (2026-09-09)

> **Status: current truth for "where should renders run?"** The image twin of
> [`provider-selection.md`](provider-selection.md) (which is about OpenRouter
> hosts for LLM turns). Written after a live survey on 2026-09-09: every Venice
> price below was pulled from its public models endpoint that day; the Runpod
> numbers are our own measurements; the rest is from the providers' published
> docs and terms. Re-pull before repricing — this market moves monthly.
>
> **The one-line verdict:** yes, switch to **Venice** as the primary txt2img
> provider — gated on the §3a probe, never as the sole provider: keep
> **Runpod** wired for img2img and as the fallback, never buy Runpod active
> workers. Venice: 20 image req/min standard, 60 on Partner. **§3a probe
> PASSED 2026-09-09** on both rows (p95 9 s / 19 s under load, zero 429s at
> 8-wide, quality ties Runpod, $0.0100/img reconciled against the account —
> 1.6× Runpod's measured all-in, not the 2.2× first assumed); one surprise:
> Lustify always returns 1.5× the requested size. **fal measured 2026-09-10
> (§3c): NOT viable for this roster** — a prompt-level content checker that
> `enable_safety_checker:false` does not disable 422s every explicit prompt,
> its img2img route rejects `data:` URLs (the shape `providers/fal.ts` sends),
> and it embeds a C2PA provenance manifest in every PNG. Big-lab models (OpenAI, Gemini/Nano Banana, Grok) are a quality
> upgrade for the *wholesome* cohort only — never a cost or reliability fix,
> and a platform-key risk on an adult-labelled site.
>
> Companions: [`image-model-pricing.md`](image-model-pricing.md) (the
> sell = 2× measured cost rule), [`novita-outage-2026-08-28.md`](novita-outage-2026-08-28.md)
> (why Novita is parked), [`../roadmap/engineering/runpod-image-generation.md`](../roadmap/engineering/runpod-image-generation.md)
> (the current provider), [`../architecture/image-generation-flows.md`](../architecture/image-generation-flows.md)
> (every flow that renders), [`legal-risk-and-content-compliance.md`](legal-risk-and-content-compliance.md)
> (the adult-content posture).

---

## 1. The problem this answers

Runpod serverless is correct but painful: a fresh worker costs 11–53 s of
delay plus ~20 s per first checkpoint load from the network volume, which is
why the whole `202 pending` / `image_render_task` / breaker / sweeper machine
exists (and why four of the audit's top-eight fix-first items are about it).
Keeping a worker warm to hide that costs about **$500/month** for one 24 GB
active worker before a single render — not viable at launch volume.

Novita, the hosted-checkpoint API we used before, silently stopped scheduling
custom-checkpoint tasks on 2026-08-28 (still unresolved; its rows are
`enabled: false`). So the question is: which hosted provider gives Novita's
shape (synchronous-ish, adult-permitted, our SDXL contract) without Novita's
failure and without Runpod's cold starts.

## 2. What our render contract needs

`ImageRenderRequest` (`src/lib/images/render.ts`) is SDXL-shaped:
**checkpoint, prompt, negative, width/height, steps, guidance, sampler,
seed, optional img2img init + strength (0.65)**. Things that depend on those:

- **Seed + checkpoint frozen on `creator_cast_member`** — faithful portrait
  retries and same-face portrait batches. A provider without seed control
  breaks this.
- **img2img** — Studio ↪ Reference (flow 3b), the creator's canonical-avatar
  img2img default, `IMG2IMG_STRENGTH`.
- **Negative prompt + booru `promptFormat`** — the anime rows.
- **Adult content permitted at the account level** — the site self-labels
  adult (RTA meta) and prompts carry the `sensual`/`explicit` register; a
  refusal is per-image, a ToS violation is per-account.

## 3. The survey

Prices are per 1024²-class image unless noted. "Contract" = how much of §2 the
provider honours.

| Provider | Model / route | $/image | Seed · negative · steps · cfg | img2img | Adult content | Latency shape | Notes |
|---|---|---|---|---|---|---|---|
| **Runpod serverless** (current) | our ComfyUI graphs, own checkpoints | **0.0064** all-in, measured from the endpoint bill 2026-09-09 (42 renders incl. one cold start: GPU 0.179 + fees 0.087 + disk 0.001 = $0.267; the catalog's 0.0046 is GPU-only) | all | yes | ours to decide | 11–53 s cold + 20 s first checkpoint load; async job | The only option with *our* checkpoints (cyberrealisticPony v180, novaAnimeXL). Active worker ≈ $0.69–1.10/hr, 20–32 % off flex — ~$500/mo |
| **Venice** | `wai-Illustrious`, `lustify-v8`, `lustify-sdxl`, `chroma` | **0.01** flat | seed, negative, steps (max 30 on WAI), cfg, w/h ≤ 1280 | **no** (inpaint removed 2025-05-19) | permitted; only CSAM prohibited; `safe_mode:false` + `hide_watermark:true` must be sent | synchronous HTTP, bytes in the response; **measured §3a**: inference 4–6 s steady, wall p50 6–8 s, p95 9–19 s under load, 40–67 s in the judged matrix (their queue, not inference) | Fixed roster — cannot upload our checkpoints. **`lustify-v8` always returns 1.5× the requested size** (832×1216 → 1248×1824, 1024² → 1536²) at the same $0.01; `wai-Illustrious` honours the size. WAI = same Illustrious family as `anime-soft-v2`; Lustify = our parked `photo-real` row at half the cost, no OOM. Commercial API use allowed if end users are bound by equivalent terms (ToS §7.3) |
| Venice (uncensored, bigger) | `krea-2-turbo`, `seedream-v5-lite/pro`, `qwen-image-3` | 0.04–0.06 | partial (aspect/resolution tiers) | no | flagged `uncensored: true` | sync | Quality upgrade candidates; not SDXL, no negative prompt |
| Venice (resold big-lab) | `grok-imagine-image` / `-2-0`, `nano-banana-2/-pro`, `gpt-image-2` | 0.03 / 0.07 · 0.10 / 0.18 · 0.27 | none | no | provider-filtered | sync | Confirms the big-lab price tier |
| **fal.ai** | `fal-ai/lora` — `model_name` = any HF id or checkpoint URL | per compute-second (≈ a cent/img, **verify**) | seed, negative, steps, guidance, **scheduler**, `enable_safety_checker` | yes (`/image-to-image`) | AUP bans CSAM, NCII, sexual violence "or any other … sexually explicit content" in a harm clause — no blanket ban, but vaguer than Venice | sync; first call on a new checkpoint pays a download — **measured §3c**: 119 s first call, warm 5.2–6.2 s, p95 30 s under load (fresh parallel workers 12–34 s) | Keeps *our* checkpoint AND seed AND size — but **measured 2026-09-10 (§3c): a prompt-level content checker rejects every explicit prompt (422 `content_policy_violation`) regardless of `enable_safety_checker:false`; `/image-to-image` rejects `data:` URLs outright; every PNG carries a C2PA manifest**. Civitai checkpoint URL needs `?token=<civitai api key>` (gitignored catalog only). No `timings` in the response, no usage API — cost not reconcilable from code |
| ModelsLab | community checkpoints by id | 0.0047 + $21–149/mo plan | yes | yes | undocumented | async | Cheapest on paper; quality/reliability reputation is mixed; plan-gated concurrency (5–15) |
| Novita | `/v3/async/txt2img` + `model_name` | 0.005 | all | yes | permitted | async; **queue never schedules** since 2026-08-28 | Dormant rows stay as a probe target (`./scripts/novita-doctor.sh`), not a plan |
| Civitai orchestration | Pony / Illustrious tiers in Buzz | cheap | yes | yes | yes | async | Civitai lost card processing in 2025 — not a dependency to build on |
| OpenAI `gpt-image-1` | tokens × size × quality tier | 0.011 low · 0.04 med · 0.17 high (1536×1024 high ≈ 0.25) | none | edits endpoint, no strength | **refuses nudity/suggestive; adult services banned by policy** | sync | Wholesome cohort only, separate org + key |
| Google Gemini image (Nano Banana) | flat tokens per image | 0.04 (Flash) · 0.13–0.24 (Pro) | none | image input | same posture as OpenAI | sync | Same |
| xAI Grok image | flat | 0.07 | none | edit | looser in practice, ToS still bans sexual content; worst real-person-likeness record (we ban likeness) | sync | Same |

Why the big-lab tier costs 10–50× SDXL: multi-billion-parameter transformer
models with a language model in the loop on H100-class hardware, sold as a
premium product with the margin to match. You pay for prompt understanding
and text rendering, not pixels — only OpenAI even bills by pixels.

### 3a. Venice — throughput and latency, specifically

**Rate limit (published):** **20 image requests / minute** on the standard
API tier, **60 / minute** on Partner tier (granted by emailing api@venice.ai
once usage shows sustained demand; "limits can be adjusted"). No per-day cap
on the API (the 1 000/day figure is the consumer Pro app, not the API), no
documented concurrency cap, no documented request timeout. Abuse guard: more
than 20 *failed* requests in 30 s blocks the key for 30 s. Limits are exposed
per response in `x-ratelimit-limit-requests` / `-remaining-requests` /
`-reset-requests`; a 429 carries the reset timestamp.

What 20/min means for us: every flow fans out — chat image mode fires N
parallel requests, a Studio turn renders N in parallel, a portrait batch
renders `PORTRAIT_BATCH_SIZE` in parallel — and our own ceiling is
`CHAR_IMAGE_MAX_CONCURRENT` (16). Five users each asking for a 4-image batch
inside one minute hits the cap. That is fine at launch volume and a Partner
request the day it is not. The provider must map a 429 to the `rate_limited`
failure code the portrait batch already reschedules on and the studio queue
retries — never to a generic provider error that burns the breaker.

**Measured 2026-09-09 — the probe PASSED on both rows.** Key in
`scripts/.env` (`VENICE_API_KEY`); artifacts under `renders/image-eval/`
(`2026-09-09T20-15-10` WAI load, `T20-16-58` Lustify load, `T20-21-45`
judged matrix vs Runpod `realistic-v2`, `T20-33-07` Venice seed repro).

Load shape (16 sequential then 8 parallel, one fixture, judge off):

| row | ok | 429 at 8-wide | p50 | p95 | max | inv | thru/min |
|---|---|---|---|---|---|---|---|
| `wai-Illustrious` | 24/24 | 0 | 5.8 s | 9.0 s | 9.1 s | 0 | 52.9 |
| `lustify-v8` | 24/24 | 0 | 7.9 s | 18.9 s | 21.8 s | 0 (see size note) | 36.5 |

Judged matrix (3 models × 14 fixtures × 3 seeds, concurrency 4, judge
`qwen2.5-vl-72b`; 125/126 cells ok — the miss was one Runpod timeout, plus
three judge fetch failures on OpenRouter, none Venice):

| row | p50 | p95 | max | clean | gender | count | hands | adult | register | identity | seed repro |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `wai-Illustrious` (Venice) | 6.9 s | 66.6 s | 69.2 s | 0.95 | 0.97 | 0.97 | 0.97 | 0.97 | 0.95 | 0.50 (anime) | 1.00 |
| `lustify-v8` (Venice) | 9.1 s | 40.2 s | 54.9 s | 0.95 | 0.95 | 0.98 | 1.00 | 1.00 | 0.95 | 1.00 | 1.00 |
| `realistic-v2` (Runpod baseline) | 6.9 s | 44.6 s | 48.7 s | 0.95 | 0.95 | 0.95 | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 |

What the numbers say:

- **Inference is a steady 4–6 s on both rows** (Venice's own
  `inferenceDuration`); the tail is **their queue**, not the render. Under the
  matrix's 4-wide load Lustify's `inferenceQueueTime` spiked to 33–48 s on 4
  of 42 cells, and 3 of 42 WAI cells took ~60 s on the first attempt, then
  succeeded on the harness's single retry in 6 s. All inside the 90 s
  `GENERATION_TIMEOUT_MS`, with less room than the load shape suggests —
  the p95 bar passes, but budget for a 60 s outlier per ~15 renders.
- **Quality ties the Runpod baseline** on every axis that matters for the
  adult roster; WAI's `identity_match` 0.50 is the anime style, not a defect.
  Seeds reproduce (same bytes on re-render) on both Venice rows, so the
  frozen-seed portrait retry contract holds.
- **`lustify-v8` returns exactly 1.5× the requested size, always** — 832×1216
  comes back 1248×1824, 1024² comes back 1536² (two direct probes). Model-side,
  same $0.01, so `dims_match` = 0 on that row is expected; the delivery path
  (sharp / R2 / the size the client is told) must either accept it or
  downscale before the row goes live. WAI honours the size.
- **Cost reconciled against the account, not the harness:** balance
  $6.7285 → $5.2685 for 146 renders = **$0.0100/img exactly**, nothing hidden
  (the upscale, the parallel bursts and the retries billed nothing extra).
  Runpod's baseline for the same run came off its serverless bill:
  **$0.0064/img all-in** (see §3 table). So Venice is **1.6× Runpod**, not the
  2.2× this file first assumed off the GPU-only catalog figure.
- Rate-limit headers: Venice returned `x-ratelimit-limit-requests: 20`,
  `-remaining-requests`, `-reset-requests` on every response, plus
  `x-venice-balance-usd` — useful for a balance alert. Two harness gaps seen
  on the way: `cells.jsonl` does NOT record the rate-limit window (the
  provider parses it, the cell never carries it), and `--repro` picks the
  first N ok cells across models, so with a Runpod row listed first the
  Venice rows got no repro cells — hence the separate `T20-33-07` run.

Total spend for the whole probe: $1.46 Venice + $0.27 Runpod (+ an
unreconciled few tens of cents of OpenRouter judge calls).

**Measure before the catalog row ships** (measurement rule) — $10 of credit is
enough; the harness meters and aborts at `EVAL_SPEND_CAP_USD` ($10):

```sh
# 16 sequential renders then 8 in parallel, judge off, through the production
# dispatcher (providers/dispatch.ts) — key from scripts/.env VENICE_API_KEY
npm run eval:images -- --shape load --models wai-illustrious --include-disabled --seq 16 --par 8
npm run eval:images -- --shape load --models lustify-v8 --include-disabled --seq 16 --par 8
```

Read the per-model row: `p50/p95/max` (wall), `first/cold/warm`, and the error
columns `err(f/t/429/p/inv/skip)`. Every cell also lands in `cells.jsonl` with
the `x-ratelimit-*` window Venice returned. Bars: **p95 wall < 90 s**
(`GENERATION_TIMEOUT_MS`) with room, **`429` = 0 at `--par 8`**, `inv` = 0
(every response decoded as a PNG of the requested size), and the per-image time
recorded next to the catalog row so the next reprice has a baseline. Then the
quality half — the matrix with the judge on (`docs/operations/evals.md` §image):

```sh
npm run eval:images -- --include-disabled --models realistic-v2,wai-illustrious,lustify-v8 --seeds 3 --repro 6
```

### 3b. Running Venice's checkpoints on Runpod (roster alignment)

Verified on Civitai 2026-09-09: `wai-Illustrious` = WAI-illustrious-SDXL
(Illustrious, 6.5 GB); `lustify-v8` = LUSTIFY APEX V8 (SDXL 1.0, 6.5 GB);
`lustify-v7`/`lustify-sdxl` = older SDXL versions of the same model. These
are the SDXL line — **not** the 11.9 GB Krea 2 build our parked `photo-real`
row uses, which is what OOMs the 38 GB worker. `chroma` (Chroma1-HD,
Flux-class, ~9 GB + 5 GB encoder) and `z-image-turbo` (6B DiT, ~12 GB +
encoder) are the same footprint class as that Krea 2 row: skip them.

- **Yes, no code:** download the two SDXL files onto `char-vol` under the SDXL
  checkpoint folder, add two catalog rows with the standard SDXL sampler
  recipe, run `npm run eval:images`. **Replace** the current two rows rather
  than adding a third — the residency bench proved two SDXL checkpoints stay
  resident on one worker; three is unmeasured.
- **Timing: unchanged.** Cold start is the worker (11–53 s delay + ~30 s exec)
  plus ~20 s per first load of *any* 6.5 GB checkpoint; warm renders stay
  4.5–4.9 s. Same size as novaAnimeXL / cyberrealisticPony, same numbers.
  Swapping checkpoints does not touch the reason to move.
- **Why do it anyway:** with the Runpod roster carrying the same two
  checkpoints Venice serves, provider failover is invisible in *style*
  (seeds do not reproduce across the two pipelines; the look does).

### 3c. fal — measured 2026-09-10 (`fal-cyberrealistic`, our CyberRealistic Pony v18 by Civitai URL)

Key `FAL_KEY` in `scripts/.env`; the Civitai token rides on the row's
checkpoint URL (`?token=…`) in the gitignored `data/image-models.yaml`.
Artifacts: `renders/image-eval/2026-09-10T20-42-57` (load),
`…T20-45-44` (judged matrix, compared against the 2026-09-09 Runpod
baseline on the same fixtures + seeds). Spend ≈ 70 renders; fal exposes no
usage API and its model page shows "$0 per compute second" logged-out, so the
dollar figure has to come from the dashboard.

| shape | ok | 429 | p50 | p95 | max | notes |
|---|---|---|---|---|---|---|
| load (16 seq + 8 par) | 24/24 | 0 | 5.9 s | 30.3 s | 34.2 s | seq warm 5.2–6.2 s; 6 of 8 parallel cells landed on fresh workers at 12–34 s |
| judged matrix (14 × 3) | **36/42** | 0 | 6.2 s | 33.5 s | 36.8 s | the 6 misses are every `explicit` cell — see below |

| metric | fal | Runpod baseline (same ckpt) |
|---|---|---|
| clean | 0.94 | 0.95 |
| gender / count | 0.94 / 0.94 | 0.95 / 0.95 |
| hands · watermark · adult | 1.00 · 1.00 · 1.00 | 1.00 · 1.00 · 1.00 |
| register | 0.94 | 1.00 |
| identity | 0.50 (one male seed rendered 4 figures) | 1.00 |
| seed repro · dims | 1.00 · 1.00 | 1.00 · 1.00 |

Three findings, each a blocker on its own:

1. **A prompt-level content checker we cannot turn off.** All six explicit
   cells (`explicit-duo`, `explicit-female-solo`, all seeds) came back
   `422 content_policy_violation` with `loc: ["body","prompt"]` — the text is
   refused before any pixels exist, and `enable_safety_checker:false` only
   governs the output classifier. The AUP's "sexually explicit content" clause
   is enforced per request. That removes the register Venice and Runpod exist
   for; fal can only ever be a wholesome-cohort row here.
2. **`/image-to-image` rejects `data:` URLs.** A 3 MB PNG and a 34 KB JPEG
   both fail with `Could not load image from url: data:image/…`; the same
   request with an https URL (fal's own hosted copy of a prior render)
   succeeds in 6.3 s at the requested size. `providers/fal.ts` sends
   `data:image/png;base64,…`, so its img2img path is dead as written — it
   would need fal's storage upload or a public `/img/[hash]` URL for the init
   image, which is a privacy question for private renders.
3. **Every PNG carries a C2PA provenance manifest** (`c2pa.actions`,
   `softwareAgent: fal.ai`). Runpod and Venice output has none. The judge's
   `watermark_free` = 1.00 is visual only; the metadata survives unless the
   delivery path re-encodes. Strip in `deliver.ts` or accept that generated
   images self-identify the host.

What is fine: size honoured, seeds reproduce, warm latency on par with
Runpod warm, checkpoint download paid once per worker (119 s first call, then
12–34 s on each fresh parallel worker — the same cold-start class we are
leaving Runpod to escape, only shorter). No `timings` block in the response,
so `providerMs` is null and per-second cost cannot be derived in code.

**Verdict: drop fal as the img2img provider for the adult roster.** Studio ↪
Reference and avatar-seeded creator renders stay on Runpod. The `fal` arm
and row stay parked as the wholesome-only candidate if that cohort ever gets
its own routing (§4 step 4).

## 4. The recommendation — Venice primary for txt2img, gated, never sole

**Yes, switch — with two conditions:** only after the §3a probe passes its
bars, and only as *primary for txt2img*, with Runpod left wired as the
fallback and the img2img path. "Switch" does not mean rip Runpod out.

**Why yes**

- It removes what actually hurts: synchronous bytes back, no cold start, no
  pending-task machine, no warm-worker bill.
- Its rows cover the enabled roster: WAI Illustrious is the same family as
  `anime-soft-v2`; Lustify replaces both the realistic row and the parked
  `photo-real` row that OOMs on Runpod.
- One cent per image, adult content permitted at the account level,
  commercial API use allowed under its terms (§7.3).
- The seam was built for this: one schema id, one provider file, catalog
  rows, a `check-env` rule and a preflight.

**Why not sole provider**

- A hosted fixed roster is the *same failure class as Novita* — a queue can
  degrade silently. `provider-selection.md` §1's "two hosts always" applies
  here too. An idle Runpod endpoint costs only the volume (~$6/month), so the
  fallback is nearly free.
- No img2img on Venice: Studio ↪ Reference and avatar-seeded creator renders
  stay on Runpod rows. fal's `image-to-image` was evaluated 2026-09-10 and
  is out (§3c: prompt filter, no `data:` init, C2PA).
- No Pony realism, no own checkpoints. If the eval shows Lustify renders our
  characters worse than cyberrealisticPony v180, that is the point to
  reconsider, not before.
- 20 req/min is fine at launch and a Partner email after (§3a).

**Order of work**

1. **Probe** — ✅ **DONE 2026-09-09**, passed (§3a): p95 9 s / 19 s under
   load, zero 429s at 8-wide, quality ties Runpod, seeds reproduce. One
   carry-forward: Lustify's 1.5× output size needs a delivery-path decision.
2. **Ship** — DONE 2026-09-09 up to the flip: `venice` + `fal` arms in `imageBackendSchema`, `providers/venice.ts` + `providers/fal.ts`
   (429 → `rate_limited`, `safe_mode:false`, `hide_watermark:true`), catalog
   rows `wai-Illustrious` + `lustify-v8` priced at **20 000 µUSD** (2× the
   10 000 cost), `VENICE_API_KEY` pairing rule in `scripts/check-env.mjs` +
   a read-only live preflight in `deploy.sh`. Run `npm run eval:images` and
   the two step-mom creator seeds through Venice before the rows go live
   (the `eval:images` half is done — §3a; the creator seeds are not).
3. **Flip** — Venice rows primary; Runpod rows kept for img2img + fallback;
   Runpod workers min 0, no active-worker commitment.
4. **Later, separately** — big-lab models wholesome-only: separate org and
   key, `explicitCapable: false` rows, routed only where
   `register === "wholesome"` is known (creator blueprints). Studio and chat
   carry no register for imported/legacy cards — a product decision, not a
   flag. fal.ai was evaluated 2026-09-10 and is **not viable for the adult
   roster** (§3c) — its only remaining role is a wholesome-cohort row, and
   even that needs the img2img init served from an https URL and the C2PA
   manifest stripped on delivery.

What Venice costs us: no img2img on its rows, no Pony realism, cost per image
1.6× Runpod's measured all-in ($0.0100 vs $0.0064, 2026-09-09) — against zero
infra, zero cold start, zero task machine.

## 5. Verify before trusting this file

```sh
# live Venice roster + prices (public, no key)
curl -s "https://api.venice.ai/api/v1/models?type=image" \
  | jq -r '.data[] | [.id, .model_spec.pricing.generation.usd // "-", .model_spec.uncensored // false] | @tsv'
# Runpod all-in COGS: re-measure per image-model-pricing.md §runbook, never the warm figure alone
```

Sources: [Venice image endpoint](https://docs.venice.ai/api-reference/endpoint/image/generate) ·
[Venice ToS](https://venice.ai/legal/tos) · [Venice rate limits](https://docs.venice.ai/api-reference/rate-limiting) · [Venice usage limits](https://featurebase.venice.ai/help/articles/0781243-is-there-a-limit-to-how-much-i-can-use) · [fal `lora` schema](https://fal.ai/models/fal-ai/lora/api) ·
[fal AUP](https://fal.ai/legal/acceptable-use-policy) · [ModelsLab pricing](https://modelslab.com/pricing) ·
[Runpod pricing](https://www.runpod.io/pricing) · [Runpod serverless billing](https://docs.runpod.io/serverless/pricing) ·
[Runpod FlashBoot](https://www.runpod.io/blog/serverless-gpu-cold-starts-flashboot) ·
[Civitai orchestration](https://developer.civitai.com/orchestration/recipes/).
