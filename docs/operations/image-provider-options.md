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
> Added 2026-09-11 from the owner Q&A: §3d Runpod cold-start anatomy (weights
> are NOT the bottleneck), §3e Venice limits + its edit endpoint as the img2img
> replacement, §3f Civitai Orchestration (evaluated, out), §4b the measured
> owner cost per image, §4c the "Venice while Runpod is cold" routing idea.
>
> **Re-verified 2026-09-11** against the live API and Venice's own docs: the
> $0.01 roster and its per-model caps, 20/60 req/min, ToS §7.3, the
> CSAM-only prohibition, the privacy statement (still silent on image bytes),
> a clean status page, and the six uncensored edit models at exactly the §3e
> prices. Three numbers were wrong and are fixed in place: the abuse guard
> (§3a), the WAI checkpoint version (§3b), and the big-lab price tiers (§3
> table). Three things this pass changed in code — see §3g.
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
| Venice (uncensored, bigger) | `krea-2-turbo`, `seedream-v4`, `seedream-v5-lite/pro`, `qwen-image-3`(`-pro`) | 0.05 where still flat | partial (aspect/resolution tiers) | no | flagged `uncensored: true` | sync | Quality upgrade candidates; not SDXL, no negative prompt |
| Venice (resold big-lab) | `grok-imagine-image` / `-2-0`, `nano-banana-2/-pro`, `gpt-image-2`, `gpt-image-1-5`, `recraft-v4-pro` | 0.26 / 0.29 flat; the rest now **tiered, not flat** | none | no | provider-filtered | sync | Confirms the big-lab price tier |
| **fal.ai** | `fal-ai/lora` — `model_name` = any HF id or checkpoint URL | per compute-second (≈ a cent/img, **verify**) | seed, negative, steps, guidance, **scheduler**, `enable_safety_checker` | yes (`/image-to-image`) | AUP bans CSAM, NCII, sexual violence "or any other … sexually explicit content" in a harm clause — no blanket ban, but vaguer than Venice | sync; first call on a new checkpoint pays a download — **measured §3c**: 119 s first call, warm 5.2–6.2 s, p95 30 s under load (fresh parallel workers 12–34 s) | Keeps *our* checkpoint AND seed AND size — but **measured 2026-09-10 (§3c): a prompt-level content checker rejects every explicit prompt (422 `content_policy_violation`) regardless of `enable_safety_checker:false`; `/image-to-image` rejects `data:` URLs outright; every PNG carries a C2PA manifest**. Civitai checkpoint URL needs `?token=<civitai api key>` (gitignored catalog only). No `timings` in the response, no usage API — cost not reconcilable from code |
| ModelsLab | community checkpoints by id | 0.0047 + $21–149/mo plan | yes | yes | undocumented | async | Cheapest on paper; quality/reliability reputation is mixed; plan-gated concurrency (5–15) |
| Novita | `/v3/async/txt2img` + `model_name` | 0.005 | all | yes | permitted | async; **queue never schedules** since 2026-08-28 | Dormant rows stay as a probe target (`./scripts/novita-doctor.sh`), not a plan |
| Civitai Orchestration | `textToImage` recipe, any Civitai-hosted checkpoint by AIR | ~0.005 (4–6 Buzz) | all, incl. clip skip, LoRA by AIR, 25 schedulers | yes (`sourceImage` + denoise) | **ToS §9.6 (eff. 2026-08-26) prohibits pornography / nudity in a sexual context**; prompt moderation (XGuard, Shieldstral) inside every workflow | async, `wait=` inline, webhooks | Best contract match on paper, cheapest hosted SDXL — and exiting adult content. §3f |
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
documented concurrency cap, no documented request timeout. Abuse guard:
**50 *failed* requests in 30 s, per model per key**, blocks that key for 30 s
(corrected 2026-09-11 against the published table — this line said 20, §3e
always said 50). Limits are exposed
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

Verified on Civitai 2026-09-09 (versions + licence flags re-read 2026-09-11):
`wai-Illustrious` = WAI-illustrious-SDXL (model 827184, Illustrious, 6.8 GB)
pinned by Venice to **version 1761560 = v14.0**, *not* the model's latest
(v17.0) — Venice's own `model_spec.modelSource` carries the
`?modelVersionId=` and that is the file to match; `lustify-v8` = LUSTIFY APEX
V8 (model 573152, **version 2808677**, SDXL 1.0, 6.48 GB,
`lustifyNSFWCheckpoint_apexV8.safetensors`); `lustify-v7`/`lustify-sdxl` =
older SDXL versions of the same model.
**Download both by version id, never "latest"** — on the Lustify side the
current v10 is a 12–25 GB Krea 2 build, the exact footprint that OOMed the
38 GB worker; on the WAI side "latest" is a different model than the one
Venice serves, so the look would not match across a failover (which is the
whole point of §3b). Both files are NSFW-flagged, so the download needs a
Civitai API token.

**Licence (Civitai flags):** both authors grant `Image` (sell generated
images) and `RentCivit` (Civitai may run generation) — **neither grants
`Rent`** (running the model as a generation service elsewhere) and Lustify
forbids derivatives. Strictly read, hosting either on Runpod is not a
permission we hold on paper; Venice hosts them regardless and the flag is
set loosely by hobby authors, but note it. The current Runpod pair
(cyberrealisticPony, novaAnimeXL) has not been checked the same way.

**Do they cohabit on the 4090?** Yes — two SDXL-class files, the same size
and architecture as the pair the 2026-09-03 residency bench measured: ~13 GB
VRAM + ~13 GB of the 38 GB worker RAM with both loaded, alternating renders
at 4.5–4.7 s, no eviction. These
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

### 3d. Runpod cold start — anatomy, measured 2026-09-10 (weights are NOT the bottleneck)

A validation-only job was sent to the live endpoint from scaled-to-zero: a
graph naming a checkpoint, UNET, CLIP and VAE that do not exist, so ComfyUI
rejects it before any weight is read and returns the lists it can see.

| phase | measured |
|---|---|
| Runpod scheduling a worker (`delayTime`) | **166 s** |
| container boot + ComfyUI start (`executionTime`, no render, no model load) | **72 s** |
| checkpoint read from the volume | **0 s** — none happened |

So the 200–275 s from zero is Runpod finding a machine plus ComfyUI booting;
the ~20 s volume read per checkpoint (§3b) is a fifth of it at most. Two of
the five workers were `THROTTLED` during the probe — 4090 hosts busy with
other tenants in US-IL-1 — which is part of the 166 s.

The same probe **verified the volume + symlinks** as the worker resolves them:
checkpoints `cyberrealisticPony_v180Coreshift`, `novaAnimeXL_ilV190`,
`ponyRealism_V23ULTRA`; `unet → diffusion_models`: `lustifyNSFWCheckpoint_v10Krea2`,
`miaomiaoHarem_anima16`, `novaAnimeAM_v40`, `realDream_animaV4`;
`clip → text_encoders`: `miaomiaoHarem_anima16_txt`, `qwen3vl_4b_fp8_scaled`,
`qwen_3_06b_base`; vae `qwen_image_vae`. Every catalog row's file is present.

**Therefore, what does NOT help:** baking checkpoints into the image (saves
≤ 20 s, adds a 15–20 GB image whose first pull on a fresh host took > 20 min
in Runpod's own golden path, needs the 20 GB container disk raised, and a
build/registry pipeline), Runpod's HF model cache (weights must be on
HuggingFace; ComfyUI does not read the HF cache dir — unverified symlink
spike), and the Model Repository (runtime-load path not yet documented).

**What does, per lever (ADA_24 = $1.10/h flex, $0.000306/s):**

| lever | effect | cost |
|---|---|---|
| widen the GPU pool (`ADA_32_PRO`, `AMPERE_24`) and/or a second DC | more hosts for the scheduler; attacks the 166 s | free; a second DC needs its own volume copy |
| `idleTimeout` 300 s (set 2026-09-10) | bursts inside a session never re-boot | ~$0.09 per idle tail |
| FlashBoot (on) | faster revive of a recently stopped worker | free; only with frequent traffic |
| scheduled active worker (`workers.min: 1` in peak hours via cron) | zero cold start inside the window — the "reserved, not warm, not cold" tier | ~$0.75–0.88/h with the active discount ≈ **$180/mo for 8 h/day** |
| always-on active worker | never cold | ~$550–650/mo |
| keep-alive pings | holds a flex worker at full flex rate | worse than an active worker |
| Venice primary for txt2img (§4) | cold start only ever hits img2img + fallback | — |

Recommended order: widen the pool → keep idle 300 → flip Venice primary →
add the peak-hours active worker only if img2img traffic shows a daily shape.
All four are endpoint configuration, none is code. None has been applied yet.

**What fits on the 4090 worker (24 GB VRAM, 38 GB RAM — the RAM staging is
the real ceiling):** two SDXL-class checkpoints resident (measured); Z-Image
/ Chroma / Flux.1-dev fp8 / SD3.5 / quantised Qwen-Image(-Edit) each fit
*alone* (estimates; Qwen-Image-Edit ≈ 1–2 min per edit vs 6 s + $0.04 on
Venice); Krea 2 rows need a separate 48 GB endpoint; Flux 2 Max / Seedream /
Nano Banana / GPT-Image are API-only. LoRAs are negligible (50–500 MB).

### 3e. Venice — the limits beyond throughput, and its img2img replacement

Published + measured (146 renders, 2026-09-09):

- **Rate:** 20 image req/min/key standard, 60 Partner (email api@venice.ai
  after "sustained demand"; adjustable). No published concurrency or daily
  cap. Abuse guard: 50 failed requests in 30 s blocks the key per model for
  30 s — a fast-failing deploy could lock us out briefly (the preflight
  catches a bad key first). Measured: 0 × 429 at `--par 8`, twice.
- **Latency shape:** inference 4–6 s always; the tail is **their queue**
  (`inferenceQueueTime` 33–48 s on 4/42 lustify cells at 4-wide; 3/42 WAI
  cells ~60 s first attempt then 6 s on retry). Budget one ~60 s outlier per
  ~15 renders. No cold start.
- **Synchronous only:** bytes in the HTTP reply, no job id, no polling — a
  dropped socket is a paid render we never receive.
- **Capability caps:** no img2img/inpaint on the SDXL rows; max side 1280;
  steps ≤ 30 (WAI) / 50 (lustify); ≤ 4 variants per JSON request; fixed
  roster (no own checkpoints, no LoRA on any roster model, no Pony realism);
  `sampler` ignored; prompt ≤ 1 500 chars on these rows; lustify returns 1.5×
  the requested size.
- **Reliability:** status page all-operational, no incidents in the 30 days
  to 2026-09-11; third-party monitoring only since 2026-05, so no long
  history. Structural risk = Novita's class (hosted fixed roster, opaque
  queue) — hence primary, never sole.
- **Content/privacy:** adult permitted at account level (only CSAM
  prohibited); `safe_mode:false` + `hide_watermark:true` required on every
  call (both sent). Venice states it does not store or log prompt/response
  content for inference; it says nothing specific about image bytes or what
  its GPU providers see in flight.
- **Business:** one key, one tier, no SLA; prices moved monthly during the
  survey; prepaid balance. `x-venice-balance-usd` rides on every response —
  a free low-balance alert hook we do not have yet.

**What Venice does instead of img2img — `POST /image/edit`.** It removed
SDXL img2img/inpaint (2025-05-19) and replaced them with instruction editing:
reference image + plain-language instruction, 24 editing models, of which six
are flagged uncensored:

| model | $/edit |
|---|---|
| `qwen-edit-uncensored` | 0.04 |
| `qwen-image-3-edit` | 0.04 |
| `qwen-image-3-pro-edit` | 0.05 |
| `seedream-v4-edit` | 0.05 |
| `seedream-v5-lite-edit` | 0.05 |
| `seedream-v5-pro-edit` | 0.06 |

This is almost certainly how Venice's own character agent keeps a face
consistent — not LoRA tags (no roster model exposes LoRA). For OUR need,
"generate images of the same character", not "denoise from these pixels":

1. **Text identity anchoring** — already shipped (`renderVisualIdentity` from
   the blueprint `visual`); free, provider-portable.
2. **Seed anchoring** — Venice seeds reproduce byte-for-byte (`seed_reproducible`
   1.00); same seed + one changed clause keeps composition for outfit /
   expression deltas. A camera-angle change drifts it (creator-flaws memo).
3. **Venice edit as the "same character, new scene" path** — 4–6× a render's
   price, prose instructions (own prompt seam), and the default edit model
   documents blocking explicit content, so the uncensored six must be probed on
   the register first. **Not measured.** Probe ≈ $1: six canonical avatars ×
   one scene instruction on `qwen-edit-uncensored` + `seedream-v5-lite-edit`,
   judged for `identity_match`.
4. **Runpod stays the true img2img path** (Studio ↪ Reference).
5. **Per-character LoRA** — the heavy version; Runpod-only; only if 3 falls short.

The lesson behind it: character consistency is a *semantic* problem (keep
this person) that instruction editors solve, not a *pixel* problem (start
from this image) that img2img half-solves. Write the product contract as the
outcome — "renders the pinned character in a described scene" — and judge it
by `identity_match` against the canonical avatar, and probe every hosted
feature on the explicit register before anything else.

### 3f. Civitai Orchestration — evaluated 2026-09-11, out for the adult roster

How it works: `POST https://orchestration.civitai.com/v2/consumer/recipes/textToImage`
(bearer token), async with `wait=` inline / polling / webhooks; backends are
Civitai's own workers plus fal, Google and ByteDance. The `textToImage`
recipe matches the whole §2 contract — checkpoint by AIR (any Civitai-hosted
file, i.e. our exact CyberRealistic Pony / Nova Anime), seed, negative,
steps, `cfgScale`, `clipSkip`, 25 schedulers incl. `dpM2MKarras`, img2img via
`sourceImage` + `sourceImageDenoiseStrenght`, LoRA via `additionalNetworks`.
Cost in Buzz per workflow (`WorkflowCost`); an SDXL image is ~4–6 Buzz ≈
**$0.005** at ~$1 per 1 000 Buzz — cheaper than Runpod all-in, half of Venice.

Why it is out, in order of weight:

1. **Exiting adult content.** ToS effective 2026-08-26 §9.6 prohibits
   "pornography and other mature audience content depicting nudity or
   explicit sexual acts" and "sexually explicit or suggestive content"; the
   April 2025 policy cuts, model shadowbans and the SFW "Civitai Green" spin-off
   point the same way (a widely-shared community post predicts NSFW gone
   within a year — opinion, but the terms already say it).
2. **Moderation is inside the API:** every workflow carries XGuard /
   Shieldstral prompt-moderation steps and outputs carry `nsfwLevel` +
   `blockedReason` — fal's failure mode with a tightening policy.
3. **Payment fragility:** open dispute with card processors since mid-2025;
   the Buzz split exists to route around them.
4. **Licence:** §6.1 grants a personal, non-commercial licence; reselling
   generation to end users is unaddressed (Venice's terms allow it).

Only fit: a wholesome-only cohort, where it would be the cheapest hosted
option running our exact checkpoints with img2img and seeds. Probe = a new
`civitai` provider arm + `eval:images`, ~a day + a few dollars of Buzz.

### 3g. What the 2026-09-11 re-verification changed in code

1. **The Venice preflight was a no-op on key validity.** It authenticated
   against `GET /models?type=image` on the belief that the endpoint returns a
   per-key view — it does not: that endpoint answers **200 with a bogus key and
   200 with no key at all** (both probed). Its `✓ key authenticates` line could
   never fail, so a revoked key would have deployed clean past a check written
   specifically to stop that. It now calls **`GET /api_keys/rate_limits`**, the
   one key-scoped endpoint an *inference* key may call ("the one exception in
   that group — it works with either key type"), which 401s on a bad key and
   returns `{ data: { accessPermitted, apiTier, balances: { USD, DIEM } } }`.
   So the same call also covers the low-balance alert this file asked for
   (§3e "a free low-balance alert hook we do not have yet"): **$0 or
   `accessPermitted: false` blocks the deploy, under $5 warns**. The row↔roster
   check stayed — that is all the public list is good for.
2. **The `x-venice-is-*` content headers ride on a 200 and we ignored them.**
   `x-venice-is-blurred` now **fails the render** (we send `safe_mode: false`,
   so a blurred image means the host overrode us — defective bytes the delivery
   tail would otherwise store and bill as clean; the caller refunds and purges).
   `x-venice-is-content-violation` / `-adult-model-content-violation` ride on
   `RenderMeta.safety` instead: our own fail-closed screen is the gate, and
   their behaviour on an *uncensored* roster model is unmeasured — the first
   time one fires on a live render is the moment to decide policy, and now it
   will be visible.
3. **Lustify's 1.5× output size is accepted, not downscaled — and recorded.**
   The extra resolution is free at the same $0.01, so the delivery-path decision
   §3a carried forward is "take the bytes". What had to change is the *record*:
   `generated_image.params` was written from the REQUEST, so a Lustify row would
   claim 832×1216 for a 1248×1824 PNG, and those params are read back as the
   reference dims a later img2img derives its size from. `deliver.ts` now
   decodes the dimensions off the bytes (provider-blind, one site, covering both
   the live path and the sweeper's late delivery).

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
   rows `wai-Illustrious` + `lustify-v8` priced at 20 000 µUSD (**wrong — 2× the
   10 000 cost against a 3× house margin; corrected to 30 000 at the flip**),
   a key-format rule for the `venice` credential in `scripts/check-catalog.mjs`
   (`HOSTED_IMAGE_KEY_RULES`, live only once a row is enabled) + a read-only
   live preflight in `deploy.sh`. **Correction 2026-09-11:** this step used to
   claim a "`VENICE_API_KEY` pairing rule in `scripts/check-env.mjs`" — there is
   none, and there should not be: the key lives in the (encrypted) image
   catalog, not the env, so the catalog rule above plus `check:venice` are its
   pre-deploy validation. `VENICE_API_KEY` in `scripts/.env` is harness-tier
   only (`eval:images` falls back to it when the catalog has no credential).
3. **Flip** — ✅ **DONE 2026-09-11** in the dev catalog; the encrypted per-env
   catalogs + the post-deploy reseed are the remaining half (below). What it
   took, beyond `enabled: true`:
   - **Order is the default.** There is no `default` flag anywhere: the house
     default is the FIRST ENABLED ROW IN CATALOG ORDER (`pickStudioModel` →
     `models[0]`; the clients do the same). So the flip is a reordering — both
     Venice rows moved above the Runpod rows, `lustify-v8` first so the default
     stays photoreal as it was on `realistic-v2`.
   - **Priced at 30 000 µUSD**, not the 20 000 the rows carried: `MARGIN_TARGET`
     is **3×** and `assertLiveCostsMeasured` refuses to write a catalog whose
     enabled rows sell under it. The rows' old 2× was the exact regression that
     assertion exists to catch.
   - **Both Runpod rows stay enabled** — they are the img2img path and the
     fallback, and at $0.0138 they remain the roster's cheapest.
   - **An explicit ↪ Reference now renders on the reference image's OWN model**
     (`studio/turns.ts`), and a reference against a row that cannot img2img is
     refused before the hold (`generate.ts` §2.5). Without the second half a
     reference request reached `veniceRender`, which throws — and three throws
     open the per-provider breaker for five minutes, so three ↪ taps would have
     taken all Venice generation offline.
   - **The default avatar-seeded img2img is consequently OFF** platform-wide:
     it requires the tier's own model to img2img, and that is now a Venice row.
     Identity rests on the server-composed visual identity + seed anchoring
     (§3e) — which is the direction that section already argued for. Putting an
     img2img-capable row first in catalog order restores it.
   - **Seeds had to be narrowed to Venice's range.** Venice documents `seed` as
     −999999999…999999999 and **400s** anything outside it; our seed ceiling was
     a bare `2 ** 31 - 1` copied to three sites, so roughly half of all FROZEN
     creator portrait seeds were out of range and those portraits failed with
     `Invalid request parameters`. Now ONE `SEED_MAX` in `providers/contract.ts`
     (the narrowest ceiling on the roster) imported by `providers/runpod.ts` and
     both mint sites in `creator-build.ts`, pinned by a test. No data migration:
     an existing cast member froze its Runpod model alongside its seed, and an
     int32 seed is still valid there.
   Verified live: `eval:images` 8/8 on both rows at $0.0100/img exactly, every
   quality axis 1.00; `probe:studio-e2e` 17/17 through the real app seam (real
   Venice render, the refusal, and a real Runpod img2img as the reference path);
   **`probe:creator-portrait` 14/14** — the two step-mom seeds, which is the
   gate step 2 below has been carrying since 2026-09-09. That probe is what
   caught the seed bug, and it is the check to re-run on any future image
   provider change (`npm run probe:creator-portrait`, a few tens of cents).

   **One open quality question, for the owner, not a blocker.** Both step-mom
   portraits came back `explicit = true` — including the **wholesome** control,
   whose image is fully clothed (tank top, cardigan, jeans) but framed
   cleavage-forward. `lustify-v8` is an NSFW photoreal checkpoint, so it
   sexualizes a wholesome character by default, and the screen then labels it.
   That label is not cosmetic: it drives the explicit gates in publishing and
   browse. Levers if it matters: soften the row's `qualityPrefix` (it currently
   ends `…, adult`), add the register to the negative for wholesome builds, or
   route `register: "wholesome"` builds to `wai-Illustrious` / a Runpod row.
4. **Per-env + deploy** — add both rows AND `credentials.venice` to
   `data/image-models.{staging,production}.enc.yaml` (`npm run catalog:edit`);
   neither encrypted catalog contains the Venice rows at all yet. `deploy.sh`
   validates and preflights them but **does not reseed an already-seeded env**,
   so each env needs a manual `npm run image-catalog:seed -- --force` with that
   env's `CHAR_SECRETS_KEY` after the deploy. Staging first.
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

## 4b. What one image costs the owner — measured, not estimated (2026-09-10)

| provider | $/image | how measured | confidence |
|---|---|---|---|
| Runpod serverless | **0.0064** all-in | endpoint bill for the matrix hour, 42 renders incl. one cold start: GPU 0.179 + fees 0.087 + disk 0.001 = $0.267 | measured |
| Venice | **0.0100** flat | balance 6.7285 → 5.2685 over 146 renders | measured |
| fal | ~0.006–0.007 | no usage API, no `timings` in the response; fal's $4.50/h H100 list × ~5.5 s | estimate |

What the headline hides: Runpod's 0.0064 is a *batch* number — warm GPU time
alone is ~0.0015, the rest is one cold start + the 300 s idle tail spread over
42 renders; **a single render from a cold endpoint is ~$0.10** (250 s ×
$0.000306 + fees), so at sparse traffic Runpod is the dearest of the three and
at steady traffic the cheapest. Venice's 0.0100 is exact every time (upscale,
bursts and retries billed nothing extra). Fixed: Runpod volume ~$6/mo; Venice
and fal nothing.

Margin at the current catalog sell prices:

| row | sell | cost | gross margin / image |
|---|---|---|---|
| `realistic-v2` (Runpod) | 0.0138 | 0.0064 | 0.0074 (54 %) |
| `wai-Illustrious` (Venice) | 0.0200 | 0.0100 | 0.0100 (50 %) |
| `lustify-v8` (Venice) | 0.0200 | 0.0100 | 0.0100 (50 %) |
| `fal-cyberrealistic` | 0.0200 | ~0.0065 est. | ~0.0135 est. — not shippable (§3c) |

**Catalog correction due:** the Runpod row declares `costMicroPerImage: 4600`
(GPU-only); the bill says 6 400, so its 3× target is really ~2.2× today.

## 4c. "Route to Venice while Runpod is cold, then to Runpod" — assessed

Sound as a *latency floor + cost floor* pair; three conditions and one verdict:

1. **Same look on both sides or the switch is visible** — today Venice serves
   WAI/Lustify and Runpod serves CyberRealistic/NovaAnime, so a character's
   second portrait would change face. Prerequisite = §3b (same two SDXL
   checkpoints on the volume). Seeds still won't cross pipelines; style will.
2. **Something must wake Runpod** — if every request goes to Venice, no worker
   ever warms. Needs a warm-up job (~$0.10 per wake) fired on the first
   request of a quiet period, amortised only if a second wave follows inside
   the 300 s idle.
3. **Readiness is cheap** — Runpod's endpoint `/health` returns idle / running
   / initializing counts; one GET before dispatch. **Route per batch, not per
   image**, or a four-portrait batch splits across pipelines.

Build cost: the catalog allows exactly ONE backend per row ("no failover
chain yet"); this needs a chain per row, a health probe in the dispatcher, a
wake path, and cost-plus reading the *served* backend's cost — a real change
to the render seam plus a re-run of the eval matrix.

| monthly images | Venice only | hybrid (optimistic) | saving |
|---|---|---|---|
| 10 000 | $100 | ~$50 | ~$50 |
| 100 000 | $1 000 | ~$400 | ~$600 |

**Verdict:** ship the static form first — Venice primary for txt2img, Runpod
for img2img + fallback on 429/5xx, §3b so a fallback is invisible. Add the
health-aware switch when the image bill is a few hundred dollars a month; the
wake trigger and per-batch routing are the two details to get right then.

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
[Civitai orchestration](https://developer.civitai.com/orchestration/recipes/) ·
[Civitai API reference](https://developer.civitai.com/orchestration/reference/) · [Civitai ToS](https://civitai.com/content/tos) ·
[Civitai policy adjustments 2025-04](https://civitai.com/articles/13632/policy-and-content-adjustments) ·
[Venice image edit](https://docs.venice.ai/api-reference/endpoint/image/edit) · [Venice status](https://veniceai-status.com/) ·
[Venice privacy](https://docs.venice.ai/overview/privacy) ·
[vLLM NVFP4 on Hopper (issue)](https://github.com/vllm-project/vllm/issues/49070).
