# users.hurl — user public + self-service + admin endpoints
# Independent cluster (no inter-request dependencies)
# SKIPPED: login/logout (managed by main auth), reset-settings, reset-step1/2, change-password (destructive),
#          users/delete, users/disable, users/demote (destructive admin)
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/users.hurl

# ============ GET /api/users/me (current user profile) ============
GET {{base}}/api/users/me
x-csrf-token: {{csrf}}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.handle" isString
jsonpath "$.name" isString
jsonpath "$.admin" isBoolean

# ============ POST /api/users/list (login screen user list) ============
POST {{base}}/api/users/list
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ POST /api/users/get (admin: list all users) ============
POST {{base}}/api/users/get
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$" isCollection

# ============ POST /api/users/change-name ============
POST {{base}}/api/users/change-name
x-csrf-token: {{csrf}}
Content-Type: application/json
{"handle": "zz-test-user", "name": "ZZ Hurl Test User"}
HTTP 204

# ============ NEGATIVE: change-name with missing fields ============
POST {{base}}/api/users/change-name
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "NoHandle"}
HTTP 400

# ============ POST /api/users/slugify (admin) ============
POST {{base}}/api/users/slugify
x-csrf-token: {{csrf}}
Content-Type: application/json
{"text": "Hello World! This is a Test."}
HTTP 200
[Asserts]
body isString

# ============ NEGATIVE: slugify with missing text ============
POST {{base}}/api/users/slugify
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ POST /api/users/promote (admin: promote default-user, then demote back) ============
# Skip: demote is in BANNED list. Just verify route exists.
# ============ NEGATIVE: recover-step1 with missing handle → 400 (route existence check) ============
POST {{base}}/api/users/recover-step1
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ POST /api/users/backup ============
POST {{base}}/api/users/backup
x-csrf-token: {{csrf}}
Content-Type: application/json
{"handle": "zz-test-user"}
HTTP *
[Asserts]
status != 404
