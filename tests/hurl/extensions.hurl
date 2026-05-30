# extensions.hurl — extension management
# Independent cluster. Most operations require a real installed extension.
# We test route existence via negative cases and the discover endpoint.
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/extensions.hurl

# ============ GET /api/extensions/discover ============
GET {{base}}/api/extensions/discover
x-csrf-token: {{csrf}}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"

# ============ NEGATIVE: install with missing repoUrl ============
POST {{base}}/api/extensions/install
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ NEGATIVE: update with missing extensionName ============
POST {{base}}/api/extensions/update
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ NEGATIVE: branches with missing extensionName ============
POST {{base}}/api/extensions/branches
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ NEGATIVE: switch with missing extensionName ============
POST {{base}}/api/extensions/switch
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ NEGATIVE: move with missing extensionName ============
POST {{base}}/api/extensions/move
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ NEGATIVE: version with missing extensionName ============
POST {{base}}/api/extensions/version
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ NEGATIVE: delete with missing extensionName ============
POST {{base}}/api/extensions/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404
