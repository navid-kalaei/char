# Venice.ai pricing & margin research

Competitive research, not our own pricing. Compares Venice.ai's per-image and
per-video sell prices against the best publicly available direct/wholesale
reference price for the same underlying model, to see where their margin
actually sits. Compiled 2026-08-03 via web research — re-check before relying
on any single number, this whole market reprices monthly.

Context: our own image pricing rule (sell = 2× measured Novita cost) lives in
`docs/operations/image-model-pricing.md`. This doc exists to compare that
approach against a competitor, not to inform our own catalog.

## Method & caveats

- "Reference price" = the cheapest credible publicly-quoted direct-from-lab or
  major-aggregator (fal/Replicate/OpenRouter) price found for the same model.
  It is **not** Venice's actual COGS — Venice may have enterprise/wholesale
  rates below any public figure, which would make real margin lower than
  shown here for every row.
- Multiple = Venice sell ÷ reference price. ">1×" is margin *beyond* what the
  reference price already contains (which itself includes the lab's or
  aggregator's own margin over raw compute).
- Video pricing is dynamic (resolution × duration × audio), not a flat rate —
  Venice's own docs point to a runtime quote API rather than a price list.
  Video multiples below are rough, derived from range endpoints, not exact.
- Sources are inline per section; re-search before updating, prices in this
  market move fast.

## Master margin matrix

Every model/platform in this doc, one row each: who's selling it, what the
same generation costs bought directly from its base provider (see "Base
providers" below), what the platform sells it for, and the resulting margin.
This is the quick-lookup table — the sections after it are the backing
research and the caveats on each number. `—` means not established; treat
those rows as open questions, not zeros.

### Images — Venice AI

| Model | Base provider | Baseline price | Venice sell | Margin |
| --- | --- | --- | --- | --- |
| Lustify v8 / v7, Lustify SDXL, Chroma, Venice SD35, Z-Image Turbo, Anime (WAI) | open-weight (Illustrious/SDXL/Pony family) via Novita-class GPU inference | $0.005/image (our own measured Novita cost) | $0.01/image | ~2× |
| Flux 2 Pro | Black Forest Labs | $0.03/MP (BFL direct) | $0.03/image | ~1× |
| Flux 2 Max | Black Forest Labs | ~$0.07/MP (BFL direct) | $0.09/image | ~1.3× |
| Ideogram V4 | Ideogram | $0.06 (Default tier, direct) | $0.06/image | 1× |
| Recraft V4 | Recraft | ~$0.04 (direct) | $0.05/image | ~1.25× |
| Recraft V4 Pro | Recraft | — | $0.29/image | — |
| Krea 2 Turbo | Krea | $0.015 (direct) | $0.04–0.06/image | ~2.7–4× |
| Krea v2 Medium | Krea | $0.03 (direct) | $0.04/image | ~1.3× |
| Krea v2 Large | Krea | $0.06 (direct) | $0.07/image | ~1.2× |
| Wan 2.7 | Alibaba | $0.03 (fal/direct) | $0.037/image | ~1.2× |
| Wan 2.7 Pro | Alibaba | $0.075 (direct) | $0.094/image | ~1.25× |
| Luma Uni-1 | Luma AI | $0.04–0.09 (direct, output-dependent) | $0.05/image | ~1× |
| Luma Uni-1 Max | Luma AI | $0.10 (direct) | $0.12/image | ~1.2× |
| Background Remover | Bria AI | $0.018 (direct) | $0.03/image | ~1.67× |
| Grok Imagine (standard) | xAI | $0.02 (direct) | $0.03–0.04/image | ~1.5–2× |
| Grok Imagine HQ ("pro") | xAI | $0.07 (direct) | $0.06–0.09/image | ~1–1.3× |
| Qwen Image 2 | Alibaba | $0.025 (Replicate retail) | $0.05/image | ~2× |
| Seedream V5 Pro | ByteDance | $0.04 (Replicate retail) | $0.06–0.11/image | up to ~2.75× |
| Hunyuan Image 3.0 | Tencent | $0.10 (Replicate retail) | $0.09/image | **under 1×** |
| GPT Image 1.5 | OpenAI | $0.009–$0.20 (direct, tiered) | $0.26/image flat | above OpenAI's own top tier; ~24× its low tier |
| Nano Banana Pro | Google | $0.134–$0.24 (direct) | $0.18–0.35/image | up to ~3.5× vs. cheap third-party wholesale |
| Nano Banana 2 | Google | ~$0.039 (predecessor direct) | $0.10–0.19/image | ~2.5–5× |

### Images — other NSFW/anime platforms

| Model | Base provider | Baseline price | Platform sell | Margin |
| --- | --- | --- | --- | --- |
| Mage.space Basic tier (SD/SDXL/Flux/Z-Image/Qwen/Wan/Hunyuan) | open-weight via Novita-class inference | $0.005/image | ~$0.01/image | ~2× |
| PixAI Haruka v2 / Otome V2 / Hoshino (open SDXL) | open-weight via Novita-class inference | $0.005/image | $0.018–0.027/image (tier-dependent) | ~3.6–5.3× |
| SeaArt (Flux/SD3/SDXL) | open-weight via Novita-class inference | $0.005/image | ~$0.0025–0.004/image (derived, low confidence) | **~0.5–0.8×** |
| Tensor.art (Pony/SDXL/Illustrious/Flux/SD3.5) | open-weight via Novita-class inference | $0.005/image | ~$0.002–0.0033/image (derived, low confidence) | **~0.4–0.7×** |
| Civitai (SD1.5 / SDXL) | open-weight, self-hosted | $0.005/image (approx.) | 1–2 Buzz (SD1.5) / 4–6 Buzz (SDXL) — USD rate not pinned down | unknown $, but self-disclosed **loss overall** |
| Yodayo/Moescape (NoobAI / Illustrious) | open-weight, self-hosted | $0.005/image (approx.) | Mochi/image ratio unconfirmed (claim refuted) | unknown |
| NovelAI Tablet (V4/V4.5) | proprietary, trained from scratch — no base provider | n/a | ~$0.13/image (effective, at the margin) | n/a — highest $/image in this doc |
| PixAI Tsubaki.2 | proprietary DiT, trained from scratch — no base provider | n/a | $0.015–0.022/image (tier-dependent) | n/a |

### Video — Venice AI

| Model | Base provider | Baseline $/sec | Venice sell $/sec (ceiling) | Margin |
| --- | --- | --- | --- | --- |
| Grok Imagine 1.5 | xAI | $0.07 (direct "pro") | ~$0.29 | **~4×** |
| Wan 2.7 Enhanced | Alibaba | $0.10–0.15 (fal/direct) | ~$0.21 | ~1.4–2× |
| Kling V3 Pro | Kuaishou | $0.168 (direct, pro+video-input) | ~$0.18 | ~1.1× |
| Kling O3 Pro | Kuaishou | $0.168 (direct) | ~$0.15 | ~0.9× |
| Vidu Q3 | Shengshu | $0.144 (direct, 1080p standard) | ~$0.21 | ~1.4× |
| PixVerse C1 | Pixverse | $0.12–0.15 (official plan-derived) | ~$0.13 | ~1× |
| Runway Gen-4 Turbo | Runway | $0.05 (direct, 1080p) | ~$0.07 (÷10s cap) | ~1.4× |
| HappyHorse 1.1 | Alibaba (unconfirmed) | — | $0.46–2.97/gen | — |

### Novita's own flagship resale (context: the wholesale layer marking itself up)

Baseline here is Novita's *own* unpublished/measured legacy-checkpoint cost
($0.005/image), not a third-party reference — this shows Novita applying the
same open-vs-flagship split to itself, one layer upstream of everyone else in
this doc.

| Model | Novita's own legacy-tier cost | Novita flagship sell price | Margin vs. its own floor |
| --- | --- | --- | --- |
| Flux.1 Kontext Dev | $0.005/image | $0.0225/image | ~4.5× |
| Flux.1 Kontext Dev (fast) | $0.005/image | $0.018/image | ~3.6× |
| Flux.1 Kontext Max | $0.005/image | $0.072/image | ~14.4× |
| Flux.1 Kontext Pro | $0.005/image | $0.36/image | ~72× |
| Qwen-Image (T2I / edit) | $0.005/image | $0.02/image | ~4× |
| Seedream 4.0 | $0.005/image | $0.03/image | ~6× |

### OpenRouter — cross-check against the numbers above

OpenRouter is itself an aggregator/reseller (same category as Replicate/fal
elsewhere in this doc), so its price is another "what does this cost bought
from somewhere other than Venice" data point — sometimes a *better* baseline
than the Replicate-retail references used above, since several rows below
turn out to match the lab's own direct price exactly.

| Model | Base provider direct | OpenRouter price | Venice sell | Note |
| --- | --- | --- | --- | --- |
| Flux 2 Pro | $0.03/MP (BFL) | $0.03/MP (1st MP) | $0.03/image | Pure pass-through of BFL's own rate — zero OpenRouter markup |
| Flux 2 Max | ~$0.07/MP (BFL) | $0.07/MP (1st MP) | $0.09/image | Same — pass-through |
| Ideogram V4 | $0.06 Default (direct) | $0.03 / $0.06 / $0.10 (Turbo/Default/Quality) | $0.06/image | Identical tiered pricing to direct |
| Krea v2 Large | $0.06 (direct) | $0.06/image | $0.07/image | Pass-through |
| Wan 2.7 | $0.03 (fal/direct, per-image context) | $0.10/sec — OpenRouter only lists it as a video product, billed per-second | $0.037/image | Not directly comparable to Venice's per-image row — different billing unit |
| Grok Imagine (image) | $0.02 standard / $0.07 pro (xAI direct) | $0.05/image ("Image Quality," single tier) | $0.03–0.09/image | Sits between xAI's own standard and pro tiers |
| Grok Imagine (video) | $0.07/sec (xAI direct "pro") | $0.05/sec (v1) / $0.08/sec (v1.5) | ~$0.29/sec (Venice ceiling, derived) | Biggest OpenRouter-vs-Venice gap found — OpenRouter is far cheaper here |
| Seedream (4.5 on OpenRouter vs. V5 Pro on Venice) | $0.04 (Replicate retail) | $0.04/image | $0.06–0.11/image | Version mismatch (4.5 vs. V5), same vendor family |
| Hunyuan Image 3.0 | $0.10 (Replicate retail) | $0.08/image | $0.09/image | All three cluster close together — thin margin industry-wide on this one |
| GPT Image 1.5 | $0.009–0.20 (OpenAI direct, tiered) | $8/$32 per 1M input/output tokens (standard), half for batch | $0.26/image flat | Same token-metered structure as OpenAI's own pricing, no visible markup — but can't convert cleanly to $/image without a confirmed tokens-per-image count for this model |
| Nano Banana Pro | $0.134–0.24/image, or $2/$12 per 1M tokens (Google direct) | $2/$12 per 1M input/output tokens | $0.18–0.35/image | Exact match to Google's own token rate — pure pass-through |
| Nano Banana 2 | ~$0.039/image (predecessor direct) | $0.50/$3 per 1M tokens (preview); predecessor Gemini 2.5 Flash Image is $0.30/$2.50 per 1M | $0.10–0.19/image | Predecessor's OpenRouter rate also matches Google's own — pass-through pattern holds |
| Qwen Image 2 | $0.025 (Replicate retail) | Not offered as a distinct image-gen product — OpenRouter's Qwen listings are token-billed VL chat models only | $0.05/image | — |
| Recraft V4 | ~$0.04 (direct) | Listing shows $0/$0 placeholder — likely a data gap on OpenRouter's page, not a real free price. Recraft V4 **Vector** (different product) is $0.08/image | $0.05/image | Couldn't get a clean OpenRouter number for the raster V4 model this pass |
| Luma Uni-1, Kling, Vidu, PixVerse, Runway | (see rows above) | **Not listed on OpenRouter** in this research pass | (see rows above) | OpenRouter's video/consumer-model catalog is narrower than Venice's — several of Venice's video base providers aren't resold there at all |
| Community open-weight checkpoints (Lustify, Chroma, WAI, etc.) | $0.005 (our own measured Novita cost) | Not offered — OpenRouter doesn't carry anime/NSFW community checkpoints | $0.01/image | OpenRouter's catalog skews toward frontier/lab models, not Civitai-style community finetunes |

**Takeaway:** everywhere OpenRouter and the model's own lab both publish a
price (Flux, Ideogram, Krea, Nano Banana Pro/2), OpenRouter charges **exactly
the lab's direct rate — zero markup**. OpenRouter makes its money on volume/
infra, not per-call margin, in contrast to Venice marking up the same
underlying models. That makes OpenRouter's price the stronger "buying direct"
baseline going forward for any model it carries — prefer it over a
Replicate-retail reference when both exist. It doesn't carry everything,
though: no community NSFW/anime checkpoints, no Kling/Vidu/PixVerse/Runway/
Luma, and Qwen Image isn't offered as an image-gen product at all.

## Base providers

Two different layers get called "the source" depending on which model is
being priced — the matrix above cites whichever one actually applies per row.

### Model owners / labs (train and directly serve their own weights)

| Provider | Models in this doc | Direct API? |
| --- | --- | --- |
| Black Forest Labs (BFL) | Flux 2 Pro/Max, Flux.1 Kontext family | Yes — `bfl.ai` |
| OpenAI | GPT Image 1.5, GPT Image 1/2 | Yes |
| Google | Nano Banana Pro/2 (Gemini image family) | Yes |
| xAI | Grok Imagine (image + video) | Yes |
| Alibaba | Qwen Image, Wan 2.7 (image + video) | Yes, plus resold via fal |
| ByteDance | Seedream | Resold via Replicate; no confirmed direct consumer API in this research |
| Tencent | Hunyuan Image 3.0 | Resold via Replicate |
| Recraft | Recraft V4 / V4 Pro | Yes |
| Krea | Krea 2 Turbo / Medium / Large | Yes |
| Ideogram | Ideogram V4 | Yes |
| Luma AI | Uni-1 / Uni-1 Max | Yes |
| Bria AI | Background removal | Yes, plus resold via fal |
| Kuaishou | Kling (V3 Pro, O3 Pro) | Yes |
| Shengshu | Vidu Q3 | Yes |
| Pixverse | PixVerse C1 | Yes |
| Runway | Gen-4 Turbo | Yes |
| NovelAI | V4/V4.5 (proprietary, trained from scratch) | Yes — but it's a closed platform, not a wholesale API others resell |
| PixAI | Tsubaki / Tsubaki.2 (proprietary DiT, trained from scratch) | Same — platform-only, not resold elsewhere |

### Open-weight checkpoint families (no single owner — community-trained, freely redistributable)

These are the models behind nearly every "cheap" row in the matrix above.
There's no direct-from-the-source API to buy from, because there's no single
source — a checkpoint is a file anyone can download and run. "Baseline
price" for these is really "cost to rent the GPU that runs the file,"
which is why our own measured Novita number does the work a lab's price page
would do for a closed model.

| Family | Origin | Notes |
| --- | --- | --- |
| Stable Diffusion / SDXL | Stability AI (base release) | The base nearly everything else in this list finetunes from |
| Pony Diffusion | Community (AstraliteHeart) | SDXL-based finetune, foundational for a huge share of NSFW/anime checkpoints |
| Illustrious XL | Community (OnomaAI) | SDXL-based, anime-focused |
| NoobAI | Community | Illustrious-derived, anime-focused |
| Chroma | Community | Flux-derived open release |
| Z-Image | Z.ai | Company-released but open-weight |
| wai-Illustrious, Lustify, and similar named checkpoints | Individual community trainers, distributed via Civitai | These are the actual files behind Venice's "Anime (WAI)"/Lustify rows, Yodayo's Model Hub, SeaArt's/Tensor.art's model marketplaces, etc. — same underlying files, different hosting platforms |

### Wholesale inference infrastructure (the layer that actually runs the compute)

The thing every "cheap open-weight" row above is really buying — GPU time to
run someone else's checkpoint, packaged as an API. This is the layer Char
itself sits on top of.

| Provider | Role | Notes |
| --- | --- | --- |
| **Novita** | What Char runs on | Legacy custom-checkpoint API is unpublished/unpriced — our own measurement is the only real number (`docs/operations/image-model-pricing.md`). Separately resells flagship closed-ish models at a public markup (see matrix above) |
| Replicate | GPU rental + hosted model APIs | A100 80GB $5.04/hr, H100 $5.49/hr — used in this doc as the raw-compute cross-check against the Novita measurement, and as the "direct retail" reference for Qwen Image 2, Seedream V5 Pro, Hunyuan Image 3.0 |
| fal.ai | Hosted model APIs | Referenced for Wan 2.7 and Bria pricing |
| **OpenRouter** | Multi-lab aggregator API (300+ models) — LLMs primarily, image/video expanding | See the OpenRouter cross-check table above. Distinct from the others here: on every model it shares with a lab's own direct pricing (Flux, Ideogram, Krea, Nano Banana Pro/2), it charges **exactly** that direct rate — no markup. Narrower catalog than Venice for video and doesn't carry community NSFW/anime checkpoints at all |
| RunPod | GPU rental | Mentioned as a comparable wholesale GPU provider, not independently priced in this doc |
| Civitai | Hosts + serves community checkpoints directly | Both a wholesale-ish inference layer *and* a consumer-facing platform at once — see its own row above |
| Fireworks AI | Hosted open-weight model APIs | Flux Kontext Pro $0.04/image; general hosted-open-weight range $0.008–0.04/image |
| Together AI | Hosted open-weight model APIs | Cheapest of the group on commodity models: Flux Schnell $0.0006–0.003/image, Flux Dev $0.0038, SDXL $0.0026 |
| Segmind | Hosted open-weight model APIs | Flux Schnell / SDXL both ~$0.008/image — above Together AI's rate for the same weights |
| DeepInfra | Hosted open-weight model APIs | Flux 3 $0.07/image (single-source, low confidence) |

A full row-by-row export of every number in this doc — including all four
providers above — is in the companion CSV, `venice-ai-pricing-margins.csv`,
same directory. Columns: `provider, model, category, unit, role,
sell_price_low_usd, sell_price_high_usd, base_provider, base_cost_low_usd,
base_cost_high_usd, margin_low, margin_high, open_source, style, confidence,
notes`. Built for pivoting/filtering, not narrative — this doc is the
prose version of the same underlying data.

## Anime / hentai-style models — what to use

Not one model — a lineage of SDXL finetunes purpose-built for anime-style
generation, all trained on Danbooru-tag-style data, plus one proprietary
outlier. This is the piece of the research most directly relevant to Char's
own roster (`docs/operations/image-model-pricing.md` — our measured Novita
cost is literally this family: pony/Illustrious/prose).

| Checkpoint family | Origin | Where it sits | Recommendation |
| --- | --- | --- | --- |
| **NoobAI** | Community, Illustrious-derived | Current best-in-class base for new anime/hentai checkpoints | **Best default for new anime work** — most-used base for current-generation anime finetunes (Yodayo/Moescape's whole Model Hub runs on it) |
| **Illustrious XL** | Community (OnomaAI), SDXL-based | One generation ahead of Pony — better prompt adherence and aesthetics | Strong alternative to NoobAI; the two are closely related and often merged together in named checkpoints |
| **Pony Diffusion (XL)** | Community (AstraliteHeart), SDXL-based | The original, largest LoRA/merge ecosystem, but aesthetically dated next to Illustrious/NoobAI | Use only if you specifically need compatibility with the huge legacy Pony LoRA ecosystem — otherwise prefer Illustrious/NoobAI |
| **wai-Illustrious** | Named community finetune (Illustrious-based), via Civitai | What Venice actually ships as "Anime (WAI)" | The concrete example of "an Illustrious finetune, packaged" — same category as any other named anime checkpoint |
| **NovelAI V4/V4.5** | Proprietary, trained from scratch by NovelAI | Not a finetune of anything above — anime-native architecture | Only real alternative to the open-weight lineage; ~$0.13/image effective (Tablet tier), no open-source baseline, so you're trusting NovelAI's own claims about it, not a checkpoint you can audit or self-host |

**Not this family:** Venice's other cheap-tier models — **Lustify**
(v7/v8/SDXL) — are tuned for **photorealistic** NSFW, a different lineage
entirely, not anime style. Easy to mix up since they're priced identically
to "Anime (WAI)" on Venice ($0.01/image) and share the same measured Novita
cost baseline, but they render completely differently.

**Bottom line:** if the goal is open-weight, self-hostable, cheap anime
generation — pick a **NoobAI or Illustrious XL** finetune (SDXL-family, same
cost profile as our own measured $0.005/image Novita baseline). If the goal
is the best anime-specific *aesthetic* regardless of openness or cost, and
you're fine not being able to inspect or self-host the weights —
**NovelAI**. Pony is legacy-compatibility-only at this point, not a
first choice for new work. Where each of these actually shows up
consumer-side: Venice ("Anime (WAI)"), Yodayo/Moescape (NoobAI/Illustrious
marketplace), SeaArt and Tensor.art (both host Pony/Illustrious/NoobAI
alongside general models), and Civitai, which is the origin platform nearly
every named anime checkpoint here (including wai-Illustrious) is trained,
hosted, and distributed from in the first place.

## Open-source substitutes for the closed-source models

Researched 2026-08-04 via HuggingFace/GitHub/vendor-blog search, in response
to the self-hosting question above (`docs/operations/image-model-pricing.md`
has the "should we self-host" economics — this is the "with what" half). Per
row in the CSV: `recommended_open_substitute` + `substitute_license` columns.

**Two corrections this pass made to earlier tables in this doc**: **Wan 2.7**
(Alibaba), **Qwen-Image** (Alibaba), and **HunyuanImage-3.0** (Tencent) were
being treated as closed models resold via Replicate/Novita/OpenRouter — they
are actually **already open-weight themselves** (Wan 2.7: Apache 2.0,
weights + inference code on HuggingFace/ModelScope; Qwen-Image: Apache-2.0-
style; HunyuanImage-3.0: 80B MoE, the world's largest open text-to-image
model as of this research, permissive commercial license). Every row for
these three models above should be read with `open_source = yes` — the CSV
has been corrected, the prose tables above have not been rewritten row-by-row
to avoid churning already-cited numbers, but treat "closed" labels on these
three as stale.

### Image

| Closed model | Best open-weight substitute | License | Note |
| --- | --- | --- | --- |
| GPT Image 1.5 (OpenAI) | **Qwen-Image** / Qwen-Image-2512 (20B MMDiT, Alibaba) or **HunyuanImage-3.0** (80B MoE, Tencent) | Both open, commercial use OK | Both now match or exceed closed models on text rendering + photorealism |
| Nano Banana Pro / 2 (Google) | **Qwen-Image-Edit** for instruction editing; HunyuanImage-3.0 or FLUX.2 [klein] for generation | Qwen-Image-Edit: open; klein 4B: Apache 2.0 | No open model matches Nano Banana Pro's multi-image blend/reasoning exactly — this is the weakest substitute match in the whole table |
| Grok Imagine (image) | **Wan 2.7** (image) or FLUX.2 [klein] 4B | Apache 2.0 (both) | |
| Flux 2 Pro / Max (BFL, closed) | **FLUX.2 [dev]** (32B) or **FLUX.2 [klein]** (4B / 9B) — BFL's own open siblings | dev: non-commercial; klein 9B: non-commercial; klein 4B: **Apache 2.0** | Only the 4B klein is fully commercial-safe; dev/klein-9B need a license conversation before shipping in a paid product |
| Recraft V4 / V4 Pro | **No clean substitute** | — | Nothing open natively outputs true vector SVG at Recraft's quality; closest approximation is raster + separate tracing tool, not a real substitute |
| Ideogram V4 | **Ideogram 4.0 itself** — Ideogram open-sourced its own flagship, June 2026 | Open weights; **commercial use requires a separate paid license** | Best-in-class open text rendering, ahead of Qwen-Image/FLUX.2/HunyuanImage-3.0 on that specific axis |
| Krea 2 (Turbo/Medium/Large) | **Krea 2 Raw/Turbo** — Krea open-sourced its own model too — or FLUX.1 Krea [dev] | Krea 2: open weights, custom license; FLUX.1 Krea dev: open | |
| Seedream V5 (ByteDance) | No open ByteDance equivalent; **Qwen-Image**, **HunyuanImage-3.0**, or Stable Diffusion 3.5 | Open | ByteDance keeps Seedream fully closed |
| Luma Uni-1 | No direct substitute for the unified reasoning+edit architecture; FLUX.2 [klein]/[dev] + Qwen-Image-Edit as a two-step pipeline | non-commercial / Apache 2.0 / open | Weakest match alongside Nano Banana Pro |
| Bria AI background removal | **RMBG-2.0** (Bria's own open release) or **Open RMBG** or **rembg** (local CLI) | RMBG-2.0: CC BY-NC 4.0 (non-commercial); Open RMBG: commercially free; rembg: open | RMBG-2.0 beats the prior open SOTA (BiRefNet) 90% vs 85% |
| NovelAI (V4/V4.5) | **NoobAI-XL** (Laxhar Dream Lab, Illustrious-derived) or Illustrious XL | Open (mostly permissive; check the specific checkpoint's license on Civitai) | Community consensus treats NoobAI/Illustrious as NovelAI-quality anime generation without the subscription — see the Anime section above |
| PixAI Tsubaki/Tsubaki.2 | No open DiT-architecture anime model matches it specifically; NoobAI-XL/Illustrious XL is the practical (not architectural) substitute | Open | |

### Video

| Closed model | Best open-weight substitute | License | Note |
| --- | --- | --- | --- |
| Kling (Kuaishou) | **Wan 2.2/2.7** or **HunyuanVideo 1.5** | Apache 2.0 / permissive open | Wan 2.2 is the leading open-weight video model as of this research (first open MoE video architecture); HunyuanVideo 1.5 (8.3B) runs on a 14GB consumer GPU |
| Vidu (Shengshu) | Wan 2.2/2.7, HunyuanVideo 1.5, or **LTX-2** | Apache 2.0 / permissive / Apache 2.0 | LTX-2 is the only open model in this set with documented licensed training data |
| PixVerse | Same three | Same | |
| Runway Gen-4 (Turbo) | Same three | Same | |
| Grok Imagine (video) | Same three | Same | |

### What this changes about the self-host question

The earlier "does self-hosting make sense" answer said self-host only wins
at high utilization for models you're *already* running open-weight — this
table changes the shape of that question for several rows above. **Novita's
Flux.1 Kontext Pro row is the standout**: Novita resells it at $0.36/image,
**72×** its own measured $0.005 open-checkpoint floor, and the open sibling
(FLUX.2 [dev]) is sitting right there to self-host instead — that's the
single highest-margin row in this entire dataset, and now also the one with
the clearest open substitute. Same logic applies to any Wan/Qwen-Image/
HunyuanImage-3.0 row being paid for through a reseller markup (Novita's
flagship tier, Venice, OpenRouter) — those three are open-weight already, so
"self-host instead" is a live option there, not just a theoretical one.
Where it does **not** help: Recraft (no substitute), Luma Uni-1 (no
substitute), and Nano Banana Pro (weak substitute) — those three keep the
closed-API economics regardless of self-hosting appetite.

## Image models

### Cheap / open-weight tier — at or near cost

Same margin shape as our own SDXL roster (2× a ~$0.005 Novita wholesale
cost, `docs/operations/image-model-pricing.md`). Nothing unusual here.

| Model | Venice sell | Reference | Multiple |
| --- | --- | --- | --- |
| Lustify v8 / v7 | $0.01/image | (open checkpoint, comparable to our Novita SDXL cost ~$0.005) | ~2× |
| Lustify SDXL | $0.01/image | same | ~2× |
| Chroma | $0.01/image | same | ~2× |
| Venice SD35 | $0.01/image | same | ~2× |
| Z-Image Turbo | $0.01/image | same | ~2× |
| Anime (WAI) | $0.01/image | same | ~2× |

### Established third-party models — normal reseller margin (~1–2×)

| Model | Venice sell | Reference (direct/official) | Multiple |
| --- | --- | --- | --- |
| Flux 2 Pro (BFL) | $0.03/image | BFL direct: $0.03/MP | ~1× |
| Flux 2 Max (BFL) | $0.09/image | BFL direct: ~$0.07/MP | ~1.3× |
| Ideogram V4 | $0.06/image | Ideogram direct "Default" tier: $0.06 (Turbo $0.03 / Quality $0.10) | 1× (matches exactly) |
| Recraft V4 | $0.05/image | Recraft direct: ~$0.04 | ~1.25× |
| Recraft V4 Pro | $0.29/image | no clean official Pro rate found | — |
| Krea 2 Turbo | $0.04–0.06/image | Krea direct Turbo: $0.015 | ~2.7–4× |
| Krea v2 Medium | $0.04/image | Krea direct Medium: $0.03 | ~1.3× |
| Krea v2 Large | $0.07/image | Krea direct Large: $0.06 | ~1.2× |
| Wan 2.7 | $0.037/image | Alibaba/fal direct: $0.03 | ~1.2× |
| Wan 2.7 Pro | $0.094/image | direct: $0.075 | ~1.25× |
| Luma Uni-1 | $0.05/image | Luma direct: $0.04–0.09 (output-dependent) | ~1× (inside range) |
| Luma Uni-1 Max | $0.12/image | Luma direct uni-1-max: $0.10 | ~1.2× |
| Background Remover (Bria) | $0.03/image | Bria direct: $0.018 | ~1.67× |
| Grok Imagine (standard) | $0.03–0.04/image | xAI direct: $0.02 | ~1.5–2× |
| Grok Imagine HQ ("pro") | $0.06–0.09/image | xAI direct pro: $0.07 | ~1–1.3× |
| Qwen Image 2 | $0.05/image | Replicate retail (older Qwen Image): $0.025 | ~2× |
| Seedream V5 Pro | $0.06–0.11/image | Replicate retail (Seedream 4.5): $0.04 | up to ~2.75× |
| Hunyuan Image 3.0 | $0.09/image | Replicate retail: $0.10 | **under** Replicate retail |

### Outliers — margin stacked on top of the lab's own markup

| Model | Venice sell | Reference (direct/official) | Multiple |
| --- | --- | --- | --- |
| GPT Image 1.5 | $0.26/image flat | OpenAI direct: $0.009 (low) – $0.20 (high), tiered | Above OpenAI's own most expensive tier; ~24× OpenAI's low tier |
| Nano Banana Pro | $0.18–0.35/image | Google direct: $0.134 (1K/2K) – $0.24 (4K); third-party wholesale as low as $0.05–0.09 | Venice's floor beats Google's own floor; up to ~3.5× cheap wholesale |
| Nano Banana 2 | $0.10–0.19/image | Predecessor (Gemini 2.5 Flash Image) direct ≈ $0.039 | ~2.5–5× |

## Video models

Venice range = published per-generation range (venicestats), assumed to span
shortest/lowest-res clip up to 15s/1080p/audio-on. Ceiling $/sec = high end
of range ÷ max duration (15s, or 10s for Runway's own cap), compared against
the provider's own priciest published per-second rate at a comparable spec.

| Model | Venice range (per gen) | Ceiling $/sec | Provider direct $/sec | Multiple |
| --- | --- | --- | --- | --- |
| Grok Imagine 1.5 | $0.09–4.31 | ~$0.29 | xAI direct "pro": $0.07 | **~4×** |
| Wan 2.7 Enhanced | $0.68–3.14 | ~$0.21 | fal/Alibaba direct: $0.10–0.15 | ~1.4–2× |
| Kling V3 Pro | $0.37–2.77 | ~$0.18 | Kling direct pro+video-input: $0.168 | ~1.1× |
| Kling O3 Pro | $0.37–2.31 | ~$0.15 | Kling direct: $0.168 | ~0.9× (at/under) |
| Vidu Q3 | $0.27–3.12 | ~$0.21 | Vidu direct 1080p standard: $0.144 | ~1.4× |
| PixVerse C1 | $0.10–1.98 | ~$0.13 | PixVerse official plan-derived: $0.12–0.15 | ~1× |
| Runway Gen-4 Turbo | $0.14–0.68 | ~$0.07 (÷10s cap) | Runway direct 1080p: $0.05 | ~1.4× |
| HappyHorse 1.1 (Alibaba) | $0.46–2.97 | — | not found | — |

## Headline takeaways

- Venice's margin is **not** a flat platform-wide markup. Open-weight/
  commodity models price near cost (same shape as our own catalog); most
  established third-party models (Flux, Ideogram, Recraft, Krea, Wan, Luma,
  Bria, Kling, Vidu, PixVerse, Runway) carry an ordinary ~1–2× reseller
  margin.
- The real margin is concentrated in a small set of flagship/proprietary
  models: **GPT Image 1.5**, **Nano Banana Pro/2**, and **Grok Imagine**
  (both image and — more sharply — video). Those are priced at or above the
  underlying lab's *own* direct retail price, i.e. margin stacked on top of
  a margin that's already there, not passed through near cost the way the
  commodity tier is.
- Hunyuan Image 3.0 and Kling O3 Pro are the two spots found *under* their
  public reference price — Venice likely has wholesale access cheaper than
  the public retail rate used as the reference here.

## Open questions for a future pass

- Get exact video quotes via Venice's own Quote API instead of range
  endpoints, for a real apples-to-apples $/sec.
- Find what "HappyHorse 1.1" actually is (Alibaba video model, but the name
  doesn't match any known public model — possibly a Venice-internal alias).
- Try to get real wholesale/enterprise rates (vs. public retail) for the labs
  behind the outlier models, to see how much of the "outlier" margin survives
  once compared against what Venice actually likely pays.

---

## Novita — the wholesale layer (ours and everyone else's cost floor)

Novita isn't an NSFW/anime consumer app — it's infra, the same layer Char
itself buys from (`docs/operations/image-model-pricing.md`). Included here
because it's the actual cost floor several platforms below are implicitly
priced against, and because it shows the same margin split happens one layer
further down the supply chain too.

Two separate product lines, priced completely differently:

1. **Legacy custom-checkpoint txt2img API** (what Char's whole roster runs
   on) — Novita publishes no price for this at all (`novita.ai/pricing` lists
   only flagship models; the txt2img docs page is a dead 404 as of
   2026-08-03). Our own empirical measurement is the only real number:
   **$0.005/image** at 832×1216, 30–32 steps, SDXL-class; **$0.00125/image**
   at 6-step Lightning-distill. A frequently-cited third-party figure
   ($0.0015/image at 512×512/20 steps) is stale/unverified — lower res and
   fewer steps than our measurement, so not directly comparable, and a
   near-identical claim was independently **refuted** on adversarial
   verification during the deep-research pass.
2. **Flagship hosted-model API** (a separate, publicly-priced product) —
   Novita resells major models at a markup over its own unpublished legacy
   tier:

   | Model | Novita sell price |
   | --- | --- |
   | Flux.1 Kontext Dev | $0.0225/image |
   | Flux.1 Kontext Dev (fast mode) | $0.018/image |
   | Flux.1 Kontext Max | $0.072/image |
   | Flux.1 Kontext Pro | $0.36/image |
   | Qwen-Image (text-to-image / edit) | $0.02/image |
   | Seedream 4.0 | $0.03/image |
   | "Standard SD models" | quoted "from $0.01/image" by an aggregator, not confirmed against Novita's own docs |

   That's **2–72×** Novita's own measured legacy-tier cost, depending on
   model — the identical "cheap self-hosted open checkpoint vs. marked-up
   flagship resale" split found on Venice, just one layer further upstream.

## Category-wide platform comparison (updated 2026-08-04)

All consumer NSFW/anime platforms surveyed so far, with pricing normalized to
an implied $/image where the source data allows it, and margin computed
against the two confirmed wholesale floors: **Novita's measured $0.005/image**
(open SDXL/Illustrious/Pony-class, 30-step) and, as a cross-check, **Replicate's
raw GPU rental** (A100 80GB $0.0014/sec, H100 $0.001525/sec — a 4-second SDXL
render on an A100 implies ≈$0.0056/image, which lines up with the Novita
measurement independently).

### Open-weight-checkpoint tier — priced against the $0.005 floor

| Platform | Implied sell $/image | How derived | Base checkpoint family | Multiple vs. $0.005 |
| --- | --- | --- | --- | --- |
| **Venice AI** (budget tier) | $0.01 flat | Venice's own published per-image price | wai-Illustrious, Lustify SDXL/v7/v8, Chroma, Venice SD35, Z-Image Turbo | ~2× |
| **Mage.space** (Basic tier) | ~$0.01 | $10/mo ÷ ~1,000 images/mo cap; unlimited tiers "stay under $0.01" | SD, SDXL, Flux, Z-Image, Qwen, Wan, Hunyuan (all open — no closed-API resale tier found, unlike Venice/PixAI) | ~2× |
| **PixAI** (Haruka v2, open SDXL, Lite mode) | $0.018–0.027 | ~1,000 credits/image ÷ per-credit rate at Starter $7.99/mo/300k credits vs. Premium $35.99/mo/2M credits | Haruka v2, Otome V2, Hoshino (SDXL family) | ~3.6–5.3× |
| **SeaArt** | ~$0.0025–0.004 (low confidence, derived) | Subscription $/mo ÷ (daily Stamina × 30), assuming ~6 Stamina/standard image (matches the ~6 Credits/image figure elsewhere on the platform) and full daily usage every day | Flux, SD3, SDXL community checkpoints | **~0.5–0.8×** — implies at-or-below the floor |
| **Tensor.art** | ~$0.002–0.0033 (low confidence, derived) | One-time credit packs ($9.90/3,000 → $59.90/30,000) ÷ assumed ~1 credit/standard image | Pony, SDXL, Illustrious, Flux, SD3.5 community checkpoints | **~0.4–0.7×** — implies at-or-below the floor |
| **Civitai** | Buzz: ~1–2/SD1.5 image, ~4–6/SDXL image (USD rate not pinned down) | Civitai's own published Buzz costs | SD1.5/SDXL community | Unknown $, but Civitai has **publicly disclosed it runs generation at a loss overall** despite it being ~80% of 2024 revenue — the strongest direct evidence in this whole doc that open-checkpoint margins are thin, not fat |
| **Yodayo/Moescape** | Exchange rate confirmed (~$0.0059–0.0091/Mochi); per-image Mochi cost explicitly **refuted**, not just missing | $5→550 Mochi ... $100→17,000 Mochi | **Confirmed**: NoobAI / Illustrious community checkpoints (own Model Hub browsed directly) | Can't compute — no confirmed Mochi/image ratio |

SeaArt's and Tensor.art's numbers are the most interesting finding here and
the least certain: taken at face value, both platforms may be selling
open-checkpoint generations **at or below** our own measured Novita cost.
That's plausible only if they're running on cheaper compute than Novita's
rate (owned GPU fleet at scale vs. paying a third-party inference API) or if
the credit-per-image assumption understates real consumption for typical
settings — treat both as directional, not exact, until their own pricing
pages (both 403'd to automated fetches) can be read directly.

### Proprietary / no-open-baseline tier

These platforms' flagship models aren't finetunes of any public checkpoint,
so there's no open-source cost to compute a "margin" against — only the
raw $/image they charge:

| Platform | Sell $/image | Model | Why no baseline |
| --- | --- | --- | --- |
| **NovelAI** (Tablet, at the margin) | ~$0.13 | V4/V4.5, trained from scratch | Explicitly not SDXL/Flux/any public base (self-reported, unaudited for V4/4.5 — V1 was previously leak-confirmed as an SD1.5 finetune, so the "from scratch" claim isn't guaranteed to hold up the same way for the current flagship) |
| **PixAI** (Tsubaki.2) | $0.015–0.022 | Proprietary DiT-from-scratch flagship | Same situation — PixAI runs Tsubaki.2 (proprietary) *and* Haruka v2 (open SDXL) side by side, same dual-model pattern as Venice |

NovelAI's ~$0.13/image is the highest per-image rate found anywhere in this
survey — 13× Venice/Mage's $0.01 open tier — but because there's no public
checkpoint equivalent, that gap could reflect genuinely higher compute cost
for a from-scratch flagship model rather than pure margin. Can't tell without
NovelAI's own COGS.

### Headline

The pattern holds and gets sharper with more platforms in view:

- **Thin-to-negative margin is the norm on self-hosted open checkpoints**,
  not the exception — Civitai's self-disclosed loss, and SeaArt/Tensor.art's
  implied sub-floor pricing, all point the same direction. Venice's ~2× and
  Mage's ~2× look almost generous by comparison.
- **The real margin lives in two places**: (1) platforms reselling closed
  commercial APIs alongside their open tier (Venice's GPT Image/Nano Banana
  outliers — see above), and (2) proprietary from-scratch models with no
  public baseline to check against (NovelAI, PixAI's Tsubaki) — those charge
  5–25× the open-tier rate, and there's no way to tell from outside how much
  of that is real compute cost vs. margin.
- **Novita itself does the same split one layer up** — near-zero-published
  legacy checkpoint tier vs. a publicly priced flagship-resale tier marked up
  2–72× over its own measured cost.

## Gaps — read before trusting a number for pricing decisions

- **SeaArt / Tensor.art implied margins are derived, not stated** — built on
  an assumed credits-per-image ratio and full daily-allowance usage; both
  platforms' own pricing pages returned HTTP 403 to automated fetches, so
  these should be re-verified by hand before using them to justify a price.
- **Yodayo's per-image cost is unknown**, not low — a specific claim about it
  was adversarially refuted, meaning it should be treated as missing data,
  not as "cheap because nothing was found."
- **No independently-confirmed image-specific wholesale API price** exists
  beyond our own Novita measurement — Replicate's raw GPU $/sec is confirmed
  but converting it to $/image still rests on an assumed render duration.
- **NovelAI's and PixAI's proprietary-model claims are self-reported** by the
  companies, not independently audited — no way to verify actual compute
  cost behind the ~$0.13 and ~$0.02 price points.
- **Civitai has an announced Buzz-cost restructure for late August 2026**
  (after this doc's research date) that would lower most figures above —
  re-check before relying on the exact Buzz numbers.
- Two earlier open questions are now resolved: SeaArt's and Yodayo's
  underlying model stacks are confirmed above (Flux/SD3/SDXL community, and
  NoobAI/Illustrious community, respectively) — both open-weight, no closed
  API resale found for either.
