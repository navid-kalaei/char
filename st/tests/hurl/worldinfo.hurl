# worldinfo.hurl — world info / lorebook CRUD
# Independent cluster
# Lifecycle: edit (create) → list → get → delete
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/worldinfo.hurl

# ============ List world info files ============
POST {{base}}/api/worldinfo/list
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$" isCollection

# ============ Create (edit/save) a world info file ============
POST {{base}}/api/worldinfo/edit
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-world-hurl", "data": {"entries": {}, "name": "zz-test-world-hurl"}}
HTTP 200
[Asserts]
jsonpath "$.ok" isBoolean

# ============ NEGATIVE: edit with missing name ============
POST {{base}}/api/worldinfo/edit
x-csrf-token: {{csrf}}
Content-Type: application/json
{"data": {"entries": {}}}
HTTP 400

# ============ NEGATIVE: edit with missing entries in data ============
POST {{base}}/api/worldinfo/edit
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-world-hurl", "data": {"no_entries": true}}
HTTP 400

# ============ Get the world info file ============
POST {{base}}/api/worldinfo/get
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-world-hurl"}
HTTP 200

# ============ NEGATIVE: get with missing name ============
POST {{base}}/api/worldinfo/get
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ Delete the world info file (cleanup) ============
POST {{base}}/api/worldinfo/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-world-hurl"}
HTTP 200

# ============ NEGATIVE: delete with missing name ============
POST {{base}}/api/worldinfo/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400
