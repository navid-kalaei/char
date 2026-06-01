# openrouter_generate.hurl — live end-to-end inference via OpenRouter
# Prerequisites:
#   - The secret key api_key_openrouter must be written before this runs.
#     This file writes it itself as step 1, using the OR_KEY variable.
# Run:
#   OR_KEY=$(grep OPENROUTER_API_KEY st/.env | cut -d= -f2 | tr -d '\r')
#   hurl --test --jobs 1 --cookie /tmp/st_test.cookies \
#        --variable base=http://localhost:9779 \
#        --variable csrf=<token> \
#        --variable or_key=$OR_KEY \
#        tests/hurl/openrouter_generate.hurl

# ============ Step 1: Write the OpenRouter secret ============
POST {{base}}/api/secrets/write
x-csrf-token: {{csrf}}
Content-Type: application/json
{"key": "api_key_openrouter", "value": "{{or_key}}", "label": "OpenRouter (hurl test)"}
HTTP 200
[Asserts]
jsonpath "$.id" isString

# ============ Step 2: Status check — fetches /models from OpenRouter ============
POST {{base}}/api/backends/chat-completions/status
x-csrf-token: {{csrf}}
Content-Type: application/json
{"chat_completion_source": "openrouter"}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.data" isCollection
jsonpath "$.data[0].id" isString

# ============ Step 3: Basic generate — deterministic single-token reply ============
POST {{base}}/api/backends/chat-completions/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{
  "chat_completion_source": "openrouter",
  "model": "openai/gpt-4o-mini",
  "messages": [{"role": "user", "content": "Reply with exactly the word PONG and nothing else."}],
  "max_tokens": 5,
  "temperature": 0,
  "stream": false
}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.id" isString
jsonpath "$.object" == "chat.completion"
jsonpath "$.model" isString
jsonpath "$.choices" isCollection
jsonpath "$.choices[0].message.role" == "assistant"
jsonpath "$.choices[0].message.content" isString
jsonpath "$.choices[0].finish_reason" isString
jsonpath "$.usage.prompt_tokens" isInteger
jsonpath "$.usage.completion_tokens" isInteger
[Captures]
gen_model: jsonpath "$.model"

# ============ Step 4: System + user message — verify multi-turn works ============
POST {{base}}/api/backends/chat-completions/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{
  "chat_completion_source": "openrouter",
  "model": "openai/gpt-4o-mini",
  "messages": [
    {"role": "system", "content": "You are a JSON-only bot. Always respond with valid JSON and nothing else."},
    {"role": "user", "content": "Give me a JSON object with a single key 'status' set to 'ok'."}
  ],
  "max_tokens": 30,
  "temperature": 0,
  "stream": false
}
HTTP 200
[Asserts]
jsonpath "$.choices[0].message.content" isString
jsonpath "$.choices[0].message.role" == "assistant"
jsonpath "$.usage.completion_tokens" isInteger

# ============ Step 5: max_tokens capping — very low budget stops cleanly ============
POST {{base}}/api/backends/chat-completions/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{
  "chat_completion_source": "openrouter",
  "model": "openai/gpt-4o-mini",
  "messages": [{"role": "user", "content": "Count from 1 to 1000."}],
  "max_tokens": 3,
  "temperature": 0,
  "stream": false
}
HTTP 200
[Asserts]
jsonpath "$.choices[0].finish_reason" == "length"
jsonpath "$.usage.completion_tokens" <= 3

# ============ Step 6: Multi-turn conversation (assistant turn included) ============
POST {{base}}/api/backends/chat-completions/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{
  "chat_completion_source": "openrouter",
  "model": "openai/gpt-4o-mini",
  "messages": [
    {"role": "user", "content": "What is 2 + 2?"},
    {"role": "assistant", "content": "4"},
    {"role": "user", "content": "Now add 1 to that. Reply with just the number."}
  ],
  "max_tokens": 5,
  "temperature": 0,
  "stream": false
}
HTTP 200
[Asserts]
jsonpath "$.choices[0].message.role" == "assistant"
jsonpath "$.choices[0].message.content" isString
jsonpath "$.choices[0].finish_reason" isString

# ============ Step 7: Model field is echoed back ============
POST {{base}}/api/backends/chat-completions/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{
  "chat_completion_source": "openrouter",
  "model": "openai/gpt-4o-mini",
  "messages": [{"role": "user", "content": "Say hi."}],
  "max_tokens": 5,
  "temperature": 1,
  "stream": false
}
HTTP 200
[Asserts]
jsonpath "$.model" isString
jsonpath "$.choices" isCollection
jsonpath "$.usage.total_tokens" isInteger

# ============ NEGATIVE: missing chat_completion_source → 400 ============
POST {{base}}/api/backends/chat-completions/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{"model": "openai/gpt-4o-mini", "messages": [{"role": "user", "content": "hi"}], "max_tokens": 5, "stream": false}
HTTP 400

# ============ NEGATIVE: invalid/unsupported chat_completion_source → 400 ============
POST {{base}}/api/backends/chat-completions/generate
x-csrf-token: {{csrf}}
Content-Type: application/json
{"chat_completion_source": "not_a_real_source", "model": "openai/gpt-4o-mini", "messages": [{"role": "user", "content": "hi"}], "max_tokens": 5, "stream": false}
HTTP 400

# ============ Step 8: Cleanup — delete the test secret ============
POST {{base}}/api/secrets/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"key": "api_key_openrouter"}
HTTP 204
