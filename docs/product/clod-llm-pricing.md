# CLōD (app.clod.io) — model catalogue & pricing

Snapshot: **2026-08-10**, all 49 models. Machine-readable twin:
[`clod-llm-pricing.csv`](clod-llm-pricing.csv).

Text LLMs only — CLōD lists no image or video models, so this doc does not
overlap [`venice-ai-pricing-margins.md`](venice-ai-pricing-margins.md) (image/video).

All prices are **USD per 1M tokens**.

## Where the numbers came from

The UI at `app.clod.io/auth/models` is client-rendered; it reads two public,
unauthenticated endpoints, which is what was captured:

- `GET https://api.clod.io/models?limit=100&offset=0&sortBy=name&sortOrder=asc&search=`
  → 49 models, static list prices (`inputTokens` / `outputTokens`), context size,
  tool/reasoning support. `limit` is capped at 100 server-side.
- `GET https://api.clod.io/pricing?window=4h&slots=60`
  → the 28 CLōD-hosted models' `defaultOutputTokenPrice` (list) plus a 60-point
  time series of the live discounted output price.

Both are open — no key needed. Re-run either to refresh this doc.

## The two tiers

CLōD splits into two pricing models. The UI's "Free (8)" tab is not a third
tier — it is an overlay flag on 8 of the hosted models. 28 + 21 = 49.

### 1. CLōD-hosted (28 models) — energy-based dynamic output pricing

**Input price is fixed. Output price floats.** Across the 4-hour window sampled,
every hosted model carried the *same* discount off its list output price, moving
between **43% and 48% off** in lockstep. That is one global discount curve applied
to all models, not per-model demand pricing.

One exception: **DeepSeek V3.2** swung 0%→42% (touched full list price $1.68 at
some slots) — the only model observed at zero discount.

Four models list output *equal to* input (Llama 3 8B Lite, Llama 3.3 70B Turbo,
Qwen 2.5 7B Turbo, Qwen 3 Coder 480B), so once the discount applies their output
is **cheaper than their input** — inverted vs. every other provider.

| Model | API name | Context | Input | Output (list) | Output (live) | Off list |
|---|---|---:|---:|---:|---:|---:|
| Trinity Mini ✅ | `trinity-mini` | 128,000 | $0.045 | $0.15 | $0.08496 | 43% |
| DeepSeek R1 | `deepseek-ai/DeepSeek-R1` | 128,000 | $3 | $7 | $3.965 | 43% |
| DeepSeek V3.2 | `fireworks/deepseek-v3p2` | 163,800 | $0.56 | $1.68 | $1.213 | 28% |
| DeepSeek V4 Pro | `deepseek-ai/DeepSeek-V4-Pro` | 512,000 | $2.1 | $4.4 | $2.492 | 43% |
| Gemma 3N E4B IT | `google/gemma-3n-E4B-it` | 32,000 | $0.06 | $0.12 | $0.06797 | 43% |
| Gemma 4 31B IT ✅ | `google/gemma-4-31B-it` | 256,000 | $0.2 | $0.5 | $0.2832 | 43% |
| Llama 3 8B Instruct Lite | `meta-llama/Meta-Llama-3-8B-Instruct-Lite` | 8,000 | $0.1 | $0.1 | $0.05664 | 43% |
| Llama 3.1 8B ✅ | `llama3.1-8b` | 131,000 | $0.05 | $0.08 | $0.04531 | 43% |
| Llama 3.3 70B Instruct Turbo | `meta-llama/Llama-3.3-70B-Instruct-Turbo` | 128,000 | $0.88 | $0.88 | $0.4984 | 43% |
| Meta Llama 3.3 70B Instruct ✅ | `Meta-Llama-3.3-70B-Instruct` | 128,000 | $0.6 | $1.2 | $0.6797 | 43% |
| Minimax M2.5 | `MiniMaxAI/MiniMax-M2.5` | 200,000 | $0.3 | $1.2 | $0.6797 | 43% |
| Minimax M2.7 | `MiniMaxAI/MiniMax-M2.7` | 228,700 | $0.3 | $1.2 | $0.6797 | 43% |
| Minimax M3 | `clod/minimax-m3` | 1,000,000 | $0.3 | $1.2 | $0.6797 | 43% |
| Kimi K2.5 | `moonshotai/Kimi-K2.5` | 256,000 | $0.5 | $2.8 | $1.586 | 43% |
| Kimi K2.6 | `moonshotai/Kimi-K2.6` | 256,000 | $1.2 | $4.5 | $2.549 | 43% |
| Kimi K2.7 Code | `clod/kimi-k2p7-code` | 262,144 | $0.95 | $4 | $2.266 | 43% |
| NVIDIA Nemotron 3 Ultra | `clod/nvidia-nemotron-3-ultra` | 1,000,000 | $0.6 | $3.6 | $2.039 | 43% |
| GPT OSS 120B ✅ | `openai/gpt-oss-120b` | 128,000 | $0.15 | $0.6 | $0.3398 | 43% |
| GPT OSS 20B ✅ | `OpenAI/gpt-oss-20B` | 128,000 | $0.05 | $0.2 | $0.1133 | 43% |
| Qwen 2.5 7B Instruct Turbo | `Qwen/Qwen2.5-7B-Instruct-Turbo` | 131,072 | $0.3 | $0.3 | $0.1699 | 43% |
| Qwen 3 235B A22B Thinking 2507 ✅ | `Qwen/Qwen3-235B-A22B-Thinking-2507` | 256,000 | $0.65 | $3 | $1.699 | 43% |
| Qwen 3 Coder 480B A35B Instruct FP8 | `Qwen/Qwen3-Coder-480B-A35B-Instruct-FP8` | 256,000 | $2 | $2 | $1.133 | 43% |
| Qwen 3.5 9B ✅ | `Qwen/Qwen3.5-9B` | 262,000 | $0.1 | $0.15 | $0.08496 | 43% |
| Qwen 3.7 Max | `clod/qwen3p7-max` | 1,000,000 | $1.25 | $3.75 | $2.124 | 43% |
| Qwen 3.7 Plus | `clod/qwen3p7-plus` | 1,000,000 | $0.32 | $1.28 | $0.725 | 43% |
| GLM 5 | `zai-org/GLM-5` | 200,000 | $1 | $3.2 | $1.812 | 43% |
| GLM 5.1 | `zai-org/GLM-5.1` | 200,000 | $1.4 | $4.4 | $2.492 | 43% |
| GLM 5.2 | `clod/glm-5p2` | 256,000 | $1.4 | $4.4 | $2.492 | 43% |

✅ = flagged `isFree` in the API (8 models). The API still returns a nonzero price
for these — how the free tier actually meters was not verified.

### 2. Third-party pass-through (21 models) — flat 1.05× the lab's list price

Anthropic, OpenAI, Google, xAI. No dynamic discount, no energy story. **Every one
of the 21 rows divides by exactly 1.05 into a round lab list price** — verified
arithmetically across all 21, not spot-checked. CLōD takes a flat 5% on top of
whatever the lab charges.

| Model | API name | Context | Input | Output | Implied lab list (in/out) |
|---|---|---:|---:|---:|---:|
| Claude Haiku 4.5 | `claude-haiku-4-5` | 200,000 | $1.05 | $5.25 | $1 / $5 |
| Claude Opus 4.0 | `claude-opus-4-0` | 200,000 | $15.75 | $78.75 | $15 / $75 |
| Claude Opus 4.5 | `claude-opus-4-5` | 200,000 | $5.25 | $26.25 | $5 / $25 |
| Claude Opus 4.6 | `claude-opus-4-6` | 1,000,000 | $5.25 | $26.25 | $5 / $25 |
| Claude Opus 4.7 | `claude-opus-4-7` | 1,000,000 | $5.25 | $26.25 | $5 / $25 |
| Claude Sonnet 4.0 | `claude-sonnet-4-0` | 200,000 | $3.15 | $15.75 | $3 / $15 |
| Claude Sonnet 4.5 | `claude-sonnet-4-5` | 200,000 | $3.15 | $15.75 | $3 / $15 |
| Gemini 2.5 Flash | `gemini-2.5-flash` | 1,050,000 | $0.315 | $2.625 | $0.3 / $2.5 |
| Gemini 2.5 Pro | `gemini-2.5-pro` | 1,050,000 | $1.3125 | $10.5 | $1.25 / $10 |
| Gemini 3 Flash | `gemini-3-flash-preview` | 1,048,576 | $0.525 | $3.15 | $0.5 / $3 |
| GPT 5.3 Codex | `gpt-5.3-codex` | 400,000 | $1.8375 | $14.7 | $1.75 / $14 |
| GPT-4 Turbo | `gpt-4-turbo` | 128,000 | $10.5 | $31.5 | $10 / $30 |
| GPT-4.1 | `gpt-4.1` | 1,050,000 | $2.1 | $8.4 | $2 / $8 |
| GPT-4o | `gpt-4o` | 128,000 | $2.625 | $10.5 | $2.5 / $10 |
| GPT-4o Mini | `gpt-4o-mini` | 128,000 | $0.1575 | $0.63 | $0.15 / $0.6 |
| GPT-5 | `gpt-5` | 400,000 | $1.3125 | $10.5 | $1.25 / $10 |
| GPT-5 Mini | `gpt-5-mini` | 400,000 | $0.2625 | $2.1 | $0.25 / $2 |
| GPT-5 Nano | `gpt-5-nano` | 400,000 | $0.0525 | $0.42 | $0.05 / $0.4 |
| GPT-5.2 | `gpt-5.2` | 400,000 | $1.8375 | $14.7 | $1.75 / $14 |
| Grok 3 | `grok-3` | 131,000 | $3.15 | $15.75 | $3 / $15 |
| Grok 4 | `grok-4` | 256,000 | $3.15 | $15.75 | $3 / $15 |

## Are the open-weight prices actually cheaper than everyone else's?

Answered against **OpenRouter's endpoint feed** (`/api/v1/models/{id}/endpoints`,
same 2026-08-10 snapshot), which lists every provider serving each open-weight
model with its live per-token price. 26 of the 28 hosted models matched (Trinity
Mini and Llama 3 8B Lite are not on OpenRouter).

Compared on a **blended 3:1 input:output cost** — 3 input tokens per output token,
a chat-shaped workload. Comparing input and output separately is what actually
explains the result, so both are broken out after the table.

**Short answer: no, not against the cheap end of the market — but yes against the
typical provider.** CLōD lands *between* the floor and the median:

- vs. the **cheapest** provider per model: CLōD is **1.26× more expensive** (median).
  It beats the floor on only **8 of 26** models.
- vs. the **median** provider per model: CLōD is **0.85×** — about 15% cheaper.
  It beats the median on **16 of 26**.
- Restricted to the 21 genuinely open-weight models: **1.47× the floor, 0.86× the median.**

| Model | CLōD in / out | CLōD blended | Cheapest elsewhere | Median elsewhere | vs floor | vs median |
|---|---|---:|---|---:|---:|---:|
| Qwen 3.7 Max | $1.25 / $2.124 | $5.87 | $8.85 (Alibaba) | $8.85 | **0.66×** | **0.66×** |
| Kimi K2.5 | $0.5 / $1.586 | $3.09 | $3.15 (DigitalOcean) | $4.44 | **0.98×** | **0.70×** |
| Qwen 3.7 Plus | $0.32 / $0.725 | $1.68 | $2.24 (Alibaba) | $2.24 | **0.75×** | **0.75×** |
| GPT OSS 120B | $0.15 / $0.3398 | $0.79 | $0.26 (CoreWeave) | $1.05 | **3.04×** | **0.75×** |
| Minimax M2.7 | $0.3 / $0.6797 | $1.58 | $1.68 (Mara) | $2.10 | **0.94×** | **0.75×** |
| Minimax M3 | $0.3 / $0.6797 | $1.58 | $1.68 (GMICloud) | $2.10 | **0.94×** | **0.75×** |
| Minimax M2.5 | $0.3 / $0.6797 | $1.58 | $1.56 (Inceptron) | $2.09 | **1.01×** | **0.75×** |
| Kimi K2.7 Code | $0.95 / $2.266 | $5.12 | $5.44 (DeepInfra) | $6.38 | **0.94×** | **0.80×** |
| GPT OSS 20B | $0.05 / $0.1133 | $0.26 | $0.22 (CoreWeave) | $0.32 | **1.20×** | **0.81×** |
| Gemma 3N E4B IT | $0.06 / $0.06797 | $0.25 | $0.30 (Together) | $0.30 | **0.83×** | **0.83×** |
| NVIDIA Nemotron 3 Ultra | $0.6 / $2.039 | $3.84 | $3.70 (DeepInfra) | $4.60 | **1.04×** | **0.83×** |
| GLM 5 | $1 / $1.812 | $4.81 | $3.72 (GMICloud) | $5.70 | **1.29×** | **0.84×** |
| Llama 3.1 8B | $0.05 / $0.04531 | $0.20 | $0.10 (DeepInfra) | $0.23 | **1.95×** | **0.85×** |
| Qwen 3.5 9B | $0.1 / $0.08496 | $0.38 | $0.45 (DeepInfra) | $0.45 | **0.86×** | **0.86×** |
| GLM 5.1 | $1.4 / $2.492 | $6.69 | $5.85 (Baidu) | $7.79 | **1.14×** | **0.86×** |
| GLM 5.2 | $1.4 / $2.492 | $6.69 | $3.18 (Baidu) | $7.74 | **2.10×** | **0.86×** |
| Qwen 3 235B A22B Thinking 2507 | $0.65 / $1.699 | $3.65 | $2.99 (Alibaba) | $3.44 | **1.22×** | **1.06×** |
| Kimi K2.6 | $1.2 / $2.549 | $6.15 | $4.18 (Baidu) | $5.75 | **1.47×** | **1.07×** |
| Gemma 4 31B IT | $0.2 / $0.2832 | $0.88 | $0.59 (OpenInference) | $0.82 | **1.50×** | **1.08×** |
| Meta Llama 3.3 70B Instruct | $0.6 / $0.6797 | $2.48 | $0.62 (DeepInfra) | $2.25 | **4.00×** | **1.10×** |
| Qwen 2.5 7B Instruct Turbo | $0.3 / $0.1699 | $1.07 | $0.50 (Phala) | $0.85 | **2.14×** | **1.26×** |
| Llama 3.3 70B Instruct Turbo | $0.88 / $0.4984 | $3.14 | $0.62 (DeepInfra) | $2.25 | **5.06×** | **1.39×** |
| DeepSeek V4 Pro | $2.1 / $2.492 | $8.79 | $2.11 (Baidu) | $6.25 | **4.16×** | **1.41×** |
| DeepSeek R1 | $3 / $3.965 | $12.96 | $4.60 (Novita) | $7.50 | **2.82×** | **1.73×** |
| DeepSeek V3.2 | $0.56 / $1.213 | $2.89 | $0.97 (StreamLake) | $1.38 | **3.00×** | **2.09×** |
| Qwen 3 Coder 480B A35B Instruct FP8 | $2 / $1.133 | $7.13 | $1.90 (DeepInfra) | $2.55 | **3.75×** | **2.80×** |

### The catch: the discount is on the wrong half

Splitting the same comparison by token direction:

| | CLōD vs median provider | above market on |
|---|---:|---:|
| **Input** tokens | **1.11×** | 16 of 26 models |
| **Output** tokens | **0.62×** | 1 of 26 models |

The energy discount only ever applies to output. Input is fixed and priced *above*
the market for most models — sometimes far above:

| Model | CLōD input | Median input | |
|---|---:|---:|---:|
| Qwen 3 Coder 480B | $2.00 | $0.35 | 5.7× |
| Llama 3.3 70B Turbo | $0.88 | $0.293 | 3.0× |
| DeepSeek R1 | $3.00 | $1.09 | 2.7× |
| Qwen 3 235B Thinking | $0.65 | $0.265 | 2.5× |

So CLōD is cheap for **generation-heavy** work (short prompt, long completion) and
expensive for **context-heavy** work (long system prompt, RAG, long chat history,
cached-prefix workloads). For char's own shape — big character card + lorebook +
long transcript per turn, short reply — that is the unfavourable side of the trade.

### Caveats on the comparison

- OpenRouter's floor endpoint is often a *worse* endpoint: quantized weights,
  shorter context, lower throughput. Novita's DeepSeek R1 (the $0.70 floor above)
  serves 64k context vs. CLōD's 128k. The floor column is a price bound, not a
  like-for-like substitute.
- CLōD's output price floats 43–48% off list; the table uses the price at the
  sampled slot. At the 48% slot the blended figures drop a further ~2–4%.
- Neither side's numbers include cached-input discounts, which several providers
  offer and CLōD does not expose.

## What this means for us

- **The hosted tier is the only interesting half**, and it is a mid-market price,
  not a cheap one — 1.26× the cheapest provider, 0.85× the median (see above). The
  discount is real but it is measured against a list price CLōD sets itself, and it
  applies to output only.
- **The third-party tier is strictly worse than going direct** for anything we'd
  route: 1.05× list, plus an extra hop. There is no volume-discount story here.
- **The "43% discount" headline is measured against CLōD's own list price**, which
  is roughly 2–3× the input price for most hosted models. Compare the *live* column
  to competitors, never the list column.

## Gaps

- Free-tier metering (rate limits, daily caps) not verified — the API exposes a
  boolean and nothing else.
- Only one 4-hour window sampled (2026-08-10 ~16:30 UTC). Whether the discount
  band widens over a day/week is unknown; `?window=` accepts other values.
- Cached-input / prompt-caching pricing: not exposed by either endpoint.
- No image, video, or embedding models in the catalogue as of this snapshot.
