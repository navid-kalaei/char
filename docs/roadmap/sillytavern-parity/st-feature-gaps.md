# SillyTavern Feature Gaps

Features SillyTavern has that char currently doesn't, grouped by area.
Snapshot as of 2026-06-04 — see the closing section for what char already covers.

## Core chat

- **Group chats** — multi-character rooms, reply-order strategies, talkativeness-based auto-replies, mute/peek. (char stores `talkativeness` but nothing uses it)
- **Chat branching & checkpoints** — fork a conversation from any message, named checkpoints, timeline navigation
- **Continue** — extend the last AI message in place (char only has regenerate + swipe)
- **Impersonate** — have the model write a message *as the user*
- **Hide/exclude message from prompt** — per-message "ghost" toggle that keeps it visible but out of context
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
- **Accurate tokenizers** — real per-model tokenizers + token counter UI + logprobs/token-probability viewer (char uses rough estimation in `tokens.ts`)
- **Reasoning block handling** — parse/collapse `<think>` blocks from reasoning models (DeepSeek R1, etc.)

## Characters & world info

- **Character editing & export** — edit existing card fields after creation; export as PNG/JSON (char has create/import/archive only)
- **Character duplication**
- **Embedded character-book extraction** — importing a card's built-in lorebook into the WI system (char honors the `world` link but doesn't materialize embedded books)
- **Lorebook import/export** — ST world-info JSON files
- **WI advanced mechanics** — recursive scanning, inclusion groups + group weights, sticky/cooldown/delay timed effects, vectorized entries, per-entry character filters, min-activations, automation IDs (char has keys/logic/probability/position/budget but not these)

## Extensions ecosystem (entirely absent)

- **Image generation** — Stable Diffusion/ComfyUI/DALL-E from chat ("send me a selfie")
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

The biggest *functional* gaps are: **group chats, branching/continue/impersonate, text-completion backends + instruct templates, prompt manager, advanced samplers, and the extensions ecosystem** (image gen, TTS, regex, quick replies).
