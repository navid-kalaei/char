# data_maid.hurl — data-maid token chain
# Dependent cluster: report (capture token) → view → delete → finalize
# Safe: we do not pass real hashes to delete; token finalized at end
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/data_maid.hurl

# ============ Generate a data-maid report ============
POST {{base}}/api/data-maid/report
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.token" isString
[Captures]
dm_token: jsonpath "$.token"

# ============ View a file by fake hash (token valid, hash not found → 404) ============
GET {{base}}/api/data-maid/view?token={{dm_token}}&hash=zz-fakehash-hurl
x-csrf-token: {{csrf}}
HTTP 404

# ============ NEGATIVE: view with missing token and hash → 400 ============
GET {{base}}/api/data-maid/view
x-csrf-token: {{csrf}}
HTTP 400

# ============ NEGATIVE: delete with empty hashes array → 400 ============
POST {{base}}/api/data-maid/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"token": "{{dm_token}}", "hashes": []}
HTTP 400

# ============ NEGATIVE: delete with missing token → 400 ============
POST {{base}}/api/data-maid/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"hashes": ["fakehash"]}
HTTP 400

# ============ Finalize (invalidate) the report token ============
POST {{base}}/api/data-maid/finalize
x-csrf-token: {{csrf}}
Content-Type: application/json
{"token": "{{dm_token}}"}
HTTP 204

# ============ NEGATIVE: finalize with invalid/missing token → 400 ============
POST {{base}}/api/data-maid/finalize
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ NEGATIVE: finalize again after invalidation → 403 ============
POST {{base}}/api/data-maid/finalize
x-csrf-token: {{csrf}}
Content-Type: application/json
{"token": "{{dm_token}}"}
HTTP 403
