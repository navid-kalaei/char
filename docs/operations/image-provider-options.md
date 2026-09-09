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
> workers. Venice: 20 image req/min standard, 60 on Partner, latency
> unmeasured (§3a has the probe). Big-lab models (OpenAI, Gemini/Nano Banana, Grok) are a quality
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
| **Runpod serverless** (current) | our ComfyUI graphs, own checkpoints | **0.0046** all-in (0.0015 warm) | all | yes | ours to decide | 11–53 s cold + 20 s first checkpoint load; async job | The only option with *our* checkpoints (cyberrealisticPony v180, novaAnimeXL). Active worker ≈ $0.69–1.10/hr, 20–32 % off flex — ~$500/mo |
| **Venice** | `wai-Illustrious`, `lustify-v8`, `lustify-sdxl`, `chroma` | **0.01** flat | seed, negative, steps (max 30 on WAI), cfg, w/h ≤ 1280 | **no** (inpaint removed 2025-05-19) | permitted; only CSAM prohibited; `safe_mode:false` + `hide_watermark:true` must be sent | synchronous HTTP, bytes in the response | Fixed roster — cannot upload our checkpoints. WAI = same Illustrious family as `anime-soft-v2`; Lustify = our parked `photo-real` row at half the cost, no OOM. Commercial API use allowed if end users are bound by equivalent terms (ToS §7.3) |
| Venice (uncensored, bigger) | `krea-2-turbo`, `seedream-v5-lite/pro`, `qwen-image-3` | 0.04–0.06 | partial (aspect/resolution tiers) | no | flagged `uncensored: true` | sync | Quality upgrade candidates; not SDXL, no negative prompt |
| Venice (resold big-lab) | `grok-imagine-image` / `-2-0`, `nano-banana-2/-pro`, `gpt-image-2` | 0.03 / 0.07 · 0.10 / 0.18 · 0.27 | none | no | provider-filtered | sync | Confirms the big-lab price tier |
| **fal.ai** | `fal-ai/lora` — `model_name` = any HF id or checkpoint URL | per compute-second (≈ a cent/img, **verify**) | seed, negative, steps, guidance, **scheduler**, `enable_safety_checker` | yes (`/image-to-image`) | AUP bans CSAM, NCII, sexual violence "or any other … sexually explicit content" in a harm clause — no blanket ban, but vaguer than Venice | sync; first call on a new checkpoint pays a download | The only hosted option that keeps *our* checkpoints AND img2img AND seed. Civitai downloads need a token |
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

**Latency: NOT measured.** Venice publishes no per-image timing and no key
exists in this project, so nothing here is a number we own. What is known:
the endpoint is synchronous (bytes in the response, no polling), the roster
is hosted on a shared warm pool (no cold start visible to the caller), and an
SDXL render at ≤30 steps is 4–6 s of GPU time by our own Runpod measurement.
Expect low single-digit seconds warm plus whatever queueing their pool has;
expect it to be *worse than Runpod warm and far better than Runpod cold*.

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
  stay on Runpod rows until fal's `image-to-image` is evaluated.
- No Pony realism, no own checkpoints. If the eval shows Lustify renders our
  characters worse than cyberrealisticPony v180, that is the point to
  reconsider, not before.
- 20 req/min is fine at launch and a Partner email after (§3a).

**Order of work**

1. **Probe** — buy the key, run the §3a loop. **Stop here** if p95 is poor or
   it 429s at 8-wide.
2. **Ship** — DONE 2026-09-09 up to the flip: `venice` + `fal` arms in `imageBackendSchema`, `providers/venice.ts` + `providers/fal.ts`
   (429 → `rate_limited`, `safe_mode:false`, `hide_watermark:true`), catalog
   rows `wai-Illustrious` + `lustify-v8` priced at **20 000 µUSD** (2× the
   10 000 cost), `VENICE_API_KEY` pairing rule in `scripts/check-env.mjs` +
   a read-only live preflight in `deploy.sh`. Run `npm run eval:images` and
   the two step-mom creator seeds through Venice before the rows go live.
3. **Flip** — Venice rows primary; Runpod rows kept for img2img + fallback;
   Runpod workers min 0, no active-worker commitment.
4. **Later, separately** — big-lab models wholesome-only: separate org and
   key, `explicitCapable: false` rows, routed only where
   `register === "wholesome"` is known (creator blueprints). Studio and chat
   carry no register for imported/legacy cards — a product decision, not a
   flag. fal.ai as the img2img provider is its own evaluation.

What Venice costs us: no img2img on its rows, no Pony realism, cost per image
2.2× Runpod's all-in — against zero infra, zero cold start, zero task machine.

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
