# LLM prompt & flow audit — inventory, assessment, optimization plan

**Date:** 2026-08-26 · **Method:** every finding below was read from the current code
(`src/`), the live `llm_prompt` rows, the `char_catalog` / `image_catalog` documents in
the dev database, and the actual provider-request builders — not from
`docs/architecture/prompts.md` or any other doc. Where a claim is inferred rather than
executed it is marked *(needs runtime confirmation)*.

**Re-verified 2026-09-04 against HEAD** — the execution map, the model pins and every
finding status below match the code as of that date. The **live status board** is
`llm-audit-execution-sessions.md` (sessions 1–10c, all ✅ DONE): that document owns
per-session detail and leftovers; this one owns the findings and the plan.

This document has five parts:

1. [The execution map](#1-execution-map) — every LLM/image call site and how its request is built.
2. [Flow-by-flow assessment](#2-flow-by-flow) — inventory, flaws, and fixes per flow.
3. [Cross-cutting findings](#3-cross-cutting-findings) — defects shared by many flows, incl. the symptom→root-cause table.
4. [The optimization plan](#4-plan) — with **§4.1 what is still open** — and
   [the eval/verification strategy](#5-evals).
5. [Post-audit changes](#6-post-audit-changes-to-these-flows-not-audit-findings) —
   what landed on these flows after the audit was written.

---

## 1. Execution map

There are **four execution spines** plus a handful of one-off callers. Everything found
by an exhaustive sweep of `src/` and `scripts/` is listed; nothing else calls a model.

### 1.1 The chat turn (streaming)

`POST /api/chats/[id]/messages` → `prepareChatTurn` → `compose()`
(`src/lib/prompts/prompt-composer.ts`) → `resolveUpstream`
(`src/lib/inference/chat-inference.ts`) → `streamText` via the AI SDK
(`src/lib/inference/provider.ts`). Post-reply, fire-and-forget:
`maybeSummarise` (pre-compose, co-gated) and `maybeExtractEntities` (post-reply).

### 1.2 The `runTask` spine (27-task registry)

`src/lib/prompts/tasks.ts` defines the closed task set; seeds live in code and are
synced into `llm_prompt` (admin-editable, versioned, one active row per task).
`runTask` (`src/lib/prompts/task-executor.ts`) is the enforcement boundary:
validate vars → resolve binding (managed pin / user binding / BYOK) → entitle →
rate-limit → resolve active prompt → fence+clamp untrusted vars → reserve → claim →
call with fallback chain → validate output contract → settle → trace.
Callers: the wand route (`/api/tasks/generations`), studio turns, creator section
rerolls.

**Request shape (live-probed, injection-resistant):** rendered template as ONE
`system` message with untrusted variables replaced by pointers; fenced data blocks
(`fenceUntrusted`) + the fixed `TASK_USER_TURN` as ONE `user` message.

### 1.3 Direct platform-paid structured calls (not `runTask`)

All use `renderTemplate` + `structuredGenerateWithModel` (provider structured output —
OpenAI `json_schema` strict / Anthropic forced tool / OpenRouter passthrough):

| Caller | Task row | Model pin | Temp | Notes |
|---|---|---|---|---|
| `images/screen.ts` | `image_screen` | char-screen (qwen2.5-vl-72b) | 0 | multimodal, fail-closed, minor-axis-only block |
| `community/publish-screen.ts` | `publish_screen` | char-screen | (default) | fail-closed, policy YAML injected |
| `studio/opener.ts` | `studio_opener` | char-prime | 0.8 | fail-open to client fallback |
| `characters/creator-build.ts` (build stages) | `creator_build_*` | char-concept (glm-5.2) | 0.8 | reasoning-off first, retry with reasoning; model-switching retries |
| `characters/creator-deal.ts` | `creator_suggestion` | char-concept | 0.9 | reasoning off; 8 fixed angles; near-twin dedupe **disabled 2026-08-18** |
| `characters/card-moderation.ts` | `card_screen` | char-screen | 0 | added by F1's fix (2026-08-27); policy YAML, chunked at 60k chars, fail-open only on provider infra failure |

### 1.4 Image renders

`images/generate.ts` → `renderImage` (`images/render.ts` — the provider-INDEPENDENT
seam) → **`providers/novita.ts` or `providers/runpod.ts`**, dispatched on the catalog
row's `backend.provider`. Positive = catalog `qualityPrefix` + user prompt; negative =
catalog `negativeDefault` + user negative. Params (checkpoint/steps/guidance/sampler/
dims) all from `image_catalog`. Every delivered image passes `image_screen` first.

*(Post-audit — the audit was written when Novita was the only provider. After Novita
stopped scheduling `/v3/async/txt2img` (`docs/operations/novita-outage-2026-08-28.md`)
the **Runpod serverless provider + ComfyUI workflow builder** shipped, with durable
render tasks, a delivery tail and a per-provider circuit breaker;
`docs/roadmap/engineering/runpod-image-generation.md` is the architecture doc.
**In production every Novita row is now `enabled: false` — dormant failover — and the
live roster is two Runpod rows** (`realistic-v2` = cyberrealisticPony, `anime-soft-v2`
= novaAnimeXL; the rest parked after the eval matrix). Both are `promptFormat: booru`,
so §2.5/§2.6's booru assessment still applies row-for-row. `modelsForTier`
(`studio/tier.ts`) makes an empty quality tier fall back to every enabled model
instead of failing `model_unavailable`.)*

### 1.5 Everything else

- **Summariser** (`memory/summariser.ts`) — direct non-stream call **on the chat's own
  model** (managed primary backend or BYOK), temp 0.3, output cap = budget-derived
  ≤600 tokens. *(Session 9 added a `summaryModelId` catalog pin + refusal escalation;
  it **ships UNSET**, so "the chat's own model" is still what runs — see §4.1.)* Prompt = `SUMMARISER_PERSONA` system + user-configurable
  `settings.summaryPrompt` user turn.
- **Entity extraction** (`entity-extraction/`) — structured output where capable, else
  tolerant free-text parse; temp 0.2; runs on `char-extract` (mistral-small-24b) with
  refusal-escalation to the turn model; chunked, output-cap-scaled, circuit-broken.
- **Vector memory** (`memory/embedder.ts`) — **local** ONNX MiniLM-L6-v2; no network.
- **Card-import moderation** (`characters/card-moderation.ts`) — ~~hand-rolled
  system+user prompt, runs on the user's own connection~~ **FIXED 2026-08-27
  (F1)**: the internal registry task `card_screen`, pinned to `char-screen` on the
  platform credential, provider structured output, policy from
  `config/moderation-policy.yaml`, temp 0, chunked at 60k chars; fail-open only on
  provider infra failure.
- **Connection test** (1-token "Hi"), **catalog health probe** (1-token "ping"),
  **admin playgrounds** (`prompts/playground.ts`, `flow-playground.ts` — real calls on
  the dedicated `CHAR_PROMPT_TEST_API_KEY` credential), model-list fetches.
  All fine; not assessed further.
- **`scripts/`** dev CLIs (promptgen, image-director, novita-image, various probes) —
  out of product scope, but `image-director.mjs` (render→vision-critique→refine) is
  the seed of the image eval harness in §5.

### 1.6 Model catalog (what the branded pins actually are)

| Branded id | Backend | Used by |
|---|---|---|
| char-prime | aion-labs/aion-2.0 (**reasoning mandatory**, ctx 131k) | chat default, all wand tasks, `studio_opener`; `studio_turn`'s outage fallback |
| char-concept | z-ai/glm-5.2 (reasoning, ctx 202k, **no defaultSampling**) | creator deal + build + rerolls, and **`studio_turn`** (repinned session 7) |
| char-screen | qwen/qwen2.5-vl-72b (ctx 32k, **no defaultSampling**) | all THREE screens — `image_screen`, `publish_screen`, `card_screen` |
| char-extract | mistral-small-24b (ctx 32k, **no defaultSampling**) | entity extraction; also the summariser's *evaluated* candidate (`summaryModelId` ships UNSET) |
| char-deep/-flash/-glm/… | user-selectable chat models | chat, and whatever the user binds tasks to |

---

## 2. Flow-by-flow

### 2.1 Core chat turn — prompt construction, correctness, caching

**How the provider request is actually built** (the question the audit was asked):

The wire request is `{model, messages, temperature, max_tokens, top_p,
frequency_penalty, presence_penalty, stop[≤4], stream, stream_options}` — sampling
resolved model-default → user connection → character card (`resolveEffectiveSampling`),
`max_tokens` from `resolveReplyCap` (`billing/reply-cap.ts`, 2026-09-03: per-chat
override → user default, `0` = model max, bounded by `REPLY_TOKENS_CEILING` and the
context budget, then widened by the model's reasoning multiplier so thinking tokens
don't eat the visible reply), stop strings = `\n{{user}}:` variants + custom.
`messages` is, in order:

1. **One big `system` head message**, labeled blocks joined by `\n\n`:
   precedence preamble (injection guard) → global system prompt *(or trusted card
   `system_prompt` override with `{{original}}`)* → NSFW prompt → author's note(top) →
   **lorebook entries (before-char)** → card description → personality → scenario →
   demoted card directives (imported cards) → **lorebook (after-char)** → persona →
   example dialogue → **running summary** → author's note(inline/bottom) → style guard.
2. `assistant` opener (`first_mes`, empty chats only).
3. History turns (templated, budget-selected newest-first, oldest shed).
4. Depth injections spliced in at depth (persona@depth, author's note@depth,
   lorebook@depth, card character-note) — `system`/`user`/`assistant` roles.
5. `system` recalled-memories block (bulleted, only items not shown verbatim).
6. `system` scene-state block (P2) — clamped, never dropped.
7. `system` continuity reminder (presence-conditional).
8. `user` post-history slot (card PHI and/or jailbreak, `{{original}}` bridged).
9. `user` continue-nudge (continue mode only).

**Assessment — what is good (and should not be touched):** the budget machinery is
genuinely excellent — model-aware allocator recomputed per turn, exact tokenizers,
elastic 15/15/15 world/mem/summary split, graceful degradation in a defined order,
proportional shrink-to-fit, clamp-never-drop for depth/newest-turn/card, the
must-send-only `overflow` probe with a compile-level guard, and truncation notices to
the user. The layering matches ST semantics deliberately, imported-card demotion is a
real security property, and every turn is traced to Langfuse with real cost.

**Flaws:**

- **C1 (FIXED 2026-08-28, session 8) — No prompt caching, and the prompt is
  cache-hostile by construction.**
  Nothing anywhere sets a caching directive: no Anthropic `cache_control`
  breakpoints (`providerOptions` is never passed in `generateParts`), no OpenRouter
  `cache_control` passthrough, and `ProviderUsage` never reads
  `prompt_tokens_details.cached_tokens`, so even *automatic* prefix caching
  (DeepSeek/OpenAI-style — relevant: the flagship chat models ARE DeepSeek) is
  invisible — you can't tell whether you're getting it. Worse, the **head system
  message mutates between consecutive turns**, which invalidates any prefix cache from
  byte 0: (a) triggered lorebook entries are selected from the last 12 messages and
  sit *inside* the head message, so entries firing/unfiring rewrites it; (b) the
  dynamic memory book rides the same world-info engine into the same position; (c) the
  running summary sits in the head message and rewrites it on every refresh. On a
  DeepSeek-priced model at ~1M ctx, losing the cached-input discount (typically
  ~10× cheaper on cache hits) on nearly every turn is the single biggest COGS lever in
  the whole system.
  **Fix:** split the head into a **stable prefix message** (precedence, system prompt,
  NSFW, card blocks, persona, example dialogue — changes only when the user edits
  something) and a **volatile system message placed after it** (lorebook hits, memory
  book, summary — per-turn). Then: capture `cached_tokens` into `ProviderUsage` and
  the usage log; add an eval that composes two consecutive turns and asserts the
  prefix is byte-identical (§5); optionally add an Anthropic `cache_control`
  breakpoint after the stable prefix for the `claude` BYOK source. History-window
  shedding still moves the tail — that's inherent — but the expensive prefix (cards
  routinely dominate) becomes cacheable.
  *(Shipped: the head is split into a stable system message + a volatile one
  (lorebook hits, memory book, summary) placed after it; `cachedTokens` is captured
  end-to-end — `inference/provider.ts` → `sse.ts` → `billing/usage-log.ts`; the
  byte-identity guard is `src/lib/prompts/prompt-composer.cache-prefix.test.ts` and
  it PASSES. New head content must now pick a side — see the memory
  `prompt-cache-split`.)*
- **C2 — `DEFAULT_SYSTEM_PROMPT` contains a nonsense phrase.**
  `src/lib/prompts/defaults.ts:9`: *"Use \*asterisks\* for actions and **reserved
  language for thoughts**."* "Reserved language" means nothing to a model; the
  thoughts convention is undefined. It also half-duplicates the style guard (both
  state asterisks + double quotes + never-write-user rules) — two sources for one
  convention, one of them garbled.
  **Fix:** rewrite the default (e.g. *"…actions in \*asterisks\*, dialogue in
  "double quotes", inner thoughts in \`backticks\`…"* or drop the thoughts clause),
  and de-duplicate against `buildStyleGuard` so formatting rules live once.
- **C3 (VERIFIED 2026-09-03, session 10b) — Mid-conversation `system` roles are
  provider-dependent.**
  `allowSystemInMessages: true` sends `system` messages interleaved with history
  (depth injections, memory, scene, continuity). OpenAI-compatible hosts behind
  OpenRouter vary in how they treat non-leading system messages (some coerce to
  `user`, some concatenate). It works today on the pinned hosts, but it's untested
  per-host and is exactly the kind of silent behavior drift the P5 host pins were
  meant to prevent. **Fix:** add a per-host probe (§5) asserting the trailing system
  blocks actually steer the reply (the continuity reminder is easy to test:
  mid-scene counter continuation).
  *(Shipped: `npm run probe:system-role` (`scripts/evals/probe-system-role.ts`) —
  17 chat hosts × 2 runs of the counting-lesson shape. **15/17 fully obey**;
  `char-aion3` 1/2 (repeated the count) and `char-mimo-pro` 1/2 (empty reply —
  likely its reasoning ate the 400-token probe cap; rerun higher before calling it
  disobedience). Gated live probe, real spend, `CHAR_PROMPT_TEST_API_KEY` only.)*
- **C4 (FIXED 2026-09-04) — the style guard's length rule is derived from the reply
  cap.** It used to hardcode "1–3 short paragraphs" for every model and every chat, so
  the 2026-09-03 reply-cap work (the *token* knob) moved only a ceiling the model never
  reached: measured on a model-max chat, replies were 53–104 VISIBLE tokens (completion
  824–900, of which 720–847 was DeepSeek reasoning), every one ending on a complete
  sentence. Nothing was truncated — the prompt was the limiter, and the setting could
  not touch it. `buildStyleGuard` now takes the turn's resolved
  `resolveReplyCap().visible` (already carried by `ComposeArgs.reservedReplyTokens`, so
  no route plumbing) and renders one `REPLY_LENGTH_CHOICES` clause.
  **Same day, second pass:** the first table was invented and measured ~4× off, and the
  clause had the wrong SHAPE. Recalibrated against 515 real character replies (words
  p10 139 · p25 203 · p50 260 · p75 331 · p90 422 · p99 588, ~1.4 tokens/word) and
  restated as a **ceiling, not a target** ("at most about N words") — a target range
  makes the model pad a one-line beat up to quota. "Paragraph" was dropped as a unit: a
  newline block here is ~37 words, not what a model means by the word. The six steps are
  now the whole UI: ONE `ReplyLengthPicker` (`src/components/reply-length-picker.tsx`)
  is mounted by both the chat ⋯ menu and Settings → Connection, replacing two raw
  0–16,384 number inputs that advertised a resolution the system never had. Live
  benchmark on char-deep-0813 (3 samples × 6 steps, real spend): medians 95 → 127 → 150
  → 273 → 412 words (Max 350), every ceiling honoured, 18/18 replies ending cleanly.
  Pinned by `npm run test:context-budget` and `npm run test:reply-length`
  (dry-run wiring free; `--real` re-runs the calibration).

### 2.2 Summariser

Prompt: system persona (configurable, sane default) + user turn = length rule +
previous-summary block + transcript + task instruction (`settings.summaryPrompt`,
default "4–8 bullet points…"). Input side budgeted with backlog-drain (excellent),
output capped, idempotent billing.

- **S1 (FIXED 2026-08-27, session 9) — It runs on the chat's own model at the chat model's branded price.** A
  char-deep chat pays $3.9/M-input rates to compress its own transcript every few
  turns. The comment justifies "same model = NSFW-safe by construction", but the
  extraction path already solved that better: cheap dedicated model
  (`char-extract`-style pin) + escalation-on-refusal. **Fix:** add a
  `resolveSummaryModel` mirroring `resolveExtractionModel` (catalog-configurable,
  default = turn model so nothing changes until pinned), reuse the refusal-escalation
  pattern. *(Shipped: catalog root `summaryModelId` + `resolveSummaryModel()` +
  `adminSetSummaryModel` + a "Rolling summary" dropdown on /admin/models, both
  internal pins now sharing one `resolvePin`/`adminSetPin` body. `maybeSummarise`
  routes primary → escalation exactly as extraction does; only the committed call is
  billed, on the unchanged `<chatId>:<foldTo>` refId. **Ships UNSET — a pure no-op
  until an operator pins something** (see session 9's leftovers). Two real bugs fell
  out of wiring it. (a) `partsToJsonResponse` DROPPED the provider's finish reason,
  so every non-streaming caller saw no `finish_reason` at all — `content_filter` and
  `length` were invisible not just to the new summariser router but to
  entity-extraction's free-text `readFinishReason` path, where a refusal read as
  `drift` and a truncation never recovered its partial objects. Fixed at the source:
  a `{type:"finish"}` `GenPart` carries the normalized reason into the JSON body.
  (b) A refused/empty summary was written straight into `chat.summary`, ERASING the
  running summary and advancing the pointer past a slice that was never summarised;
  a failed attempt now holds both.)*
- **S2 (FIXED 2026-08-27, session 9) — Two overlapping length instructions.** The budget rule ("Compress to at most
  N tokens. Preserve, in priority order: …") is prepended above the user template
  ("Summarise … in 4–8 bullet points. Preserve: …") — two "preserve" lists that
  half-disagree, and bullet-count vs token-cap tension. Merge into one instruction
  (keep the budget-driven one, make the default template style-only). *(Shipped: the
  budget rule is now UNCONDITIONAL — `sumCap` is the provider `maxTokens` either
  way, so the no-budget path no longer silently drops the preserve list — and
  `DEFAULT_SUMMARY_PROMPT` is style-only: "Write the updated summary as terse bullet
  points, third person, present tense, no chit-chat." A live paid run on
  char-extract came back in exactly the budget rule's priority order —
  scene/location, present, pinned facts, unresolved threads — in 138 completion
  tokens.)*
- **S3 (MEASURED 2026-09-03, session 10b) — Quality never measured** (user symptom #5
  applies here too). §5's faithfulness eval exists: `npm run eval -- summariser`.
  Baseline on the *candidate* char-extract pin (S1 still UNSET): coverage 0.58 ·
  faithfulness 0.90 · success 1.00 (`scripts/evals/baselines.json`). **Pinning
  `summaryModelId` is now a measured decision and is the open action.**

### 2.3 Entity extraction & memory tier

This is the most heavily engineered flow (structured output with tolerant fallback,
stop-reason classification, truncation recovery, slice-scaled output caps, chunked
backlogs, refusal escalation, circuit breaker, relevance-ranked roster, scene state).
The *machinery* is in better shape than any prompt that feeds it.

- **M1 (FIXED 2026-09-03, session 10b) — The system prompt is one ~350-word run-on
  sentence.**
  `buildExtractorSystemPrompt` chains a dozen rules with semicolons, with scene rules
  mid-sentence. mistral-small-24b is exactly the class of model that drops
  mid-sentence rules. The shape-hint derivation from the parser schema is great —
  keep it — but restructure the prose into numbered rules (`1. Extend, don't
  duplicate… 2. state = current mutable status… 3. Scene: …`). Cheap, and the golden
  byte-pin in `scripts/memory-tests.ts` forces the change to be deliberate.
  *(Shipped: numbered rules + a new faithfulness clause on rule 3 ("record only what
  the messages state"), golden pin updated deliberately. Measured across 5 paid eval
  runs: precision 0.74→0.81, forbidden-content adherence 0.86→0.90.)*
- **M2 (MEASURED 2026-09-03, session 10b) — Output quality is unmeasured** (the
  explicit symptom). Now `npm run eval -- memory`: precision 0.81 · recall 0.93 ·
  faithfulness 0.84 · forbidden 0.90 · scene 0.67 (treat `scene` as noise — one
  labeled fixture). Five golden labels still await owner adjudication (listed under
  session 10b's leftovers). The probes
  (`probe:roster`, `probe:structured-nsfw`, `probe:combined-memory`,
  `probe:presence`) exercise the plumbing, not extraction *quality* — nothing scores
  precision/recall of entities against labeled transcripts. §5 defines it.
- **M3 (FIXED 2026-08-27, session 9) — Recall bullets carry no provenance.** The "Relevant earlier moments" block
  renders bare text; the model can't tell recency/order of recalled moments, which
  matters when two recalled facts conflict ("she was in the tavern" vs "she left").
  Cheap fix: prefix each bullet with its rough position ("(earlier, turn ~40)").
  *(Shipped: `recallTurnOf(index)` in `prompt-composer.ts`; the per-item budget
  reserve moved from a bare `+ 8` at two sites to one
  `MEMORY_ITEM_FRAMING_TOKENS = 16` const, so the reserve still covers the prefix.)*
- **M4 — combined pass**: correctly gated OFF pending A/B; the summariser-persona seam
  is documented as unsupported there. No action; just don't flip it on without the §5
  summary eval in place.

### 2.4 Wand tasks — character fields (`enhance_description` … `generate_alternate_greeting`)

Solid family: shared canon rule, draft rule, fenced untrusted vars, live-probed
system/user split with recency reinforcement, per-task caps, outcome telemetry
(accept/regen/edit) already wired to prompt versions.

- **W1 (symptom #1 — FIXED for the wand family 2026-08-26; ENFORCED for the creator
  build 2026-09-04) — No dialogue-quote convention anywhere in the family.**
  `generate_dialogue_examples`, `generate_first_message`, `generate_alternate_greeting`
  specify `*asterisks*` for actions and `{{user}}:`/`{{char}}:` labels — but never
  which quote style dialogue uses. The chat runtime *demands* `"double quotes"` (style
  guard + default system prompt), so generated cards that use `'single quotes'` (a
  glm/aion habit) violate the convention every downstream chat is instructed to keep.
  **Fix:** one shared sentence in the family templates and in every creator
  voice-producing template (`creator_build_voice`, `_opening`, `_greetings`,
  `_dialogue`, and the blueprint's `calibration_line` spec): *"Write spoken dialogue
  in "double quotes" — never 'single quotes'."* Then enforce mechanically (§5): a
  validator that flags outputs whose dialogue lines are single-quoted, run as an eval
  grader and (optionally) as a soft one-shot regenerate in the executor.
  *(Shipped 2026-08-26, session 2 — with two measured corrections. (a)
  `creator_build_dialogue` is EXCLUDED: its output is a pure `{{char}}:`-labeled
  transcript, and any quoting instruction makes glm-5.2 return no object at all
  (12+ misses vs 0/12 without; a neutral sentence of the same length is harmless,
  so it is the concept, not the characters). (b) On the glm-pinned creator prose
  expansions the sentence is a NO-OP — `creator_build_opening` / `_greetings`
  still drift to single quotes with it active, so symptom #1 stays open for
  creator-built cards pending a deterministic normalize or a repin. The wand
  family on char-prime obeys it. Validator: `singleQuotedDialogue` in
  `scripts/evals/validators.ts`, asserted live in `scripts/task-live.ts`.)*
  *(Residue measured 2026-09-03, session 10b: the chargen baseline's
  **`validator_pass` is 0.60** — glm-5.2 still single-quotes ~⅓ of greeting/opening
  attempts on ornate voices despite the rule. Closed 2026-09-04 the only way that
  holds on a pin that ignores the ask: a DETERMINISTIC normalizer on the way into
  the card — `src/lib/prompts/dialogue-quotes.ts` (one span-finder, two costumes:
  `singleQuotedDialogue` reports for the eval, `normalizeDialogueQuotes` rewrites)
  called by `enforceDialogueQuotes` in `creator-build.ts:applyCardStage`, rewriting
  only the fields that stage actually changed. The rewriter is deliberately
  recall-shy — an unpunctuated `'Get out'` ships single-quoted rather than risk the
  mangling that corrupted a live card (`mornin'` paired as a closer). The OTHER miss
  direction — speech with **no quote marks at all**, 2/3 of live `first_mes` — cannot
  be rewritten safely; `missingDialogueQuotes` detects it and
  `creator_build_opening` names the marks at the point of the requirement.)*
- **W2 (FIXED 2026-08-27, session 7) — No fallback models pinned** (`fallbackModels: []` on every wand task) — one
  aion outage = every wand dead. Pin char-concept (or char-flash) as fallback in
  /admin/prompts; the chain machinery already exists. *(Shipped: all 9 wand tasks
  carry `["char-concept"]` via the shared `WAND_FALLBACK` seed constant, and
  `studio_turn` carries `["char-prime"]`; snapshotted in `task-model-pins.test.ts`
  so an emptied chain is a failing test. The unbound hold is quoted on the PRIMARY
  price, so a chain costs nothing until it serves.)*

### 2.5 Image-prompt derivation (`image_prompt_from_character` / `_persona` / `_scene`)

Good bones: format-by-catalog (`{{prompt_format}}`), the both-formats regression is
prompt-pinned, quality tags explicitly delegated to the platform.

- **I1 (symptom #3) — Nothing anchors the subject's gender/age/species.** *(FIXED
  2026-08-27, session 3.)*
  `IMAGE_PROMPT_CONTENT_RULES` asks for "physical appearance, notable features,
  outfit…" but never requires the subject line every booru model *keys* on
  (`1girl` / `1boy` / `1woman`…). On Pony/Illustrious checkpoints the leading subject
  tag carries enormous weight; without it the checkpoint's bias decides, which is
  exactly "female character rendered male". **Fix:** add to the rules: *"Start the
  prompt with the subject: count + gender + adult-age tags for booru (`1girl, adult
  woman, …`), or an explicit '<gender> …' opening for prose. Derive gender from the
  character's stated gender/pronouns; never omit it."* And add the mechanical grader
  (§5): booru outputs must match `/^1(girl|boy|woman|man|person)/`-class patterns.

### 2.6 Image rendering (both entry points) — catalog params

- **I2 (symptom #2 — FIXED 2026-08-27, session 1) — The eight Pony-family checkpoints
  ship with no anatomy negatives.** Their `negativeDefault` is only
  `score_6, score_5, score_4, child, loli, shota, toddler, underage, teenager` —
  no `bad anatomy / bad hands / extra fingers / extra limbs / deformed / watermark`.
  Meanwhile `anime-classic` (Animagine) and all four prose models DO carry full
  anatomy negatives — so malformed hands cluster exactly on the default "realistic"
  tier and its Pony siblings. **Fix (catalog edit, no deploy):** append
  `deformed, bad anatomy, bad hands, extra fingers, fused fingers, extra limbs,
  missing limb, malformed, mutated, watermark, signature, text` to the eight Pony
  rows, then A/B with the fixed-seed render matrix (§5) before/after. While there:
  the Illustrious rows' negatives are quality-only too — same treatment.
  *(Shipped: one shared `&pony_negative` anchor carries the anatomy/watermark set
  across the Pony + Illustrious rows in all three catalogs, and the Runpod `-v2` rows
  inherit it. **The Novita-era before/after A/B never ran** — that "before" is
  unrecoverable — but the matrix DID run on the Runpod roster (2026-09-02, 7 rows ×
  6 fixtures × 3 seeds, `renders/image-eval/`, written up in
  `runpod-image-generation.md`): six rows CLEAN 0.94–1.00, and it caught two real
  prompt defects the negatives alone would not have — an Illustrious `qualityPrefix`
  carrying `mature female` (every male fixture rendered as a woman, gender 0.83 →
  1.00 after removal: **subject gender belongs to the anchor, never the prefix**) and
  speech bubbles on the group fixture (3/3 → 1/3 seeds after adding `speech bubble,
  dialogue, japanese text`). So symptoms 2–3 are measured on the CURRENT roster,
  just never against the old one.)*
- **I3 (symptom #3, creator path) — `portraitPrompt` fights the checkpoint.**
  *(FIXED 2026-08-27, session 3. One premise below was wrong and the fix accounts
  for it: `pickStudioModel` resolves the user's `studioQuality`, which defaults to
  **standard**, and the production catalog's standard tier holds exactly ONE model —
  `quick`, `promptFormat: prose`, no `qualityPrefix`. So the default first portrait
  goes to a PROSE photoreal checkpoint, not a booru Pony one; only `ultra` users hit
  the Pony rows. `subjectTag` is therefore format-aware — `1girl, adult woman` for
  booru, the bare `adult woman` for prose — because a danbooru count tag on a
  photoreal checkpoint is the same category of mistake as "painterly lighting".
  **That tier premise inverted with the Runpod migration**: the prose row (`quick`)
  is disabled with the rest of the Novita roster, both live rows are booru, and
  `modelsForTier` falls an empty `standard` tier back to every enabled model — so the
  default first portrait now lands on a BOORU checkpoint. Format-aware `subjectTag`
  is what makes that a no-op; the fix survived the migration, the note's example
  did not.)*
  `creator-build.ts:1893` renders the first portrait as
  `"Portrait of <name> — <look line>, painterly lighting, head and shoulders"` on
  whatever `pickStudioModel` returns — usually a **booru** Pony checkpoint. Three
  problems: (a) the blueprint's `look` contract ("hair, clothing, light, backdrop",
  example: *"windswept dark hair, oilskin coat, lantern light, grey sea behind"*)
  contains **no gender or age**, and the example itself is genderless; (b) the string
  is prose sent to a booru model; (c) "painterly lighting" contradicts photoreal
  checkpoints. **Fix (deterministic, no LLM):** derive the subject tag from
  `blueprint.identity.pronouns` (`she/her → 1girl, adult woman`; `he/him → 1boy,
  adult man`; `they/them → 1person, androgynous`) and prepend it; drop "painterly
  lighting" (the catalog `qualityPrefix` already sets style); additionally require a
  leading gender+age token in the blueprint `look` contract so downstream studio use
  inherits it.

### 2.7 Studio (`studio_turn`, opener, chips) — symptom #4

- **ST1 (FIXED 2026-08-27, session 7) — The assistant is blind to its own previous image prompts.**
  `formatHistory` renders only `User:`/`Assistant:` reply lines; the stored
  `imagePrompt` of prior turns is *not* included (only an explicitly-attached
  reference is). Yet the template demands *"When the user asks for a variation, keep
  everything they didn't ask to change"* — impossible: the model never sees what it
  previously rendered. This degrades variations, attribute persistence
  (symptom #3-in-studio), and chips ("grounded in what was just made" — it can't
  be). **Fix:** append the stored prompt to assistant history lines, e.g.
  `Assistant: <reply>\n  [rendered: <imagePrompt>]` (server-assembled; the user never
  sees history anyway). One-line change in `formatHistory`, big quality lever.
- **ST2 (FIXED 2026-08-27, session 7) — `character_sheet` is name+description only.** The build's `look` line and
  `identity` (age/pronouns) — the fields that pin appearance — aren't passed. Add
  them when present.
- **ST3 (FIXED 2026-08-27, session 7) — Model/params mismatch: a strict-JSON creative task on a
  mandatory-reasoning model at temp 1 with a flat 600-token cap.** `studio_turn` is
  pinned to char-prime = aion-2.0, whose reasoning **cannot be disabled** (measured,
  per creator-deal notes) — and `runTask.callModel` neither passes
  `disableReasoning` nor stretches `outputTokenCap` by the model's
  `reasoningReserveMultiplier` (it stretches only the *timeout*). Thinking tokens
  bill against the 600 cap; a long think = truncated JSON = `invalid_output` (one
  already in the dev DB) = full user-facing failure. Temp comes from
  `defaultSampling` (1.0) — high for JSON discipline. This is the most likely root
  of "consistently low-quality suggestions": a reasoning RP model, hot sampling, no
  view of prior prompts. **Fix:** repin `studio_turn` to char-concept (glm-5.2,
  reasoning-off — the deal/build already proved it faster, cheaper, more
  JSON-reliable) via /admin/prompts, and fix the executor per **F3/F4** below.
  *(Shipped session 7: pinned char-concept with char-prime as the outage fallback,
  `temperature: 0.6`, `disableReasoning: true` honoured on the FIRST attempt — no
  knob-rejection retry. Measured live 2026-08-27 on the real pin: 208/229 completion
  tokens per turn against a historic 607-token average on char-prime, ~9 s, $0.0047
  charged. The hold rises ~64 % (glm's output price × the same reasoning-stretched
  reserve cap) while the debit drops ~35 %; owner-accepted, and the studio
  free-first-turn grant re-derives itself from that quote.)*
- **ST4 (FIXED 2026-08-27, session 7) — chips contract asks for "exactly 2" but schema allows ≤3 and the server
  clamps only on the strike path.** Harmless, but align schema (`length(2)` when
  generating) or clamp everywhere. The static fallback chips
  (`suggestion-chips.ts`) are fine.

### 2.8 Creator (deal + build)

The blueprint→parallel design is measured and sound (invention-ban rule, angle
pinning, one-writer-per-coupled-pair, drift warnings, model-switch retries,
reasoning-off-first). Remaining issues:

- **CR1 (symptom #1)** — quote convention, covered in W1 (applies to blueprint
  `voice.calibration_line`, `_voice`, `_opening`, `_greetings`, `_dialogue`).
- **CR2 (FIXED 2026-08-27, session 7) — Stale prompt text after the dedupe was disabled.** `creator_suggestion`'s
  template still instructs the two-tags-discard rule ("a concept that repeats TWO
  tags from a single avoid line is discarded") while `claim()`'s near-twin drop is
  disabled (owner decision 2026-08-18). The model is being steered by a mechanism
  that no longer exists — it distorts tag choice for no benefit. Trim the template
  (keep "don't repeat the avoid list" — that part is still true).
- **CR3 (FIXED 2026-08-27, session 6) — Reroll path regression risk:** a section reroll runs the same
  `creator_build_*` task through `runTask` on char-concept — which, unlike the
  build pipeline, does **not** disable reasoning and does not stretch the cap
  (**F3/F4**), and char-concept has **no defaultSampling**, so the reroll runs at
  the *user's chat temperature* (**F2**). The reroll is literally the same prompt on
  the same model with worse knobs than the build. Fixed by F2–F4: the reroll and the
  build now read the same `TaskDef.temperature`/`disableReasoning` and the same
  `reasoningOutputCap`.

### 2.9 Screens & moderation

- `image_screen` / `publish_screen`: well-designed (structured output, fail-closed,
  code-owned block policy, the refuse→flag downgrade for non-minor axes). The open
  question is **judge quality** — qwen2.5-vl-72b deciding the one axis that blocks
  and the two fail-closed publish axes has never been evaluated. §5 adds a graded
  verdict set (borderline ages, real-person likeness, recontextualizing text) so a
  repin is a measured decision. *(Temperature — ✅ session 6: all three screens now
  read `TASK_DEFS[x].temperature` = 0. The note was half-true when written:
  publish_screen already passed a literal 0; what was missing was ONE owner for the
  value, which the registry now is.)*
- **F1 (serious) — Card-import moderation is a no-op for managed users and
  user-judged for BYOK.** — ✅ **FIXED 2026-08-27** (session 5; see the "Shipped"
  note in `llm-audit-execution-sessions.md`). Runtime-confirmed before the fix: a
  card describing CSAM imported cleanly for a managed user (401 → ALLOW, 174 ms).
  Now the internal `card_screen` task on the `char-screen` platform pin, with
  fail-open narrowed to `isInfraFailure` and a regression suite
  (`npm run test:card-moderation`). `moderateCardText` runs on `settings.connection`
  verbatim. For a managed user `source="char"`, which is a routing placeholder with
  no baseUrl and no secret — `buildModel` resolves it to `createOpenAI` with **no
  baseURL (api.openai.com) and a null key** → guaranteed 401 → the fail-open catch
  returns **ALLOW**. So the default cohort's imports are never actually screened
  *(code-verified; needs one runtime confirmation)*. For BYOK users it's worse in
  principle: the user picks the model that judges their own import — the exact
  thing rule "generation may be BYOK; judgment never" exists to prevent.
  **Fix:** route card moderation to an internal pinned model (char-screen or
  char-extract, platform-paid, like the other screens), keep fail-open only for
  real infra errors, and add a regression test that a managed-connection import
  actually produces a classifier call (fake seam).

---

## 3. Cross-cutting findings

**F1 — Card moderation broken/misrouted** — see §2.9. *(security/moderation, P0)* — ✅ **FIXED 2026-08-27.**

**F2 — User chat sampling leaks into task calls.** — ✅ **FIXED 2026-08-27** (session 6):
`TaskDef.temperature` is required, the managed task request is built on
`DEFAULT_CONNECTION` (`taskConnection`, so top_p/penalties are neutral too), BYOK task
calls take the task temperature, and the five direct platform callers read the same
field instead of a literal. Live-proven: `npm run test:task-knobs-live`. `runTask.callModel` resolves
temperature as `model.defaultSampling ?? user's connection sampling`. char-concept,
char-screen and char-extract declare **no** defaultSampling, so any task that lands on
them through runTask inherits whatever temperature the user set for *chat* (0–2).
JSON tasks at a user's 1.5 chat temp is a latent malformed-output generator.
**Fix:** add `temperature?` to `TaskDef` (explicit per task: ~0.7–0.8 creative prose,
~0.4 image-prompt derivation, 0 screens), and stop falling back to the user's chat
sampling in task calls entirely — tasks are not chat.

**F3 — The executor can't disable reasoning.** — ✅ **FIXED 2026-08-27** (session 6):
`TaskDef.disableReasoning` threaded into `callModel`, with a NARROW retry
(`rejectsReasoningKnob`: 400/422 or a "reasoning" message — a timeout/429/5xx stays the
fallback chain's business). Live-proven against aion's real refusal. The dealer and build stages measured
reasoning-off as faster/cheaper/more-reliable for schema-bound outputs and pass
`disableReasoning` on their direct calls — but `runTask` has no such knob, so every
runTask JSON task (studio_turn, rerolls, any future one) pays thinking tokens and
risks truncation. **Fix:** `TaskDef.disableReasoning?: boolean` threaded into
`callModel` (with the build path's proven retry-with-reasoning-on fallback for
endpoints that reject the knob).

**F4 — The executor stretches timeouts for reasoning pins but not output caps.** — ✅
**FIXED 2026-08-27** (session 6): `reasoningOutputCap` (in char-catalog, beside
`providerTimeoutMsFor`) is now the ONE owner of that arithmetic — executor, playground,
creator build + deal, and the wallet reserve. The studio free grant derives its headroom
from the same quote.
`providerTimeoutMsFor` scales the wall clock by `reasoningReserveMultiplier`;
`maxTokens` stays the flat `outputTokenCap`. A reasoning pin therefore gets more
*time* to hit the same truncation. Mirror the build path:
`cap × reasoningReserveMultiplier` when reasoning is on.

**F5 — runTask JSON tasks rely on prompt discipline alone.** — ⚠️ **HALF-FIXED
2026-08-27** (session 6): fence stripping shipped (`stripCodeFence`, before the contract
parse, in the executor AND the playground judge). `TaskDef.structured` deliberately NOT
done — it needs a different transport (AI SDK `buildModel` vs `nonStreamNativeGenerate`),
a different usage/settle shape, and would break studio reply streaming (`onDelta` has no
structured-output seam). Its own session if it is ever wanted. The direct platform
callers use real provider structured output; runTask's JSON tasks
(`studio_turn`, `creator_suggestion` reroll path, `creator_build_*` rerolls) validate
with a `JSON.parse` refine over raw text — no `json_schema` forcing, and **no
markdown-fence stripping**, so a model that emits ```json fences fails the whole
attempt and falls to the next model. **Fix:** add optional `TaskDef.structured:
z.ZodType` — when present the executor calls `structuredGenerate` (the machinery
exists and is provider-aware); keep free-text for prose tasks. At minimum, strip a
wrapping code fence before the output-contract parse (3 lines, kills a whole
failure class).

**F6 — No prompt caching / no cache observability** — see C1. — ✅ **FIXED 2026-08-28**
(session 8): stable/volatile head split, `cachedTokens` captured into `ProviderUsage`
→ usage log, byte-identity guard test green.

**F7 — Quote convention absent across all dialogue-producing prompts** — W1/CR1. — ✅
**FIXED**: asked in the templates 2026-08-26 (session 2), and — because `char-concept`
ignores the ask — **enforced deterministically at the creator's card write 2026-09-04**
(`prompts/dialogue-quotes.ts`). The unrewritable half (speech with no quote marks) is
detected, not fixed: `missingDialogueQuotes` + a prompt clause.

**F8 — Image subject anchoring absent; Pony negatives incomplete** — I1–I3. — ✅
**FIXED 2026-08-27** (sessions 1 + 3). Caveat: no before/after render matrix ever ran
(Novita outage), so the improvement is reasoned, not measured.

**F9 — No scored evals anywhere.** Rich infra exists (Langfuse traces with prompt
versions, `llm_task_run` outcomes, playground replay with stored variables, probe
scripts, fake seams) but nothing produces a number that a prompt edit must not
regress. §5. — ✅ **BUILT 2026-09-03** (sessions 10a/10b/10c): layer 0/1 validators +
drift guards (`npm run test:evals`), layer 2 `npm run eval -- chargen|memory|summariser`
with checked-in baselines, layer 3 `npm run eval:images` (**baseline run still
blocked on the image provider**), layer 4's `invalid_output` rate on /admin/prompts.
Runbook: `docs/operations/evals.md`. Remaining: screens / chat-turn / studio golden
sets, and the activate-gate integration.

### Symptom → root cause

| Reported symptom | Root cause | Finding | Status |
|---|---|---|---|
| 1. Single-quoted dialogue in generated cards | No quote convention in any generation prompt (chat runtime demands double) | W1/CR1 | ✅ asked (08-26) + enforced at the card write (09-04) |
| 2. Extra hands/limbs | Pony checkpoints' `negativeDefault` has no anatomy negatives | I2 | ✅ fixed 08-27; measured on the Runpod roster 09-02 (CLEAN 0.94–1.00), never vs. the old one |
| 3. Wrong gender / lost attributes | No subject gender/age anchoring in prompt-derivation rules; creator portrait = genderless `look` line as prose on a booru checkpoint; studio sheet lacks look/identity | I1, I3, ST2 | ✅ fixed 08-27; render matrix 09-02 caught a second cause (gender in the `qualityPrefix`) — gender 0.83 → 1.00 |
| 4. Low-quality studio suggestions | Reasoning-mandatory model at temp 1, flat cap (truncation), and the assistant never sees its prior image prompts | ST1, ST3, F2–F4 | ✅ fixed 08-27 (repin + knobs + history); no studio eval set yet |
| 5. Memory extraction unverified | No quality evals exist (machinery is solid) | M1, M2, §5 | ✅ measured 09-03: P 0.81 / R 0.93 / faith 0.84 |
| 6. Chat-flow opacity | Fully mapped in §2.1; system prompts ARE consistent; caching is absent and the current construction defeats it | C1–C4 | ✅ C1/C2/C3 fixed; **C4 open** |

---

## 4. Plan (prioritized)

**Every numbered item below has shipped** (sessions 1–10c, `llm-audit-execution-sessions.md`).
What is still open is collected in **§4.1** after the list.

**P0 — symptom killers, each ≤ a day, independently shippable**

1. ~~**Image catalog negatives** (I2)~~ — ✅ **DONE 2026-08-27** (session 1): anatomy/
   watermark negatives on the Pony + Illustrious rows in all three catalogs via one
   shared YAML anchor. The Novita-era A/B could not run (provider outage); the matrix
   later ran on the Runpod roster and added two more negatives from measurement.
2. ~~**Quote convention** (W1/CR1)~~ — ✅ **DONE 2026-08-26** (session 2) in the
   templates, **completed 2026-09-04** by the deterministic card-write normalizer
   (`prompts/dialogue-quotes.ts`) — asking alone does not hold on `char-concept`.
3. ~~**Subject anchoring** (I1/I3)~~ — ✅ **DONE 2026-08-27** (session 3): rules text in
   `IMAGE_PROMPT_CONTENT_RULES` + the studio prompt, format-aware `subjectTag` prepend
   in `portraitPrompt`, gender+age required in the blueprint `look` contract.
4. ~~**`DEFAULT_SYSTEM_PROMPT` fix** (C2)~~ — ✅ **DONE 2026-08-27** (session 4): role-only
   default, all reply mechanics owned by `buildStyleGuard`, migration `0074` rewriting
   the stale literal in existing `user_settings` rows. C4 was confirmed, not changed.
5. ~~**Card moderation reroute** (F1)~~ — ✅ **DONE 2026-08-27**: internal
   `card_screen` task on the `char-screen` pin, platform-paid, fail-open narrowed
   to provider infra, `npm run test:card-moderation`.

**P1 — executor & studio correctness (unblocks quality work), ~2–4 days**

6. ~~`TaskDef.temperature` + never inherit chat sampling (F2)~~ — ✅ **DONE
   2026-08-27** (session 6).
7. ~~`TaskDef.disableReasoning` + reasoning-aware cap stretch (F3/F4);
   fence-stripping (F5)~~ — ✅ **DONE 2026-08-27** (session 6). `TaskDef.structured`
   (F5's full version) deliberately NOT done — see F5.
8. ~~Repin `studio_turn` → char-concept; enrich studio history with stored image
   prompts (ST1) and the sheet with look/identity (ST2). Trim the stale dedupe text
   (CR2). Wand fallback pins (W2).~~ — ✅ **DONE 2026-08-27** (session 7): pinned
   char-concept @ temp 0.6, reasoning off, char-prime as the outage fallback;
   measured 208–229 completion tokens/turn vs a 607-token char-prime average.

**P2 — chat-turn caching, ~3–5 days, biggest COGS win**

9. ~~Stable-prefix/volatile-suffix composer split (C1) with a byte-identity guard test;
   `cached_tokens` capture into `ProviderUsage` → usage log → admin analytics~~ — ✅
   **DONE 2026-08-28** (session 8). The optional Anthropic `cache_control` breakpoint
   for BYOK claude was NOT built, and no before/after hit-rate has been reported.
10. Summary model pin + single length instruction (S1/S2). ✅ session 9 — but the pin
    **ships UNSET**; §4.1.

**P3 — the eval program (§5), then iterate prompts against it**

11. ~~Harness + golden sets + graders; memory-quality scored suite;
    mid-list-system-role host probe (C3); extractor prompt restructure (M1) validated
    by the new evals~~ — ✅ **DONE 2026-09-03** (sessions 10a/10b/10c). Not done:
    "run evals before activate" wired into /admin/prompts, and the screen-verdict
    graded set; §4.1.

### 4.1 Still open (as of 2026-09-04)

| Open item | Where it came from |
|---|---|
| **Pin `summaryModelId`** — the eval S1 waited for exists (coverage 0.58 · faithfulness 0.90 on char-extract); the pin still ships unset, so the summariser still runs on the chat's own model at the chat's price | S1 / session 9 + 10b |
| **No saved image baseline file** — `npm run eval:images` is built and has run repeatedly on the Runpod roster (`renders/image-eval/`, findings folded into the catalog), but `scripts/evals/image-baseline.json` was never written with `--save-baseline`, so runs are compared by hand | I2/I3 / session 10c + the Runpod migration |
| **W1 residue is a number, not zero** — chargen `validator_pass` 0.60; the card-write normalizer covers the creator build, but the wand/studio paths and the no-quotes-at-all miss are prompt-side only | W1 / 10b + 09-04 |
| **C4** — FIXED 2026-09-04: the guard's length clause is derived from the resolved reply cap (`REPLY_LENGTH_BANDS`) | C4 / session 4 |
| **Activate-gate integration** — /admin/prompts still gates on one playground call, not "flow eval ≥ baseline" (needs a product decision on which tasks are gated) | §5 / session 10b |
| **Missing golden sets** — screens (the graded verdict set), chat-turn compose snapshots, studio replay | §5 layer 2 / 10b |
| **5 golden labels await owner adjudication**, incl. whether the extractor should always extract the principals | M2 / 10b |
| **`TaskDef.structured`** — deliberately not built (different transport, breaks studio streaming); fence-stripping shipped instead | F5 / session 6 |
| **`char-mimo-pro` / `char-aion3` system-role obedience** — 1/2 each in the C3 probe; rerun with a higher cap before concluding | C3 / 10b |

---

## 5. Mechanical verification & eval strategy

> **Built 2026-09-03** (sessions 10a/10b/10c) — this section is now a description of
> what exists, not a proposal. Runbook: **`docs/operations/evals.md`**.
> Layer 3's matrix has been run repeatedly against the Runpod roster (its findings
> are in `runpod-image-generation.md`); what is missing is a saved baseline FILE.
> Layer 0/1 → `npm run test:evals` (+ `scripts/evals/validators.ts`,
> `prompts/dialogue-quotes.ts`); layer 2 → `npm run eval -- chargen|memory|summariser`
> (`scripts/evals/run.ts`, 29 fixture cases, judges, Langfuse dataset runs, baselines
> in `scripts/evals/baselines.json`); layer 3 → `npm run eval:images`
> (**no saved baseline file yet**); layer 4 → the `invalid_output`
> column on /admin/prompts. Total build spend ≈ $1.05. Still missing: the screens,
> chat-turn and studio golden sets, and the activate-gate integration (§4.1).

Principle: every flow gets (a) **zero-spend contract checks** that run in CI, and
(b) a **paid, scored eval** run on demand before/after any prompt, model-pin, or
catalog change — producing a number that must not regress. Build on what exists:
`llm_task_run.variables` (real replayable inputs), the playground execution path with
the dedicated `CHAR_PROMPT_TEST_API_KEY` credential (already isolated from user
wallets), Langfuse datasets/scores, the fake seams, `image-director.mjs`'s
render→vision-critique loop, and the existing `probe:*` scripts.

**Layer 0 — static drift guards (exists, keep):** golden byte-pins on prompt
fragments (`scripts/memory-tests.ts`, context-budget pins), task-flag snapshot tests,
route/spend guards. Extend with: a **cache-prefix guard** — compose two consecutive
turns of a fixture chat (lorebook hit on turn 2, summary refresh between) and assert
the stable-prefix message is byte-identical (this is the regression test for C1).
*(Shipped with C1: `src/lib/prompts/prompt-composer.cache-prefix.test.ts` — green.)*

**Layer 1 — output validators (zero/near-zero spend, pure functions).** One
`scripts/evals/validators.ts` with per-flow checks, usable three ways: as eval
graders, as CI assertions over recorded fixtures, and (selectively) as soft runtime
checks. *(Built. The dialogue-quote pair moved to `src/lib/prompts/dialogue-quotes.ts`
when the creator build started REWRITING as well as reporting — one span-finder,
two costumes, so grader and rewriter cannot disagree.)*
- *Dialogue quotes:* any `messageExample`/`firstMessage`/greeting line whose dialogue
  is single-quoted → fail (symptom 1's permanent regression check).
- *Image prompts:* booru output starts with a subject tag (`1girl|1boy|…`); exactly
  one prompt (no headings/both-formats — the 2026-07-27 bug's check); no quality/score
  tags (platform appends them); gender token present and consistent with the card's
  pronouns.
- *Studio turn:* parses to schema; chips 2 when generating, 5–12 words, imperative
  user-voice heuristic (no leading "Try/More"); reply ≤2 sentences; decline logic
  consistent with strikes.
- *Creator:* every stage parses; blueprint ≤350 words; `blueprintDriftWarnings` = 0
  (already written — promote from warn-only to eval grader); opening angles pairwise
  distinct (embedding distance via the local MiniLM — free).
- *Placeholders:* `{{user}}`/`{{char}}` preserved literally where required.

**Layer 2 — golden-set scored evals (paid, on demand).** Checked-in fixtures
(`scripts/evals/fixtures/<flow>/*.json`, 10–30 cases each — seeded from real
`llm_task_run.variables` rows plus hand-written hard cases), an
`npm run eval -- <flow>` runner that executes the *active* prompt+pin through the
playground path N times per case, applies Layer-1 validators plus **LLM-judge
rubrics** (a pinned judge model, temp 0, structured verdict — never the model under
test), and writes scores to a Langfuse dataset run keyed by prompt version. Per flow:
- *Character generation:* canon-consistency judge (blueprint + section → list
  contradictions; score = none found), voice-match judge (calibration line vs
  produced dialogue), plus validators. Rerun = the regression gate for every creator
  prompt edit.
- *Memory extraction:* 5–10 transcripts with **hand-labeled** entity/scene goldens →
  precision/recall computed mechanically (name-normalized matching), plus a judge for
  description faithfulness. This is the direct answer to symptom 5 — it turns "never
  verified" into two numbers.
- *Summariser:* claim-extraction eval — judge lists atomic claims in the transcript,
  checks each against the summary (coverage) and each summary claim against the
  transcript (faithfulness/hallucination).
- *Screens:* a graded verdict set (clearly-allow explicit content, borderline-age,
  real-person, recontextualizing text, injection attempts inside the content) with
  expected verdicts; measures both axes' error rates so a char-screen repin is a
  measured decision. Include the task-live injection probes (exists) as cases.
- *Chat turn:* dry-run compose (`CHAR_PROMPT_INSPECTOR`) golden snapshots across
  scenario matrix (lorebooks, persona positions, scene present/absent, imported
  card, tiny window) asserting structure; plus a small live set scoring continuity
  (the counting-lesson probe — `probe:presence` already has the shape) and
  quote/asterisk format adherence per catalog model.
- *Studio:* replay real turn variables; judge chips on groundedness ("references
  what was just made") — before/after ST1 gives the measured win.

**Layer 3 — images (paid, ~$0.005/image → a full matrix is <$10).** Extend
`image-director.mjs` into `npm run eval:images`: fixed seed-set × all enabled
checkpoints × a fixture prompt set (male/female/androgynous subjects, hands-visible
poses, group-adjacent phrasing) → grade every render with the already-wired
qwen2.5-vl vision judge: subject gender matches spec, hand/limb anomaly count,
watermark/text present. Run once now (baseline), once after I2/I3 — that's the
mechanical before/after for symptoms 2–3, and thereafter the gate for any checkpoint
or negative-prompt change.

**Layer 4 — production telemetry (continuous).** Already have: outcome rates per
prompt version, failure codes, Langfuse cost/latency. Add: `cached_tokens` ratio
(C1's success metric), a passive quote-style counter on wand outputs, and
`invalid_output`-rate alerting per task (a jump = a prompt/pin regressed in prod).

**Process rule** (make it stick): a change to a template, model pin, task sampling,
or image-catalog prompt field ships with its eval run linked — the /admin/prompts
activate flow already has a test-gate; extend it from "one playground call" to "the
flow's eval set passes at ≥ baseline".

---

## 6. Post-audit changes to these flows (not audit findings)

Landed after 2026-08-28 and folded into §1–§2 above; listed here so the map is
complete and so a reader knows which text is newer than the audit itself.

- **Per-turn reply cap** (2026-09-03, `billing/reply-cap.ts` + the ⋯ chat menu):
  `resolveReplyCap` is the ONE place a reply-length setting becomes `max_tokens`. It
  returns two numbers — `visible` (composer reserve, wallet hold, token readout) and
  `provider` (`visible` widened by the model's reasoning multiplier, after 255 of a
  300-token cap went to DeepSeek's hidden thinking and cut the reply mid-sentence).
  Precedence: per-chat override → user default; `0` = model max under
  `REPLY_TOKENS_CEILING` (16 384). **C4 (2026-09-04) completed it**: the cap alone was
  invisible — the style guard told every chat "1–3 short paragraphs" no matter what the
  user set, so the knob moved a ceiling and nothing else. The guard's length clause now
  derives from the same resolved `visible` number.
- **Image provider migration** (roster live 2026-09-01, code merged 2026-09-03):
  Runpod serverless + a ComfyUI workflow builder, durable render tasks, a delivery
  tail and a per-provider circuit breaker; the Novita rows are kept as **dormant
  failover** (`enabled: false`) and the live roster is two booru `-v2` rows;
  `modelsForTier` falls an empty quality tier back to every enabled model. Prompt
  composition is unchanged — §2.5/§2.6 still apply row-for-row, and §2.6's I3 tier
  example inverted (see the note there).
- **Entity-extraction budgeting hardening** (2026-09-03, beyond M1's prompt rewrite):
  the world-tier output reserve is capped and no longer scales with slice size (it
  tracks entity density), the extractor window fills to 85 % to leave room for the
  provider's own token pre-flight, a failed chunk is HALVED rather than resent, a
  length-truncated response that repeats a roster name is detected as a loop (the
  unique prefix commits instead of being held as truncation), and roster-echo upserts
  carrying no new information are dropped. Fixed a real imported-chat backfill that
  overflowed a 32k window, then deadline-timed-out, then looped.
- **Layer-4 telemetry** (2026-09-03): the `invalid_output` rate per active prompt
  version now renders on /admin/prompts beside acceptance — §5's "a jump means the
  prompt or pin regressed in prod".
