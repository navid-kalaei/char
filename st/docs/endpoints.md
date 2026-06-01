# SillyTavern HTTP Endpoints

This document lists every HTTP endpoint defined under `src/endpoints/` and mounted in `src/server-startup.js` / `src/server-main.js`. Endpoints are grouped by their mount prefix. Source file paths are relative to `src/endpoints/`.

**Total: 267 routes across 46 files.** All routes are `POST` unless noted.

---

## `/api/users` — public auth & account lookup (users-public.js)

| Method | Path | Description |
| --- | --- | --- |
| GET  | `/api/users/me`              | Return the current authenticated user's profile. |
| POST | `/api/users/login`           | Authenticate a user with handle + password and start a session. |
| POST | `/api/users/logout`          | End the current user's session. |
| POST | `/api/users/list`            | List the (public) users visible on the login screen. |
| POST | `/api/users/recover-step1`   | Start password recovery — send a recovery code for the given handle. |
| POST | `/api/users/recover-step2`   | Complete password recovery using handle + recovery code. |

## `/api/users` — self-service (users-private.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/users/get`             | Get the current user's full account record. |
| POST | `/api/users/change-avatar`   | Change the current user's avatar image. |
| POST | `/api/users/change-name`     | Change the current user's display name. |
| POST | `/api/users/change-password` | Change the current user's password. |
| POST | `/api/users/reset-settings`  | Reset user settings to defaults (requires password confirmation). |
| POST | `/api/users/reset-step1`     | Begin local settings reset flow. |
| POST | `/api/users/reset-step2`     | Confirm local settings reset flow. |

## `/api/users` — admin (users-admin.js, admin only)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/users/create`   | Create a new user account. |
| POST | `/api/users/delete`   | Delete a user account. |
| POST | `/api/users/enable`   | Enable a disabled user account. |
| POST | `/api/users/disable`  | Disable a user account (login blocked). |
| POST | `/api/users/promote`  | Promote a user to admin. |
| POST | `/api/users/demote`   | Demote an admin to a regular user. |
| POST | `/api/users/backup`   | Trigger a user-data backup archive. |
| POST | `/api/users/slugify`  | Convert arbitrary text into a URL-safe handle slug. |

---

## `/api/characters` — character cards (characters.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/characters/all`               | List all characters for the current user. |
| POST | `/api/characters/get`               | Return the full data of a single character by avatar URL. |
| POST | `/api/characters/create`            | Create a new character card from JSON + optional avatar. |
| POST | `/api/characters/edit`              | Overwrite a character card's full data. |
| POST | `/api/characters/edit-avatar`       | Replace just the avatar image of an existing character. |
| POST | `/api/characters/edit-attribute`    | Update a single field on a character card. |
| POST | `/api/characters/merge-attributes`  | Bulk-update one or many character cards with a partial diff. |
| POST | `/api/characters/rename`            | Rename a character (and its associated chat folder). |
| POST | `/api/characters/duplicate`         | Duplicate an existing character card. |
| POST | `/api/characters/delete`            | Delete a character card (and optionally its chats). |
| POST | `/api/characters/import`            | Import a character from an uploaded file (png/json/yaml/charx/byaf). |
| POST | `/api/characters/export`            | Export a character card in the requested format. |
| POST | `/api/characters/chats`             | List all chat files belonging to a given character. |

---

## `/api/chats` — chat history (chats.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/chats/save`            | Save (overwrite) a single-character chat file. |
| POST | `/api/chats/get`             | Read a single-character chat file. |
| POST | `/api/chats/rename`          | Rename a single-character chat file. |
| POST | `/api/chats/delete`          | Delete a single-character chat file. |
| POST | `/api/chats/import`          | Import a chat file (jsonl, plain text, etc.) for a character. |
| POST | `/api/chats/export`          | Export a single-character chat to the requested format. |
| POST | `/api/chats/search`          | Full-text search across all chats (optionally scoped to a character/group). |
| POST | `/api/chats/recent`          | List recent chats across characters and groups for the welcome screen. |
| POST | `/api/chats/group/save`      | Save a group chat. |
| POST | `/api/chats/group/get`       | Read a group chat. |
| POST | `/api/chats/group/info`      | Get metadata about a group chat. |
| POST | `/api/chats/group/delete`    | Delete a group chat. |
| POST | `/api/chats/group/import`    | Import a group chat file. |

---

## `/api/groups` — character groups (groups.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/groups/all`     | List all character groups for the current user. |
| POST | `/api/groups/create`  | Create a new character group. |
| POST | `/api/groups/edit`    | Update a group's metadata or member list. |
| POST | `/api/groups/delete`  | Delete a group (and optionally its chats). |

---

## `/api/worldinfo` — lorebook / world info (worldinfo.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/worldinfo/list`    | List world-info / lorebook files. |
| POST | `/api/worldinfo/get`     | Read a single world-info file. |
| POST | `/api/worldinfo/edit`    | Save (overwrite) a world-info file. |
| POST | `/api/worldinfo/delete`  | Delete a world-info file. |
| POST | `/api/worldinfo/import`  | Import a world-info file from upload. |

---

## `/api/presets` — generation presets (presets.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/presets/save`     | Save a named generation preset. |
| POST | `/api/presets/delete`   | Delete a named generation preset. |
| POST | `/api/presets/restore`  | Restore a built-in preset to its default values. |

## `/api/themes` (themes.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/themes/save`    | Save a UI theme. |
| POST | `/api/themes/delete`  | Delete a UI theme. |

## `/api/quick-replies` (quick-replies.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/quick-replies/save`    | Save a quick-reply preset. |
| POST | `/api/quick-replies/delete`  | Delete a quick-reply preset. |

## `/api/moving-ui` (moving-ui.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/moving-ui/save`  | Persist the user's draggable-UI layout. |

## `/api/settings` — user settings & snapshots (settings.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/settings/get`               | Return the user's `settings.json`. |
| POST | `/api/settings/save`              | Overwrite the user's `settings.json` (and trigger auto-save). |
| POST | `/api/settings/get-snapshots`     | List available settings snapshots for the current user. |
| POST | `/api/settings/make-snapshot`     | Create a new settings snapshot backup. |
| POST | `/api/settings/load-snapshot`     | Read the contents of a settings snapshot file. |
| POST | `/api/settings/restore-snapshot`  | Restore the user's settings from a given snapshot. |

---

## `/api/secrets` — API keys & secret storage (secrets.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/secrets/write`     | Write/overwrite a named secret value. |
| POST | `/api/secrets/read`      | Read which secret keys are present (state map). |
| POST | `/api/secrets/view`      | Reveal all secret values (requires `allowKeysExposure`). |
| POST | `/api/secrets/find`      | Reveal a single secret value by key (requires exposure flag). |
| POST | `/api/secrets/rename`    | Rename a stored secret entry. |
| POST | `/api/secrets/rotate`    | Rotate to a different stored value for a multi-valued secret. |
| POST | `/api/secrets/delete`    | Delete a stored secret. |
| POST | `/api/secrets/settings`  | Return secret-related server settings (`allowKeysExposure`). |

---

## `/api/backends/text-completions` — text-gen backends (backends/text-completions.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/backends/text-completions/status`    | Probe a text-completion backend (model list, health). |
| POST | `/api/backends/text-completions/generate`  | Run a text completion against the configured backend. |
| POST | `/api/backends/text-completions/props`     | Fetch backend properties (template, context length, etc.). |

## `/api/backends/chat-completions` — chat-completion backends (backends/chat-completions.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/backends/chat-completions/status`    | Probe a chat-completion provider (model list, health). |
| POST | `/api/backends/chat-completions/generate`  | Proxy a chat completion request to the selected provider. |
| POST | `/api/backends/chat-completions/bias`      | Build a logit-bias map from text fragments for the active model. |
| POST | `/api/backends/chat-completions/process`   | Pre-process / format a prompt according to a chosen processing type. |

## `/api/backends/kobold` — KoboldAI / KoboldCpp (backends/kobold.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/backends/kobold/status`            | Probe a Kobold endpoint. |
| POST | `/api/backends/kobold/generate`          | Generate text via Kobold. |
| POST | `/api/backends/kobold/embed`             | Get embeddings from KoboldCpp. |
| POST | `/api/backends/kobold/transcribe-audio`  | Use KoboldCpp's Whisper endpoint to transcribe audio. |

---

## `/api/openai` — OpenAI-compatible utility routes (openai.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/openai/caption-image`                   | Caption an image with OpenAI (or compatible vision API). |
| POST | `/api/openai/generate-image`                  | Generate an image via OpenAI image API. |
| POST | `/api/openai/generate-video`                  | Generate a video via OpenAI video API. |
| POST | `/api/openai/generate-voice`                  | Synthesize speech via OpenAI TTS. |
| POST | `/api/openai/transcribe-audio`                | Transcribe audio via OpenAI Whisper. |
| POST | `/api/openai/groq/transcribe-audio`           | Transcribe audio via Groq's Whisper-compatible API. |
| POST | `/api/openai/mistral/transcribe-audio`        | Transcribe audio via Mistral's Whisper-compatible API. |
| POST | `/api/openai/zai/transcribe-audio`            | Transcribe audio via Z.AI's Whisper-compatible API. |
| POST | `/api/openai/chutes/transcribe-audio`         | Transcribe audio via Chutes.ai. |
| POST | `/api/openai/chutes/generate-voice`           | Synthesize speech via Chutes.ai TTS. |
| POST | `/api/openai/chutes/models/embedding`         | List embedding models available on Chutes.ai. |
| POST | `/api/openai/electronhub/models`              | List models available on ElectronHub. |
| POST | `/api/openai/electronhub/generate-voice`      | Synthesize speech via ElectronHub TTS. |
| POST | `/api/openai/nanogpt/models/embedding`        | List embedding models available on NanoGPT. |
| POST | `/api/openai/siliconflow/models/embedding`    | List embedding models available on SiliconFlow. |
| POST | `/api/openai/workers-ai/models/embedding`     | List embedding models available on Cloudflare Workers AI. |

## `/api/anthropic` (anthropic.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/anthropic/caption-image`  | Caption an image with the Anthropic Claude vision API. |

## `/api/google` — Google Gemini / Cloud (google.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/google/caption-image`         | Caption an image via Gemini multimodal. |
| POST | `/api/google/generate-image`        | Generate an image via Gemini / Imagen. |
| POST | `/api/google/generate-video`        | Generate a video via the Google video API. |
| POST | `/api/google/generate-voice`        | Synthesize speech via Google Cloud TTS. |
| POST | `/api/google/generate-native-tts`   | Synthesize speech via Gemini's native TTS models. |
| POST | `/api/google/list-voices`           | List voices available on Google Cloud TTS. |
| POST | `/api/google/list-native-voices`    | List voices for Gemini native TTS. |

## `/api/novelai` (novelai.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/novelai/status`           | Check NovelAI account / subscription status. |
| POST | `/api/novelai/generate`         | Generate text via NovelAI. |
| POST | `/api/novelai/generate-image`   | Generate an image via NovelAI. |
| POST | `/api/novelai/generate-voice`   | Synthesize speech via NovelAI TTS. |

## `/api/openrouter` (openrouter.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/openrouter/credits`             | Return remaining OpenRouter credits for the configured key. |
| POST | `/api/openrouter/models/embedding`    | List embedding models available on OpenRouter. |
| POST | `/api/openrouter/models/image`        | List image-generation models available on OpenRouter. |
| POST | `/api/openrouter/models/multimodal`   | List multimodal/vision models available on OpenRouter. |
| POST | `/api/openrouter/models/providers`    | List provider routing options on OpenRouter. |
| POST | `/api/openrouter/image/generate`      | Generate an image via OpenRouter's image route. |

## `/api/nanogpt` (nanogpt.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/nanogpt/credits`            | Return remaining NanoGPT credits for the configured key. |
| POST | `/api/nanogpt/models/providers`   | List provider routing options on NanoGPT. |

## `/api/azure` (azure.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/azure/list`      | List voices available on Azure Cognitive Services TTS. |
| POST | `/api/azure/generate`  | Synthesize speech via Azure TTS. |

## `/api/volcengine` (volcengine.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/volcengine/generate-voice`  | Synthesize speech via Volcengine TTS. |

## `/api/minimax` (minimax.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/minimax/generate-voice`  | Synthesize speech via MiniMax TTS. |

## `/api/horde` — AI Horde (horde.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/horde/status`           | Heartbeat / status check against AI Horde. |
| POST | `/api/horde/user-info`        | Fetch info about the configured Horde user / kudos. |
| POST | `/api/horde/text-workers`     | List active text workers on Horde. |
| POST | `/api/horde/text-models`     | List active text models on Horde. |
| POST | `/api/horde/sd-models`        | List Stable Diffusion models on Horde. |
| POST | `/api/horde/sd-samplers`      | List Stable Diffusion samplers on Horde. |
| POST | `/api/horde/generate-text`    | Submit a text-generation task to Horde. |
| POST | `/api/horde/generate-image`   | Submit an image-generation task to Horde. |
| POST | `/api/horde/caption-image`    | Submit an image-captioning task to Horde. |
| POST | `/api/horde/task-status`      | Poll the status of a submitted Horde task. |
| POST | `/api/horde/cancel-task`      | Cancel an in-flight Horde task. |

---

## `/api/tokenizers` — encode/decode/count (tokenizers.js)

Local tokenizer pairs (`/encode` returns ids, `/decode` returns text). Each section below applies to both `/encode` and `/decode`.

| Path family | Description |
| --- | --- |
| `/api/tokenizers/claude/{encode,decode}`        | Anthropic Claude tokenizer. |
| `/api/tokenizers/command-a/{encode,decode}`     | Cohere Command-A tokenizer. |
| `/api/tokenizers/command-r/{encode,decode}`     | Cohere Command-R tokenizer. |
| `/api/tokenizers/deepseek/{encode,decode}`      | DeepSeek tokenizer. |
| `/api/tokenizers/gemma/{encode,decode}`         | Google Gemma tokenizer. |
| `/api/tokenizers/gpt2/{encode,decode}`          | GPT-2 / legacy OpenAI tokenizer. |
| `/api/tokenizers/jamba/{encode,decode}`         | AI21 Jamba tokenizer. |
| `/api/tokenizers/llama/{encode,decode}`         | LLaMA 1/2 tokenizer. |
| `/api/tokenizers/llama3/{encode,decode}`        | LLaMA 3 tokenizer. |
| `/api/tokenizers/mistral/{encode,decode}`       | Mistral tokenizer. |
| `/api/tokenizers/nemo/{encode,decode}`          | Mistral NeMo tokenizer. |
| `/api/tokenizers/nerdstash/{encode,decode}`     | NovelAI Nerdstash v1 tokenizer. |
| `/api/tokenizers/nerdstash_v2/{encode,decode}`  | NovelAI Nerdstash v2 tokenizer. |
| `/api/tokenizers/openai/{encode,decode}`        | OpenAI tiktoken (cl100k/o200k). |
| `/api/tokenizers/qwen2/{encode,decode}`         | Qwen2 tokenizer. |
| `/api/tokenizers/yi/{encode,decode}`            | 01.AI Yi tokenizer. |

Counting / remote endpoints:

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/tokenizers/openai/count`                          | Count tokens for an OpenAI chat-completion payload (model-aware). |
| POST | `/api/tokenizers/remote/kobold/count`                   | Count tokens by asking a remote Kobold backend. |
| POST | `/api/tokenizers/remote/textgenerationwebui/encode`     | Encode tokens via a remote text-generation-webui instance. |

---

## `/api/images` — user image library (images.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/images/upload`           | Upload an image into the user's image library. |
| POST | `/api/images/delete`           | Delete an image from the user's library. |
| POST | `/api/images/folders`          | List folders inside the image library. |
| POST | `/api/images/list/:folder?`    | List images in the given (optional) folder. |

## `/api/sprites` — character expression sprites (sprites.js)

| Method | Path | Description |
| --- | --- | --- |
| GET  | `/api/sprites/get`         | List sprite files for a character. |
| POST | `/api/sprites/upload`      | Upload a single sprite image. |
| POST | `/api/sprites/upload-zip`  | Upload a zip of sprites and unpack them. |
| POST | `/api/sprites/delete`      | Delete a sprite file. |

## `/api/backgrounds` (backgrounds.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/backgrounds/all`     | List background images. |
| POST | `/api/backgrounds/folders` | List background folders. |
| POST | `/api/backgrounds/upload`  | Upload a background image. |
| POST | `/api/backgrounds/rename`  | Rename a background image. |
| POST | `/api/backgrounds/delete`  | Delete a background image. |

## `/api/avatars` — user avatars / personas (avatars.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/avatars/get`     | List available user-persona avatars. |
| POST | `/api/avatars/upload`  | Upload a new user-persona avatar. |
| POST | `/api/avatars/delete`  | Delete a user-persona avatar. |

## `/api/assets` — downloadable extension assets (assets.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/assets/get`        | List installed assets grouped by category. |
| POST | `/api/assets/download`   | Download an asset URL into the user's assets folder. |
| POST | `/api/assets/delete`     | Delete a downloaded asset. |
| POST | `/api/assets/character`  | Persist a per-character asset (uploaded with `?name=...`). |

## `/api/files` — generic file uploads (files.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/files/upload`             | Upload a file to the user's files directory. |
| POST | `/api/files/delete`             | Delete a previously uploaded file. |
| POST | `/api/files/verify`             | Verify which of the given file URLs still exist on disk. |
| POST | `/api/files/sanitize-filename`  | Sanitize a filename string and return the safe version. |

## `/api/sd` — Stable Diffusion (stable-diffusion.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/sd/ping`                | Ping an Automatic1111 / SD.Next endpoint to verify it's reachable. |
| POST | `/api/sd/models`              | List available SD models on the remote endpoint. |
| POST | `/api/sd/get-model`           | Get the currently-loaded SD model. |
| POST | `/api/sd/set-model`           | Switch the remote SD endpoint to a given model. |
| POST | `/api/sd/samplers`            | List samplers offered by the SD endpoint. |
| POST | `/api/sd/schedulers`          | List schedulers offered by the SD endpoint. |
| POST | `/api/sd/upscalers`           | List upscalers offered by the SD endpoint. |
| POST | `/api/sd/sd-next/upscalers`   | List SD.Next-specific upscalers. |
| POST | `/api/sd/vaes`                | List VAEs offered by the SD endpoint. |
| POST | `/api/sd/generate`            | Run a txt2img / img2img generation. |

## `/api/image-metadata` — image gallery metadata (image-metadata.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/image-metadata`                       | Read/write metadata for one image. |
| POST | `/api/image-metadata/all`                   | Read metadata for the entire library. |
| POST | `/api/image-metadata/cleanup`               | Remove metadata entries whose underlying files are gone. |
| POST | `/api/image-metadata/folders/get`           | List metadata-defined image folders. |
| POST | `/api/image-metadata/folders/create`        | Create a new metadata folder. |
| POST | `/api/image-metadata/folders/update`        | Update a metadata folder (name, etc.). |
| POST | `/api/image-metadata/folders/delete`        | Delete a metadata folder. |
| POST | `/api/image-metadata/folders/assign`        | Assign image paths to a folder. |
| POST | `/api/image-metadata/folders/unassign`      | Remove image paths from a folder. |
| POST | `/api/image-metadata/folders/set-thumbnails`| Batch-set the thumbnail file for one or more folders. |

---

## `/api/speech` — local Transformers.js ASR/TTS (speech.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/speech/recognize`   | Local automatic-speech-recognition via Transformers.js. |
| POST | `/api/speech/synthesize`  | Local text-to-speech via Transformers.js. |

## `/api/translate` (translate.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/translate/google`   | Translate text via Google Translate. |
| POST | `/api/translate/bing`     | Translate text via Bing Translator. |
| POST | `/api/translate/deepl`    | Translate text via DeepL (key required). |
| POST | `/api/translate/deeplx`   | Translate text via a self-hosted DeepLX endpoint. |
| POST | `/api/translate/libre`    | Translate text via LibreTranslate. |
| POST | `/api/translate/lingva`   | Translate text via Lingva Translate. |
| POST | `/api/translate/yandex`   | Translate text via Yandex. |
| POST | `/api/translate/onering`  | Translate text via the One-Ring multi-translator backend. |

## `/api/extra/classify` (classify.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/extra/classify`         | Classify text into an emotion / sentiment label. |
| POST | `/api/extra/classify/labels`  | Return the label set used by the classifier. |

## `/api/extra/caption` (caption.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/extra/caption`  | Caption an image using the local captioning pipeline. |

---

## `/api/search` — web/search providers (search.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/search/serpapi`      | Web search via SerpApi. |
| POST | `/api/search/serper`       | Web search via Serper.dev. |
| POST | `/api/search/searxng`      | Web search via a user-specified SearXNG instance. |
| POST | `/api/search/tavily`       | Web search via Tavily. |
| POST | `/api/search/zai`          | Web search via Z.AI. |
| POST | `/api/search/koboldcpp`    | Web search via KoboldCpp's built-in search. |
| POST | `/api/search/visit`        | Fetch and return the contents of a given URL. |
| POST | `/api/search/transcript`   | Fetch the transcript of a YouTube video by id. |

---

## `/api/vector` — embeddings & vector stores (vectors.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/vector/insert`      | Insert (or replace) items in a collection. |
| POST | `/api/vector/query`       | Query a single collection by similarity. |
| POST | `/api/vector/query-multi` | Query multiple collections in one call. |
| POST | `/api/vector/list`        | List items in a collection. |
| POST | `/api/vector/delete`      | Delete specific items (by hash) from a collection. |
| POST | `/api/vector/purge`       | Drop a single collection. |
| POST | `/api/vector/purge-all`   | Drop every collection across all vector sources. |

---

## `/api/extensions` — extension management (extensions.js)

| Method | Path | Description |
| --- | --- | --- |
| GET  | `/api/extensions/discover`  | Discover installed extensions (user + global). |
| POST | `/api/extensions/install`   | Install an extension from a git URL. |
| POST | `/api/extensions/update`    | Pull updates for an installed extension. |
| POST | `/api/extensions/version`   | Get the current commit / version info for an extension. |
| POST | `/api/extensions/branches`  | List git branches available for an extension repo. |
| POST | `/api/extensions/switch`    | Switch the checked-out branch of an extension. |
| POST | `/api/extensions/move`      | Move an extension between user and global scope. |
| POST | `/api/extensions/delete`    | Delete an installed extension. |

## `/api/content` — content import (content-manager.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/content/importURL`   | Import a character/lorebook by URL (e.g. Chub, JanitorAI). |
| POST | `/api/content/importUUID`  | Import a character/lorebook by UUID. |

## `/api/stats` — usage stats (stats.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/stats/get`        | Read the user's character stats object. |
| POST | `/api/stats/update`     | Overwrite the user's character stats object. |
| POST | `/api/stats/recreate`   | Rebuild stats from scratch by re-scanning chats. |

## `/api/backups` — chat backups (backups.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/backups/chat/get`       | List available chat backup files for the current user. |
| POST | `/api/backups/chat/download`  | Download a chat backup file. |
| POST | `/api/backups/chat/delete`    | Delete a chat backup file. |

## `/api/data-maid` — orphaned-data cleanup (data-maid.js)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/data-maid/report`    | Scan the user's data and return a report of cleanup candidates + token. |
| GET  | `/api/data-maid/view`      | Stream a single item referenced by a `(token, hash)` pair from a report. |
| POST | `/api/data-maid/delete`    | Delete items selected from a report. |
| POST | `/api/data-maid/finalize`  | Finalize / invalidate a report token after cleanup. |
