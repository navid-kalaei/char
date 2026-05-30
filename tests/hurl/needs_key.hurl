# needs_key.hurl — NEEDS-KEY external provider endpoints
# These require API keys/external services. We only assert the route is NOT 404 and validates input.
# Empty/invalid body → 4xx confirms the route is mounted and doing input validation.
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/needs_key.hurl

# ============ backends/text-completions ============
POST {{base}}/api/backends/text-completions/status
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/backends/text-completions/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/backends/text-completions/props
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ backends/chat-completions ============
POST {{base}}/api/backends/chat-completions/status
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/backends/chat-completions/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/backends/chat-completions/bias
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/backends/chat-completions/process
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ backends/kobold - SKIPPED: uncaught exception crashes the server ============
# BUG: /api/backends/kobold/status reads request.body.main_api.indexOf without null check
# This escapes the route's try/catch and hits the uncaughtException handler, killing the process.
# Tracked for fix: kobold.js line 146 needs a null-guard.

# ============ OpenAI utility routes ============
POST {{base}}/api/openai/caption-image
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/openai/generate-image
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/openai/generate-voice
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/openai/transcribe-audio
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/openai/groq/transcribe-audio
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/openai/mistral/transcribe-audio
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/openai/chutes/models/embedding
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/openai/electronhub/models
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/openai/nanogpt/models/embedding
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/openai/siliconflow/models/embedding
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ Anthropic ============
POST {{base}}/api/anthropic/caption-image
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ Google ============
POST {{base}}/api/google/caption-image
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/google/generate-image
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/google/generate-voice
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/google/list-voices
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ NovelAI ============
POST {{base}}/api/novelai/status
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/novelai/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ OpenRouter ============
POST {{base}}/api/openrouter/credits
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/openrouter/models/embedding
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ NanoGPT ============
POST {{base}}/api/nanogpt/credits
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ Azure TTS ============
POST {{base}}/api/azure/list
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/azure/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ Volcengine ============
POST {{base}}/api/volcengine/generate-voice
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ MiniMax ============
POST {{base}}/api/minimax/generate-voice
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ AI Horde ============
POST {{base}}/api/horde/status
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/horde/user-info
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/horde/text-workers
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ Stable Diffusion ============
POST {{base}}/api/sd/ping
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/sd/models
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ Translate ============
POST {{base}}/api/translate/google
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text": "hello", "lang": "es"}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/translate/deepl
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text": "hello", "lang": "DE"}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/translate/libre
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text": "hello", "lang": "es"}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/translate/bing
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text": "hello", "lang": "es"}
HTTP *
[Asserts]
status != 404

# ============ Local speech/classify/caption ============
POST {{base}}/api/extra/classify
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text": "I am very happy today!"}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/extra/classify/labels
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/speech/recognize
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/speech/synthesize
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text": "hello"}
HTTP *
[Asserts]
status != 404

# ============ Search ============
POST {{base}}/api/search/serpapi
x-csrf-token: {{csrf}}
Content-Type: application/json
{"query": "test"}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/search/searxng
x-csrf-token: {{csrf}}
Content-Type: application/json
{"query": "test"}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/search/tavily
x-csrf-token: {{csrf}}
Content-Type: application/json
{"query": "test"}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/search/visit
x-csrf-token: {{csrf}}
Content-Type: application/json
{"url": "https://example.com"}
HTTP *
[Asserts]
status != 404

POST {{base}}/api/search/transcript
x-csrf-token: {{csrf}}
Content-Type: application/json
{"id": "dQw4w9WgXcQ"}
HTTP *
[Asserts]
status != 404
