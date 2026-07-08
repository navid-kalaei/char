# char — Recall & Context Benchmark

> **Historical (script removed).** The `scripts/recall-benchmark.mjs` harness and
> its `npm run bench:recall` entry have been removed (part of the filesystem-era
> test flow retired when structured data moved to Postgres). The run commands
> below are no longer executable; this page is retained for the **measured
> results and methodology** it captured. Rerunning would require porting the
> harness to the current auth + storage model.

How far can a character stay on-topic, avoid hallucinating, and remember earlier
references? This benchmark measures the parts char controls — *what context the
model is given* — and is honest about the part it can't yet measure (the model's
actual words, blocked by a stale provider key at the time of writing).

- **Script (removed):** `scripts/recall-benchmark.mjs`
- **Run (no longer executable):** `CHAR_PROMPT_INSPECTOR=1 npm run dev` in one
  shell, then `node scripts/recall-benchmark.mjs` in another.
- **Date of the numbers below:** captured on this machine against the live
  SillyTavern container (`transformers` local embeddings) and model
  `aion-labs/aion-rp-llama-3.1-8b`.

---

## TL;DR (measured)

| Question | Answer (measured) |
|---|---|
| How many recent messages are kept **word-for-word**? | **~10–20** in normal use (governed by `summaryKeepRecent`→`summaryThreshold`); the token-budget ceiling if summarisation is off is ~**18** verbose / ~**128** concise |
| How far back is the **gist** retained? | The whole chat, via the always-injected running summary (lossy) |
| How far back can a **specific reference** be recalled? | **Any distance — verified at 5/15/40/100/200 messages** after switching to OpenRouter embeddings (was failing past ~15 on the local model) |
| Does it hallucinate? | Context-starvation hallucination is prevented (persona/scene/recalled facts are always supplied, never silently truncated). **Measured end-to-end:** a fact planted **40 messages back** was recalled via vector memory and **used correctly, in character** (`grounded: true`) — no invented substitute. |

> **Headline finding (and fix).** Reference recall was **bottlenecked by the
> embedding model**, not by char's pipeline. The default local
> `Xenova/all-mpnet-base-v2` (quantized) is not retrieval-tuned: for the query
> *“what is the vault code for sector 40”* it ranked the matching fact **#2,
> behind a sentence about photosynthesis**. Switching to OpenRouter's
> `text-embedding-3-large` ranked it **#1 at 0.859** (vs 0.16 for noise), and
> recall@distance went from *missing at 40+* to *hitting at every distance
> tested (up to 200)*. **A latent ST bug** (`String(request.body.model)` yields
> the literal `"undefined"`, so its default model never applied → upstream 500)
> was worked around in char by always sending a concrete embedding model
> (`src/lib/vector-memory.ts`, `DEFAULT_EMBED_MODEL`).

---

## What was measured & how

### 1. recall@distance
Plant a unique fact (`the vault code for sector N is VAULT-N-…`) exactly `N`
messages before the end of an otherwise off-topic conversation, then make the
last message ask about it. Seed every message into the chat's vector store
(directly through ST, so the chat's last message stays the real question), and
inspect the composed prompt via the gated dry-run endpoint. Classify *which
layer* carried the fact into the prompt: `verbatim` (still in the word-for-word
window), `summary`, `recall` (vector memory), or `MISSING`.

| Distance | Aged out of verbatim? | local `all-mpnet` | OpenRouter `text-embedding-3-large` |
|---:|:---:|:---:|:---:|
| 5 | no | ✅ `verbatim` | ✅ `verbatim` |
| 15 | yes | ✅ `recall` | ✅ `recall` |
| 40 | yes | ❌ **MISSING** | ✅ `recall` |
| 100 | yes | ❌ **MISSING** | ✅ `recall` |
| 200 | yes | ❌ **MISSING** | ✅ `recall` |

With the local model, 40+ still injected 4 memories — just not the relevant one
(a direct probe showed the matching fact ranked below sentences about
photosynthesis and hiking). With OpenRouter's `text-embedding-3-large`, the
planted fact is recalled at **every** distance tested.

### 2. Verbatim capacity
Two different numbers, don't conflate them:

- **Normal operation (summarisation on, the default):** the verbatim window is
  capped by `summaryKeepRecent`→`summaryThreshold` = **~10–20 most recent
  messages**. Older turns are folded into the summary (and recalled via vectors).
- **Token-budget ceiling (summarisation off):** how many messages physically fit
  before budget-trimming — measured by filling 300 fixed-size messages with no
  summary:

| Message size | Messages that fit | Prompt tokens |
|---|---:|---:|
| concise (~40 tok / ~160 chars) | ~**128** | ~7,532 |
| verbose (~320 tok / ~1,280 chars) | ~**18** | ~7,512 |

So word-for-word recency is ~10–20 messages in practice, with the budget ceiling
as the hard upper bound. Everything beyond is summary + vector recall.

### 3. Behavioural (groundedness / in-character) — MEASURED
With a working key (`aion-labs/aion-rp-llama-3.1-8b`), live generation was run:

- **In-character:** ✅ replies were unmistakably the character (tone, name use,
  `*action*`/`"dialogue"` formatting, scene continued rather than reset).
- **Groundedness, summary fact:** ✅ a fact placed only in the summary
  (`THISTLE-12`) was recalled **exactly**, no hallucinated substitute.
- **Groundedness, recalled fact @ 40 messages:** ✅ with OpenRouter embeddings, a
  fact planted 40 turns back was vector-recalled into the prompt and the model
  used it correctly in character (`"VAULT-PROBE-9Q," she repeats`). This is the
  full chain — aged out of verbatim, not in the summary, recalled by vectors,
  used faithfully.

Conclusion: when a fact is in context, the model uses it faithfully and stays in
role; and with a real embedder the right fact now reaches the prompt at distance.

---

## Token usage

Per-source breakdown of one fully-assembled prompt (planted-fact chat, 12
verbatim turns kept, summary active), estimated with char's own heuristic
(`⌈chars/4⌉ + 4` framing tokens per message, mirroring `src/lib/tokens.ts`):

| Prompt section | Source tag | Tokens |
|---|---|---:|
| System message (system prompt + character description + scenario + persona + example + summary + style) | `system(composed)` | **1,561** |
| Verbatim recent history (12 msgs) | `history(*)` | 253 |
| Continuity reminder | `composer.continuity` | 103 |
| Recalled-memory block | `composer.memory` | 90 |
| **Total assembled prompt** | | **2,007** / 8,192 limit |

The system message dominates (~78%) because it carries the whole character
definition + scenario + persona + running summary every turn — by design, so the
character can't drift out of role. History, recall, and continuity are cheap.
There is large headroom (2,007 of 8,192) here only because this fixture caps the
verbatim window at 12; in a long unsummarised chat the history section grows to
fill the budget (see Verbatim capacity above).

---

## Summary of the calculation

The budget is a hard ceiling so the request always fits the model's real context
window (the provider can never silently truncate the system prompt from the
front). The history that survives word-for-word is whatever is left after the
fixed costs:

```
history_budget = maxContextTokens            (default 8192)
               − reservedReply               (connection.maxTokens, e.g. 400)
               − SAFETY_MARGIN               (256, for tokenizer drift)
               − fixed_cost                  (system + continuity + recall + depth injections)

verbatim_messages ≈ history_budget / tokens_per_message
```

Worked example from the run: fixed_cost ≈ 1,561 (system) + 103 (continuity) +
90 (recall) ≈ 1,754; reserved = 400 + 256 = 656. So
`history_budget ≈ 8192 − 656 − 1754 ≈ 5,782 tokens`. At ~40 tok/msg that's
~144 messages, at ~320 tok/msg ~18 — matching the measured 128 / 18 (the small
gap is the memory/continuity reserve and rounding).

Token counts are **estimates**, not a real tokenizer: `⌈len/4⌉` chars-per-token
plus 4 framing tokens per message. The 256-token safety margin absorbs the drift
between this estimate and the model's true BPE count.

---

## Order of context creation

char assembles the prompt server-side (the browser never sees this) in a fixed
order — `src/lib/prompt-composer.ts`. The **system message** is built from these
parts, in order:

1. System prompt (`settings.systemPrompt`)
2. NSFW addendum (if enabled)
3. Author's note — *top* position (if set)
4. World info — entries positioned *before* character
5. **Character description**
6. **Character personality**
7. **Scenario** (the scene)
8. World info — entries positioned *after* character
9. **Persona description** (who the user is — in-prompt position)
10. Example dialogue (from the card)
11. **Running summary** ("Story so far") — covers everything aged out
12. Author's note — *in-prompt* / *bottom* positions (if set)
13. Style guide (reply-format rules)

Then the **message list** is assembled:

```
[ system message (parts 1–13) ]
[ opening greeting (first_mes) — only if the chat is empty ]
[ verbatim recent history — newest turns that fit the token budget;
  older turns are replaced by the summary, or recalled below ]
[ depth injections — author's note / persona / world-info "@depth",
  spliced N messages from the end ]
[ recalled-memory block — "Relevant earlier moments", hybrid vector
  recall, only items NOT already shown verbatim ]
[ continuity reminder — "continue the scene, don't restart" ]
[ jailbreak — final user-role nudge, if enabled ]
→ model generates the next character reply here
```

Two layers fight forgetting: the **summary** (always present, lossy gist of
aged-out turns) and **vector recall** (verbatim fragments of the most relevant
old turns, fetched by a hybrid query = recent-window + latest-user-message). The
recalled block sits last, closest to generation, for maximum effect.

---

## Current configuration & recommendations

- **Embedding source: now `openrouter` / `text-embedding-3-large`** (set in
  `data/settings.json`). This is what fixed long-distance recall. Cost is
  negligible for chat volumes (embeddings ≈ $0.13/M tokens; a long chat is a
  fraction of a cent). For lower cost with near-identical quality, switch
  `vectorMemoryModel` to `openai/text-embedding-3-small`.
- **A stronger chat model** is the dominant lever for fewer hallucinations and
  better in-character staying-power; the 8B RP model is the current limiter.
- **Verbatim window scales with `maxContextTokens`** — raise it (e.g. 32k on a
  capable model) to keep more turns word-for-word between summarisations.
- **Free/offline alternative:** if you'd rather not call an embedding API, swap
  ST's local embedding model to a retrieval-tuned one (`bge`/`e5`) instead of
  the quantized `all-mpnet`.

### Reproduce (historical — harness removed)
These commands are how the numbers above were originally captured, kept for
reference; they are no longer runnable since the harness was removed:
`CHAR_PROMPT_INSPECTOR=1 npm run dev`, then
`BENCH_EMBED_SOURCE=openrouter BENCH_EMBED_MODEL=openai/text-embedding-3-large npm run bench:recall`.
(The dry-run was read-only — it did not trigger summarisation.)
