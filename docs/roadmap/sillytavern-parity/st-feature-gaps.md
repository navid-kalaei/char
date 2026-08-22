# SillyTavern Feature Gaps

> A **feature-gap wishlist** vs SillyTavern's behavior — features ST has that char could add,
> grouped by area. Not dependency work: SillyTavern is **no longer vendored** in this repo
> (the `st/` tree was removed). Since the 2026-06-04 snapshot, several of these have shipped
> and are marked inline (**DONE**); the companion [st-parity-plan.md](./st-parity-plan.md) is
> the ranked build plan for the rest.

Snapshot as of 2026-06-04 (shipped items annotated since) — see the closing section for what
char already covers.

## Core chat

- **Group chats** — multi-character rooms, reply-order strategies, talkativeness-based auto-replies, mute/peek. (char stores `talkativeness` but nothing uses it)
- **Chat branching & checkpoints** — fork a conversation from any message, named checkpoints, timeline navigation
- ~~**Continue**~~ — **DONE**: extend the last AI message in place (FINAL_MARKER carries the joined whole; cleanup won't re-trim the seam)
- **Impersonate** — have the model write a message *as the user* (still open)
- ~~**Hide/exclude message from prompt**~~ — **DONE**: per-message "hidden" toggle that keeps it visible but out of compose/summary/vector context
- ~~**Chat import/export**~~ — **DONE**: import loose ST `.jsonl` chats (review screen, character matching, group chats skipped) and download any chat as ST-compatible JSONL (round-trip verified against a real ST container). See `docs/architecture/chat-import-export.md`. (TXT export still out — lossy and not re-importable.)
- **Multimodal messages** — attach/inline images in chat, image captioning
- **Data Bank / chat-with-files** — attach documents and RAG over them (char's vector memory only covers chat history)
- **STscript + slash commands** — `/sys`, `/send`, `/gen`, scripting automation

## Generation & prompting

- **Text-completion backends** — KoboldCpp, text-generation-webui, TabbyAPI (native), NovelAI, AI Horde, Aphrodite, Mancer, llama.cpp server. char is chat-completion-only
- **Instruct templates & context templates** — per-model formatting (ChatML, Llama-3, Mistral, etc.) with story strings; needed for text-completion parity
- **Prompt Manager** — reorder/toggle/insert custom prompt blocks per connection (char's prompt order is hardcoded in `prompt-composer.ts`)
- **Advanced samplers** — top_k, min_p, top_a, typical_p, TFS, repetition penalty/range/slope, mirostat, dynamic temperature, smoothing, DRY, XTC, seed, logit bias, banned tokens. char exposes only temperature/top_p/max_tokens/frequency/presence
- **Sampler presets** — save/load/import/export named generation presets
- **CFG (classifier-free guidance)** — negative prompts at chat/character/global scope
- ~~**Accurate tokenizers**~~ **DONE** (audit 2026-08-22) — real per-model tokenizers (`src/lib/prompts/tokenizer.ts`: tiktoken/llama3/llama/mistral) + token counter UI (`token-count.tsx`, `/api/tokens`). Still open: logprobs/token-probability viewer
- **Reasoning block handling** — parse/collapse `<think>` blocks from reasoning models (DeepSeek R1, etc.)

## Characters & world info

- ~~**Character editing**~~ — **DONE**: edit existing card fields after creation, with automatic revision history and clone-to-edit for public cards (see [`../../features/character-editing.md`](../../features/character-editing.md)). (JSON export shipped via chat/character export; **PNG v3-card export for owners** is the one remaining piece — tracked in the roadmap "Smaller independent wins.")
- ~~**Character duplication**~~ — **DONE**: "make a copy to edit" forks a private lineage.
- ~~**Embedded character-book extraction**~~ **DONE** (audit 2026-08-22) — `importCharacterBook` (`src/lib/lorebooks/lorebooks.ts`) materializes embedded books on card import
- **Lorebook import/export** — ST world-info JSON files
- **WI advanced mechanics** — recursive scanning, inclusion groups + group weights, sticky/cooldown/delay timed effects, vectorized entries, per-entry character filters, min-activations, automation IDs (char has keys/logic/probability/position/budget but not these)

## Extensions ecosystem (entirely absent)

- ~~**Image generation**~~ **DONE** (audit 2026-08-22) — shipped as the metered `/studio` + `src/lib/images/` pipeline (Novita, priced catalog, `image_screen` moderation)
- **TTS / speech recognition** — ElevenLabs, OpenAI TTS, browser STT
- **Character expressions/sprites** — emotion-classified sprite display, Live2D/VRM
- **Translation** — auto-translate messages both directions
- **Regex scripts** — user-defined find/replace pipelines on input/output/display
- **Quick Replies** — custom buttons that send prompts/run scripts
- **Timelines, Objective, Randomizer**, and the third-party extension installer generally

## UI & misc

- **Themes & layout customization** — color themes, custom CSS, movable panels, backgrounds, visual-novel mode
- **Tag folders** — tags-as-folders organization in the character list (char has flat tags)
- **Per-message utilities** — copy, translate, narrate (TTS), prompt-token breakdown (ST's "prompt itemization" inspector in the UI; char's inspector is an env-gated dev tool)
- **Multi-language UI** (i18n)
- **Backgrounds gallery** per chat

## What char already covers (partial substitutes)

Summarization, vector memory, swipes, author's note (incl. per-chat override), depth prompts, personas with character/chat locks, secondary-key WI logic, reply cleanup, and 20+ chat-completion providers.

The biggest *remaining functional* gaps are: **group chats, branching/impersonate, text-completion backends + instruct templates, prompt manager, advanced samplers, and the extensions ecosystem** (image gen, TTS, regex, quick replies). (Continue, response swipes, hide-from-prompt, and character editing/duplication have since shipped — see the inline **DONE** marks.)
