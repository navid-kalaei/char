# settings.hurl — user settings & snapshots
# Independent cluster. settings/save and settings/restore-snapshot are skipped (destructive).
# Lifecycle: get → make-snapshot → get-snapshots → load-snapshot
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/settings.hurl

# ============ Get settings ============
POST {{base}}/api/settings/get
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.settings" isString

# ============ Make a settings snapshot ============
POST {{base}}/api/settings/make-snapshot
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 204

# ============ List snapshots ============
POST {{base}}/api/settings/get-snapshots
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$" isCollection
[Captures]
snapshot_name: jsonpath "$[0].name"

# ============ Load the first snapshot ============
POST {{base}}/api/settings/load-snapshot
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "{{snapshot_name}}"}
HTTP 200

# ============ NEGATIVE: load-snapshot with invalid name (no user prefix) ============
POST {{base}}/api/settings/load-snapshot
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "invalid-snapshot-name.json"}
HTTP 400

# ============ Quick replies save ============
POST {{base}}/api/quick-replies/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-qr-hurl", "replies": []}
HTTP 200

# ============ NEGATIVE: quick-replies save with missing name ============
POST {{base}}/api/quick-replies/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ Quick replies delete (cleanup) ============
POST {{base}}/api/quick-replies/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-qr-hurl"}
HTTP 200

# ============ NEGATIVE: quick-replies delete with missing name ============
POST {{base}}/api/quick-replies/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ Moving UI save ============
POST {{base}}/api/moving-ui/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-movingui-hurl", "layout": {}}
HTTP 200

# ============ NEGATIVE: moving-ui save with missing name ============
POST {{base}}/api/moving-ui/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400
