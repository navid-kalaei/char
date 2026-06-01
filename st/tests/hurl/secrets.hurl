# secrets.hurl — secrets CRUD chain
# Dependent cluster: write → read → find → rotate → rename → delete
# Lifecycle: write two secrets → use both IDs → delete both
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/secrets.hurl

# ============ Settings (no auth exposure) ============
POST {{base}}/api/secrets/settings
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.allowKeysExposure" isBoolean

# ============ Write secret #1 ============
POST {{base}}/api/secrets/write
x-csrf-token: {{csrf}}
Content-Type: application/json
{"key": "ZZ_TEST_SECRET_HURL", "value": "test-value-1", "label": "Test Secret 1"}
HTTP 200
[Asserts]
jsonpath "$.id" isString
[Captures]
secret_id1: jsonpath "$.id"

# ============ NEGATIVE: write with missing value ============
POST {{base}}/api/secrets/write
x-csrf-token: {{csrf}}
Content-Type: application/json
{"key": "ZZ_TEST_SECRET_HURL"}
HTTP 400

# ============ Write secret #2 (same key, second entry) ============
POST {{base}}/api/secrets/write
x-csrf-token: {{csrf}}
Content-Type: application/json
{"key": "ZZ_TEST_SECRET_HURL", "value": "test-value-2", "label": "Test Secret 2"}
HTTP 200
[Asserts]
jsonpath "$.id" isString
[Captures]
secret_id2: jsonpath "$.id"

# ============ Read secret state map ============
POST {{base}}/api/secrets/read
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"

# ============ View all secrets (blocked: allowKeysExposure=false) ============
POST {{base}}/api/secrets/view
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 403

# ============ Find secret (blocked: allowKeysExposure=false, not in EXPORTABLE_KEYS) ============
POST {{base}}/api/secrets/find
x-csrf-token: {{csrf}}
Content-Type: application/json
{"key": "ZZ_TEST_SECRET_HURL"}
HTTP 403

# ============ NEGATIVE: find with missing key ============
POST {{base}}/api/secrets/find
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ Rotate secret (activate id1) ============
POST {{base}}/api/secrets/rotate
x-csrf-token: {{csrf}}
Content-Type: application/json
{"key": "ZZ_TEST_SECRET_HURL", "id": "{{secret_id1}}"}
HTTP 204

# ============ NEGATIVE: rotate with missing id ============
POST {{base}}/api/secrets/rotate
x-csrf-token: {{csrf}}
Content-Type: application/json
{"key": "ZZ_TEST_SECRET_HURL"}
HTTP 400

# ============ Rename secret id1 ============
POST {{base}}/api/secrets/rename
x-csrf-token: {{csrf}}
Content-Type: application/json
{"key": "ZZ_TEST_SECRET_HURL", "id": "{{secret_id1}}", "label": "Renamed Label"}
HTTP 204

# ============ NEGATIVE: rename with missing label ============
POST {{base}}/api/secrets/rename
x-csrf-token: {{csrf}}
Content-Type: application/json
{"key": "ZZ_TEST_SECRET_HURL", "id": "{{secret_id1}}"}
HTTP 400

# ============ Delete secret #2 (cleanup) ============
POST {{base}}/api/secrets/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"key": "ZZ_TEST_SECRET_HURL", "id": "{{secret_id2}}"}
HTTP 204

# ============ Delete secret #1 (cleanup, removes the key) ============
POST {{base}}/api/secrets/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"key": "ZZ_TEST_SECRET_HURL", "id": "{{secret_id1}}"}
HTTP 204

# ============ NEGATIVE: delete with missing key ============
POST {{base}}/api/secrets/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400
