# presets.hurl — generation preset CRUD
# Independent cluster
# Lifecycle: save → restore → delete
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/presets.hurl

# ============ Save a preset (openai apiId) ============
POST {{base}}/api/presets/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-preset-hurl", "apiId": "openai", "preset": {"temperature": 0.7, "max_tokens": 100}}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.name" isString

# ============ NEGATIVE: save with missing preset ============
POST {{base}}/api/presets/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-preset-hurl", "apiId": "openai"}
HTTP 400

# ============ NEGATIVE: save with unknown apiId ============
POST {{base}}/api/presets/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-preset-hurl", "apiId": "unknown_api", "preset": {}}
HTTP 400

# ============ Restore preset (built-in lookup — likely not default, returns isDefault:false) ============
POST {{base}}/api/presets/restore
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-preset-hurl", "apiId": "openai"}
HTTP 200
[Asserts]
jsonpath "$.isDefault" isBoolean

# ============ Save a kobold preset ============
POST {{base}}/api/presets/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-preset-kobold-hurl", "apiId": "kobold", "preset": {"temp": 0.8}}
HTTP 200

# ============ Save an instruct preset ============
POST {{base}}/api/presets/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-preset-instruct-hurl", "apiId": "instruct", "preset": {"system_prompt": "You are helpful."}}
HTTP 200

# ============ Delete openai preset (cleanup) ============
POST {{base}}/api/presets/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-preset-hurl", "apiId": "openai"}
HTTP 200

# ============ Delete kobold preset (cleanup) ============
POST {{base}}/api/presets/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-preset-kobold-hurl", "apiId": "kobold"}
HTTP 200

# ============ Delete instruct preset (cleanup) ============
POST {{base}}/api/presets/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-preset-instruct-hurl", "apiId": "instruct"}
HTTP 200

# ============ NEGATIVE: delete with missing name → 500 (server bug: sanitize-filename throws on non-string) ============
POST {{base}}/api/presets/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"apiId": "openai"}
HTTP 500
