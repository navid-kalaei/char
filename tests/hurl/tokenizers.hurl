# tokenizers.js — encode/decode/count + remote routes
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/tokenizers.hurl
# Posture B: x-csrf-token on every POST. Handlers catch internal errors and return 200
# with fallback payloads, so success here means "route mounted + valid shape".

# ============ Sentencepiece encoders ============
POST {{base}}/api/tokenizers/llama/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox jumps over the lazy dog"}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

POST {{base}}/api/tokenizers/nerdstash/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

POST {{base}}/api/tokenizers/nerdstash_v2/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

POST {{base}}/api/tokenizers/mistral/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

POST {{base}}/api/tokenizers/yi/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

POST {{base}}/api/tokenizers/gemma/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

POST {{base}}/api/tokenizers/jamba/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

# ============ Tiktoken encoder ============
POST {{base}}/api/tokenizers/gpt2/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger
jsonpath "$.chunks" isCollection

# ============ Web tokenizer encoders ============
POST {{base}}/api/tokenizers/claude/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

POST {{base}}/api/tokenizers/llama3/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

POST {{base}}/api/tokenizers/qwen2/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

POST {{base}}/api/tokenizers/command-r/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

POST {{base}}/api/tokenizers/command-a/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

POST {{base}}/api/tokenizers/nemo/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

POST {{base}}/api/tokenizers/deepseek/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

# ============ Sentencepiece decoders ============
POST {{base}}/api/tokenizers/llama/decode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"ids":[1,2,3]}
HTTP 200
[Asserts]
jsonpath "$.text" isString

POST {{base}}/api/tokenizers/mistral/decode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"ids":[1,2,3]}
HTTP 200
[Asserts]
jsonpath "$.text" isString

POST {{base}}/api/tokenizers/gemma/decode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"ids":[1,2,3]}
HTTP 200
[Asserts]
jsonpath "$.text" isString

# ============ Tiktoken decoder ============
POST {{base}}/api/tokenizers/gpt2/decode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"ids":[464,4062,7586]}
HTTP 200
[Asserts]
jsonpath "$.text" isString

# ============ Web tokenizer decoders ============
POST {{base}}/api/tokenizers/claude/decode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"ids":[1,2,3]}
HTTP 200
[Asserts]
jsonpath "$.text" isString

POST {{base}}/api/tokenizers/llama3/decode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"ids":[1,2,3]}
HTTP 200
[Asserts]
jsonpath "$.text" isString

POST {{base}}/api/tokenizers/deepseek/decode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"ids":[1,2,3]}
HTTP 200
[Asserts]
jsonpath "$.text" isString

# ============ OpenAI tiktoken encode/decode (model-routed) ============
POST {{base}}/api/tokenizers/openai/encode?model=gpt-4o
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"The quick brown fox"}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

POST {{base}}/api/tokenizers/openai/decode?model=gpt-4o
x-csrf-token: {{csrf}}
Content-Type: application/json
{"ids":[976,4853,19705,39935]}
HTTP 200
[Asserts]
jsonpath "$.text" isString

# ============ OpenAI chat token count (model-aware) ============
POST {{base}}/api/tokenizers/openai/count?model=gpt-4o
x-csrf-token: {{csrf}}
Content-Type: application/json
[{"role":"system","content":"You are a helpful assistant."},{"role":"user","content":"Hello there"}]
HTTP 200
[Asserts]
jsonpath "$.token_count" isInteger
jsonpath "$.token_count" > 0

# count with a claude model routes to web tokenizer path
POST {{base}}/api/tokenizers/openai/count?model=claude-3-opus
x-csrf-token: {{csrf}}
Content-Type: application/json
[{"role":"user","content":"Count these tokens please"}]
HTTP 200
[Asserts]
jsonpath "$.token_count" isInteger

# ============ Remote routes (no backend reachable -> graceful error) ============
POST {{base}}/api/tokenizers/remote/kobold/count
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"hello","url":"http://127.0.0.1:1/"}
HTTP 200
[Asserts]
jsonpath "$.error" == true

POST {{base}}/api/tokenizers/remote/textgenerationwebui/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":"hello","url":"http://127.0.0.1:1/","api_type":"ooba"}
HTTP 200
[Asserts]
jsonpath "$.error" == true

# ============ Negative: empty text still returns valid shape (no crash) ============
POST {{base}}/api/tokenizers/llama/encode
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text":""}
HTTP 200
[Asserts]
jsonpath "$.ids" isCollection
jsonpath "$.count" isInteger

# ============ Negative: missing CSRF header on a mutating route -> 403 ============
POST {{base}}/api/tokenizers/llama/encode
Content-Type: application/json
{"text":"no csrf"}
HTTP 403
