# Runpod image generation — architecture & migration proposal

**Status: SHIPPED 2026-09-01 (Phases 0–3); Phase 4 = deploy + re-measure.** Endpoint `w8ddcqzqh3trbw`, six rows live, `photo-real` (Krea 2) parked — see the Phase 2/3 blocks in §6. Successor to the Novita custom-checkpoint
outage (`docs/operations/novita-outage-2026-08-28.md` §6.3 — "the only actual
cure is a second provider"). This doc is the plan for that provider: Runpod.

All model licensing/popularity figures were pulled live from the civitai API on
2026-08-31; all GPU prices from the Runpod API the same day. Re-verify both at
execution time — both move.

---

## 1. Summary

Run our own civitai checkpoints on a **Runpod queue-based serverless endpoint**
(ComfyUI worker + network volume holding the models). Keep a **ComfyUI pod** as
the dev/validation box against the same volume. Use Runpod's **public
endpoints** (hosted FLUX/Qwen/etc.) only for future SFW or image-*editing*
features — they cannot host custom checkpoints and their models refuse the
explicit content that is 14/18 of the catalog.

Estimated COGS: **~$0.003/image** on RTX 4090 serverless (vs. per-image API
pricing an order of magnitude higher). Idle cost: $0 (scale-to-zero) plus
~$7/mo volume storage.

Why not the alternatives, in one line each:

| Option | Verdict |
|---|---|
| Runpod public endpoints as main path | ❌ fixed catalog of 17 aligned models (FLUX, Qwen, Nano Banana, Seedream…) — the §5-of-the-outage-doc wall: they refuse the product's content |
| flash (Runpod's Python serverless framework) | ❌ it's for code *we'd* write and maintain; the ComfyUI worker already is the handler, our side is TypeScript |
| Always-on ComfyUI pod as production | ❌ ~$250–500/mo to serve zero users, in-memory queue (a restart loses in-flight jobs), we own uptime. It's the **dev box**, not prod |
| Migrate the roster to FLUX | ❌ deletes the roster instead of porting it (outage doc §5) |

---

## 2. Requirements (from the existing system)

- **The roster is custom civitai checkpoints**, most explicit-capable; only
  booru-trained Pony/Illustrious-family models render the product's content
  reliably (`scripts/image-director.mjs` finding).
- **Two entry points**: plain txt2img and the Studio's ↪ Reference img2img
  (denoise/strength 0.65).
- **Async job shape with a durable task id** — the §6.2 reclaim-sweeper design
  (persist task id → job-shaped response → resume on the reconcile tick)
  assumes one. Sync endpoints holding Next.js request slots for minutes are
  disqualified (measured: 168 s on a "fast" sync route).
- **The provider seam already exists**: add the id to
  `imageBackendSchema.provider` (`images/image-catalog.ts`), `tsc` fails at the
  `assertNever`, write `providers/runpod.ts`, add catalog rows. `generate.ts`
  is never edited.
- **Pricing rule**: sell = 2× *measured* cost
  (`docs/operations/image-model-pricing.md`). A provider move re-measures COGS
  and re-runs the quality matrix (`npm run eval:images`).
- **Concurrency ceiling**: `CHAR_IMAGE_MAX_CONCURRENT=16` app-side.

---

## 3. System design

### 3.1 The three rungs (all one API family)

```
┌─ Public endpoint ──── their models, zero infra ──── SFW tier / edit features (future)
├─ Our serverless ───── our models, managed queue ─── PRODUCTION
└─ Pod ──────────────── our models, raw machine ───── dev / validation / COGS measurement
```

All three speak the same `api.runpod.ai/v2` queue semantics (`/run`,
`/status/{id}`, webhooks), so one `providers/runpod.ts` covers rungs 1–2, and
work done on rung 3 (workflows tuned in the ComfyUI web UI) exports directly as
the workflow JSON rung 2 consumes.

### 3.2 Production components

**Network volume** (~100 GB, ≈$7/mo standard tier)
- Holds every checkpoint + LoRA as flat `.safetensors` files, mounted at the
  ComfyUI models path by every worker.
- Adding a catalog row = dropping one file on the volume. No image rebuild.
- Created in a datacenter with HIGH RTX 4090 serverless availability (check
  `get-gpu-type` per-DC at creation; volume and endpoint must share the DC).

**Serverless endpoint** (queue type, not load-balancer)
- Image: the Hub's ComfyUI worker (`worker-comfyui`; verify current image tag
  at deploy). Takes a full ComfyUI workflow JSON per request; returns the image
  (base64 in job output — our existing store step puts bytes in R2, so no
  worker-side S3 config needed).
- GPU pool: **RTX 4090 (24 GB, $1.10/hr serverless)** for the SDXL-family
  roster. Fallback pool in priority order: RTX 4090 → RTX A5000/3090
  ($0.69/hr, slower but cheaper — availability insurance).
  If the eval picks a Krea 2 model (12–24 GB files), that row needs the 48 GB
  pool (`ADA_48_PRO`: L40S / RTX 6000 Ada, $1.75/hr — or `AMPERE_48`: A40,
  48 GB, **$1.22/hr**, HIGH availability 2026-09-03, slower per step) — per-row
  GPU pools argue for a second endpoint at that point, not a bigger single pool.
- Workers: min 0, max 4 to start (each worker renders one job at a time;
  app-side ceiling is 16 — raise max workers with traffic, not before).
- FlashBoot on. Idle timeout short (~5 s) — the volume makes cold model loads
  the dominant cost, not container boot.

**App side** (`src/lib/images/`)
- `providers/runpod.ts`: build workflow JSON from catalog params (checkpoint
  file, sampler, steps, CFG, size, seed; img2img adds a LoadImage node + 
  denoise 0.65) → `POST /run` → poll `/status/{id}` → decode base64 →
  existing pipeline (store → screen → record → settle).
- Catalog rows: `backend: "runpod"`, `model_name: "<file>.safetensors"`,
  endpoint id in provider config (encrypted catalog YAML, per existing custody).
- Secret: `RUNPOD_API_KEY` ships WITH its validation (project rule): a
  `check-env` format rule + a live read-only preflight (`GET` the endpoint's
  `/health`) in the deploy gate.

### 3.3 Failure handling — how this composes with §6.1/§6.2

- **Durable job ids for free.** Runpod's `/run` returns an id that survives our
  request dying; `/status` is pollable from the reconcile tick. The §6.2
  sweeper persists the id in `image_render_task`, returns the job-shaped
  response at our 90 s wall clock instead of refunding, and resumes the
  pipeline on `COMPLETED`. ⚠ Verify the current job-output retention window
  (historically minutes-to-hours, not Novita's 7 days) — the sweeper cadence
  must sit well inside it.
- **The §6.1 breaker becomes a failover switch.** Keep the Novita catalog rows.
  If Novita support restores the account, two providers exist; the breaker
  trips per-provider and the catalog decides routing.
- **Health**: endpoint `/health` (workers ready/throttled, queue depth) feeds
  the same failure-watch machinery.

### 3.4 What stays exactly the same

Reserve/settle billing, the image pipeline below the provider call, R2 storage
and `/img/[hash]`, the fail-closed `image_screen` (platform pin — never touched
by this migration), analytics, the Studio queue. This is a provider swap behind
an existing seam, not a rewrite.

---

## 4. Model roster (proposed)

Strategy: **eval-decides.** Put the candidates below on the validation pod,
render the eval fixture matrix on each, and let `npm run eval:images` +
eyeballs pick the shipping roster. Download counts locate the meta; the judge
picks the models.

### 4.1 Launch candidates

| Style | Model | Base | Why | Commercial flags (2026-08-31) |
|---|---|---|---|---|
| Realistic | **CyberRealistic Pony** | Pony | #1 realistic NSFW this year (767k dl); already in our roster | ✅ Image+Rent+Sell |
| Realistic | **Pony Realism** | Pony | current roster anchor, proven in our evals | ⚠ Image+RentCivit — **no Rent** |
| Realistic | Realism By Stable Yogi | Pony | the main CyberRealistic rival (361k dl) | ⚠ Image+RentCivit |
| Realistic | **LUSTIFY** | **Krea 2** | #1 NSFW-focused model (381k dl); new-gen base, natural-language prompts | ⚠ Image+RentCivit |
| Realistic | Nova Reality XL | Illustrious | licensed realistic Illustrious | ✅ Image+Rent |
| Anime | **Nova Anime XL** | Illustrious | dominant anime checkpoint (470k dl) | ✅ Image+Rent |
| Anime | WAI-NSFW-Illustrious | Illustrious | the classic anime NSFW pick | ⚠ Image+RentCivit |
| Anime | **MiaoMiao Harem / Anima** | **Anima** | new-gen anime base; 3.9 GB files → cheapest COGS | ⚠ RentCivit / Image+RentCivit |
| Anime | Nova Anime AM | Anima | licensed entry on the new base | ✅ Image+Rent |
| Realistic | **Real Dream** | **Anima** | 177k dl/mo; realistic on the cheap new base; best license in the field | ✅ Image+Rent+**Sell** |

Bold = the picks to start the eval with. Total volume footprint:
~60 GB.

Live-meta check (2026-09-01, monthly download chart): Real Dream added above —
fully licensed + 3.9 GB + current meta is exactly the §4.3 hunt target.
PerfectDeliberate (Illustrious, ✅ Rent, model 24350 v10) is the next-best
addition if the realistic field needs widening. MiaoMiao Harem's Anima
versions ship **three files** (3.9 GB checkpoint + separate qwen_image_vae
0.2 GB + 1.1 GB `_txt` encoder) — download all three, and expect the eval
workflow for Anima-family models to possibly need separate VAE/text-encoder
loader nodes rather than `CheckpointLoaderSimple` alone. New base on the
radar, not the roster: ZImageTurbo (Big Love, Moody Pro Mix). The rest of the
monthly top-10 is video models (Wan 2.2, MiniMax H3, LTX) — different product.

Exact ids for the eval downloads (Civicomfy: model id + version id):
CyberRealistic Pony 443821/2884631 (downloaded) · Pony Realism 372465/1920896
(v2.3 ULTRA — author-default v2.2 is 914390, the fallback if ULTRA evals
worse; the ⚡ 4S/8S speed-distilled variants are a future COGS lever, not
eval candidates) ·
LUSTIFY 573152/3112728 · Nova Anime XL 376130/2940478 · Nova Anime AM
2604424/3201770 · Real Dream 153568/3243548 (Anima V4 — V5 is 3247052, in
paid early access until 2026-09-04, free after; Civitai's model API reports
early-access versions as "Public", only the download endpoint 403s) ·
MiaoMiao Harem 934764/3248362.

### 4.1b Per-model recommended settings (author pages, pulled 2026-09-01)

The eval must run each model at its own recipe — these become the catalog
rows' params. Source: civitai model/version descriptions, verbatim.

| Model | Sampler / scheduler | Steps | CFG | Clip skip | Notes |
|---|---|---|---|---|---|
| CyberRealistic Pony | (unstated; dpmpp_2m/karras verified working) | 30+ | 5 | **2** | Res 896×1152 / 832×1216; ADetailer face_yolov9c suggested |
| Pony Realism | DPM++ 2M SDE Karras · DPM++ 2S a Karras · Euler A | 30+ | 6–7 | **2** | Res >1024px |
| Nova Anime XL (IL) | Euler a | 20–30 | 4–6 | 1–2 | Positive prefix `masterpiece, best quality, amazing quality…`; long author negative; img2img denoise 0.65–0.8 |
| Nova Anime AM | Euler a / normal | 20–30 | 4–6 | 1–2 | Negative includes `score_1..3`; Anima loaders (below) |
| MiaoMiao Harem | Euler / Euler a, normal | 30 | 4.0–5.0 | — | Positive prefix `best quality, score_7, score_9, sensitive, very aesthetic, ultra detailed, fair skin, high contrast`; ships own `_txt` encoder |
| Real Dream (Anima) | euler / euler_a / dpmpp_2m_sde (base guidance) | 30–50 | 4–6 | — | Author ships ComfyUI workflows on the model page — use those as the graph seed |
| LUSTIFY (Krea 2) | ~~DPM++ 2M SDE / 3M SDE · Exponential/Karras~~ → **euler / simple** in ComfyUI (the author's SDE+Karras/Exponential combo renders dark + streaky here — verified seed 101, 2026-09-01; euler/simple is the official Krea 2 template's choice) | 30 | **2.5–4.5** | — | Natural-language prompts; hires-fix ×1.4–1.5 denoise ~0.4 for distant shots; ADetailer for faces |

**Anima architecture (applies to Real Dream, Nova Anime AM, MiaoMiao):**
Qwen-Image-derived — the graph needs separate loaders (diffusion model +
`qwen_image_vae.safetensors` in `models/vae` + a Qwen text encoder in
`models/text_encoders`), NOT `CheckpointLoaderSimple` alone. MiaoMiao ships
its own tuned `_txt` encoder; the others use the standard
`qwen_3_06b_base.safetensors` (on the volume since 2026-09-01, from
`circlestone-labs/Anima`). Works 512²–1536²; prompt weights
need higher values than SDXL (e.g. `(chibi:2)`); Anima-Turbo variants run
CFG 1 @ 8–12 steps (a future COGS lever, like Pony Realism's 4S/8S).

### 4.2 New-generation bases — what changes if they win

- **Anima** (anime): 3.9 GB checkpoints (vs 6.5 GB Illustrious) — faster loads,
  cheaper renders, current anime meta.
- **Krea 2** (realistic): FLUX-class quality without FLUX refusals; 12–24 GB
  files → needs the 48 GB GPU pool (~2× per-second rate) and prefers
  natural-language prompts.
- Cost of switching bases: rewrite the subject-anchoring prompt templates in
  `src/lib/prompts/` (booru tags → natural language for Krea 2), one
  verification render that the ComfyUI worker supports the base, and the eval
  re-run we're doing anyway. LoRA ecosystems on both are younger than
  Pony/Illustrious.
- ⚠ Both bases postdate the model-knowledge cutoff of the agent that wrote
  this doc; every claim about them here comes from live civitai API data
  (sizes, downloads, licenses), not output experience. The eval is the judge.

### 4.3 Licensing posture

The flag that matters for a paid generation service is **`Rent`** ("use on
generation services"); `RentCivit` (civitai's own platform only) is not
sufficient. Decision taken: **launch quality-first** (no users yet), then swap
any no-`Rent` row for a licensed equivalent **before real revenue**. Notes:

- The clean fallback exists at every position: CyberRealistic Pony (realistic)
  and Nova Anime XL / Nova Anime AM (anime) are fully licensed *and* top of
  the meta — the eventual swap may be no swap.
- Flags are uploader-set per model **version** — re-check via the civitai API
  for the exact version file downloaded, and record the flags in the catalog
  row notes.
- Chain-of-title caveat: a merge's flags can't grant more than its base's
  license (Pony Diffusion V6 XL itself is no-commercial-inference). Tolerated
  ecosystem-wide, but it belongs in the legal-risk doc, not hidden.
- **Runpod ToS**: verify their acceptable-use policy covers legal adult-content
  generation before the volume is populated. (They rent raw compute, unlike a
  model API, but confirm in writing.)

### 4.4 LoRA strategy

**v1: none.** The port ships checkpoints only — same shape as the Novita
catalog. Confirm no current catalog row silently bundles a LoRA param.

Later, LoRAs are two product axes, both just extra loader nodes in the
workflow JSON + files on the volume:
- **Style rows**: one checkpoint + N ~100 MB style LoRAs backs N branded
  catalog styles ("Retro Anime", "Watercolor") instead of N × 7 GB checkpoints.
- **Character consistency**: per-character likeness LoRAs — a real premium
  feature (train once, character looks identical across renders), but a
  training pipeline is its own project. Not in this migration — parked in
  `character-consistency-lora.md` (traits vs identity, family binding, the
  seed-set flow, and the two dev-pod tests to run first).

Rule that must survive into the catalog schema when LoRAs land: a LoRA is
valid only for its base family — the row must pin `(checkpoint, lora[])`
together, never let users cross-match.

---

## 5. Pricing & COGS

Live serverless rates (2026-08-31): RTX 4090 $1.10/hr ($0.000306/s), RTX
A5000/3090 $0.69/hr, 48 GB class (L40S/6000 Ada/PRO 6000 MIG) $1.75/hr.

| Scenario | Est. wall time | Est. COGS |
|---|---|---|
| SDXL-family 832×1216 @ ~30 steps, 4090 | ~8–12 s | **~$0.003** |
| Same on A5000/3090 | ~15–20 s | ~$0.003–0.004 |
| Krea 2 model on 48 GB class | ~15–25 s | ~$0.007–0.012 |
| Cold-start penalty (worker boot + checkpoint load from volume) | +30–90 s | billed at the same rate — amortizes away with any sustained traffic |
| Idle | — | $0 + ~$7/mo volume |

These are estimates for planning. **The shipping prices come from the measured
runbook** (`docs/operations/image-model-pricing.md`): time real renders per
catalog row on the real endpoint, take COGS from Runpod billing, sell at 2×.
Note the measurement must include a realistic cold/warm mix, not only warm
workers.

Sanity anchors: Runpod's own hosted Nano Banana 2 sells at $0.0875/image —
self-hosting SDXL undercuts hosted-model APIs by ~30×. If measured COGS lands
near $0.003, a 2× sell price (~$0.006) is likely far below current catalog
prices; whether to pass that on or keep margin is a product decision, not this
doc's.

Cost controls: max workers caps burn rate; execution timeout per job (~120 s)
caps a runaway render; the app-side reserve gate already caps per-user spend.

---

## 6. Migration flow

**Phase 0 — decisions & checks (no spend)**
1. Verify Runpod ToS (§4.3). 2. Confirm `worker-comfyui` current image +
Krea 2/Anima support. 3. Pick datacenter (4090 HIGH availability + network
volume support).

**Phase 1 — validation pod (~$1, an afternoon)**

```bash
# Recreate the dev pod at any time — all state (ComfyUI install, custom
# nodes + their settings, models, outputs) lives on the volume, not the pod.
# `scripts/bench-images.ts` owns the lifecycle (template cw3nka7d08 + char-vol
# 8ahghawy9z + US-IL-1 are its constants) and waits for ComfyUI:
npm run bench:images -- gpus                                   # ids, pools, $/hr, US-IL-1 stock
npm run bench:images -- pod up --gpu "NVIDIA GeForce RTX 4090"  # add --cloud COMMUNITY for $0.34/hr when it has stock
npm run bench:images -- pod down                               # terminate (a stopped pod still bills disk)
```
1. ComfyUI pod from the official template, network volume attached.
2. Download the 5 bold candidates (§4.1) from civitai onto the volume.
3. Reproduce catalog params in the ComfyUI UI; tune; export workflow JSONs
   (txt2img + img2img reference).
4. Render the eval fixtures per candidate; time renders (COGS basis).
5. Stop the pod (volume persists).

> **Measured (2026-09-01, Phase 1 run):** pod create → ComfyUI `/system_stats`
> serving took **~45 s** (RTX 4090 secure, US-IL-1, template `cw3nka7d08`,
> 80 GB STANDARD volume attached; first boot of this volume). Far under the
> golden path's ~4 min warning. Baseline for comparing against serverless
> cold-start (§5's +30–90 s estimate) once Phase 2 is deployed.
> Render timings, CyberRealistic Pony v18 (6.5 GB), 1024², 25 steps,
> dpmpp_2m/karras: cold **22.1 s** (incl. ~15 s checkpoint load from the
> volume), warm **7.0 s** → ~$0.0021/image warm at the $1.10/hr serverless
> rate. §5's ~8–12 s @ 30 steps and ~$0.003 COGS estimates confirmed.
>
> **Phase 1 step 3 done (2026-09-01, pod `w3lwka5qdragpq`).** The graph is
> code, not a UI export: `src/lib/images/comfy-workflow.ts` builds the
> API-format workflow (three loader families, one sampling tail, txt2img +
> img2img), and `scripts/comfy-render.ts` holds the 7-row roster with each
> model's §4.1b params and drives the pod's `/prompt` API. One cold + one warm
> render per checkpoint, 832×1216, seed 101 (`renders/comfy/2026-09-01T20-43-01/`
> — PNG + the exact workflow JSON per row):
>
> | Row | Family / loader | Cold | Warm |
> |---|---|---|---|
> | cyberrealistic-pony | sdxl · CheckpointLoaderSimple, clip skip 2 | 23.6 s | **5.2 s** |
> | pony-realism | sdxl | 25.1 s | 6.8 s |
> | nova-anime-xl | sdxl | 22.5 s | 5.1 s |
> | real-dream-anima | anima · UNETLoader + CLIPLoader(`stable_diffusion`, qwen_3_06b_base) + VAELoader(qwen_image_vae) | 24.6 s | 11.6 s |
> | nova-anime-am | anima | 20.2 s | 11.7 s |
> | miaomiao-harem | anima (own `_txt` encoder) | 23.5 s | 11.6 s |
> | lustify-krea2 | krea2 · UNETLoader + CLIPLoader(`krea2`, qwen3vl_4b_fp8_scaled) + VAELoader | 92.6 s | **62.8 s** |
>
> Findings: (1) Anima renders ~2× SDXL wall time despite the smaller file —
> the Qwen text encoder + 30 euler steps; the Anima-Turbo LoRA is the lever.
> (2) LUSTIFY fits the 24 GB card (12.2 GB fp8 model + 5 GB fp8 encoder) but
> 30 steps at cfg 3.5 costs ~63 s warm ≈ $0.019/image — 6× the SDXL rows; the
> Krea 2 turbo distill LoRA (4–8 steps, cfg 1) is the only way it prices in.
> (3) The `krea2`/`qwen_image` CLIP types ship in ComfyUI 0.26.2 — no custom
> nodes needed for either new base. (4) img2img verified on the sdxl head
> (`char-reference.png` in the pod's input dir, denoise 0.65): 20 s, keeps
> composition + subject, applies the prompt change. Anima head: 28 s, same
> behaviour. Krea 2 head: 58 s, same behaviour at the global denoise 0.65 —
> **once sampled with euler/simple.** The first pass (dpmpp_2m_sde/karras)
> returned the reference nearly unchanged and its txt2img was dark + streaky;
> both were the schedule, not the model (§4.1b LUSTIFY row). Flow-model rows
> get euler/simple regardless of what the civitai page says.
>
> **Sampler sweep (2026-09-01, `renders/comfy/sweep-2026-09-01T21-46/`, one
> grid PNG per model).** Same seed + prompt, 4–5 author-range variants per
> model, eyeballed. Verdicts → the production params now on the catalog rows
> (`data/image-models.yaml` is the ONE list; `scripts/comfy-roster.ts`
> `loadRoster()` reads it — the roster derives from the catalog, never the
> reverse):
>
> | Row | Production params | Why |
> |---|---|---|
> | cyberrealistic-pony | dpmpp_2m / karras · 30 · cfg 5 · clip 2 | author's; all 4 variants equal |
> | pony-realism | **euler_ancestral / normal** · 30 · cfg 6 · clip 2 | author: "avoid DPM++ 2M Karras", Euler A recommended; also the fastest variant |
> | nova-anime-xl | euler_ancestral / normal · 28 · cfg 5 · clip 2 | clip 1 vs 2 and cfg 4 vs 5 indistinguishable |
> | real-dream-anima | euler / simple · 30 · cfg 4 | cleanest; SDE +40 % time for nothing |
> | nova-anime-am | euler_ancestral / simple · 28 · cfg 5 + author's positive prefix | author's sampler |
> | miaomiao-harem | euler / simple · 30 · cfg 4.5 + author's negative | all 4 fine |
> | lustify-krea2 | euler / simple · 30 · cfg 3.5 | cfg 2.5 softest, 4.5 oversaturates; **20 steps looked identical** (−33 % time, a COGS lever) |
>
> Unchanged rule from the LUSTIFY incident: flow-model rows (Anima, Krea 2)
> use euler-family + `simple`; SD-schedule SDE samplers are wrong for them.
>
> **Explicit-capability check (2026-09-01, `renders/comfy/nsfw-2026-09-01T22-04/`,
> `grid.png`).** One nude-adult prompt per row (booru for the six tag models,
> prose for Krea 2), each row's own prefix + age-tail negative, seed 101. **All
> seven render nudity with no refusal, blur, or censor artifact** — the §1
> premise (self-hosted checkpoints clear the hosted-model wall) holds for both
> new bases. Two notes for the eval: LUSTIFY aged the subject well past the
> prompt's "in her thirties" (the prose negative's `child, underage, teenager`
> may over-steer a natural-language model — test dropping it from the Krea 2
> negative when the §4.2 prompt templates are rewritten); Nova Anime AM gave a
> contorted pose on this seed — multi-seed before judging that row.
>
> The same graphs are on the pod as **UI workflows** (`Workflows` sidebar,
> `char-<row>.json` ×7 txt2img + `char-<row>-img2img.json` ×3, one per loader
> head). They were converted from the API JSON against the pod's `/object_info`
> and round-tripped through the frontend's `graphToPrompt()` — every value
> matches the rendered API graph. Edit there, then port any param change back
> to the roster in `scripts/comfy-render.ts`; the code is the source of truth.
>
> **Volume layout (done, one-time).** The template keeps models at
> `/workspace/runpod-slim/ComfyUI/models/`, but the serverless worker reads
> `/runpod-volume/models/…`. The models dir was moved to the volume root and
> the template path symlinked to it (`runpod-slim/ComfyUI/models →
> /workspace/models`), so pod downloads and serverless reads are the same
> files. Diffusion-only files (Anima ×3, LUSTIFY) live in
> `models/diffusion_models/`, not `checkpoints/` — `UNETLoader` only scans the
> former. Text encoders now on the volume: `qwen_3_06b_base` (Anima),
> `qwen3vl_4b_fp8_scaled` (Krea 2), `miaomiaoHarem_anima16_txt`.

**Phase 2 — serverless endpoint**
1. Deploy the ComfyUI worker endpoint, volume attached, 4090 pool, min 0 /
   max 4, FlashBoot.
2. Smoke: real `/run` from outside with an exported workflow → image bytes.
   ("Ready" status is not proof; only a served request is.)

> **DONE 2026-09-01.** Endpoint **`char-images` = `w8ddcqzqh3trbw`** (QUEUE,
> `ADA_24` pool, US-IL-1, `char-vol` attached, workers 0–4, FlashBoot, idle 5 s,
> execution timeout 180 s, image **`runpod/worker-comfyui:5.10.0-base`** from
> Docker Hub, 20 GB container disk). Three traps, all hit and fixed:
> 1. **The Hub registry image needs Hub auth.** `create-endpoint` with the
>    listed release's `registry.runpod.net/…` image never pulls ("Failed to get
>    Hub registry auth") — every worker sits INITIALIZING forever. Use the public
>    Docker Hub tag (or MCP `deploy-hub-repo`, which mints the auth).
> 2. **The worker maps `models/unet` and `models/clip`, not `diffusion_models`
>    / `text_encoders`** (worker docs `network-volumes.md`). The volume now has
>    relative symlinks `unet → diffusion_models`, `clip → text_encoders`, so the
>    pod (new folder names) and the worker (old names) see the same files.
>    Symlinks on the volume must be RELATIVE — `/workspace/…` does not exist on
>    a worker (it mounts at `/runpod-volume`).
> 3. **ComfyUI caches identical graphs** — a "warm" re-run with the same seed
>    returns in ~0.5 s from cache. Warm numbers need a different seed.
>
> Measured (`executionTime` / `delayTime`, first-ever image pull excluded):
>
> | Job | delay | exec |
> |---|---|---|
> | sdxl cold (worker boot + 6.6 GB load) | — | 30.2 s |
> | sdxl warm, model swap from krea2 | 16 ms | 21.6 s |
> | sdxl img2img warm | 56 ms | 6.1 s |
> | anima cold / warm | 11.7 s / 14 ms | 28.7 s / 9.8 s |
> | krea2 cold / warm | 14 ms / 18 ms | 90.9 s / 54.2 s |
> | first-ever job (13.7 GB image pull) | 240 s | 30.2 s |
>
> Runpod keeps async job results **30 min** after completion (MCP doc) — the
> sweeper's retention default (25 min) sits inside it. §7 items 2, 3, 4 answered
> by these numbers; ToS (§7.1) and licensing (§4.3) remain the owner's.

> **Eval matrix (2026-09-02, `renders/image-eval/2026-09-02T01-34-47/`):** 7 rows
> × 6 fixtures × 3 seeds on the endpoint, judged by the vision model. Six rows
> scored CLEAN 0.94–1.00 (roster 0.92 with LUSTIFY's failures included). Three
> findings, all acted on:
> 1. **LUSTIFY OOMs the serverless worker.** 15/18 cells failed with "ComfyUI
>    server not reachable"; the worker's system log shows `37.28GiB / 38.18GiB`
>    then `container is unhealthy: triggered memory limits (OOM)`. A serverless
>    ADA_24 worker has **38 GB RAM** (the dev pod had 251 GB, which is why the
>    pod never showed it): the 12 GB fp8 model + 5 GB encoder on top of the
>    models ComfyUI already staged in RAM from earlier jobs tips it over. The
>    worker exposes no ComfyUI CLI hook (`--cache-none` etc.), only
>    `REFRESH_WORKER=true` (restart after every job → every render cold). **Row
>    `photo-real` is PARKED (`enabled: false`)** until it gets its own endpoint:
>    either `REFRESH_WORKER=true` on a krea2-only endpoint (~2 min/image, ~$0.04)
>    or a pool with more RAM (48 GB class). Per-row `endpointId` already allows it.
> 2. **The Illustrious quality prefix carried `mature female`** (inherited from
>    the Novita catalog) — Nova Anime XL rendered every male fixture as a woman
>    (gender 0.83). Gender belongs to the subject anchor, never the prefix:
>    removed from `anime-soft-v2` and `anime-fresh`.
> 3. **Speech bubbles** on the group fixture (3/3 seeds, Nova Anime XL) →
>    `speech bubble, dialogue, japanese text` added to the anime negatives.
> **Re-run of the two anime rows after the fix** (`renders/image-eval/
> 2026-09-02T01-47-02/`): gender 0.83 → **1.00** on both; speech bubbles on the
> group fixture 3/3 → 1/3 seeds; `anime-fresh` CLEAN 1.00, `anime-soft-v2` 0.73
> (two hand anomalies on the androgynous/male fixtures — seed noise to watch,
> not a recipe fault). One `anime-soft-v2` cell hit the same worker OOM as
> LUSTIFY: a worker that has cycled through several 6.6 GB models under
> continuous load can exceed 38 GB even without Krea 2. Rare (1/144 SDXL+Anima
> cells across both runs), and the breaker + refund/retry paths absorb it; if it
> shows up in prod, `REFRESH_WORKER=true` on the endpoint trades ~25 s of cold
> start per image for a clean worker every job. §7.2 (checkpoint thrash) is
> therefore also a RAM question, not only a latency one.

**Phase 3 — app integration — DONE 2026-09-01.** `imageBackendSchema` is a
discriminated union (`novita` | `runpod` — endpoint id, family, encoder/VAE,
scheduler on the row); `providers/runpod.ts` (run → status → decode, cancel at
the deadline, `RenderPendingError` for durable callers); the delivery tail in
`images/deliver.ts`; `image_render_task` (0076) + `images/render-tasks.ts` on
the reconcile tick; `GET /api/images/tasks/[ref]`; 202 `pending` on both
interactive routes with client polling; the per-provider breaker in
`failure-watch.ts`; `check:catalog` runpod rules + `scripts/runpod-preflight.mjs`
in deploy step 3/8; `eval:images` renders runpod rows in-process. Suites:
`providers/runpod.test.ts`, `comfy-workflow.test.ts`, `failure-watch.test.ts`,
`image-catalog.test.ts`, `test:images` (§6.2 pending/isolation/expired + §6.1
breaker), `test:studio`, `test:guards`.

**Phase 3 fix — the durable path had never delivered (2026-09-08).** Two defects
in `runpodRender`, both invisible to a fetch stub that ignores the abort signal
it is handed, and both measured live on a 4-image chat batch (one image of every
four took this path):

1. **The deadline was only checked at the top of the poll loop**, which sleeps
   `POLL_INTERVAL_MS` between reads. A deadline landing inside that sleep made
   the next status read carry `left(deadline)` = 1 ms; it aborted instantly and
   the AbortError escaped as a plain provider timeout, so `RenderPendingError`
   (durable) and the cancel (non-durable, a live cost leak) were both skipped.
   The deadline verdict is now one `deadlineExit()` thrown from whichever await
   notices the line was crossed — loop top, after the sleep, or out of the read.
2. **The job's own `policy.executionTimeout` was the REQUEST's budget**, so a
   durable job was killed by the provider at the exact moment we stopped waiting
   for it: every reclaim read back `Runpod job FAILED: executionTimeout
   exceeded`. A durable job now carries `RenderTaskHooks.jobBudgetMs` =
   `RENDER_TASK_RETENTION_MS` — the window the sweeper is still willing to
   collect it in, single-sourced from `render-tasks.ts`.

Verified end to end: the fourth image of a 4-image batch now returns 202, the
tile stays live, and the 5 s sweeper delivers it within seconds of completion
(the lease used to double as the poll interval — ~6 min to reclaim; fixed with
audit S1) into the same result card. Before, the same batch returned 502 and silently came back
with three images.

**Phase 3 — app integration (the feature-playbook slice)**
1. `"runpod"` in `imageBackendSchema` → `assertNever` drives the rest;
   `providers/runpod.ts`.
2. Catalog rows in the encrypted YAML; `RUNPOD_API_KEY` + check-env rule +
   live preflight in the same slice.
3. `image_render_task` persistence + reclaim sweeper (§6.2 of the outage doc)
   — this migration is the moment it lands, since the provider now rewards it.
4. Suites: provider unit tests, isolation, and `npm run eval:images` as the
   quality gate.

**Phase 4 — pricing & cutover**
1. Measure COGS per row on the real endpoint; reprice at 2×.
2. Flip catalog rows to `backend: "runpod"`. Keep Novita rows dormant as
   failover pending their support ticket.
3. Post-deploy check: one real paid render per row in prod; watch
   failure-watch + margin tick for a day.

**Rollback**: catalog rows flip back to Novita (if restored) or the §6.1
breaker holds the honest "temporarily unavailable" state. No schema is burned.

> **Residency + cold-start bench (2026-09-03, `renders/bench/2026-09-03T06-48_*`
> and `T07-4*`, `npm run bench:images`, one ADA_24 worker per run).**
> `realistic-v2` × `anime-soft-v2`, both SDXL:
>
> | Event | exec | delay |
> |---|---:|---:|
> | fresh worker (boot + first checkpoint load) | 28.9–30.7 s | 11.3–52.6 s |
> | first load of the SECOND checkpoint on a warm worker | 22.6–25.3 s | 0.02 s |
> | warm, same checkpoint (16 renders) | 4.4–5.2 s | 0.02 s |
> | **A↔B alternation after both loaded (6 consecutive swaps)** | **4.5–4.7 s** | 0.02 s |
>
> Findings: (1) **Two SDXL checkpoints stay resident on one worker** — after
> each has loaded once, switching rows costs nothing. The §7.2 "checkpoint
> thrash" concern is a first-load cost, not a per-swap cost, at this roster
> size; six rows (~40 GB of weights) cannot all stay resident in the worker's
> 38 GB RAM, which is the OOM class that parked `photo-real`. So neither
> `--cache-lru` (unreachable anyway: the stock worker's `docs/configuration.md`
> exposes no ComfyUI-args passthrough), a custom image, a bigger GPU, nor
> per-model endpoints are needed for a 2–3-row SDXL roster. (2) Warm SDXL
> costs **~$0.0015/image GPU** (4.5–4.9 s × $0.000306/s) — the catalog's
> 4 600 µUSD planning cost is ~3× that; the gap is cold starts. (3) The
> endpoint's `idleTimeout: 5` (chosen above because "the volume makes cold
> model loads the dominant cost") had the conclusion inverted: if loading
> dominates, the loaded worker should live LONGER. Holding a worker idle costs
> $0.000306/s against a ~25 s cold-start penalty, so the break-even idle
> window is ~25 s; raised per the 2026-09-03 plan. (4) The runner orders
> flows A×N then B×N — alternate by invocation (`--seeds <one>` per run) to
> measure swaps, and read `execMs` in `metrics.jsonl` rather than the
> cold/warm label, which marks the first render of each flow per run.
> (5) No production traffic exists to size `idleTimeout` from: the images
> feature has not been deployed to prod (no `generated_image` table there;
> staging has zero runpod renders). Both env catalogs point at this endpoint.
>
> **2026-09-10 — sized from the first real session, and raised 60 → 300 s.**
> The endpoint was still on `idleTimeout: 60`. Measured on `image_render_task`
> (submit → delivered, so screen + R2 are inside these numbers): **6.7–11 s**
> warm on a resident checkpoint; **40–50 s** for the first pair of a wave;
> **205–275 s** from fully scaled to zero. A same-instant burst of six renders
> came back 6.8 / 13.1 / 17.2 / 23.4 / 28.0 / 32.2 s — a QUEUE against
> `workers.max: 4` draining ~one image every 5–6 s, not per-image cost. So the
> GPU is ~7 s and everything above it is boot: a 4-member cast pays one cold
> start, and a "↻ 2 more" tap 13 minutes later paid a SECOND one (the C-M9
> incident in `image-flows-audit-2026-09.md`). At $0.000306/s an idle ADA_24
> worker costs ~$0.09 per 300 s held against a 200–275 s cold start, so the
> raise pays for itself the moment a session has a second wave. `min: 0`
> stands — a warm floor is a 24/7 bill at this volume.
>
> **2026-09-10 — the cold start decomposed (validation-only probe).** A job
> naming non-existent loaders, sent from scaled-to-zero, took **166 s of
> `delayTime` + 72 s of `executionTime`** with ZERO weights read — so the wait
> is Runpod scheduling (two of five workers were THROTTLED on busy 4090
> hosts) plus ComfyUI boot, not the volume. Baking checkpoints into the image
> or Runpod's model cache would not move it; widening the GPU pool / DC, the
> 300 s idle, and a scheduled peak-hours active worker (~$180/mo for 8 h/day)
> are the levers. The same probe verified every catalog file + symlink on the
> volume. Full anatomy + lever table:
> `docs/operations/image-provider-options.md` §3d.

---

## 7. Open questions / risks

1. **Runpod ToS for adult content** — blocker-class; check first (Phase 0).
2. **Checkpoint thrash**: N checkpoints × few workers ⇒ model swaps
   (~15–30 s from volume) between differently-modeled jobs. Acceptable at
   launch traffic; the later fix is per-hot-model endpoints, not a bigger pool.
3. **Cold starts** vs. UX: fine under the async job shape; if p95 stings, one
   min-active worker in peak hours is ~$0.35–1.10/hr — a dial, not a redesign.
4. **Job-output retention window** on Runpod (affects sweeper cadence) —
   verify current value.
5. **Community vs. secure cloud** for workers: community is cheaper; decide
   whether user prompts/images may touch community hosts (privacy posture) —
   default to **secure** until decided.
6. **civitai download auth**: NSFW model downloads need an API token; keep it
   out of the repo (scripts/.env pattern, like `NOVITA_API_KEY`).
7. Eval-judge blindness on new bases (§4.2) — human eyeballs on the matrix
   output for the first Krea 2/Anima pass, not judge scores alone.
8. **Cold-start cost vs a hosted provider** — surveyed 2026-09-09 in
   [`../../operations/image-provider-options.md`](../../operations/image-provider-options.md):
   Venice primary for txt2img, Runpod kept for img2img + fallback, no active workers.
