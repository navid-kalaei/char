# needs_key.hurl — NEEDS-KEY external provider endpoints
# These require API keys/external services. For most routes we only assert NOT 404 (route is mounted).
# For the completion backends (text-completions, chat-completions) we additionally validate the
# RESPONSE DATA on the key-free code paths: exact status codes, the JSON { error: true } envelope on
# validation/no-key failures, and the deterministic happy paths that need no API key (/bias, /process).
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/needs_key.hurl

# ============ backends/text-completions ============
# These proxy a local/self-hosted server (api_server). All three dereference request.body.api_server
# without a null-guard (input-validation gap — same class of bug as the kobold note below), but they
# surface it differently: /status lets the throw bubble to the error handler → 500 (bare text); /generate
# catches it and returns 200 with a JSON error envelope { error: true, ... }; /props guards api_server
# up front and cleanly rejects with 400.

# /status — empty body dereferences undefined api_server, throw bubbles up → 500
POST {{base}}/api/backends/text-completions/status
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 500

# /generate — empty body: error is caught and returned as a 200 JSON error envelope
POST {{base}}/api/backends/text-completions/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.error" == true

# /props — missing api_server is cleanly rejected → 400
POST {{base}}/api/backends/text-completions/props
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# /props — blank api_server is still rejected → 400
POST {{base}}/api/backends/text-completions/props
x-csrf-token: {{csrf}}
Content-Type: application/json
{"api_server": ""}
HTTP 400

# ============ backends/chat-completions ============
# These reply with a JSON error envelope { error: true } on validation/no-key failures, so we assert
# both the status code AND the response shape. /bias and /process also have deterministic, key-free
# happy paths whose response data we validate directly.

# /status — empty body: no chat_completion_source → 400 { error: true }
POST {{base}}/api/backends/chat-completions/status
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.error" == true

# /status — known source but no API key on file → 400 { error: true }
POST {{base}}/api/backends/chat-completions/status
x-csrf-token: {{csrf}}
Content-Type: application/json
{"chat_completion_source": "openai"}
HTTP 400
[Asserts]
jsonpath "$.error" == true

# /generate — empty body: unsupported (missing) source → 400 { error: true }
POST {{base}}/api/backends/chat-completions/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.error" == true

# /generate — unknown source is rejected → 400 { error: true }
POST {{base}}/api/backends/chat-completions/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{"chat_completion_source": "not_a_real_source", "messages": [{"role": "user", "content": "hi"}]}
HTTP 400
[Asserts]
jsonpath "$.error" == true

# /generate — valid source but no API key on file → 400 { error: true }
POST {{base}}/api/backends/chat-completions/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{"chat_completion_source": "openai", "model": "gpt-4o-mini", "messages": [{"role": "user", "content": "hi"}], "max_tokens": 5}
HTTP 400
[Asserts]
jsonpath "$.error" == true

# /bias — invalid body (not an array) → 400
POST {{base}}/api/backends/chat-completions/bias
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# /bias — empty array is valid: returns an empty logit-bias map, no key needed → 200 {}
POST {{base}}/api/backends/chat-completions/bias?model=gpt-4o
x-csrf-token: {{csrf}}
Content-Type: application/json
[]
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$" exists

# /process — missing messages array → 400 with a descriptive error string
POST {{base}}/api/backends/chat-completions/process
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400
[Asserts]
jsonpath "$.error" == "Invalid messages format"

# /process — messages present but unknown processing type → 400
POST {{base}}/api/backends/chat-completions/process
x-csrf-token: {{csrf}}
Content-Type: application/json
{"messages": [{"role": "user", "content": "hi"}]}
HTTP 400
[Asserts]
jsonpath "$.error" == "Unknown processing type"

# /process — valid messages + type: deterministic transform, no key needed → 200 { messages: [...] }
POST {{base}}/api/backends/chat-completions/process
x-csrf-token: {{csrf}}
Content-Type: application/json
{"messages": [{"role": "user", "content": "hi"}], "type": "merge"}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.messages" isCollection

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
